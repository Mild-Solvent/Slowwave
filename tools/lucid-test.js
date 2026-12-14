// Headless test of the lucid night flow in the web UI, with a fake Android bridge (the real one is
// checked on the emulator by emu-test.js). Usage: node tools/lucid-test.js [outdir]
const { chromium } = require('playwright');
const path = require('path'), http = require('http'), fs = require('fs');
const root = path.join(__dirname, '..', 'web'), out = process.argv[2] || '/tmp/sw-lucid';
fs.mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(root) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(0);
let fails = 0;
const check = (name, ok, extra) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!ok) fails++; };
const tab = (p, t) => p.click(`#navbar button[data-tab=${t}]`);

// A stand-in for window.SlowwaveNative that keeps its session in localStorage, like SleepService keeps prefs.
const FAKE = () => {
  const K = 'fake.session', L = 'fake.last', C = 'fake.calls';
  const get = k => JSON.parse(localStorage.getItem(k) || 'null'), put = (k, v) => v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v));
  const call = (name, arg) => { const c = get(C) || []; c.push([name, arg]); put(C, c); };
  const stateAt = (p, t) => t >= p.end ? 'idle' : p.wakeAt != null && t >= p.wakeAt ? 'waking' : t < p.burstStart ? 'waiting' : t < p.burstEnd ? 'bursting' : 'quiet';
  function finish(s, by) { put(L, { start: s.plan.start, end: Date.now(), endedBy: by, cfg: s.cfg, plan: s.plan, sham: false, blocks: 3, cues: s.cues, trainCues: 12, moves: 1, wokeMe: s.wokeMe, platform: 'android' }); put(K, null); }
  window.SlowwaveNative = {
    start(j) {
      const cfg = JSON.parse(j), plan = window.SW.makePlan(cfg, Date.now());
      plan.session = cfg.session; plan.lucid = cfg.session === 'night' && !!cfg.lucid;
      put(K, { cfg, plan, cues: 0, wokeMe: 0 }); call('start', cfg.session);
      return JSON.stringify({ ok: true, plan });
    },
    stop() { const s = get(K); if (s) finish(s, stateAt(s.plan, Date.now()) === 'waking' ? 'woke' : 'stopped'); call('stop'); },
    status() {
      const s = get(K); if (!s) return JSON.stringify({ state: 'idle' });
      const st = stateAt(s.plan, Date.now());
      if (st === 'idle') { finish(s, 'done'); return JSON.stringify({ state: 'idle' }); }
      return JSON.stringify({ state: st, plan: s.plan, cfg: s.cfg, blocks: 3, cues: s.cues, trainCues: 5, moves: 1, wokeMe: s.wokeMe, pausedUntil: s.pausedUntil || null });
    },
    test() { return JSON.stringify({ ok: true, bursts: 5, intervalMs: 1250 }); },
    peekLastSession() { const l = get(L); return l ? JSON.stringify(l) : ''; },
    takeLastSession() { const l = get(L); put(L, null); return l ? JSON.stringify(l) : ''; },
    keepScreenOn(on) { call('keepScreenOn', on); },
    version() { return 'fake'; },
    playCue(v) { call('playCue', v); },
    cueWokeMe() { const s = get(K); if (s) { s.wokeMe++; s.pausedUntil = Date.now() + 45 * 60000; put(K, s); } call('cueWokeMe'); },
    endLucidBreak() { call('endLucidBreak'); },
    dim(on) { call('dim', on); },
  };
};

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.addInitScript(FAKE);
  await p.goto(`http://localhost:${srv.address().port}/`); await p.waitForTimeout(400);
  const calls = () => p.evaluate(() => JSON.parse(localStorage.getItem('fake.calls') || '[]'));
  const jump = (fn) => p.evaluate(fn);
  const hold = async () => { const bx = await (await p.$('#btn-stop')).boundingBox(); await p.mouse.move(bx.x + bx.width / 2, bx.y + bx.height / 2); await p.mouse.down(); await p.waitForTimeout(1500); await p.mouse.up(); await p.waitForTimeout(400); };

  check('android engine with lucid', await p.evaluate(() => Engine.kind === 'android' && Engine.lucid === true));
  check('lucid switch shown on Android', await p.isVisible('#sw-lucid') && !(await p.isVisible('#lucid-web')));
  await p.click('#sw-lucid'); await p.waitForTimeout(300);
  check('turning lucid on asks for a dream sign', await p.isVisible('#sheet-sign'));
  await p.screenshot({ path: out + '/1-sign.png' });
  await p.fill('#sign-input', 'Old school'); await p.click('#sign-add');
  await p.click('#sheet-sign [data-close]');
  check('dream sign saved', (await p.textContent('#sign-val')) === 'Old school');
  const hero = await p.evaluate(() => ({ label: document.getElementById('hero-label').textContent, plan: SW.makePlan(__sw.runCfg(), Date.now()) }));
  check('hero shows the lucid break', hero.label === 'Lucid break' && hero.plan.wakeAt - hero.plan.start === (30 + 345) * 60000, hero.label);
  check('start says Start lucid night', (await p.textContent('#btn-start')) === 'Start lucid night');
  check('page width <= 390', await p.evaluate(() => document.documentElement.scrollWidth <= 390));
  await p.screenshot({ path: out + '/2-tonight-lucid.png', fullPage: true });

  // the Lucid tab: its own interface with the whole setup
  check('lucid switch stays on Tonight', await p.isVisible('#lucid-card #sw-lucid'));
  check('Tonight lucid row names the break and sign', /Break at .*Old school/.test(await p.textContent('#lucid-hint')), await p.textContent('#lucid-hint'));
  await tab(p, 'lucid'); await p.waitForTimeout(300);
  check('Lucid tab shows', await p.isVisible('#tab-lucid') && !(await p.isVisible('#tab-tonight')));
  check('Lucid tab switch mirrors Tonight', (await p.getAttribute('#sw-lucid-tab', 'aria-checked')) === 'true');
  check('sleep-cycle picture drawn with the break', await p.evaluate(() => document.querySelectorAll('#hypno .h-rem, #hypno .h-break').length === 2 && /break/.test(document.getElementById('hypno').textContent)));
  check('lucid timings moved to the Lucid tab', await p.isVisible('#wbtb') && await p.isVisible('#cuevol') && !(await p.$('#tab-settings #wbtb')));
  check('7 techniques with a rating each', await p.evaluate(() => document.querySelectorAll('#tech-list .tech .tag').length === 7));
  await p.click('.tech[data-id=mild] .tech-head');
  check('a technique opens to show how well it works', await p.isVisible('.tech[data-id=mild] .tech-body') && /9\.4% to 17\.4%/.test(await p.textContent('.tech[data-id=mild] .tech-body')));
  check('all tricks locked on a fresh install', /0 of 8 found/.test(await p.textContent('#cheat-count')) && (await p.$$('.cheat.locked')).length === 8);
  check('tricks and techniques never give a galantamine dose', !/\d+\s*mg/.test(await p.textContent('#tab-lucid')));
  check('Lucid tab page width <= 390', await p.evaluate(() => document.documentElement.scrollWidth <= 390));
  await p.screenshot({ path: out + '/2b-lucid-tab.png', fullPage: true });

  // before-bed reading: MILD with the dream sign
  await p.click('.read-card[data-read=mild]'); await p.waitForTimeout(300);
  check('MILD reading opens at step 1 of 5', await p.isVisible('#read') && (await p.textContent('#read-step')) === 'Step 1 of 5');
  await p.click('#read-next');
  check('MILD reading uses the dream sign', /Old school/.test(await p.textContent('#read-t')));
  await p.click('#read-close'); await p.waitForTimeout(200);
  check('closing the reading returns to the Lucid tab', await p.isVisible('#tab-lucid'));
  // SSILD: the cycles run on a timer and move on by themselves
  await p.click('.read-card[data-read=ssild]'); await p.click('#read-next'); await p.waitForTimeout(400);
  check('SSILD fast cycles start with Sight', await p.isVisible('#read-sense') && (await p.textContent('#sense-word')) === 'Sight' && /Fast cycle 1 of 4/.test(await p.textContent('#sense-cycle')));
  await p.waitForTimeout(3300);
  check('after 3 s it moves to Hearing', (await p.textContent('#sense-word')) === 'Hearing');
  await p.screenshot({ path: out + '/2c-ssild.png' });
  await p.click('#read-close');

  // cue training
  await p.click('#btn-train'); await p.waitForTimeout(2500);
  check('training screen shows', await p.isVisible('#train'));
  await p.screenshot({ path: out + '/3-train.png' });
  await p.waitForTimeout(28000);
  const c1 = await calls();
  check('training plays 4 cues at the cue volume', c1.filter(c => c[0] === 'playCue' && c[1] === 40).length === 4, JSON.stringify(c1));
  check('training dims the screen', c1.some(c => c[0] === 'dim' && c[1] === true));
  check('training ends with Start night', await p.isVisible('#btn-train-start'));
  await p.click('#btn-train-start'); await p.waitForTimeout(1300);
  let st = await p.evaluate(() => Engine.status());
  check('lucid night started', await p.isVisible('#night') && st.cfg.lucid === true && st.cfg.session === 'night' && st.cfg.sign === 'Old school');
  check('night screen mentions the lucid break', /Lucid break at/.test(await p.textContent('#n-sub')), await p.textContent('#n-sub'));
  check('training cue count on night screen', /red cue: 5 of 12/.test(await p.textContent('#n-stats')), await p.textContent('#n-stats'));
  await p.screenshot({ path: out + '/4-night.png' });

  // the break alarm rings
  await jump(() => { const s = JSON.parse(localStorage.getItem('fake.session')), n = Date.now(); Object.assign(s.plan, { burstStart: n - 4e6, burstEnd: n - 6e5, wakeAt: n - 1000, end: n + 5 * 60000 }); localStorage.setItem('fake.session', JSON.stringify(s)); });
  await p.waitForTimeout(1300);
  check('break alarm rings', (await p.textContent('#n-phase')) === 'Lucid break' && /start the break/.test(await p.textContent('#hold-label')));
  await p.screenshot({ path: out + '/5-ringing.png' });
  await hold();
  check('holding opens the red break', await p.isVisible('#break'));
  check('break uses the dream sign', /Old school/.test(await p.textContent('#b-intent')) && (await p.textContent('#b-sign')) === 'Old school');
  check('break counts down from 15:00', /^1[45]:\d\d$/.test(await p.textContent('#b-time')), await p.textContent('#b-time'));
  check('the stopwatch keeps running through the break', await p.evaluate(() => JSON.parse(localStorage.getItem('sw.watch')).running));
  await p.screenshot({ path: out + '/6-break.png' });
  await p.reload(); await p.waitForTimeout(500);
  check('break survives closing the app', await p.isVisible('#break'));

  // back to sleep: cue session
  await p.click('#btn-back-to-sleep'); await p.waitForTimeout(1300);
  st = await p.evaluate(() => Engine.status());
  check('back to sleep starts the cue session', st.cfg.session === 'cue' && st.state === 'waiting' && st.plan.burstStart - st.plan.start === 20 * 60000);
  check('cue screen: Back to sleep + A cue woke me', (await p.textContent('#n-phase')) === 'Back to sleep' && await p.isVisible('#btn-cue-woke'));
  await p.screenshot({ path: out + '/7-back-to-sleep.png' });
  await jump(() => { const s = JSON.parse(localStorage.getItem('fake.session')), n = Date.now(); Object.assign(s.plan, { burstStart: n - 6e5, burstEnd: n + 6e6 }); s.cues = 31; localStorage.setItem('fake.session', JSON.stringify(s)); });
  await p.waitForTimeout(1200);
  check('cue window shows', (await p.textContent('#n-phase')) === 'Lucid cues' && /31 cues/.test(await p.textContent('#n-stats')));
  await p.click('#btn-cue-woke'); await p.waitForTimeout(1200);
  check('a cue woke me pauses the cues', (await calls()).some(c => c[0] === 'cueWokeMe') && (await p.textContent('#n-phase')) === 'Cues paused');
  await p.screenshot({ path: out + '/8-cues-paused.png' });

  // morning
  await jump(() => { const s = JSON.parse(localStorage.getItem('fake.session')), n = Date.now(); Object.assign(s.plan, { burstEnd: n - 6e5, wakeAt: n - 1000, end: n + 5 * 60000 }); localStorage.setItem('fake.session', JSON.stringify(s)); });
  await p.waitForTimeout(1300);
  check('morning alarm rings', /alarm/.test(await p.textContent('#hold-label')));
  await hold();
  check('morning card after the lucid night', await p.isVisible('#morning') && await p.isVisible('#lucid-q-field'));
  check('summary mentions the break', /lucid break at/.test(await p.textContent('#morning-summary')), await p.textContent('#morning-summary'));
  check('morning alarm stops the stopwatch', await p.evaluate(() => !JSON.parse(localStorage.getItem('sw.watch')).running));
  await p.click('#rate button[data-r="4"]'); await p.click('#lucid-q button[data-v="yes"]'); await p.click('#dreams-q button[data-v="2"]');
  await p.fill('#morning-note', 'Back in the old school, saw the clock melt and knew it.');
  await p.click('#morning-tags button[data-v="Old school"]');
  await p.screenshot({ path: out + '/9-journal-form.png', fullPage: true });
  await p.click('#morning-save');
  const log = await p.evaluate(() => JSON.parse(localStorage.getItem('sw.log')));
  const e = log && log[0];
  check('journal entry saved as a lucid night', e && e.lucidPractice && e.lucid === 'yes' && e.dreams === 2 && e.tags[0] === 'Old school' && e.rating === 4 && e.breakAt && e.cues === 31, JSON.stringify(e));
  check('entry starts at the start of the night', e && e.start < e.breakAt);

  await tab(p, 'stats'); await p.waitForTimeout(200);
  check('stats: 1 lucid of 1', (await p.textContent('#st-lucid')) === '1' && /of 1 practice night/.test(await p.textContent('#st-lucid-of')));
  check('stats: dream sign bar', /Old school/.test(await p.textContent('#st-signs')));
  check('stats: no galantamine dose', !/\d+\s*mg/.test(await p.textContent('#tab-stats')));
  check('new tricks badge on the Lucid tab', await p.isVisible('#lucid-badge'));
  await tab(p, 'lucid'); await p.waitForTimeout(300);
  const opened = await p.evaluate(() => [...document.querySelectorAll('.cheat.open')].map(d => d.dataset.id).sort().join(','));
  check('first journal entry, practice night and lucid dream unlock 3 tricks', opened === 'fast-sleep,recall,stay', opened);
  check('unlocked tricks are marked New and name a source', (await p.$$('.cheat.open .new')).length === 3 && (await p.$$('.cheat.open .src')).length === 3);
  check('badge clears once seen', !(await p.isVisible('#lucid-badge')));
  await p.screenshot({ path: out + '/10b-tricks.png', fullPage: true });
  await p.screenshot({ path: out + '/10-stats.png', fullPage: true });
  await tab(p, 'journal'); await p.waitForTimeout(200);
  check('journal lists the lucid night with the dream', /lucid/.test(await p.textContent('#log-list')) && /melt/.test(await p.textContent('#log-list')));
  await p.screenshot({ path: out + '/11-journal.png', fullPage: true });
  await tab(p, 'tonight');

  // second night: up for the day after the break
  await p.click('#btn-start'); await p.waitForTimeout(800);
  await jump(() => { const s = JSON.parse(localStorage.getItem('fake.session')), n = Date.now(); Object.assign(s.plan, { burstStart: n - 4e6, burstEnd: n - 6e5, wakeAt: n - 1000, end: n + 5 * 60000 }); localStorage.setItem('fake.session', JSON.stringify(s)); });
  await p.waitForTimeout(1300); await hold();
  check('second night: break again', await p.isVisible('#break'));
  await p.click('#btn-break-ssild'); await p.waitForTimeout(300);
  check('SSILD from the break is red', await p.isVisible('#read') && await p.evaluate(() => document.getElementById('read').classList.contains('red-mode')));
  await p.screenshot({ path: out + '/12-break-ssild.png' });
  await p.click('#read-close'); await p.waitForTimeout(300);
  check('closing it goes back to the break', await p.isVisible('#break'));
  await p.click('#btn-break-up'); await p.waitForTimeout(500);
  check('up for the day: tells Dreamin Time and shows the morning card', (await calls()).some(c => c[0] === 'endLucidBreak') && await p.isVisible('#morning') && await p.isVisible('#setup'));
  check('up for the day stops the stopwatch', await p.evaluate(() => !JSON.parse(localStorage.getItem('sw.watch')).running));
  await p.click('#morning-skip');
  check('weekly limit not yet reached at 2 of 3', !(await p.isVisible('#lucid-week')));

  check('no JS errors', errs.length === 0, errs.join(' | '));
  await b.close(); srv.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
