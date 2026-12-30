// Headless phone-size test of the web UI (browser engine). Usage: node tools/ui-test.js [outdir]
const { chromium } = require('playwright');
const path = require('path'), http = require('http'), fs = require('fs');
const root = path.join(__dirname, '..', 'web'), out = process.argv[2] || '/tmp/sw-ui';
fs.mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(root) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(0);
let fails = 0;
const setSlider = (p, id, v) => p.evaluate(([id, v]) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, [id, v]);
const tab = (p, t) => p.click(`#navbar button[data-tab=${t}]`);
const check = (name, ok, extra) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!ok) fails++; };

(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(`http://localhost:${srv.address().port}/`);
  await p.waitForTimeout(400);
  check('loads without JS errors', errs.length === 0, errs.join(' | '));
  const sw = await p.evaluate(() => document.documentElement.scrollWidth);
  check('page width <= 390', sw <= 390, String(sw));
  check('web engine in browser', await p.evaluate(() => Engine.kind === 'web'));
  await tab(p, 'settings');
  check('keep-screen row visible on web', await p.isVisible('#screen-row'));
  await tab(p, 'tonight');
  await p.screenshot({ path: out + '/setup.png', fullPage: true });

  // burst render: 50 ms, peak 1, ramps
  const br = await p.evaluate(() => {
    const d = SW.renderBurst(44100); let pk = 0; d.forEach(x => { pk = Math.max(pk, Math.abs(x)); });
    return { n: d.length, pk, first: Math.abs(d[0]), last: Math.abs(d[d.length - 1]) };
  });
  check('burst is 50 ms at 44.1k', br.n === 2205, String(br.n));
  check('burst peak normalised (<= 1, ramps can trim it)', br.pk <= 1.0001 && br.pk > 0.5, br.pk.toFixed(3));
  check('burst ramps start/end at 0', br.first < 1e-6 && br.last < 1e-6);
  check('default volume is quiet (< -40 dBFS)', await p.evaluate(() => 20 * Math.log10(SW.burstGain(35)) < -40));

  // settings persist
  await setSlider(p, 'delay', 45);
  await p.click('.chips[data-key=pattern] button[data-v="pairs"]');
  await tab(p, 'settings'); await p.click('#sw-lull');
  check('lull volume appears', await p.isVisible('#lull-vol-field'));
  await p.reload(); await p.waitForTimeout(300);
  const cfg = await p.evaluate(() => JSON.parse(localStorage.getItem('sw.cfg')));
  check('settings persist', cfg.delayMin === 45 && cfg.pattern === 'pairs' && cfg.lull === true, JSON.stringify(cfg));
  check('slider shows saved value', await p.evaluate(() => document.getElementById('delay').value === '45'));
  check('slider label shows minutes', (await p.textContent('[data-val=delayMin]')) === '45 min', await p.textContent('[data-val=delayMin]'));
  await setSlider(p, 'window', 75);
  check('burst window slider: 1 h 15 min', (await p.textContent('[data-val=windowMin]')) === '1 h 15 min');
  await setSlider(p, 'window', 180);
  const t = await p.textContent('#times');
  check('timeline shows burst window', /bursts .*→/.test(t), t);

  // test button
  await p.click('#btn-test'); await p.waitForTimeout(500);
  check('test animates pips', (await p.$$('.pip')).length >= 1);

  // sheets + back
  await tab(p, 'settings'); await p.click('#btn-about');
  check('about sheet opens', await p.isVisible('#sheet-about'));
  const backed = await p.evaluate(() => window.onBack() === true);
  check('back closes sheet', backed && !(await p.isVisible('#sheet-about')));
  await p.click('#btn-about'); await p.waitForTimeout(300);
  await p.screenshot({ path: out + '/about.png' });
  await p.click('#sheet-about [data-close]'); await tab(p, 'tonight');

  // start night
  await p.click('#btn-start'); await p.waitForTimeout(1300);
  check('night screen shown', await p.isVisible('#night') && !(await p.isVisible('#setup')));
  const st = await p.evaluate(() => Engine.status());
  check('state waiting during delay', st.state === 'waiting', st.state);
  check('burst window starts 45 min after start', st.plan.burstStart - st.plan.start === 45 * 60000);
  await p.screenshot({ path: out + '/night.png' });
  check('starting the night starts the stopwatch', await p.evaluate(() => { const w = JSON.parse(localStorage.getItem('sw.watch')); return w.running && w.session === 'night'; }));
  check('night screen button says Hold to wake up', (await p.textContent('#hold-label')) === 'Hold to wake up');

  // hold to stop: a short press must not stop
  const box = await (await p.$('#btn-stop')).boundingBox();
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await p.mouse.down(); await p.waitForTimeout(300); await p.mouse.up(); await p.waitForTimeout(200);
  check('short press does not stop', await p.isVisible('#night'));
  await p.mouse.down(); await p.waitForTimeout(1500); await p.mouse.up(); await p.waitForTimeout(300);
  check('hold stops the night', await p.isVisible('#setup'));
  check('holding wake up stops the stopwatch', await p.evaluate(() => { const w = JSON.parse(localStorage.getItem('sw.watch')); return !w.running && !!w.wokeAt; }));
  check('stopwatch card says when you woke up', /woke up/.test(await p.textContent('#watch-since')), await p.textContent('#watch-since'));
  check('morning card shows after stop', await p.isVisible('#morning'));
  await p.screenshot({ path: out + '/morning.png', fullPage: true });
  await p.click('#rate button[data-r="4"]'); await p.click('#dreams-q button[data-v="2"]'); await p.fill('#morning-note', 'test night');
  const draftKept = async () => (await p.inputValue('#morning-note')) === 'test night'
    && await p.evaluate(() => document.querySelector('#rate button[data-r="4"]').classList.contains('on') && document.querySelector('#dreams-q button[data-v="2"]').classList.contains('on'))
    && await p.isEnabled('#morning-save');
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(200);
  check('morning card keeps the dream text when the screen comes back on', await draftKept(), await p.inputValue('#morning-note'));
  await p.reload(); await p.waitForTimeout(500);
  check('morning card keeps the dream text after reopening the app', await p.isVisible('#morning') && await draftKept(), await p.inputValue('#morning-note'));
  // full-screen writing, no length cap
  const essay = ('I was flying over the old school. '.repeat(40) + '\n\n').repeat(40);
  check('dream text has no cap', await p.evaluate(() => document.getElementById('morning-note').maxLength === -1 && document.getElementById('write-text').maxLength === -1));
  await p.click('#note-full'); await p.waitForTimeout(150);
  check('full screen opens with the text and the cursor in it', await p.isVisible('#write') && !(await p.isVisible('#setup')) && (await p.inputValue('#write-text')) === 'test night' && await p.evaluate(() => document.activeElement.id === 'write-text'));
  const wb = await p.locator('#write').boundingBox();
  check('writing fills the screen', wb.x === 0 && wb.y === 0 && wb.width === 390 && wb.height === 844, JSON.stringify(wb));
  await p.fill('#write-text', essay); await p.screenshot({ path: out + '/write.png' });
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(150);
  check('screen off and on keeps you in full screen', await p.isVisible('#write') && (await p.inputValue('#write-text')) === essay);
  await p.reload(); await p.waitForTimeout(500);
  check('essay typed in full screen survives closing the app', (await p.inputValue('#morning-note')) === essay, essay.length + ' characters');
  await p.click('#note-full'); await p.keyboard.type('The end.');
  check('back button leaves full screen', await p.evaluate(() => window.onBack()) && await p.isVisible('#morning') && !(await p.isVisible('#write')));
  await p.click('#note-full'); await p.click('#write-done');
  check('Done goes back to the card with the text', await p.isVisible('#morning') && (await p.inputValue('#morning-note')) === essay + 'The end.');
  await p.screenshot({ path: out + '/morning-essay.png' });
  // storage full: nothing is lost
  await p.evaluate(() => { const o = Storage.prototype.setItem; window.__o = o; Storage.prototype.setItem = function (k, v) { if (k === 'sw.log') throw new Error('full'); return o.call(this, k, v); }; });
  await p.click('#morning-save');
  check('a failed save keeps the card and the text', await p.isVisible('#morning') && (await p.inputValue('#morning-note')).length > 1000);
  await p.evaluate(() => { Storage.prototype.setItem = window.__o; });
  await p.click('#morning-save');
  check('saving clears the draft', await p.evaluate(() => localStorage.getItem('sw.morningDraft') === null));
  const log = await p.evaluate(() => JSON.parse(localStorage.getItem('sw.log')));
  check('rating saved to log', log.length === 1 && log[0].rating === 4 && log[0].note === (essay + 'The end.').trim() && log[0].dreams === 2);
  check('journal entry has the sleep time from the stopwatch', log[0].slept > 0 && log[0].slept < 60000 && log[0].wokeAt >= log[0].start, JSON.stringify({ slept: log[0].slept }));
  check('morning card hidden after save', !(await p.isVisible('#morning')));

  // a night whose window has passed ends by itself
  if (await p.evaluate(() => __sw.cfg.blind)) { await tab(p, 'settings'); await p.click('#sw-blind'); await tab(p, 'tonight'); }
  await p.click('#btn-start'); await p.waitForTimeout(500);
  await p.evaluate(() => {
    const k = 'sw.webSession', s = JSON.parse(localStorage.getItem(k));
    s.plan.burstStart -= 10 * 3600e3; s.plan.burstEnd = s.plan.end = Date.now() - 1000; localStorage.setItem(k, JSON.stringify(s));
  });
  await p.waitForTimeout(16000);
  const last = await p.evaluate(() => Engine.peekLastSession());
  check('night ends by itself after window', !!last && last.endedBy === 'done', last && last.endedBy);
  await p.evaluate(() => { const r = document.getElementById('morning'); if (r.classList.contains('hidden')) location.reload(); });
  await p.waitForTimeout(400);
  check('morning card after auto end', await p.isVisible('#morning'));
  check('after a night ends by itself the stopwatch still runs', await p.evaluate(() => JSON.parse(localStorage.getItem('sw.watch')).running));
  check('stopwatch button says Wake up', (await p.textContent('#watch-go')) === 'Wake up');
  await p.screenshot({ path: out + '/wake-button.png', fullPage: true });
  await p.click('#watch-go');
  check('Wake up button stops it', await p.evaluate(() => { const w = JSON.parse(localStorage.getItem('sw.watch')); return !w.running && !!w.wokeAt; }) && /Good morning/.test(await p.textContent('#toast')));
  await p.click('#morning-skip');

  // blind mode
  if (!(await p.evaluate(() => JSON.parse(localStorage.getItem('sw.cfg')).blind))) { await tab(p, 'settings'); await p.click('#sw-blind'); await tab(p, 'tonight'); }
  await p.click('#btn-start'); await p.waitForTimeout(1200);
  await p.evaluate(() => Engine.stop());
  await p.evaluate(() => location.reload()); await p.waitForTimeout(500);
  await p.click('#rate button[data-r="3"]'); await p.click('#morning-save'); await p.waitForTimeout(200);
  check('blind reveal toast', /Reveal/.test(await p.textContent('#toast')), await p.textContent('#toast'));
  await p.click('#btn-log'); await p.waitForTimeout(300);
  check('log lists nights', (await p.$$('#log-list li')).length >= 2);
  await p.screenshot({ path: out + '/log.png' });

  // chime
  const ch = await p.evaluate(() => { const d = SW.renderChime(44100); let pk = 0; d.forEach(x => { pk = Math.max(pk, Math.abs(x)); }); return { n: d.length, pk, last: Math.abs(d[d.length - 1]) }; });
  check('alarm chime 2.8 s, peak 1, ends at 0', ch.n === Math.round(44100 * 2.8) && Math.abs(ch.pk - 1) < 0.01 && ch.last < 1e-3, JSON.stringify(ch));
  check('alarm gets louder: -32 to -10 dBFS', await p.evaluate(() => Math.abs(20 * Math.log10(SW.alarmGain(0)) + 32) < 0.1 && Math.abs(20 * Math.log10(SW.alarmGain(120000)) + 10) < 0.1));
  await tab(p, 'settings');

  // night alarm
  if (await p.evaluate(() => JSON.parse(localStorage.getItem('sw.cfg')).blind)) await p.click('#sw-blind');
  check('alarm time hidden while alarm off', !(await p.isVisible('#alarm-time')));
  await p.click('#sw-alarm');
  check('alarm time shows when alarm on', await p.isVisible('#alarm-time'));
  const soon = await p.evaluate(() => { const d = new Date(Date.now() + 2 * 3600e3); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); });
  await p.fill('#alarm-time', soon); await p.dispatchEvent('#alarm-time', 'change');
  const ap = await p.evaluate(() => SW.makePlan(__sw.runCfg(), Date.now()));
  check('night alarm at the chosen time', ap.wakeAt && Math.abs(ap.wakeAt - Date.now() - 2 * 3600e3) < 61000, String(ap.wakeAt - Date.now()));
  check('bursts end 10 min before the alarm', ap.burstEnd <= ap.wakeAt - 10 * 60000, String((ap.wakeAt - ap.burstEnd) / 60000));
  await tab(p, 'tonight');
  check('timeline shows the alarm', /alarm/.test(await p.textContent('#times')) && await p.isVisible('#seg-wake'), await p.textContent('#times'));
  check('hero shows the wake-up time', (await p.textContent('#hero-label')) === 'Wake-up');
  await p.screenshot({ path: out + '/night-alarm.png', fullPage: true });
  await tab(p, 'settings'); await p.click('#sw-alarm'); await tab(p, 'tonight');

  // nap mode
  await p.click('.modes button[data-v="nap"]');
  check('nap mode: hero shows the nap alarm, lucid card hides', (await p.textContent('#hero-label')) === 'Nap alarm' && !(await p.isVisible('#lucid-card')));
  check('nap mode: start says Start nap', (await p.textContent('#btn-start')) === 'Start nap');
  await setSlider(p, 'napdelay', 7); await setSlider(p, 'naplen', 45);
  check('nap sliders labelled', (await p.textContent('[data-val=napMin]')) === '45 min' && (await p.textContent('[data-val=napDelayMin]')) === '7 min');
  check('nap timeline shows alarm', /alarm/.test(await p.textContent('#times')), await p.textContent('#times'));
  check('page width <= 390 in nap mode', await p.evaluate(() => document.documentElement.scrollWidth <= 390));
  await p.screenshot({ path: out + '/nap.png', fullPage: true });
  await p.click('#btn-start'); await p.waitForTimeout(1200);
  let ns = await p.evaluate(() => Engine.status());
  check('nap starts waiting', ns.state === 'waiting', ns.state);
  check('nap plan: 7 min fall asleep, wake 45 min later, bursts stop 5 min before', ns.plan.burstStart - ns.plan.start === 7 * 60000 && ns.plan.wakeAt - ns.plan.burstStart === 45 * 60000 && ns.plan.wakeAt - ns.plan.burstEnd === 5 * 60000);
  check('nap is never blind', ns.cfg.blind === false);
  check('nap night screen says Nap', /Nap/.test(await p.textContent('#n-phase')));
  // jump to the alarm
  await p.evaluate(() => { const k = 'sw.webSession', s = JSON.parse(localStorage.getItem(k)), now = Date.now();
    s.plan.wakeAt = now - 1000; s.plan.burstEnd = now - 60000; s.plan.burstStart = now - 120000; s.plan.end = now + 5 * 60000; localStorage.setItem(k, JSON.stringify(s)); });
  await p.waitForTimeout(1300);
  check('alarm rings: waking state', (await p.evaluate(() => Engine.status())).state === 'waking');
  check('ringing screen', await p.evaluate(() => document.getElementById('night').classList.contains('waking')) && /alarm/.test(await p.textContent('#hold-label')));
  await p.screenshot({ path: out + '/alarm.png' });
  const bx = await (await p.$('#btn-stop')).boundingBox();
  await p.mouse.move(bx.x + bx.width / 2, bx.y + bx.height / 2); await p.mouse.down(); await p.waitForTimeout(1500); await p.mouse.up(); await p.waitForTimeout(300);
  const nl = await p.evaluate(() => Engine.peekLastSession());
  check('hold stops alarm, recorded as woke', nl && nl.endedBy === 'woke', nl && nl.endedBy);
  check('morning card says Last nap', (await p.textContent('#morning-title')) === 'Last nap');
  await p.click('#rate button[data-r="5"]'); await p.click('#morning-save');
  check('nap saved in log as nap', await p.evaluate(() => JSON.parse(localStorage.getItem('sw.log'))[0].nap === true));
  // alarm that nobody stops ends by itself
  await p.click('#btn-start'); await p.waitForTimeout(500);
  await p.evaluate(() => { const k = 'sw.webSession', s = JSON.parse(localStorage.getItem(k)), now = Date.now();
    s.plan.wakeAt = now - 6 * 60000; s.plan.burstEnd = s.plan.burstStart = now - 7 * 60000; s.plan.end = now - 1000; localStorage.setItem(k, JSON.stringify(s)); });
  await p.waitForTimeout(1300);
  const al = await p.evaluate(() => Engine.peekLastSession());
  check('unanswered alarm stops after its time', al && al.endedBy === 'done' && await p.isVisible('#setup'), al && al.endedBy);
  await p.click('#morning-skip');

  // stopwatch (fresh)
  await p.evaluate(() => localStorage.removeItem('sw.watch')); await p.reload(); await p.waitForTimeout(500);
  check('stopwatch shows 0:00:00', (await p.textContent('#watch-time')) === '0:00:00');
  await p.click('#watch-go'); await p.waitForTimeout(2300);
  check('stopwatch counts up', /^0:00:0[2-3]$/.test(await p.textContent('#watch-time')), await p.textContent('#watch-time'));
  check('stopwatch button says Stop', (await p.textContent('#watch-go')) === 'Stop');
  await p.evaluate(() => { const w = JSON.parse(localStorage.getItem('sw.watch')); w.startedAt -= 2 * 3600e3 + 5 * 60e3; w.firstStart = w.startedAt; localStorage.setItem('sw.watch', JSON.stringify(w)); });
  await p.reload(); await p.waitForTimeout(600);
  check('stopwatch survives reload and counts from the start time', /^2:05:0[2-4]$/.test(await p.textContent('#watch-time')), await p.textContent('#watch-time'));
  check('stopwatch says when it started', /^Started /.test(await p.textContent('#watch-since')), await p.textContent('#watch-since'));
  await p.screenshot({ path: out + '/stopwatch.png' });
  await p.click('#watch-go'); const t1 = await p.textContent('#watch-time'); await p.waitForTimeout(1300);
  check('stop freezes it', (await p.textContent('#watch-time')) === t1 && (await p.textContent('#watch-go')) === 'Resume');
  await p.click('#watch-reset');
  check('reset clears it', (await p.textContent('#watch-time')) === '0:00:00' && (await p.textContent('#watch-go')) === 'Start');
  check('page width <= 390 with stopwatch', await p.evaluate(() => document.documentElement.scrollWidth <= 390));

  // journal: sleep length (stopwatch Start night -> Wake up), old entries without it, average
  await p.evaluate(() => {
    const now = Date.now(), H = 3600e3, log = JSON.parse(localStorage.getItem('sw.log'));
    log.unshift({ start: now - 30 * H, end: now - 22 * H, endedBy: 'done', rating: 3, note: 'old entry, no wake time', blocks: 10, volume: 35, pattern: 'rhythm' });
    log.unshift({ start: now - 8 * H, slept: 7.5 * H, wokeAt: now - 0.5 * H, end: now - 4 * H, endedBy: 'done', rating: 5, note: 'diving dream', blocks: 1182, volume: 74, pattern: 'rhythm' });
    localStorage.setItem('sw.log', JSON.stringify(log));
  });
  await p.evaluate(() => __sw.showTab('journal')); await p.waitForTimeout(300);
  const first = await p.textContent('#log-list li:first-child .slept');
  check('journal shows sleep length and times', /^7h 30m sleep · .+ → .+/.test(first), first);
  check('journal summary has average sleep', /Average sleep \dh \d\dm/.test(await p.textContent('#log-summary')), await p.textContent('#log-summary'));
  check('old entry without a wake time says so', await p.evaluate(() => [...document.querySelectorAll('#log-list .slept.none')].some(e => /no wake-up time/.test(e.textContent))));
  await p.screenshot({ path: out + '/journal.png' });
  // update row on the web: no native updater, says the web app updates itself
  await p.evaluate(() => __sw.showTab('settings')); await p.waitForTimeout(200);
  check('settings has the updates row', /newest version/.test(await p.textContent('#upd-sub')), await p.textContent('#upd-sub'));
  check('no update banner on the web', !(await p.isVisible('#update-card')));
  await p.evaluate(() => __sw.showTab('tonight'));

  check('no JS errors overall', errs.length === 0, errs.join(' | '));
  check('no backup row on the web', !(await p.isVisible('#bak-restore')));

  // Android backup and restore, with a stand-in for the native bridge ("phone" = what survives an uninstall)
  const phone = { files: {} };
  const android = async (start) => {
    const c = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }), q = await c.newPage();
    q.on('pageerror', e => errs.push(e.message));
    await q.exposeFunction('__write', (name, text) => { phone.files[name] = text; phone.order = (phone.order || []).concat(name); });
    await q.addInitScript(start => {
      if (!localStorage.getItem('n.init')) { localStorage.setItem('n.init', '1'); Object.keys(start).forEach(k => localStorage.setItem(k, start[k])); }
      let picked = '', saved = 0;
      const ok = () => '{"ok":true}';
      window.__vis = 'visible'; Object.defineProperty(document, 'visibilityState', { get: () => window.__vis });
      window.__pick = t => { picked = t; window.__swBackup({ state: 'picked' }); };
      window.SlowwaveNative = { start: ok, stop() {}, status: () => '{"state":"idle"}', test: ok, version: () => '0.4.4', keepScreenOn() {}, dim() {}, playCue() {}, cueWokeMe() {}, endLucidBreak() {},
        peekLastSession: () => localStorage.getItem('n.last') || '', takeLastSession: () => { const s = localStorage.getItem('n.last') || ''; localStorage.removeItem('n.last'); return s; },
        updateCheck() { setTimeout(() => window.__swUpdate({ state: 'checked', ok: true, available: true, version: '9.9.9', url: 'http://x/a.apk', sha256: 'ab' }), 30); },
        updateDownload() { setTimeout(() => window.__swUpdate({ state: 'ready' }), 30); }, updateInstall() { window.__write('INSTALL', ''); }, updateReadyVersion: () => '', updateCanInstall: () => true,
        backupSave(t) { saved = Date.now(); window.__write('daily', t); setTimeout(() => window.__swBackup({ state: 'saved' }), 10); }, backupNow(t, n, tag) { window.__write(tag, t); return ''; },
        backupInfo: () => JSON.stringify({ available: true, where: 'Documents/Slowwave', savedAt: saved, error: '' }), backupPick() {}, backupTakePicked() { const t = picked; picked = ''; return t; },
        reloadPage() { window.__write('RELOAD', ''); location.reload(); }, insetTop: () => 30, insetBottom: () => 20,
        backupRestoreLast(t) { localStorage.setItem('n.last', t); return true; } };
    }, start);
    await q.goto(`http://localhost:${srv.address().port}/`); await q.waitForTimeout(500);
    return q;
  };
  const T = Date.now() - 9 * 3600e3, night = { start: T, end: T + 12600e3, endedBy: 'done', blocks: 5, cfg: { session: 'night', volume: 35, pattern: 'rhythm' }, plan: {} };
  const old = [{ start: T - 864e5, end: T - 5e7, endedBy: 'stopped', rating: 4, note: 'old dream', blocks: 3, volume: 35, pattern: 'rhythm' }];
  const q1 = await android({ 'n.last': JSON.stringify(night), 'sw.log': JSON.stringify(old), 'sw.cfg': JSON.stringify({ volume: 61 }),
    'sw.watch': JSON.stringify({ firstStart: T, startedAt: T, elapsed: 0, running: true, session: 'night', wokeAt: null }) });
  await q1.fill('#morning-note', 'half a dream'); await q1.click('#rate button[data-r="5"]'); await q1.waitForTimeout(2300);
  let bk = JSON.parse(phone.files.daily);
  check('typing is copied to the phone by itself', bk.data['sw.morningDraft'].note === 'half a dream' && bk.data['sw.log'].length === 1 && bk.last.start === T);
  await q1.evaluate(() => __sw.showTab('settings'));
  check('settings shows the backup', /Saved today at .* in Documents\/Slowwave/.test(await q1.textContent('#bak-sub')), await q1.textContent('#bak-sub'));
  await q1.locator('#bak-restore').scrollIntoViewIfNeeded(); await q1.screenshot({ path: out + '/backup.png' });
  await q1.evaluate(() => __sw.showTab('tonight'));
  await q1.fill('#morning-note', 'half a dream, typed just before updating'); phone.order = [];
  await q1.click('#update-go'); await q1.waitForTimeout(300);
  check('a copy is written before the update installs', phone.order.indexOf('before-update') >= 0 && phone.order.indexOf('before-update') < phone.order.indexOf('INSTALL') && /typed just before updating/.test(phone.files['before-update']), phone.order.join(','));
  await q1.close();
  // reinstalled from nothing, then the file is picked
  const restore = async (q, t) => { await q.evaluate(t => { window.__pick(t); }, t).catch(() => {}); await q.waitForTimeout(900); };
  const q2 = await android({});
  check('fresh install has no morning card', !(await q2.isVisible('#morning')));
  // the file arrives while the picker still covers the app: nothing may happen until the app is on screen
  await q2.evaluate(t => { window.__vis = 'hidden'; window.__pick(t); }, phone.files['before-update']); await q2.waitForTimeout(400);
  check('restore waits while the app is covered', await q2.evaluate(() => !localStorage.getItem('sw.log') && !localStorage.getItem('n.last')));
  await q2.evaluate(() => { window.__vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); }).catch(() => {}); await q2.waitForTimeout(900);
  check('restore reloads through the app', phone.order.indexOf('RELOAD') >= 0);
  check('restore brings back the unfinished morning card', await q2.isVisible('#morning') && (await q2.inputValue('#morning-note')) === 'half a dream, typed just before updating' && await q2.isEnabled('#morning-save'));
  const rs = await q2.evaluate(() => ({ log: JSON.parse(localStorage.getItem('sw.log')), cfg: JSON.parse(localStorage.getItem('sw.cfg')), w: JSON.parse(localStorage.getItem('sw.watch')) }));
  check('restore brings back journal, settings and stopwatch', rs.log.length === 1 && rs.log[0].note === "old dream" && rs.cfg.volume === 61 && rs.w.running && rs.w.firstStart === T);
  await q2.click('#note-full');
  const dn = await q2.locator('#write-done').boundingBox();
  check('Done sits below the status bar', dn.y >= 30, 'top ' + dn.y); await q2.click('#write-done');
  await q2.fill('#morning-note', 'the whole dream'); await q2.click('#morning-save');
  check('the same night can be finished after a restore', await q2.evaluate(T => { const l = JSON.parse(localStorage.getItem('sw.log')); return l.length === 2 && l[0].start === T && l[0].note === 'the whole dream' && l[0].slept > 8 * 3600e3; }, T));
  await restore(q2, phone.files['before-update']);
  check('restoring an old copy keeps newer entries and shows no finished night again', await q2.evaluate(() => { const l = JSON.parse(localStorage.getItem('sw.log')); return l.length === 2 && l[0].note === 'the whole dream'; }) && !(await q2.isVisible('#morning')));
  await restore(q2, '{"hello":1}');
  check('a wrong file is refused', /isn't a Slowwave backup/.test(await q2.textContent('#toast')) && await q2.evaluate(() => JSON.parse(localStorage.getItem('sw.log')).length === 2));
  // sliders: only a sideways drag of the white dot moves them (real touch gestures)
  const tc = await b.newContext({ viewport: { width: 390, height: 600 }, hasTouch: true, isMobile: true }), tp = await tc.newPage();
  tp.on('pageerror', e => errs.push(e.message));
  await tp.goto(`http://localhost:${srv.address().port}/`); await tp.evaluate(() => __sw.showTab('settings'));
  const cdp = await tc.newCDPSession(tp);
  const touch = async (x0, y0, x1, y1) => {
    const ev = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await ev('touchStart', x0, y0);
    for (let i = 1; i <= 12; i++) { await ev('touchMove', x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * i / 12); await tp.waitForTimeout(16); }
    await ev('touchEnd'); await tp.waitForTimeout(200);
  };
  const slider = () => tp.evaluate(() => { const e = document.getElementById('napdelay'), r = e.getBoundingClientRect(); return { v: +e.value, x: r.left, w: r.width, y: r.top + r.height / 2, dot: r.left + 14 + (r.width - 28) * e.value / 45, scroll: scrollY }; });
  const fresh = async () => { await setSlider(tp, 'napdelay', 10); await tp.evaluate(() => document.getElementById('napdelay').scrollIntoView({ block: 'center' })); await tp.waitForTimeout(100); return slider(); };
  let a = await fresh(), z; await tp.touchscreen.tap(a.x + a.w * .8, a.y); await tp.waitForTimeout(100);
  check('tapping the slider bar changes nothing', (await slider()).v === 10);
  a = await fresh(); await touch(a.x + a.w * .8, a.y, a.x + a.w * .8, a.y - 120); z = await slider();
  check('scrolling over a slider scrolls and changes nothing', z.v === 10 && z.scroll > a.scroll + 60, `${z.v}, scrolled ${z.scroll - a.scroll}`);
  a = await fresh(); await touch(a.dot + 10, a.y, a.dot + 30, a.y - 120); z = await slider();
  check('a scroll that starts on the dot changes nothing', z.v === 10 && z.scroll > a.scroll + 60, `${z.v}, scrolled ${z.scroll - a.scroll}`);
  a = await fresh(); await tp.touchscreen.tap(a.dot + 11, a.y); await tp.waitForTimeout(100);
  check('tapping the dot changes nothing', (await slider()).v === 10);
  a = await fresh(); await touch(a.dot, a.y, a.dot + 100, a.y); z = await slider();
  check('dragging the dot moves it along with the finger', Math.abs(z.v - 24) <= 1 && await tp.evaluate(() => JSON.parse(localStorage.getItem('sw.cfg')).napDelayMin === +document.getElementById('napdelay').value), String(z.v));
  a = await fresh(); await touch(a.dot, a.y, a.dot + 400, a.y); check('dragging past the end stops at the end', (await slider()).v === 45);
  await tc.close();
  check('no JS errors with backup', errs.length === 0, errs.join(' | '));
  await b.close(); srv.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
