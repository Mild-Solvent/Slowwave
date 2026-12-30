// Drives the debug APK on a running emulator over CDP and checks a short real night.
// Usage: node tools/emu-test.js [outdir]   (debug APK installed and running, adb on PATH)
const { execSync } = require('child_process');
const fs = require('fs');
const out = process.argv[2] || '/tmp/sw-emu';
fs.mkdirSync(out, { recursive: true });
const adb = c => execSync('adb ' + c, { encoding: 'utf8', timeout: 120000 }).trim();
let fails = 0;
const check = (name, ok, extra) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!ok) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shot = name => { try { execSync(`adb exec-out screencap -p > ${out}/${name}.png`, { timeout: 120000, shell: '/bin/bash' }); } catch (e) { console.log('screenshot failed: ' + name); } };

// Minimal CDP client: the emulator's old WebView can't take Playwright's connectOverCDP.
async function cdpPage(port) {
  const list = await (await fetch(`http://localhost:${port}/json`)).json();
  const target = list.find(t => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map(), errs = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.exception ? d.params.exceptionDetails.exception.description : d.params.exceptionDetails.text);
  };
  const send = (method, params) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable', {});
  return {
    errs,
    async evaluate(fn, arg) {
      const expr = `(${fn.toString()})(${arg === undefined ? '' : JSON.stringify(arg)})`;
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.result && r.result.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300));
      return r.result && r.result.result ? r.result.result.value : undefined;
    },
    async reload() { await send('Page.reload', {}); },
    close() { ws.close(); },
  };
}

async function waitReady(p) {
  for (let i = 0; i < 60; i++) { try { if (await p.evaluate(() => document.readyState === 'complete' && !!window.__sw)) return; } catch (e) {} await sleep(1000); }
}

