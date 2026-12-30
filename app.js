/* Slowwave UI. Talks to window.Engine (native Android or the browser engine). */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const DEFAULTS = { session: 'night', volume: 35, delayMin: 30, windowMin: 180, pattern: 'rhythm', lull: false, lullVol: 30, blind: false, keepScreen: true,
    alarmOn: false, alarmTime: '09:30', napDelayMin: 10, napMin: 30,
    // lucid dream nights (Android only)
    lucid: false, cueOn: true, cueVol: 40, wbtbMin: 345, breakMin: 15, cueDelayMin: 20, cueWindowMin: 120, lucidPerWeek: 3,
    sign: '', signs: [], baseline: null };
  const SIGN_IDEAS = ['Old school', 'Being late', 'Phone won\'t work', 'Flying', 'Teeth falling out', 'Can\'t read the text', 'Water', 'Someone from the past'];

  function load(k, d) { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch (e) { return d; } }
  // every change is also copied to the phone's Documents folder a moment later (Android, see backup below)
  let backupTimer = null;
  const backupKey = k => /^sw\./.test(k) && ['sw.updChecked', 'sw.updateFeed', 'sw.restored'].indexOf(k) < 0;
  function backupSoon() { if (!backupTimer && window.SlowwaveNative) backupTimer = setTimeout(() => backupWrite(), 2000); }
  let restoring = false; // a backup was just put back: nothing from the old page may be saved over it
  function save(k, v) { if (restoring) return false; try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); if (backupKey(k)) backupSoon(); return true; } catch (e) { return false; } }

  // the status and navigation bars' height, from the Android app
  window.__swInsets = (top, bottom) => { const st = document.documentElement.style; st.setProperty('--bar-top', top + 'px'); st.setProperty('--bar-bot', bottom + 'px'); };
  if (window.SlowwaveNative && window.SlowwaveNative.insetTop) window.__swInsets(window.SlowwaveNative.insetTop(), window.SlowwaveNative.insetBottom());

  const cfg = Object.assign({}, DEFAULTS, load('sw.cfg', {}));
  const isWeb = Engine.kind === 'web';
  const canLucid = !!Engine.lucid;
  let pollTimer = null, breakTimer = null, trainTimers = [];

  const fmtClock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function fmtDur(ms) {
    ms = Math.max(0, ms);
    const m = Math.round(ms / 60000), h = Math.floor(m / 60), mm = m % 60;
    return h ? `${h}h ${String(mm).padStart(2, '0')}m` : `${m} min`;
  }
  function fmtMin(m) {
    if (m === 0) return 'right away';
    const h = Math.floor(m / 60), mm = m % 60;
    return h ? (mm ? `${h} h ${mm} min` : `${h} h`) : `${m} min`;
  }
  const isNap = c => (c || cfg).session === 'nap';
  const lucidOn = () => canLucid && !isNap() && cfg.lucid;
  const isLucidChain = s => !!s && s.cfg && (s.cfg.session === 'cue' || (s.cfg.session !== 'nap' && s.cfg.lucid && !!(s.plan && s.plan.lucid)));
  // the settings this session really runs with
  function runCfg() {
    const c = Object.assign({}, cfg);
    if (isNap()) Object.assign(c, { blind: false, alarmOn: false, lucid: false });
    if (!canLucid) c.lucid = false;
    delete c.signs;
    return c;
  }
  function toast(msg, ms) {
    const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms || 2600);
  }

  /* ---------- the log ---------- */
  const getLog = () => load('sw.log', []);
  const DAY = 864e5;
  const lucidThisWeek = () => getLog().filter(n => n.lucidPractice && n.start > Date.now() - 7 * DAY).length;

  /* ---------- tabs ---------- */
  let tab = 'tonight', freshCheats = [];
  function showTab(name) {
    tab = name;
    document.querySelectorAll('.tab').forEach(s => s.classList.toggle('hidden', s.dataset.tab !== name));
    document.querySelectorAll('#navbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
    if (name === 'journal') renderLog();
    if (name === 'stats') renderStats();
    if (name === 'lucid') { freshCheats = newCheats(); renderLucidTab(); markCheatsSeen(); }
    window.scrollTo(0, 0);
  }

  /* ---------- Tonight + Settings ---------- */
  function setRange(el, v) { el.value = v; el.style.setProperty('--p', ((v - el.min) / (el.max - el.min) * 100) + '%'); }
  function persist() { save('sw.cfg', cfg); renderSetup(); }
  function setSwitch(el, on) { el.setAttribute('aria-checked', on ? 'true' : 'false'); }
  const loudness = v => v <= 20 ? `${v} · whisper` : v <= 45 ? `${v} · quiet` : v <= 70 ? `${v} · medium` : `${v} · loud`;

  function renderSetup() {
    setRange($('vol'), cfg.volume);
    $('vol-val').textContent = loudness(cfg.volume);
    setRange($('lullvol'), cfg.lullVol);
    document.querySelectorAll('input.num').forEach(el => setRange(el, cfg[el.dataset.key]));
    document.querySelectorAll('[data-val]').forEach(el => { el.textContent = fmtMin(cfg[el.dataset.val]); });
    $('cuevol-val').textContent = loudness(cfg.cueVol);
    $('perweek-val').textContent = String(cfg.lucidPerWeek);
    document.body.classList.toggle('mode-nap', isNap());
    document.body.classList.toggle('lucid-night', lucidOn());
    $('plan-title').textContent = isNap() ? 'This nap' : 'Tonight';
    $('btn-start').textContent = isNap() ? 'Start nap' : lucidOn() ? 'Start lucid night' : 'Start night';
    setSwitch($('sw-alarm'), cfg.alarmOn);
    $('alarm-field').classList.toggle('hidden', !cfg.alarmOn);
    if ($('alarm-time').value !== cfg.alarmTime) $('alarm-time').value = cfg.alarmTime;
    $('lull-val').textContent = String(cfg.lullVol);
    document.querySelectorAll('.chips[data-key]').forEach(g => {
      const key = g.dataset.key;
      g.querySelectorAll('button').forEach(b => b.classList.toggle('on', String(cfg[key]) === b.dataset.v));
    });
    $('pattern-hint').textContent = cfg.pattern === 'rhythm'
      ? '5 soft bursts at slow-wave pace (0.8 per second), then 10 s of silence.'
      : '2 soft bursts a second apart, then 13 s of silence. Sparser and gentler.';
    $('pattern-meta').textContent = isNap() ? fmtMin(cfg.napMin) + ' nap' : fmtMin(cfg.windowMin) + ' window';
    setSwitch($('sw-lull'), cfg.lull);
    $('lull-vol-field').classList.toggle('hidden', !cfg.lull);
    setSwitch($('sw-blind'), cfg.blind);
    setSwitch($('sw-screen'), cfg.keepScreen);
    renderLucidCard();
    renderTimeline();
  }

  function renderLucidCard() {
    const on = lucidOn(), n = lucidThisWeek();
    ['sw-lucid', 'sw-lucid-tab'].forEach(id => { setSwitch($(id), on); $(id).classList.toggle('hidden', !canLucid); });
    $('lucid-web').classList.toggle('hidden', canLucid);
    $('lucid-card').classList.toggle('on', on);
    setSwitch($('sw-cue'), cfg.cueOn);
    $('btn-train').classList.toggle('hidden', !cfg.cueOn);
    $('train-sub').textContent = cfg.trainedAt ? `Last trained ${new Date(cfg.trainedAt).toLocaleDateString([], { day: 'numeric', month: 'short' })}. Do it right before sleep.` : '1 minute, right before sleep';
    $('sign-val').textContent = cfg.sign || 'Pick one';
    const w = $('lucid-week');
    w.textContent = `${n} lucid nights in the last 7 days (your limit is ${cfg.lucidPerWeek}). The break costs sleep, so maybe give tonight a rest.`;
    w.classList.toggle('hidden', !on || n < cfg.lucidPerWeek);
    const night = lucidPlan();
    $('lucid-hint').textContent = !canLucid ? 'The night runs in the Android app; readings work here'
      : on ? `Break at ${fmtClock(night.brk)}${cfg.sign ? ' · sign: ' + cfg.sign : ''}` : 'One short red break, then cues back into a dream';
    $('lucid-status').textContent = !canLucid ? 'Android app only' : on ? `On · break at ${fmtClock(night.brk)} · ${n} of ${cfg.lucidPerWeek} this week` : `Off · tonight it would break at ${fmtClock(night.brk)}`;
    const log = getLog(), practice = log.filter(x => x.lucidPractice).length, yes = log.filter(x => x.lucid === 'yes').length;
    $('lucid-count').textContent = `${yes} lucid · ${practice} ${practice === 1 ? 'night' : 'nights'}`;
    drawHypno(night);
    renderCheatBadge();
  }

  /* ---------- Lucid tab ---------- */
  // tonight's lucid night as if it started now: sleep onset, break, back asleep, cue window, morning
  function lucidPlan() {
    const rc = Object.assign(runCfg(), { session: 'night', lucid: true }), plan = SW.makePlan(rc, Date.now());
    const onset = plan.start + cfg.delayMin * 60000, brk = plan.wakeAt, brkEnd = brk + cfg.breakMin * 60000;
    const back = brkEnd + cfg.cueDelayMin * 60000;
    const morning = cfg.alarmOn ? SW.nextClock(brkEnd + 30 * 60000, cfg.alarmTime) : back + 3 * 3600e3;
    return { plan, onset, brk, brkEnd, back, cueEnd: Math.min(back + cfg.cueWindowMin * 60000, morning - 10 * 60000), morning };
  }
  // A typical night's sleep cycles (about 90 min, deep sleep early, long dreams late), drawn around the plan.
  // It is an illustration, not a measurement.
  const LV = { awake: 16, rem: 42, light: 70, deep: 106 };
  function depthAt(t, n) {
    if (t < n.onset || (t >= n.brk && t < n.brkEnd) || t >= n.morning) return { y: LV.awake, rem: false };
    if (t >= n.brkEnd && t < n.back) { const f = (t - n.brkEnd) / Math.max(1, n.back - n.brkEnd); return { y: LV.awake + (LV.light - LV.awake) * f, rem: false }; }
    const late = t >= n.back, m = (t - (late ? n.back : n.onset)) / 60000 + (late ? 50 : 0);
    const c = Math.floor(m / 90) + (late ? 4 : 0), f = (m % 90) / 90;
    const r = Math.min(0.45, 0.1 + c * 0.08), deep = c < 2 ? 1 : c < 3 ? 0.55 : 0.18;
    if (f >= 1 - r) return { y: LV.rem, rem: true };
    return { y: LV.light + deep * (LV.deep - LV.light) * Math.pow(Math.sin(Math.PI * f / (1 - r)), 0.8), rem: false };
  }
  function drawHypno(n) {
    const svg = $('hypno'); if (!svg) return;
    const t0 = n.plan.start, t1 = n.morning + 10 * 60000, X0 = 46, X1 = 350;
    const x = t => (X0 + (t - t0) / (t1 - t0) * (X1 - X0)).toFixed(1);
    let line = '', rem = '', prevRem = false;
    for (let t = t0; t <= t1; t += 2 * 60000) {
      const d = depthAt(t, n), pt = `${x(t)} ${d.y.toFixed(1)}`;
      line += (line ? ' L' : 'M') + pt;
      if (d.rem) rem += (prevRem ? ' L' : ' M') + pt;
      prevRem = d.rem;
    }
    const band = (a, b, cls) => b > a ? `<rect class="${cls}" x="${x(a)}" y="8" width="${Math.max(2, x(b) - x(a))}" height="104" rx="4"/>` : '';
    const lbl = (t, txt, cls, y) => `<text class="h-mark ${cls || ''}" x="${x(t)}" y="${y || 7}" text-anchor="middle">${txt}</text>`;
    const cueOn = cfg.cueOn !== false;
    svg.innerHTML = '<defs><linearGradient id="hgrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ada2ff" stop-opacity=".28"/><stop offset="1" stop-color="#ada2ff" stop-opacity="0"/></linearGradient></defs>'
      + ['awake', 'rem', 'light', 'deep'].map(k => `<line class="grid" x1="${X0}" x2="${X1}" y1="${LV[k]}" y2="${LV[k]}"/><text class="lvl" x="12" y="${LV[k] + 3}">${k === 'rem' ? 'REM' : k[0].toUpperCase() + k.slice(1)}</text>`).join('')
      + band(n.plan.burstStart, n.plan.burstEnd, 'h-burst') + (cueOn ? band(n.back, n.cueEnd, 'h-cue') : '')
      + `<path class="h-area" d="${line} L${x(t1)} 112 L${x(t0)} 112 Z"/><path class="h-line" d="${line}"/><path class="h-rem" d="${rem}"/>`
      + band(n.brk, n.brkEnd, 'h-break')
      + lbl((n.plan.burstStart + n.plan.burstEnd) / 2, 'pink noise', '', 124)
      + lbl(n.brk, 'break ' + fmtClock(n.brk), 'red')
      + (cueOn && n.cueEnd > n.back ? lbl((n.back + n.cueEnd) / 2, 'cues', '', 124) : '');
    const ax = $('hypno-axis'); ax.innerHTML = '';
    [['Lights out', t0], ['Break', n.brk], [cfg.alarmOn ? 'Alarm' : 'Morning', n.morning]].forEach(([k, t]) => {
      const sp = document.createElement('span'); sp.textContent = `${k} ${fmtClock(t)}`; ax.appendChild(sp);
    });
  }

  function renderTechs() {
    const box = $('tech-list'); if (box.childElementCount) return;
    const level = { wbtb: 'strong', mild: 'strong', ssild: 'strong', journal: 'strong', cue: 'mid', galantamine: 'mid', rt: 'weak' };
    LUCID.TECHS.forEach(t => {
      const d = document.createElement('div'); d.className = 'row tech'; d.dataset.id = t.id;
      d.innerHTML = '<button class="tech-head"><span class="grow"><span class="row-title"></span></span><span class="tag"></span><span class="chev" aria-hidden="true">›</span></button>'
        + '<div class="tech-body"><p class="what"></p><p class="ev"><b>How well it works:</b> <span></span></p><span class="src"></span></div>';
      d.querySelector('.row-title').textContent = t.name;
      const tag = d.querySelector('.tag'); tag.textContent = t.tag; tag.classList.add(level[t.id] || 'mid');
      d.querySelector('.what').textContent = t.what;
      d.querySelector('.ev span').textContent = t.evidence;
      d.querySelector('.src').textContent = 'Source: ' + t.src;
      box.appendChild(d);
    });
    box.addEventListener('click', e => { const h = e.target.closest('.tech-head'); if (h) h.parentNode.classList.toggle('open'); });
  }

  /* hidden tricks: unlock from the journal */
  const openCheats = () => { const st = LUCID.statsFrom(getLog()); return LUCID.CHEATS.filter(c => c.test(st)); };
  const newCheats = () => { const seen = cfg.cheatsSeen || []; return openCheats().map(c => c.id).filter(id => seen.indexOf(id) < 0); };
  function markCheatsSeen() { cfg.cheatsSeen = openCheats().map(c => c.id); save('sw.cfg', cfg); renderCheatBadge(); }
  function renderCheatBadge() { $('lucid-badge').classList.toggle('hidden', tab === 'lucid' || !newCheats().length); }
  function renderCheats() {
    const open = openCheats().map(c => c.id), box = $('cheat-list'); box.innerHTML = '';
    $('cheat-count').textContent = `${open.length} of ${LUCID.CHEATS.length} found`;
    LUCID.CHEATS.forEach(c => {
      const d = document.createElement('div'); d.dataset.id = c.id;
      if (open.indexOf(c.id) >= 0) {
        d.className = 'cheat open';
        d.innerHTML = '<h4></h4><p></p><span class="src"></span>';
        d.querySelector('h4').textContent = c.h; d.querySelector('p').textContent = c.t; d.querySelector('.src').textContent = 'Source: ' + c.src;
        if (freshCheats.indexOf(c.id) >= 0) { const nw = document.createElement('span'); nw.className = 'new'; nw.textContent = 'New'; d.appendChild(nw); }
      } else {
        d.className = 'cheat locked';
        d.innerHTML = '<div class="lock-row"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg><span></span></div><div class="ghost"><span style="width:92%"></span><span style="width:64%"></span></div>';
        d.querySelector('.lock-row span').textContent = 'Unlocks with ' + c.when;
      }
      box.appendChild(d);
    });
  }
  function renderLucidTab() { renderLucidCard(); renderTechs(); renderCheats(); }

  /* before-bed readings: one card at a time; SSILD cycles run on a ring timer */
  let rd = null;
  function openReading(kind, red) {
    rd = { kind, i: 0, red: !!red, timers: [] };
    $('read').classList.toggle('red-mode', rd.red);
    show('read');
    if (Engine.keepScreenOn) Engine.keepScreenOn(true);
    renderReading();
  }
  function stopCycles() { if (rd) { rd.timers.forEach(clearTimeout); rd.timers = []; } $('read-sense').classList.add('hidden'); }
  function renderReading() {
    stopCycles();
    const R = LUCID.READINGS[rd.kind], st = R.steps[rd.i], last = rd.i === R.steps.length - 1;
    $('read-title').textContent = R.title;
    $('read-dots').innerHTML = R.steps.map((_, k) => `<i class="${k === rd.i ? 'on' : ''}"></i>`).join('');
    $('read-step').textContent = `Step ${rd.i + 1} of ${R.steps.length}`;
    $('read-h').textContent = st.h;
    $('read-t').textContent = st.t + (st.withSign && cfg.sign ? ' ' + st.withSign.replace('{sign}', cfg.sign) : '');
    $('read-back').disabled = rd.i === 0;
    $('read-next').textContent = !last ? (st.cycle ? 'Skip' : 'Next') : rd.red ? 'Back to sleep' : (lucidOn() ? 'Start lucid night' : 'Done');
    if (st.cycle) runCycles(st.cycle);
  }
  function runCycles(kind) {
    const secs = kind === 'fast' ? 3 : 20, total = 4 * LUCID.SENSES.length, ring = $('ring-fg');
    $('read-sense').classList.remove('hidden');
    const step = k => {
      if (k >= total) { nextReading(); return; }
      const s = LUCID.SENSES[k % LUCID.SENSES.length];
      $('sense-word').textContent = s.h; $('sense-sub').textContent = s.t;
      $('sense-cycle').textContent = `${kind === 'fast' ? 'Fast' : 'Slow'} cycle ${Math.floor(k / LUCID.SENSES.length) + 1} of 4`;
      ring.style.transition = 'none'; ring.style.strokeDashoffset = '339.3'; void ring.getBoundingClientRect();
      ring.style.transition = `stroke-dashoffset ${secs}s linear`; ring.style.strokeDashoffset = '0';
      rd.timers.push(setTimeout(() => step(k + 1), secs * 1000));
    };
    step(0);
  }
  function nextReading() {
    const R = LUCID.READINGS[rd.kind];
    if (rd.i < R.steps.length - 1) { rd.i++; renderReading(); return; }
    const red = rd.red; closeReading();
    if (red) backToSleep(); else if (lucidOn()) startNight();
  }
  function closeReading() {
    if (!rd) return;
    stopCycles();
    const red = rd.red; rd = null;
    if (red) { showBreak(); return; }
    if (Engine.keepScreenOn) Engine.keepScreenOn(false);
    show('setup'); showTab('lucid');
  }
  function bindLucid() {
    document.querySelectorAll('.read-card').forEach(b => b.addEventListener('click', () => openReading(b.dataset.read, false)));
    $('read-next').addEventListener('click', nextReading);
    $('read-back').addEventListener('click', () => { if (rd && rd.i > 0) { rd.i--; renderReading(); } });
    $('read-close').addEventListener('click', closeReading);
    $('btn-lucid-open').addEventListener('click', () => showTab('lucid'));
    $('btn-break-ssild').addEventListener('click', () => openReading('ssild', true));
  }

  function renderTimeline() {
    const rc = runCfg(), plan = SW.makePlan(rc, Date.now()), min = ms => Math.max(0, ms) / 60000;
    const lucid = !!rc.lucid && !isNap();
    const delay = min(plan.burstStart - plan.start), burst = min(plan.burstEnd - plan.burstStart);
    const quiet = plan.wakeAt != null ? min(plan.wakeAt - plan.burstEnd) : 120; // no alarm: 2 h of "quiet", just for scale
    const total = Math.max(1, delay + burst + quiet);
    $('seg-delay').style.flex = delay / total; $('seg-delay').classList.toggle('hidden', delay === 0);
    $('seg-burst').style.flex = burst / total; $('seg-burst').classList.toggle('hidden', burst === 0);
    $('seg-quiet').style.flex = quiet / total; $('seg-quiet').classList.toggle('hidden', quiet === 0);
    $('seg-wake').classList.toggle('hidden', plan.wakeAt == null);
    $('hero').classList.toggle('lucid', lucid);
    const bursts = burst ? `bursts <b>${fmtClock(plan.burstStart)}</b> → <b>${fmtClock(plan.burstEnd)}</b>` : 'no bursts (too short)';
    const tail = plan.wakeAt == null ? 'then silent' : lucid ? `break <b>${fmtClock(plan.wakeAt)}</b>` : `alarm <b>${fmtClock(plan.wakeAt)}</b>`;
    $('times').innerHTML = `<span>Start now</span><span>&nbsp;· ${bursts}</span><span>&nbsp;· ${tail}</span>`;
    if (lucid) {
      $('hero-label').textContent = 'Lucid break';
      $('hero-time').textContent = fmtClock(plan.wakeAt);
      $('hero-sub').textContent = `You wake once for a lucid try, ${fmtMin(cfg.wbtbMin)} after falling asleep. ${cfg.alarmOn ? 'Up for the day at ' + fmtClock(SW.nextClock(plan.wakeAt, cfg.alarmTime)) + '.' : 'No morning alarm.'}`;
    } else if (plan.wakeAt != null) {
      $('hero-label').textContent = isNap() ? 'Nap alarm' : 'Wake-up';
      $('hero-time').textContent = fmtClock(plan.wakeAt);
      $('hero-sub').textContent = burst ? `Soft bursts from ${fmtClock(plan.burstStart)} to ${fmtClock(plan.burstEnd)}, then quiet until the alarm.` : 'Too short for bursts: just a gentle alarm.';
    } else {
      $('hero-label').textContent = 'Bursts end';
      $('hero-time').textContent = fmtClock(plan.burstEnd);
      $('hero-sub').textContent = `Soft bursts start at ${fmtClock(plan.burstStart)}, then silence for the rest of the night.`;
    }
  }

  // Sliders move only by dragging the white dot (style.css lets nothing else be touched), and by as much as
  // the finger moves: a tap on the dot, or a scroll that happens to start on it, leaves the value alone.
  function bindSliders() {
    const SLOP = 6, DOT = 28;
    let g = null;
    const put = v => { if (+g.el.value === v) return; g.el.value = v; g.v = +g.el.value; g.el.dispatchEvent(new Event('input', { bubbles: true })); };
    document.addEventListener('pointerdown', e => {
      if (e.target.type !== 'range' || !e.isPrimary) return;
      g = { el: e.target, id: e.pointerId, x: e.clientX, v0: +e.target.value, v: +e.target.value, on: false };
    }, true);
    document.addEventListener('pointermove', e => {
      if (!g || e.pointerId !== g.id) return;
      const dx = e.clientX - g.x;
      if (!g.on && Math.abs(dx) < SLOP) return;
      if (!g.on) { g.on = true; g.x = e.clientX; return; }
      const el = g.el, min = +el.min, max = +el.max, step = +el.step || 1, w = el.getBoundingClientRect().width - DOT;
      put(Math.min(max, Math.max(min, min + Math.round((g.v0 + dx / w * (max - min) - min) / step) * step)));
    }, true);
    // the browser's own idea of the value (it jumps to the finger) is undone before anyone hears of it
    document.addEventListener('input', e => { if (g && e.isTrusted && e.target === g.el) { g.el.value = g.v; e.stopImmediatePropagation(); } }, true);
    const end = back => e => {
      if (!g || e.pointerId !== g.id) return;
      if (back) put(g.v0);
      const was = g; setTimeout(() => { if (g === was) g = null; }, 60); // the browser may still send a last value
      g.id = null;
    };
    document.addEventListener('pointerup', end(false), true);
    document.addEventListener('pointercancel', end(true), true); // the page took over to scroll
  }
  function bindSetup() {
    $('vol').addEventListener('input', e => { cfg.volume = +e.target.value; persist(); });
    $('lullvol').addEventListener('input', e => { cfg.lullVol = +e.target.value; persist(); });
    document.querySelectorAll('input.num').forEach(el => el.addEventListener('input', () => { cfg[el.dataset.key] = +el.value; persist(); }));
    $('sw-alarm').addEventListener('click', () => { cfg.alarmOn = !cfg.alarmOn; persist(); });
    $('alarm-time').addEventListener('change', e => { if (/^\d{1,2}:\d{2}$/.test(e.target.value)) { cfg.alarmTime = e.target.value; persist(); } });
    document.querySelectorAll('.chips[data-key]').forEach(g => g.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const v = b.dataset.v; cfg[g.dataset.key] = isNaN(+v) ? v : +v; persist();
      if (g.dataset.key === 'baseline') renderStats();
    }));
    $('sw-lull').addEventListener('click', () => { cfg.lull = !cfg.lull; persist(); });
    $('sw-blind').addEventListener('click', () => { cfg.blind = !cfg.blind; persist(); });
    $('sw-screen').addEventListener('click', () => { cfg.keepScreen = !cfg.keepScreen; persist(); });
    const toggleLucid = () => {
      cfg.lucid = !lucidOn();
      if (cfg.lucid && isNap()) { cfg.session = 'night'; toast('Switched to a night: lucid needs one.'); }
      persist(); if (cfg.lucid && !cfg.sign) openSigns();
    };
    $('sw-lucid').addEventListener('click', toggleLucid);
    $('sw-lucid-tab').addEventListener('click', toggleLucid);
    $('sw-cue').addEventListener('click', () => { cfg.cueOn = !cfg.cueOn; persist(); });
    $('btn-test').addEventListener('click', () => {
      const r = Engine.test(cfg);
      if (r && r.ok) animatePips(r.bursts, r.intervalMs);
    });
    $('btn-cue-test').addEventListener('click', () => { if (canLucid) Engine.playCue(cfg.cueVol); else toast('The cue plays in the Android app.'); });
    $('btn-start').addEventListener('click', startNight);
    $('btn-train').addEventListener('click', startTraining);
    $('btn-sign').addEventListener('click', openSigns);
    $('btn-about').addEventListener('click', () => openSheet('sheet-about'));
    $('navbar').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });
    $('scrim').addEventListener('click', closeSheets);
    document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', closeSheets));
    setInterval(() => { if (!$('setup').classList.contains('hidden')) renderTimeline(); }, 30000);
  }

  function animatePips(n, interval) {
    const box = $('pips');
    for (let k = 0; k < n; k++) setTimeout(() => {
      const d = document.createElement('div'); d.className = 'pip';
      d.style.left = (20 + k * (60 / Math.max(1, n - 1))) + '%';
      box.appendChild(d); setTimeout(() => d.remove(), 1300);
    }, k * interval + 80);
  }

  /* ---------- dream signs ---------- */
  function renderSigns() {
    const list = $('sign-list'); list.innerHTML = '';
    const all = cfg.signs.concat(SIGN_IDEAS.filter(s => cfg.signs.indexOf(s) < 0));
    all.forEach(s => {
      const b = document.createElement('button'); b.textContent = s; b.dataset.v = s;
      b.classList.toggle('on', s === cfg.sign); list.appendChild(b);
    });
  }
  function openSigns() { renderSigns(); openSheet('sheet-sign'); }
  function addSign(s) {
    s = String(s || '').trim().slice(0, 40); if (!s) return;
    if (cfg.signs.indexOf(s) < 0) cfg.signs.unshift(s);
    cfg.signs = cfg.signs.slice(0, 30);
  }
  function bindSigns() {
    $('sign-list').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      cfg.sign = cfg.sign === b.dataset.v ? '' : b.dataset.v; if (cfg.sign) addSign(cfg.sign);
      persist(); renderSigns();
    });
    $('sign-add').addEventListener('click', () => { const v = $('sign-input').value; if (!v.trim()) return; addSign(v); cfg.sign = v.trim().slice(0, 40); $('sign-input').value = ''; persist(); renderSigns(); });
  }

  /* ---------- stopwatch ---------- */
  // { firstStart, startedAt, elapsed, running }: counts on the wall clock, so it survives closing the app
  // session: started by Start night/nap, so its Stop button is "Wake up"; wokeAt: when Wake up was pressed
  const W0 = { firstStart: null, startedAt: null, elapsed: 0, running: false, session: false, wokeAt: null };
  let watch = Object.assign({}, W0, load('sw.watch', {}));
  function fmtWatch(ms) {
    const s = Math.floor(Math.max(0, ms) / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }
  const watchMs = () => watch.elapsed + (watch.running ? Date.now() - watch.startedAt : 0);
  function renderWatch() {
    $('watch-time').textContent = fmtWatch(watchMs());
    $('watch').classList.toggle('running', watch.running);
    $('watch-go').textContent = watch.running ? (watch.session ? 'Wake up' : 'Stop') : (watch.elapsed ? 'Resume' : 'Start');
    $('watch-go').classList.toggle('wake', watch.running && watch.session);
    $('watch-reset').disabled = watch.running || !watch.elapsed;
    const day = t => new Date(t).toDateString() !== new Date().toDateString() ? ' ' + new Date(t).toLocaleDateString([], { weekday: 'short' }) : '';
    $('watch-since').textContent = watch.wokeAt && !watch.running
      ? `Started ${fmtClock(watch.firstStart)}${day(watch.firstStart)}, woke up ${fmtClock(watch.wokeAt)}.`
      : watch.running && watch.session
      ? `Started with your ${watch.session === 'nap' ? 'nap' : 'night'} at ${fmtClock(watch.firstStart)}${day(watch.firstStart)}. Tap Wake up when you get up.`
      : watch.firstStart
      ? `Started ${fmtClock(watch.firstStart)}${day(watch.firstStart)}${watch.running ? '' : ', paused'}.`
      : 'Tap Start and it keeps counting, even with the app closed.';
  }
  function stopWatch(at) {
    if (!watch.running) return;
    watch.elapsed += Math.max(0, at - watch.startedAt); watch.running = false; watch.startedAt = null;
    if (watch.session) watch.wokeAt = at;
    save('sw.watch', watch); renderWatch();
  }
  function startWatchForSession(kind) {
    const now = Date.now();
    watch = Object.assign({}, W0, { firstStart: now, startedAt: now, running: true, session: kind });
    save('sw.watch', watch); renderWatch();
  }
  // the morning alarm was stopped from the notification: that counts as waking up (the lucid break doesn't)
  function syncWatchWithSession() {
    const last = Engine.peekLastSession();
    if (!last || last.endedBy !== 'woke' || !watch.running || !watch.session) return;
    if (last.cfg.session === 'cue' || (!last.plan.lucid && Math.abs(watch.firstStart - last.start) < 120000)) stopWatch(last.end);
  }
  // How long the night lasted, from the stopwatch it started (Start night → Wake up). Saving the morning
  // card counts as waking up if Wake up wasn't pressed yet. Without a matching stopwatch: start → the
  // moment the session was stopped by hand or by the alarm (an automatic end isn't a wake-up time).
  function sleptFor(start, last) {
    if (watch.session && watch.firstStart && Math.abs(watch.firstStart - start) < 120000) {
      if (watch.running) stopWatch(Date.now());
      if (watch.wokeAt) return { slept: watch.wokeAt - watch.firstStart, wokeAt: watch.wokeAt, from: 'watch' };
    }
    if (last && (last.endedBy === 'woke' || last.endedBy === 'stopped')) return { slept: last.end - start, wokeAt: last.end, from: 'session' };
    return { slept: null, wokeAt: null, from: null };
  }
  function bindWatch() {
    $('watch-go').addEventListener('click', () => {
      const now = Date.now();
      if (watch.running) { stopWatch(now); if (watch.session) toast(`Good morning! ${fmtWatch(watch.elapsed)} since you started.`, 4000); }
      else { watch.startedAt = now; watch.running = true; watch.wokeAt = null; if (!watch.firstStart) watch.firstStart = now; save('sw.watch', watch); renderWatch(); }
    });
    $('watch-reset').addEventListener('click', () => { watch = Object.assign({}, W0); save('sw.watch', watch); renderWatch(); });
    setInterval(() => { if (watch.running && !$('setup').classList.contains('hidden')) renderWatch(); }, 250);
    renderWatch();
  }

  /* ---------- sheets ---------- */
  function openSheet(id) { $('scrim').classList.remove('hidden'); $(id).classList.remove('hidden'); }
  function closeSheets() {
    let closed = false;
    document.querySelectorAll('.sheet').forEach(s => { if (!s.classList.contains('hidden')) closed = true; s.classList.add('hidden'); });
    $('scrim').classList.add('hidden');
    return closed;
  }
  // Android back button: close the top sheet, leave training, or go back to Tonight; true if handled.
  window.onBack = function () {
    if (closeSheets()) return true;
    if (!$('write').classList.contains('hidden')) { closeWriting(); return true; }
    if (!$('read').classList.contains('hidden')) { closeReading(); return true; }
    if (!$('train').classList.contains('hidden')) { endTraining(); return true; }
    if (!$('setup').classList.contains('hidden') && tab !== 'tonight') { showTab('tonight'); return true; }
    return false;
  };

  /* ---------- screens ---------- */
  function show(id) {
    ['setup', 'night', 'break', 'train', 'read', 'write'].forEach(s => $(s).classList.toggle('hidden', s !== id));
    document.documentElement.style.background = id === 'setup' ? '' : '#000';
    if (Engine.dim) Engine.dim(id === 'break' || id === 'train' || (id === 'read' && !!rd && rd.red));
  }

  /* ---------- night ---------- */
  function startNight() {
    const rc = runCfg();
    const r = Engine.start(rc);
    if (!r || !r.ok) { toast((r && r.error) || 'Could not start'); return; }
    save('sw.chain', null);
    startWatchForSession(isNap() ? 'nap' : 'night');
    showNight();
  }
  function showNight() {
    clearInterval(breakTimer); breakTimer = null;
    show('night');
    tick(); clearInterval(pollTimer); pollTimer = setInterval(tick, 1000);
  }
  function showSetup() {
    clearInterval(pollTimer); pollTimer = null;
    clearInterval(breakTimer); breakTimer = null;
    show('setup');
    if (enterBreakIfDue()) return;
    renderMorning(); renderSetup();
  }
  function tick() {
    const s = Engine.status();
    if (!s || s.state === 'idle') { showSetup(); if (s && s.interrupted) toast('It was interrupted (the app was closed).', 4000); return; }
    const now = Date.now(), p = s.plan, wake = p.wakeAt != null, pct = (a, b) => Math.min(100, Math.max(0, (now - a) / Math.max(1, b - a) * 100)) + '%';
    const cueS = s.cfg.session === 'cue', lucidN = !cueS && !!p.lucid;
    const alarmTxt = wake ? (lucidN ? ` Lucid break at ${fmtClock(p.wakeAt)}.` : ` Alarm at ${fmtClock(p.wakeAt)}.`) : '';
    const ringing = s.state === 'waking';
    $('night').classList.toggle('waking', ringing);
    $('night').classList.toggle('cue', cueS);
    $('btn-cue-woke').classList.toggle('hidden', !cueS || ringing);
    $('hold-label').textContent = ringing ? (lucidN ? 'Hold to stop and start the break' : 'Hold to stop the alarm') : 'Hold to wake up';
    if (ringing) {
      $('n-phase').textContent = lucidN ? 'Lucid break' : 'Wake up';
      $('n-big').textContent = fmtClock(now);
      $('n-sub').textContent = lucidN ? 'Time for the red break. Try to remember the dream you were just in.'
        : isNap(s.cfg) ? 'Nap done. Hold the button to stop the alarm.' : 'Good morning. Hold the button to stop the alarm.';
      $('n-bar').style.width = '100%';
      $('n-stats').textContent = '';
    } else if (cueS) {
      const paused = s.pausedUntil && s.pausedUntil > now;
      if (s.state === 'waiting') {
        $('n-phase').textContent = 'Back to sleep';
        $('n-big').textContent = fmtDur(p.burstStart - now);
        $('n-sub').textContent = (p.burstEnd > p.burstStart ? `Faint cues start at ${fmtClock(p.burstStart)}.` : 'No cues tonight.') + (wake ? ` Alarm at ${fmtClock(p.wakeAt)}.` : '');
      } else if (s.state === 'bursting') {
        $('n-phase').textContent = paused ? 'Cues paused' : 'Lucid cues';
        $('n-big').textContent = fmtClock(wake ? p.wakeAt : p.burstEnd);
        $('n-sub').textContent = paused ? `Quiet until ${fmtClock(s.pausedUntil)}, then they creep back in.` : `A faint cue every 20 to 40 s until ${fmtClock(p.burstEnd)}.${wake ? ` Alarm at ${fmtClock(p.wakeAt)}.` : ''}`;
      } else {
        $('n-phase').textContent = 'Quiet';
        $('n-big').textContent = fmtClock(p.wakeAt);
        $('n-sub').textContent = `No more cues. Alarm at ${fmtClock(p.wakeAt)}.`;
      }
      $('n-bar').style.width = pct(p.start, wake ? p.wakeAt : p.burstEnd);
      $('n-stats').textContent = `${s.cues || 0} cues · ${s.moves || 0} moves`;
    } else if (s.state === 'waiting') {
      $('n-phase').textContent = isNap(s.cfg) ? 'Nap · falling asleep' : 'Falling asleep';
      $('n-big').textContent = fmtDur(p.burstStart - now);
      $('n-sub').textContent = (p.burstEnd > p.burstStart ? `Soft bursts start at ${fmtClock(p.burstStart)}.` : 'No bursts this time.') + (wake ? alarmTxt : ' Nothing to do, just sleep.');
      $('n-bar').style.width = pct(p.start, wake ? p.wakeAt : p.burstStart);
      $('n-stats').textContent = lucidN && s.cfg.cueOn ? `red cue: ${s.trainCues || 0} of 12, think "I'm dreaming"` : s.cfg.lull ? 'pink noise on, fades out before the bursts' : '';
    } else if (s.state === 'bursting') {
      $('n-phase').textContent = isNap(s.cfg) ? 'Nap · bursting' : 'Bursting';
      $('n-big').textContent = fmtClock(wake ? p.wakeAt : p.burstEnd);
      $('n-sub').textContent = wake ? `Bursts until ${fmtClock(p.burstEnd)}.${alarmTxt}` : `Stops by itself at ${fmtClock(p.burstEnd)}, then everything stays silent.`;
      $('n-bar').style.width = wake ? pct(p.start, p.wakeAt) : pct(p.burstStart, p.burstEnd);
      $('n-stats').textContent = s.cfg.blind ? 'blind test: you find out in the morning' : `${s.blocks || 0} groups played`;
    } else { // quiet: bursts done, waiting for the alarm
      $('n-phase').textContent = isNap(s.cfg) ? 'Nap · quiet' : 'Quiet';
      $('n-big').textContent = fmtClock(p.wakeAt);
      $('n-sub').textContent = `No more bursts.${alarmTxt}`;
      $('n-bar').style.width = pct(p.start, p.wakeAt);
      $('n-stats').textContent = s.cfg.blind ? '' : `${s.blocks || 0} groups played`;
    }
    const w = $('n-warn');
    if (s.pausedAt) { w.textContent = `The ${isWeb ? 'browser' : 'phone'} paused the sound at about ${fmtClock(s.pausedAt)}. Keep the screen on next time.`; w.classList.remove('hidden'); }
    else w.classList.add('hidden');
  }

  function bindHold() {
    const b = $('btn-stop'); let t = null;
    const start = e => { e.preventDefault(); b.classList.add('holding'); $('n-warn').classList.add('hidden');
      t = setTimeout(() => {
        b.classList.remove('holding');
        const ringing = $('night').classList.contains('waking');
        const s = Engine.status(), lucidBreak = ringing && s && s.plan && s.plan.lucid && s.cfg.session !== 'cue';
        Engine.stop();
        if (lucidBreak) { showSetup(); return; } // the break screen takes over
        stopWatch(Date.now()); showSetup();
        toast(watch.wokeAt ? `${ringing ? 'Alarm off. ' : ''}Good morning! ${fmtWatch(watch.elapsed)} since you started.` : 'Stopped', 4000);
      }, 1200); };
    const cancel = () => { clearTimeout(t); b.classList.remove('holding'); };
    b.addEventListener('pointerdown', start);
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => b.addEventListener(ev, cancel));
    b.addEventListener('contextmenu', e => e.preventDefault());
    $('btn-cue-woke').addEventListener('click', () => { if (Engine.cueWokeMe) Engine.cueWokeMe(); toast('Okay. No cues for 45 min.', 3500); tick(); });
  }

  /* ---------- lucid break (wake back to bed) ---------- */
  // sw.chain: the first half of a lucid night, kept for the morning: { last, breakAt, breakMin }
  const BREAK_GRACE = 60 * 60000; // after this the break is stale: show the morning card instead
  function enterBreakIfDue() {
    const chain = load('sw.chain', null);
    if (chain && chain.breakAt && !chain.done && Date.now() - chain.breakAt < BREAK_GRACE) { showBreak(); return true; }
    const last = Engine.peekLastSession();
    if (last && last.plan && last.plan.lucid && last.cfg.session !== 'cue' && last.endedBy === 'woke' && Date.now() - last.end < BREAK_GRACE) {
      Engine.takeLastSession();
      save('sw.chain', { last, breakAt: last.end, breakMin: cfg.breakMin });
      showBreak(); return true;
    }
    return false;
  }
  function showBreak() {
    const chain = load('sw.chain', {});
    show('break');
    const sign = chain.last && chain.last.cfg && chain.last.cfg.sign;
    $('b-intent').textContent = sign ? `"Next time I see ${sign}, I'll know I'm dreaming."` : '"Next time I\'m dreaming, I\'ll notice I\'m dreaming."';
    $('b-sign').textContent = sign || 'something odd';
    const end = chain.breakAt + (chain.breakMin || 15) * 60000;
    const draw = () => {
      const left = end - Date.now();
      if (left > 0) {
        const s = Math.ceil(left / 1000);
        $('b-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        $('b-sub').textContent = 'Stay up until the timer ends, then back to sleep.';
      } else {
        $('b-time').textContent = '0:00';
        $('b-sub').textContent = 'Time. Go back to sleep now, holding the picture.';
      }
    };
    draw(); clearInterval(breakTimer); breakTimer = setInterval(draw, 500);
    if (Engine.keepScreenOn) Engine.keepScreenOn(true);
  }
  function backToSleep() {
    const chain = load('sw.chain', {});
    const c = Object.assign(runCfg(), { session: 'cue', lucid: false, blind: false });
    const r = Engine.start(c);
    if (!r || !r.ok) { toast((r && r.error) || 'Could not start'); return; }
    chain.done = true; chain.backAt = Date.now(); save('sw.chain', chain);
    if (Engine.keepScreenOn) Engine.keepScreenOn(false);
    showNight();
  }
  function upForTheDay() {
    const chain = load('sw.chain', {});
    if (Engine.endLucidBreak) Engine.endLucidBreak();
    if (chain.last) save('sw.pending', Object.assign({}, chain.last, { end: Date.now(), endedBy: 'woke' }));
    save('sw.chain', null);
    if (Engine.keepScreenOn) Engine.keepScreenOn(false);
    stopWatch(Date.now());
    showSetup();
  }
  function bindBreak() {
    $('btn-back-to-sleep').addEventListener('click', backToSleep);
    $('btn-break-up').addEventListener('click', upForTheDay);
  }

  /* ---------- cue training ---------- */
  function startTraining() {
    if (!canLucid) { toast('The red cue runs in the Android app.'); return; }
    show('train');
    if (Engine.keepScreenOn) Engine.keepScreenOn(true);
    $('btn-train-start').classList.add('hidden');
    $('t-text').textContent = 'Close your eyes. Each time you hear the tone and see red, think: "I\'m dreaming."';
    $('t-count').textContent = '0 / 4';
    trainTimers.forEach(clearTimeout); trainTimers = [];
    for (let k = 0; k < 4; k++) trainTimers.push(setTimeout(() => {
      Engine.playCue(cfg.cueVol);
      const f = $('t-flash'); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go');
      $('t-count').textContent = `${k + 1} / 4`;
    }, 1500 + k * 8000));
    trainTimers.push(setTimeout(() => {
      $('t-text').textContent = 'Done. While you fall asleep Slowwave plays it 12 more times. Each time, think "I\'m dreaming".';
      $('btn-train-start').classList.remove('hidden');
      cfg.trainedAt = Date.now(); save('sw.cfg', cfg);
    }, 1500 + 3 * 8000 + 4000));
  }
  function endTraining() {
    trainTimers.forEach(clearTimeout); trainTimers = [];
    if (Engine.keepScreenOn) Engine.keepScreenOn(false);
    show('setup'); renderLucidCard();
  }
  function bindTraining() {
    $('btn-train-close').addEventListener('click', endTraining);
    $('btn-train-start').addEventListener('click', () => { endTraining(); startNight(); });
  }

  /* ---------- morning journal ---------- */
  let rating = 0, lucidAns = null, dreams = null, tags = [];
  const peekLast = () => Engine.peekLastSession() || load('sw.pending', null);
  function takeLast() { const s = Engine.takeLastSession(); if (s) return s; const p = load('sw.pending', null); save('sw.pending', null); return p; }

  function renderMorning() {
    syncWatchWithSession();
    const last = peekLast();
    const card = $('morning');
    if (!last) { card.classList.add('hidden'); return; }
    const chain = load('sw.chain', null);
    const lucid = isLucidChain(last);
    const first = last.cfg.session === 'cue' && chain && chain.last ? chain.last : null;
    const mins = Math.round((last.end - last.start) / 60000);
    $('morning-title').textContent = isNap(last.cfg) ? 'Last nap' : 'Last night';
    let txt = `${fmtClock(first ? first.start : last.start)} → ${fmtClock(last.end)} (${fmtDur(last.end - (first ? first.start : last.start))})`;
    if (first) txt += `, lucid break at ${fmtClock(chain.breakAt)}, ${last.cues || 0} cues`;
    if (last.endedBy === 'stopped') txt += ', stopped by you';
    if (last.endedBy === 'woke') txt += ', woke up with the alarm';
    if (last.endedBy === 'interrupted') txt += ', interrupted';
    if (last.cfg.session === 'cue') txt += '.';
    else if (!last.cfg.blind) txt += last.blocks ? `, ${last.blocks} groups of bursts.` : ', ended before the bursts started.';
    else txt += '. Blind test: rate first, then you see if it was real.';
    if (last.audioPaused) txt += ` Sound was paused by the device at ${fmtClock(last.audioPaused)}.`;
    if (mins < 1 && !first) txt = 'Very short session.';
    $('morning-summary').textContent = txt;
    $('lucid-q-field').classList.toggle('hidden', !lucid);
    // bring back what was already typed or picked for this night (screen off, app closed, reopened)
    const d = load('sw.morningDraft', null), mine = d && d.key === last.start ? d : null;
    if (!mine) save('sw.morningDraft', null);
    rating = mine ? mine.rating || 0 : 0; lucidAns = mine ? mine.lucidAns || null : null;
    dreams = mine && mine.dreams != null ? mine.dreams : null; tags = mine && Array.isArray(mine.tags) ? mine.tags.slice() : [];
    $('morning-save').disabled = !rating; $('morning-note').value = mine ? mine.note || '' : '';
    const on = (id, attr, v) => $(id).querySelectorAll('button').forEach(b => b.classList.toggle('on', v != null && b.dataset[attr] === String(v)));
    on('rate', 'r', rating || null); on('lucid-q', 'v', lucidAns); on('dreams-q', 'v', dreams);
    renderTags();
    card.classList.remove('hidden');
  }
  function renderTags() {
    const box = $('morning-tags'); box.innerHTML = '';
    const all = cfg.signs.slice(0, 12);
    if (!all.length) { const p = document.createElement('span'); p.className = 'hint'; p.textContent = 'Add dream signs in the Lucid tab, then tag them here.'; box.appendChild(p); return; }
    all.forEach(s => { const b = document.createElement('button'); b.textContent = s; b.dataset.v = s; b.classList.toggle('on', tags.indexOf(s) >= 0); box.appendChild(b); });
  }
  // the morning card is kept as a draft while you fill it in, so nothing is lost if the screen
  // turns off or the app is closed before Save
  function saveDraft() {
    const last = peekLast(); if (!last) return;
    save('sw.morningDraft', { key: last.start, note: $('morning-note').value, rating, lucidAns, dreams, tags: tags.slice() });
  }
  // full-screen writing: the same text as the card's box, saved on every keystroke
  let writeFrom = 0;
  function fitWriting() { // the space above the keyboard (iPad Safari doesn't resize the page for it)
    const v = window.visualViewport, w = $('write');
    if (!v || v.scale > 1.01 || w.classList.contains('hidden')) return;
    w.style.height = v.height + 'px'; w.style.top = v.offsetTop + 'px';
  }
  function openWriting() {
    const note = $('morning-note'), t = $('write-text');
    writeFrom = window.scrollY;
    t.value = note.value;
    show('write'); fitWriting();
    t.focus(); t.setSelectionRange(t.value.length, t.value.length); t.scrollTop = t.scrollHeight;
  }
  function closeWriting() {
    $('write-text').blur();
    show('setup'); window.scrollTo(0, writeFrom);
  }
  function bindWriting() {
    $('note-full').addEventListener('click', openWriting);
    $('write-done').addEventListener('click', closeWriting);
    $('write-text').addEventListener('input', () => { $('morning-note').value = $('write-text').value; saveDraft(); });
    if (window.visualViewport) ['resize', 'scroll'].forEach(e => window.visualViewport.addEventListener(e, fitWriting));
  }
  function bindMorning() {
    bindWriting();
    const pick = (id, set) => $(id).addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      set(b);
      $(id).querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      saveDraft();
    });
    $('morning-note').addEventListener('input', saveDraft);
    pick('rate', b => { rating = +b.dataset.r; $('morning-save').disabled = false; });
    pick('lucid-q', b => { lucidAns = b.dataset.v; });
    pick('dreams-q', b => { dreams = +b.dataset.v; });
    $('morning-tags').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const i = tags.indexOf(b.dataset.v); if (i >= 0) tags.splice(i, 1); else tags.push(b.dataset.v);
      b.classList.toggle('on', i < 0);
      saveDraft();
    });
    const finish = rated => {
      const last = peekLast(); if (!last) return;
      const chain = load('sw.chain', null);
      const first = last.cfg.session === 'cue' && chain && chain.last ? chain.last : null;
      const lucid = isLucidChain(last);
      const log = getLog();
      const startAt = first ? first.start : last.start, sl = sleptFor(startAt, last);
      log.unshift({ start: startAt, slept: sl.slept, wokeAt: sl.wokeAt, end: last.end, endedBy: last.endedBy, rating: rated ? rating : null,
        note: rated ? $('morning-note').value.trim() : '', blind: !!(first || last).cfg.blind, sham: !!(first || last).sham,
        blocks: (first ? first.blocks : last.blocks) || 0, volume: last.cfg.volume, pattern: last.cfg.pattern, paused: last.audioPaused || null, nap: isNap(last.cfg),
        lucidPractice: lucid, lucid: rated ? lucidAns : null, dreams: rated ? dreams : null, tags: rated ? tags.slice() : [],
        sign: lucid ? ((first || last).cfg.sign || '') : '', breakAt: first ? chain.breakAt : null, cues: last.cues || 0, wokeMe: last.wokeMe || 0, moves: last.moves || 0 });
      if (!save('sw.log', log.slice(0, 400))) { toast('Not saved: the journal storage is full. Your text is still here.', 5000); return; }
      takeLast();
      save('sw.chain', null); save('sw.morningDraft', null);
      $('morning').classList.add('hidden');
      if (!lucid && last.cfg.blind) toast(last.sham ? 'Reveal: last night was the silent (fake) one.' : 'Reveal: last night had real bursts.', 4500);
      else if (newCheats().length) toast('Saved. You found a hidden trick: see the Lucid tab.', 4000);
      else if (rated && lucidAns === 'yes') toast('Lucid! Saved to your journal.', 3500);
      else if (rated) toast(sl.slept ? `Saved · ${fmtDur(sl.slept)} of sleep` : 'Saved');
      renderLucidCard();
    };
    $('morning-save').addEventListener('click', () => finish(true));
    $('morning-skip').addEventListener('click', () => finish(false));
  }

  /* ---------- journal + stats ---------- */
  function sleepSummary(log) {
    const avg = a => a.length ? (a.reduce((s, x) => s + x, 0) / a.length).toFixed(1) : '–';
    const nights = log.filter(n => !n.nap);
    const real = nights.filter(n => n.rating && !n.sham && n.blocks > 0).map(n => n.rating);
    const fake = nights.filter(n => n.rating && n.blind && n.sham).map(n => n.rating);
    return fake.length
      ? `Average sleep rating: real nights ${avg(real)} (${real.length}), silent nights ${avg(fake)} (${fake.length}). Needs many nights before it means anything.`
      : real.length ? `Average sleep rating with bursts: ${avg(real)} over ${real.length} ${real.length === 1 ? 'night' : 'nights'}.` : 'No rated nights with bursts yet.';
  }
  // sleep length of a journal entry; old entries only have it when the night was stopped by hand or alarm
  const sleptOf = n => n.slept != null ? n.slept : (n.endedBy === 'woke' || n.endedBy === 'stopped') && n.end > n.start ? n.end - n.start : null;
  function sleepTimeSummary(log) {
    const a = log.filter(n => !n.nap).map(sleptOf).filter(x => x && x > 30 * 60000).slice(0, 14);
    return a.length ? `Average sleep ${fmtDur(a.reduce((s, x) => s + x, 0) / a.length)} (last ${a.length} ${a.length === 1 ? 'night' : 'nights'}). ` : '';
  }
  function renderLog() {
    const log = getLog();
    const list = $('log-list'); list.innerHTML = '';
    if (!log.length) { $('log-summary').textContent = 'Nothing yet. After a night, the morning card on Tonight saves it here.'; return; }
    const lucid = log.filter(n => n.lucid === 'yes').length;
    $('log-summary').textContent = `${log.length} ${log.length === 1 ? 'entry' : 'entries'}${lucid ? ` · ${lucid} lucid` : ''}. ${sleepTimeSummary(log)}${sleepSummary(log)}`;
    log.forEach(n => {
      const li = document.createElement('li');
      const d = new Date(n.start).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
      const kind = n.lucidPractice ? (n.lucid === 'yes' ? 'lucid' : n.lucid === 'unsure' ? 'lucid practice · not sure' : 'lucid practice')
        : (n.nap ? 'nap · ' : '') + (n.blind ? (n.sham ? 'blind · silent' : 'blind · real') : (n.blocks ? `${n.blocks} groups` : 'no bursts'));
      const extra = [n.dreams != null ? `${n.dreams === 3 ? '3+' : n.dreams} dreams` : '', (n.tags || []).join(', '), n.lucidPractice ? '' : `vol ${n.volume} · ${n.pattern}`].filter(Boolean).join(' · ');
      li.innerHTML = '<span class="d"></span><span class="r"></span><span class="slept"></span><span class="m"></span><span class="t"></span>';
      li.children[0].textContent = d;
      li.children[1].textContent = n.rating ? `${n.rating}/5` : '–';
      const sl = sleptOf(n), wake = n.wokeAt || (sl ? n.start + sl : null);
      li.children[2].textContent = sl ? `${fmtDur(sl)} ${n.nap ? 'nap' : 'sleep'} · ${fmtClock(n.start)} → ${fmtClock(wake)}` : `${fmtClock(n.start)} → no wake-up time`;
      li.children[2].classList.toggle('none', !sl);
      li.children[3].textContent = kind + (extra ? ' · ' + extra : '');
      li.children[3].classList.toggle('lucid-badge', n.lucid === 'yes');
      li.children[4].textContent = n.note || '';
      if (!n.note) li.children[4].remove();
      list.appendChild(li);
    });
  }
  function renderStats() {
    const log = getLog();
    const practice = log.filter(n => n.lucidPractice), yes = practice.filter(n => n.lucid === 'yes').length;
    $('st-lucid').textContent = String(yes);
    $('st-lucid-of').textContent = `of ${practice.length} practice night${practice.length === 1 ? '' : 's'}${practice.length ? ` (${Math.round(yes / practice.length * 100)}%)` : ''}`;
    $('st-goal-fill').style.width = (practice.length ? Math.min(100, yes / practice.length * 100) : 0) + '%';
    const counts = {};
    log.forEach(n => (n.tags || []).forEach(t => { counts[t] = (counts[t] || 0) + 1; }));
    const top = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 6), max = top.length ? counts[top[0]] : 1;
    const box = $('st-signs'); box.innerHTML = '';
    if (!top.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'Tag dream signs in the morning journal. The ones that keep coming back show up here, and make the best cues.'; box.appendChild(p); }
    top.forEach(t => {
      const r = document.createElement('div'); r.className = 'bar-row';
      r.innerHTML = '<span class="bt"></span><span><span class="bb" style="display:block"></span></span><span class="bn"></span>';
      r.querySelector('.bt').textContent = t; r.querySelector('.bb').style.width = (counts[t] / max * 100) + '%'; r.querySelector('.bn').textContent = String(counts[t]);
      box.appendChild(r);
    });
    const rec = log.filter(n => n.dreams != null).slice(0, 14).map(n => n.dreams);
    $('st-recall').textContent = rec.length ? (rec.reduce((s, x) => s + x, 0) / rec.length).toFixed(1) : '–';
    $('st-sleep').textContent = sleepSummary(log);
  }

  /* ---------- backup (Android: copies in Documents/Slowwave, see Backup.java) ---------- */
  const canBackup = !!(window.SlowwaveNative && window.SlowwaveNative.backupSave);
  // everything the app remembers: journal, half-written morning card, stopwatch, settings, last night
  function backupData() {
    const data = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (backupKey(k)) data[k] = load(k, null); }
    return { app: 'slowwave', format: 1, version: Engine.version ? Engine.version() : '', savedAt: Date.now(), last: Engine.peekLastSession(), data };
  }
  const worthSaving = b => getLog().length || b.last || b.data['sw.morningDraft'] || b.data['sw.watch'] || b.data['sw.cfg'];
  function backupWrite() {
    clearTimeout(backupTimer); backupTimer = null;
    if (!canBackup) return;
    const b = backupData(); if (worthSaving(b)) N.backupSave(JSON.stringify(b), getLog().length);
  }
  function backupFirst(tag) { // a separate copy before something risky; true when it is on the phone
    if (!canBackup) return true;
    const b = backupData(); return !worthSaving(b) || N.backupNow(JSON.stringify(b), getLog().length, tag) === '';
  }
  function renderBackup() {
    $('backup-group').classList.toggle('hidden', !canBackup); if (!canBackup) return;
    let i = {}; try { i = JSON.parse(N.backupInfo()); } catch (e) {}
    const when = t => (new Date(t).toDateString() === new Date().toDateString() ? 'today' : new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' })) + ' at ' + fmtClock(t);
    $('bak-sub').textContent = !i.available ? 'Needs Android 10 or newer.' : i.error ? `Last backup failed: ${i.error}`
      : i.savedAt ? `Saved ${when(i.savedAt)} in ${i.where}.` : `Saved by itself in ${i.where}.`;
  }
  // Puts a backup back. Never deletes: journal entries are merged, and the longer dream text wins.
  function restoreBackup(text) {
    let b = null; try { b = JSON.parse(text); } catch (e) {}
    if (!b || b.app !== 'slowwave' || !b.data || typeof b.data !== 'object') { toast("That file isn't a Slowwave backup.", 4000); return; }
    if (!backupFirst('before-restore')) { toast("Not restored: couldn't save a copy of what you have now first.", 5000); return; }
    const d = b.data, by = {}, longer = (x, y) => !x ? y : y && (y.note || '').length > (x.note || '').length ? y : x;
    getLog().concat(Array.isArray(d['sw.log']) ? d['sw.log'] : []).forEach(n => { if (n && n.start) by[n.start] = longer(by[n.start], n); });
    const log = Object.keys(by).map(k => by[k]).sort((x, y) => y.start - x.start).slice(0, 400);
    if (!save('sw.log', log)) { toast('Not restored: the journal storage is full.', 5000); return; }
    if (d['sw.cfg']) save('sw.cfg', d['sw.cfg']);
    if (!watch.firstStart && d['sw.watch']) save('sw.watch', d['sw.watch']);
    // the night whose morning card wasn't saved yet
    if (!peekLast()) {
      const inLog = s => !s || log.some(n => n.end === s.end);
      if (!inLog(b.last)) N.backupRestoreLast(JSON.stringify(b.last));
      else if (!inLog(d['sw.pending'])) save('sw.pending', d['sw.pending']);
      if (peekLast() && d['sw.chain']) save('sw.chain', d['sw.chain']);
    }
    const last = peekLast(), was = d['sw.morningDraft'], now = load('sw.morningDraft', null);
    if (last && was && was.key === last.start) save('sw.morningDraft', longer(now && now.key === last.start ? now : null, was));
    save('sw.restored', log.length);
    backupWrite();
    restoring = true;
    // the app reloads the page, not the script: after the file picker a WebView can ignore every script reload
    const again = () => N.reloadPage ? N.reloadPage() : location.reload();
    again(); setInterval(again, 3000);
  }
  // Only once the app is really on screen: a reload asked for while the file picker still covers it gets lost.
  function takePicked() {
    if (!canBackup || restoring || document.visibilityState !== 'visible') return;
    const t = N.backupTakePicked(); if (t) restoreBackup(t);
  }
  window.__swBackup = e => {
    if (e.state === 'picked') takePicked();
    else if (e.state === 'failed') toast("Couldn't open that file.", 4000);
    renderBackup();
  };
  function bindBackup() {
    renderBackup(); if (!canBackup) return;
    $('bak-restore').addEventListener('click', () => N.backupPick());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && backupTimer) backupWrite(); });
    const n = load('sw.restored', null);
    if (n != null) { save('sw.restored', null); toast(`Restored. ${n} journal ${n === 1 ? 'entry' : 'entries'}.`, 4000); }
    document.addEventListener('visibilitychange', takePicked);
    window.addEventListener('sw-resume', takePicked);
    takePicked(); // picked while Android had closed the app
    if (!restoring) backupSoon();
  }

  /* ---------- in-app update (Android: from the devbox app store; the web app reloads itself) ---------- */
  const N = window.SlowwaveNative;
  const canUpdate = !!(N && N.updateCheck);
  let upd = { info: null, state: 'idle', manual: false };
  const UPD_EVERY = 6 * 3600e3;
  function checkUpdate(manual) {
    if (!canUpdate) {
      if (manual) { $('upd-sub').textContent = 'The web app loads the newest version by itself. Reloading…'; setTimeout(() => location.reload(), 800); }
      return;
    }
    if (upd.state === 'downloading' || upd.state === 'installing') return;
    upd.manual = !!manual; upd.state = 'checking';
    save('sw.updChecked', Date.now());
    $('upd-sub').textContent = 'Checking the app store…';
    N.updateCheck(load('sw.updateFeed', '') || '');
  }
  function installUpdate() {
    if (!backupFirst('before-update')) toast("Couldn't write a backup first. The update keeps your data anyway.", 4000);
    N.updateInstall();
  }
  function renderUpdate() {
    const i = upd.info, ready = canUpdate && N.updateReadyVersion && N.updateReadyVersion();
    const avail = !!(i && i.ok && i.available);
    $('update-card').classList.toggle('hidden', !(avail || ready || upd.state === 'downloading' || upd.state === 'installing'));
    $('update-title').textContent = `Slowwave ${(i && i.version) || ready || ''} is ready`;
    const sub = { downloading: 'Downloading…', ready: 'Downloaded. Tap Install, then Update on Android\'s screen.', installing: 'Installing… Android asks once.',
      'needs-permission': 'Allow Slowwave to install updates, then come back here.', confirming: 'Tap Update on Android\'s screen.', cancelled: 'Cancelled. Tap Update to try again.' }[upd.state];
    $('update-sub').textContent = sub || (i && i.whatsNew) || 'Your nights and settings stay.';
    $('update-go').textContent = ready && upd.state !== 'downloading' ? 'Install' : 'Update';
    $('update-go').disabled = upd.state === 'downloading' || upd.state === 'installing';
    $('update-bar').classList.toggle('hidden', upd.state !== 'downloading');
    $('upd-status').textContent = `Slowwave ${Engine.version ? Engine.version() : 'web'}`;
    if (upd.state !== 'checking') $('upd-sub').textContent = !canUpdate ? 'The web app always loads the newest version.'
      : upd.state === 'failed' ? `Update failed: ${upd.error || 'unknown error'}`
      : avail ? `Version ${i.version} is available.` : ready ? `Version ${ready} is downloaded.`
      : i && i.ok ? 'Up to date.' : i && !i.ok ? `Couldn't reach the app store (${i.error}).` : 'Updates come from your devbox app store.';
  }
  window.__swUpdate = function (e) {
    if (e.state === 'checked') {
      upd.info = e; upd.state = 'idle';
      if (upd.manual && e.ok && !e.available) toast('Slowwave is up to date');
      if (upd.manual && !e.ok) toast(`Couldn't reach the app store`, 3500);
    } else if (e.state === 'downloading') {
      upd.state = 'downloading'; $('update-fill').style.width = (e.total > 0 ? e.done / e.total * 100 : 50) + '%';
    } else if (e.state === 'ready') {
      if (pollTimer) upd.state = 'idle'; // a night has started meanwhile: Install waits on Tonight
      else { upd.state = 'installing'; installUpdate(); }
    } else if (e.state === 'failed') {
      upd.state = 'failed'; upd.error = e.message; toast(`Update failed: ${e.message || 'unknown error'}`, 4500);
    } else upd.state = e.state; // needs-permission, installing, confirming, cancelled, installed
    renderUpdate();
  };
  function bindUpdate() {
    $('upd-check').addEventListener('click', () => checkUpdate(true));
    $('update-go').addEventListener('click', () => {
      if (N.updateReadyVersion && N.updateReadyVersion()) { upd.state = 'installing'; installUpdate(); renderUpdate(); return; }
      const i = upd.info; if (!i || !i.url) { checkUpdate(true); return; }
      upd.state = 'downloading'; $('update-fill').style.width = '0%'; renderUpdate();
      N.updateDownload(i.url, i.sha256 || '');
    });
    renderUpdate();
    if (canUpdate) {
      checkUpdate(false);
      setInterval(() => { if (Date.now() - load('sw.updChecked', 0) >= UPD_EVERY) checkUpdate(false); }, 10 * 60e3);
    }
  }

  /* ---------- boot ---------- */
  if (isWeb) {
    $('screen-row').classList.remove('hidden');
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  $('version').textContent = 'Slowwave ' + (Engine.version ? Engine.version() : 'web');
  bindSliders(); bindSetup(); bindSigns(); bindHold(); bindBreak(); bindTraining(); bindMorning(); bindWatch(); bindLucid(); bindBackup(); bindUpdate();
  const s0 = Engine.status();
  const live = s => s && s.state && s.state !== 'idle';
  if (live(s0)) showNight();
  else { showSetup(); if (s0 && s0.interrupted) toast('Last night was interrupted (the app was closed).', 4000); }
  function refresh() {
    if (pollTimer) { tick(); return; }
    if (['break', 'train', 'read', 'write'].some(id => !$(id).classList.contains('hidden'))) return;
    const s = Engine.status();
    renderWatch();
    if (canUpdate && upd.state === 'needs-permission' && N.updateCanInstall()) { upd.state = 'installing'; renderUpdate(); installUpdate(); }
    else if (canUpdate && Date.now() - load('sw.updChecked', 0) >= UPD_EVERY) checkUpdate(false);
    else renderUpdate();
    if (live(s)) showNight(); else if (!enterBreakIfDue()) renderMorning();
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  window.addEventListener('sw-resume', refresh);
  window.__sw = { cfg, renderSetup, runCfg, showTab, lucidPlan }; // for tests
})();