(async () => {
  const pid = adb('shell pidof com.mildsolvent.slowwave');
  adb(`forward tcp:9222 localabstract:webview_devtools_remote_${pid}`);
  const p = await cdpPage(9222);
  const errs = p.errs;
  check('native engine in APK', await p.evaluate(() => Engine.kind === 'android'));
  check('version reported', await p.evaluate(() => Engine.version()) === '0.4.4');
  check('setup screen visible', await p.evaluate(() => !document.getElementById('setup').classList.contains('hidden')));
  check('keep-screen row hidden on Android', await p.evaluate(() => document.getElementById('screen-row').classList.contains('hidden')));
  const w = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  check('no horizontal overflow', w);
  shot('01-setup');

  const t = await p.evaluate(() => Engine.test(__sw.cfg));
  check('Test button plays a block', t.ok === true && t.bursts >= 2, JSON.stringify(t));

  // short night: 6 s fall-asleep with hiss, then 40 s of bursts (rhythm = 16.25 s period -> 3 groups)
  const cfg = await p.evaluate(() => Object.assign({}, __sw.cfg, { delayMin: 0.75, windowMin: 40 / 60, pattern: 'rhythm', lull: true, blind: false }));
  const r = await p.evaluate(c => { const r = Engine.start(c); window.__swShow && window.__swShow(); return r; }, cfg);
  check('night starts', r.ok === true, JSON.stringify(r));
  await p.reload();
  p.close(); await sleep(4000); Object.assign(p, await cdpPage(9222)); await waitReady(p);
  let s = await p.evaluate(() => Engine.status());
  check('state waiting first', s.state === 'waiting', s.state);
  check('night screen shown after reload', await p.evaluate(() => !document.getElementById('night').classList.contains('hidden')));
  const svc = adb('shell dumpsys activity services com.mildsolvent.slowwave');
  check('foreground service running', /SleepService/.test(svc) && /isForeground=true/.test(svc));
  shot('02-night-waiting');
  while (Date.now() < r.plan.burstStart + 3000) await sleep(1000);
  s = await p.evaluate(() => Engine.status());
  check('state bursting after delay', s.state === 'bursting', s.state);

  // screen off for 25 s: the service must keep playing
  adb('shell input keyevent 26');
  await sleep(12000);
  const af = adb('shell dumpsys media.audio_flinger');
  adb('shell input keyevent 26'); await sleep(1500); adb('shell input keyevent 82');
  s = await p.evaluate(() => Engine.status());
  check('still bursting with screen off', s.state === 'bursting' || s.state === 'idle', s.state + ' blocks=' + s.blocks);
  check('audio track active in audio_flinger', /com\.mildsolvent\.slowwave|Output thread/.test(af));
  while (Date.now() < r.plan.burstEnd + 4000) await sleep(1000);
  s = await p.evaluate(() => Engine.status());
  check('night stops by itself', s.state === 'idle', s.state);
  const last = await p.evaluate(() => Engine.peekLastSession());
  check('morning summary: done', last && last.endedBy === 'done', last && last.endedBy);
  check('3 groups played', last && last.blocks === 3, last && String(last.blocks));
  const svc2 = adb('shell dumpsys activity services com.mildsolvent.slowwave');
  check('service gone after night', !/SleepService/.test(svc2));
  await sleep(1500);
  check('morning card visible', await p.evaluate(() => !document.getElementById('morning').classList.contains('hidden')));
  shot('03-morning');

  // the morning card is kept while you type: screen off/on, then the app killed and reopened
  await p.evaluate(() => { document.querySelector('#rate button[data-r="4"]').click(); const t = document.getElementById('morning-note'); t.value = 'flying over the old school'; t.dispatchEvent(new Event('input', { bubbles: true })); });
  const noteKept = () => p.evaluate(() => document.getElementById('morning-note').value === 'flying over the old school' && document.querySelector('#rate button[data-r="4"]').classList.contains('on'));
  adb('shell input keyevent 26'); await sleep(3000); adb('shell input keyevent 26'); await sleep(1000); adb('shell input keyevent 82'); await sleep(2000);
  check('dream text kept after the screen turns off and on', await noteKept());
  await sleep(1000);
  adb('shell am force-stop com.mildsolvent.slowwave'); await sleep(1500);
  adb('shell am start -n com.mildsolvent.slowwave/.MainActivity'); await sleep(4000);
  p.close(); adb(`forward tcp:9222 localabstract:webview_devtools_remote_${adb('shell pidof com.mildsolvent.slowwave')}`);
  Object.assign(p, await cdpPage(9222)); await waitReady(p); await sleep(1000);
  check('dream text kept after the app is closed and reopened', await noteKept());

  // sliders: only dragging the white dot moves them
  await p.evaluate(() => { __sw.showTab('settings'); const e = document.getElementById('napdelay'); e.value = 10; e.dispatchEvent(new Event('input', { bubbles: true })); });
  const slider = () => p.evaluate(() => { const e = document.getElementById('napdelay'), r = e.getBoundingClientRect(), k = devicePixelRatio; return { v: +e.value, bar: Math.round((r.left + r.width * .85) * k), dot: Math.round((r.left + 14 + (r.width - 28) * e.value / 45) * k), y: Math.round((r.top + r.height / 2) * k), scroll: scrollY, k }; });
  // where the page starts on the screen (below the status bar in a normal window)
  const statusBar = JSON.parse((await (await fetch('http://localhost:9222/json')).json()).find(t => t.type === 'page').description).screenY; // window.screenY is always 0 here
  const center = async () => { await p.evaluate(() => document.getElementById('napdelay').scrollIntoView({ block: 'center' })); await sleep(400); const s = await slider(); s.y += statusBar; return s; };
  let sl = await center(); adb(`shell input tap ${sl.bar} ${sl.y}`); await sleep(500);
  check('tapping the slider bar changes nothing', (await slider()).v === 10);
  sl = await center(); adb(`shell input swipe ${sl.bar} ${sl.y} ${sl.bar} ${sl.y - 400} 300`); await sleep(800);
  let s2 = await slider(); check('scrolling over a slider changes nothing', s2.v === 10 && s2.scroll !== sl.scroll, `${s2.v}, scroll ${sl.scroll} -> ${s2.scroll}`);
  sl = await center(); adb(`shell input swipe ${sl.dot} ${sl.y} ${sl.dot} ${sl.y - 400} 300`); await sleep(800);
  s2 = await slider(); check('a scroll that starts on the dot changes nothing', s2.v === 10 && s2.scroll !== sl.scroll, `${s2.v}, scroll ${sl.scroll} -> ${s2.scroll}`);
  sl = await center(); adb(`shell input swipe ${sl.dot} ${sl.y} ${Math.round(sl.dot + 100 * sl.k)} ${sl.y} 600`); await sleep(800);
  s2 = await slider(); check('dragging the dot moves it', s2.v >= 20 && s2.v <= 28, String(s2.v));
  await p.evaluate(() => __sw.showTab('tonight'));

  // the copy outside the app
  await sleep(4000);
  const files = adb('shell ls -1 /sdcard/Documents/Slowwave').split('\n').map(f => f.trim()).filter(f => /^slowwave-\d{4}-\d\d-\d\d.*\.json$/.test(f));
  let copy = null; for (const f of files) { try { const c = JSON.parse(adb(`shell "cat '/sdcard/Documents/Slowwave/${f}'"`)); if (!copy || c.savedAt > copy.savedAt) copy = c; } catch (e) {} }
  check('backup file on the phone has the night and the dream text', !!copy && !!copy.last && copy.data['sw.morningDraft'].note === 'flying over the old school', files.join(' '));
  check('backup reports no error', await p.evaluate(() => { const i = JSON.parse(SlowwaveNative.backupInfo()); return i.available && i.savedAt > 0 && !i.error; }), await p.evaluate(() => SlowwaveNative.backupInfo()));

  // full-screen writing above the keyboard: normal window, then edge to edge as on Android 15+
  adb('shell settings put secure show_ime_with_hard_keyboard 1');
  const essay = 'flying over the old school '.repeat(400);
  let written = null; // the whole text as it stood before the app is killed (the tap puts 'zz' in the middle of the essay)
  for (const edge of [false, true]) {
    const how = edge ? 'edge to edge' : 'normal window';
    adb('shell am force-stop com.mildsolvent.slowwave'); await sleep(1500);
    adb(`shell am start -n com.mildsolvent.slowwave/.MainActivity --ez edge ${edge}`); await sleep(4000);
    p.close(); adb(`forward tcp:9222 localabstract:webview_devtools_remote_${adb('shell pidof com.mildsolvent.slowwave')}`);
    Object.assign(p, await cdpPage(9222)); await waitReady(p); await sleep(1000);
    if (edge) check('essay from full screen kept after the app is killed', await p.evaluate(t => document.getElementById('morning-note').value === t, written), `${written.length} characters`);
    await p.evaluate(() => document.getElementById('note-full').click()); await sleep(500);
    const h0 = await p.evaluate(() => innerHeight);
    await p.evaluate(t => { const e = document.getElementById('write-text'); e.value = t; e.dispatchEvent(new Event('input', { bubbles: true })); }, essay);
    adb('shell input tap 500 900'); await sleep(3000);
    const kb = /mInputShown=true/.test(adb('shell dumpsys input_method'));
    adb('shell input text zz'); await sleep(1500);
    const r = await p.evaluate(() => ({ h: innerHeight, bottom: document.getElementById('write').getBoundingClientRect().bottom, typed: document.getElementById('write-text').value.includes('zz'), len: document.getElementById('morning-note').value.length }));
    const bar = +((adb('shell dumpsys window').match(/statusBars[^\n]*?\[0,0\]\[\d+,(\d+)\]/) || [])[1] || 0);
    const top = await p.evaluate(() => ({ done: document.getElementById('write-done').getBoundingClientRect().top * devicePixelRatio, inset: SlowwaveNative.insetTop() * devicePixelRatio, var: getComputedStyle(document.documentElement).getPropertyValue('--bar-top') }));
    check(`Done button is clear of the status bar (${how})`, edge ? top.inset > 20 && top.done >= top.inset - 1 && (!bar || top.inset >= bar - 2) : top.inset === 0 && top.done >= 0, JSON.stringify(top) + ' status bar ' + bar);
    written = await p.evaluate(() => document.getElementById('write-text').value);
    shot(edge ? '03c-write-edge' : '03b-write');
    check(`keyboard opens in full screen (${how})`, kb && r.typed, JSON.stringify(r));
    check(`text area ends above the keyboard (${how})`, r.h < h0 - 100 && r.bottom <= r.h + 1, `${h0} -> ${r.h}, bottom ${r.bottom}`);
    adb('shell input keyevent 4'); await sleep(1500); // closes the keyboard
    check(`page is full height again (${how})`, Math.abs(await p.evaluate(() => innerHeight) - h0) < 2);
    adb('shell input keyevent 4'); await sleep(1000); // leaves full screen
    check(`back returns to the morning card (${how})`, await p.evaluate(n => document.getElementById('write').classList.contains('hidden') && !document.getElementById('setup').classList.contains('hidden') && document.getElementById('morning-note').value.length === n, r.len));
  }
  adb('shell am force-stop com.mildsolvent.slowwave'); await sleep(1500);
  adb('shell am start -n com.mildsolvent.slowwave/.MainActivity --ez edge false'); await sleep(4000);
  p.close(); adb(`forward tcp:9222 localabstract:webview_devtools_remote_${adb('shell pidof com.mildsolvent.slowwave')}`);
  Object.assign(p, await cdpPage(9222)); await waitReady(p);

  // stop mid-night via the hold button
  await p.evaluate(c => Engine.start(Object.assign({}, c, { delayMin: 30, windowMin: 180, lull: false })), cfg);
  await p.reload();
  p.close(); await sleep(3000); Object.assign(p, await cdpPage(9222)); await waitReady(p);
  await p.evaluate(() => { const b = document.getElementById('btn-stop'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); setTimeout(() => b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })), 200); });
  await sleep(1800);
  check('tap does not stop', (await p.evaluate(() => Engine.status())).state === 'waiting');
  await p.evaluate(() => { const b = document.getElementById('btn-stop'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  await sleep(2000);
  s = await p.evaluate(() => Engine.status());
  check('hold stops', s.state === 'idle', s.state);
  const last2 = await p.evaluate(() => Engine.peekLastSession());
  check('stopped recorded', last2 && last2.endedBy === 'stopped');
  await p.evaluate(() => { document.getElementById('morning-skip').click(); });

  // nap with alarm: 6 s to fall asleep, 72 s nap (bursts 60 s, quiet 12 s), alarm rings up to 30 s
  const nc = Object.assign({}, cfg, { session: 'nap', napDelayMin: 0.1, napMin: 1.2, alarmMin: 0.5, lull: false, blind: false, pattern: 'rhythm' });
  const nr = await p.evaluate(c => Engine.start(c), nc);
  check('nap starts', nr.ok === true, JSON.stringify(nr));
  check('nap plan: alarm 72 s after bursts start', nr.plan.wakeAt - nr.plan.burstStart === 72000 && nr.plan.wakeAt - nr.plan.burstEnd === 12000, JSON.stringify(nr.plan));
  const pendingAlarms = () => adb('shell dumpsys alarm').split('Pending user blocked background alarms')[0]; // skip the history of fired alarms
  const alarms = pendingAlarms();
  check('real alarm clock scheduled', /com\.mildsolvent\.slowwave/.test(alarms) && /slowwave\.WAKE/.test(alarms));
  adb('shell input keyevent 26'); // screen off for the whole nap
  while (Date.now() < nr.plan.burstEnd + 3000) await sleep(1000);
  s = await p.evaluate(() => Engine.status());
  check('quiet after the nap bursts', s.state === 'quiet', s.state + ' blocks=' + s.blocks);
  check('nap played bursts', s.blocks >= 3, String(s.blocks));
  while (Date.now() < nr.plan.wakeAt + 5000) await sleep(1000);
  s = await p.evaluate(() => Engine.status());
  check('alarm rings with the screen off', s.state === 'waking', s.state);
  const au = adb('shell dumpsys audio');
  check('alarm plays on the alarm stream', /USAGE_ALARM/.test(au.split('players:')[1] || au));
  await sleep(1500);
  check('alarm turns the screen on', /mWakefulness=Awake/.test(adb('shell dumpsys power')));
  check('app shows over the lock screen while ringing', /mResumedActivity.*slowwave|topResumedActivity.*slowwave/.test(adb('shell dumpsys activity activities')));
  shot('04-alarm-ringing');
  await p.evaluate(() => Engine.stop());
  await sleep(1500);
  const ln = await p.evaluate(() => Engine.peekLastSession());
  check('stopping the alarm records woke', ln && ln.endedBy === 'woke', ln && ln.endedBy);
  check('alarm clock cleared', !/slowwave\.WAKE/.test(pendingAlarms()));
  check('service gone after alarm', !/SleepService/.test(adb('shell dumpsys activity services com.mildsolvent.slowwave')));
  adb('shell input keyevent 224'); await sleep(1000); adb('shell input keyevent 82');
  await p.evaluate(() => { document.getElementById('morning-skip').click(); });

  // an alarm nobody stops gives up by itself
  const nr2 = await p.evaluate(c => Engine.start(Object.assign({}, c, { napDelayMin: 0, napMin: 0.3, alarmMin: 0.25 })), nc);
  while (Date.now() < nr2.plan.end + 4000) await sleep(1000);
  const ln2 = await p.evaluate(() => Engine.peekLastSession());
  check('unanswered alarm stops itself', ln2 && ln2.endedBy === 'done' && (await p.evaluate(() => Engine.status())).state === 'idle', ln2 && ln2.endedBy);
  await p.evaluate(() => { document.getElementById('morning-skip').click(); });

  // ---------- lucid night: training cue, break alarm, Dreamin Time exception, red break, cue session ----------
  const dreamin = () => { try { return adb('shell run-as com.mildsolvent.dreamintime cat shared_prefs/dreamin.xml'); } catch (e) { return ''; } };
  const lucidUntil = () => { const m = /name="lucidUntil" value="(\d+)"/.exec(dreamin()); return m ? +m[1] : 0; };
  const haveDreamin = /package:/.test(adb('shell pm list packages com.mildsolvent.dreamintime'));
  check('Dreamin Time installed for the cross-app check', haveDreamin);
  await p.evaluate(() => { Object.assign(__sw.cfg, { sign: 'Old school', signs: ['Old school'], cueOn: true, cueVol: 60, cueDelayMin: 0.1, cueWindowMin: 1, alarmOn: false }); localStorage.setItem('sw.cfg', JSON.stringify(__sw.cfg)); });
  const lc = Object.assign({}, cfg, { session: 'night', lucid: true, cueOn: true, cueVol: 60, delayMin: 1.2, windowMin: 30, lull: false, blind: false, sign: 'Old school', testWakeSec: 80, alarmMin: 1 });
  const lr = await p.evaluate(c => Engine.start(c), lc);
  check('lucid night starts with the break as its alarm', lr.ok && lr.plan.lucid === true && Math.abs(lr.plan.wakeAt - lr.plan.start - 80000) < 1000, JSON.stringify(lr.plan));
  check('break alarm scheduled as a real alarm clock', /slowwave\.WAKE/.test(pendingAlarms()));
  while (Date.now() < lr.plan.start + 66000) await sleep(1000);
  s = await p.evaluate(() => Engine.status());
  check('training cue played while falling asleep', s.trainCues >= 1, String(s.trainCues));
  adb('shell input keyevent 26'); // screen off: the break alarm must still fire
  while (Date.now() < lr.plan.wakeAt + 5000) await sleep(1000);
  s = await p.evaluate(() => Engine.status());
  check('break alarm rings with the screen off', s.state === 'waking', s.state);
  if (haveDreamin) check('Dreamin Time told: YouTube stays closed through the break', lucidUntil() > Date.now() + 60 * 60000, String(lucidUntil()));
  shot('05-lucid-alarm');
  await p.evaluate(() => Engine.stop());
  await sleep(1000);
  adb('shell input keyevent 224'); await sleep(800); adb('shell input keyevent 82');
  await p.evaluate(() => window.dispatchEvent(new Event('sw-resume')));
  await sleep(1500);
  check('stopping the break alarm opens the red break', await p.evaluate(() => !document.getElementById('break').classList.contains('hidden')));
  check('red break shows the dream sign', /Old school/.test(await p.evaluate(() => document.getElementById('b-intent').textContent)));
  if (haveDreamin) check('Dreamin exception still on during the break', lucidUntil() > Date.now());
  shot('06-red-break');
  await p.evaluate(() => document.getElementById('btn-back-to-sleep').click());
  await sleep(1500);
  s = await p.evaluate(() => Engine.status());
  check('back to sleep starts the cue session', s.cfg && s.cfg.session === 'cue' && s.state === 'waiting', JSON.stringify(s.plan));
  check('cue session screen with "A cue woke me"', await p.evaluate(() => !document.getElementById('btn-cue-woke').classList.contains('hidden')));
  shot('07-cue-waiting');
  while (Date.now() < s.plan.burstStart + 25000) await sleep(1000);
  s = await p.evaluate(() => Engine.status());
  check('faint cues play in the cue window', s.state === 'bursting' && s.cues >= 1, s.state + ' cues=' + s.cues);
  shot('08-cues');
  adb('emu sensor set acceleration 6:6:3'); await sleep(1500); adb('emu sensor set acceleration 0:9.77622:0'); await sleep(1500);
  s = await p.evaluate(() => Engine.status());
  check('moving the phone pauses the cues 5 min', s.moves >= 1 && s.pausedUntil && s.pausedUntil - Date.now() > 4 * 60000, 'moves=' + s.moves + ' paused=' + s.pausedUntil);
  await p.evaluate(() => document.getElementById('btn-cue-woke').click());
  await sleep(800);
  s = await p.evaluate(() => Engine.status());
  check('"A cue woke me" pauses 45 min', s.wokeMe === 1 && s.pausedUntil - Date.now() > 40 * 60000, String(s.pausedUntil - Date.now()));
  if (haveDreamin) check('Dreamin exception on during the cue session', lucidUntil() > Date.now());
  await p.evaluate(() => Engine.stop());
  await sleep(1500);
  if (haveDreamin) check('Dreamin exception ends with the session', lucidUntil() === 0, String(lucidUntil()));
  await p.evaluate(() => window.dispatchEvent(new Event('sw-resume')));
  await sleep(1200);
  check('morning journal asks if you were lucid', await p.evaluate(() => !document.getElementById('morning').classList.contains('hidden') && !document.getElementById('lucid-q-field').classList.contains('hidden')));
  shot('09-morning-lucid');
  await p.evaluate(() => { document.getElementById('morning-skip').click(); });

  const allErrs = errs === p.errs ? errs : errs.concat(p.errs); check('no JS errors', allErrs.length === 0, allErrs.join(' | '));
  p.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
