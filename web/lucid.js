/* Lucid tab content: techniques, before-bed readings and unlockable cheats. Every claim names its source;
 * the research behind it is in the "Lucid dreaming research" doc (Mental project, Dec 2026). */
(function () {
  'use strict';

  // How well each technique works, in plain words, from the studies.
  const TECHS = [
    { id: 'wbtb', name: 'Wake back to bed', tag: 'Core · strong',
      what: 'Wake up after about 5 to 6 hours of sleep, stay up a little, then go back to sleep. The late-night sleep is full of long dreams, so you fall back straight into dream time.',
      evidence: 'Part of every method that worked at home. In the lab, waking after 6 h out of a dream and staying up 30 to 60 min got about half of people lucid in one night.',
      src: 'Aspy 2017 (NALDIS), Aspy 2020 (ILDIS), lab study 2020' },
    { id: 'mild', name: 'MILD', tag: 'Core · strong',
      what: 'During the break: remember the dream you woke from, repeat "Next time I\'m dreaming, I\'ll remember I\'m dreaming", and picture yourself back in that dream noticing it is a dream. Keep at it until you fall asleep.',
      evidence: 'With wake back to bed, lucid nights roughly doubled in one week: 9.4% to 17.4% (NALDIS) and 5.3% to 15.8% (ILDIS, all groups). The best-tested home technique.',
      src: 'Aspy 2017, Aspy 2020, Stumbrys 2023 review' },
    { id: 'ssild', name: 'SSILD', tag: 'Core · as good as MILD',
      what: 'Cycle your attention through sight (the dark behind your eyelids), hearing and body feelings. First 4 fast cycles, a few seconds each, then 4 to 6 slow ones, about 20 s each. Then fall asleep as normal.',
      evidence: 'Worked about as well as MILD in the big international study. Mixing it with MILD did not help more.',
      src: 'Aspy 2020 (ILDIS)' },
    { id: 'journal', name: 'Dream journal', tag: 'Helps everything',
      what: 'Write down every dream you remember each morning, even fragments. It trains recall and shows you your dream signs.',
      evidence: 'People who remember more dreams get lucid more often. Good recall was one of the two things that predicted success.',
      src: 'Aspy 2020 (ILDIS)' },
    { id: 'cue', name: 'Red cue (TLR)', tag: 'Mixed results',
      what: 'Link a soft tone and red flash with "I\'m dreaming" before sleep, then faint tones play during the late sleep to nudge you into noticing.',
      evidence: 'In lab naps, 50% with cues vs 17% without. A phone app at home: 2.1 lucid dreams a week vs 0.7 before (19 people). But a 2025 Geneva study found no gain over MILD alone, and cues can wake you.',
      src: 'Carr 2023, Konkoly 2024, Genc 2025' },
    { id: 'rt', name: 'Reality checks', tag: 'Weak alone',
      what: 'During the day, stop, look around and test whether you\'re dreaming (read text twice, check the time twice, look at your hands).',
      evidence: 'On their own they did not raise lucid dreams in one week or in four weeks. Fine as an extra, not as the method.',
      src: 'Aspy 2017, Aspy 2020, Schredl 2025' },
    { id: 'galantamine', name: 'Galantamine', tag: 'Works · doctor only',
      what: 'The one supplement with a solid lucid dreaming trial, taken during the wake back to bed break with MILD. It is a prescription drug for Alzheimer\'s in most countries.',
      evidence: 'In a 2018 double-blind study (121 people), 42% were lucid on the higher-dose night against 14% on placebo. About 12% had mild side effects (upset stomach, insomnia, next-day tiredness). People with asthma, heart rhythm problems or severe mental illness, or on beta-blockers, were left out. Only with a doctor: Slowwave will never suggest a dose.',
      src: 'LaBerge 2018' },
  ];

  // Before-bed readings: step through, one card at a time. "secs" makes a step a guided timer.
  const READINGS = {
    mild: { title: 'MILD, step by step', steps: [
      { h: 'Find a dream', t: 'Think back to a recent dream, from tonight or the last few days. Where were you? Who was there?' },
      { h: 'Spot the odd thing', t: 'Find the moment that could only happen in a dream. That is a dream sign, your trigger.', withSign: 'Yours tonight: {sign}.' },
      { h: 'Set the intention', t: 'Say it slowly, and mean it: "Next time I\'m dreaming, I\'ll remember I\'m dreaming."', withSign: 'Or with your sign: "Next time I see {sign}, I\'ll know I\'m dreaming."' },
      { h: 'Picture it', t: 'Replay the dream, but this time you notice the dream sign, realise "this is a dream", and stay calm.' },
      { h: 'Fall asleep with it', t: 'Repeat the intention and the picture until you drift off. Falling asleep fast after this matters most.' },
    ] },
    ssild: { title: 'SSILD, guided', steps: [
      { h: 'Get comfortable', t: 'Lie down, eyes closed, breathe slowly. The cycles start when you tap Next.' },
      { h: 'Fast cycles', t: 'Sight, hearing, body: a few seconds each. The first times, follow the words; later do it with your eyes closed.', cycle: 'fast' },
      { h: 'Slow cycles', t: 'Now the same, about 20 s each. Just notice, don\'t try hard.', cycle: 'slow' },
      { h: 'Sleep', t: 'Let go and fall asleep the normal way. Odd feelings like tingling or floating are fine, just watch them.' },
    ] },
  };
  const SENSES = [
    { h: 'Sight', t: 'Look at the darkness behind your eyelids.' },
    { h: 'Hearing', t: 'Listen: traffic, wind, your heartbeat, a ringing in your ears.' },
    { h: 'Body', t: 'Feel the blanket, the warmth, your heartbeat, any tingling.' },
  ];

  // Cheats: research-backed tricks, hidden until you earn them. test(stats) says when they unlock.
  const CHEATS = [
    { id: 'fast-sleep', when: 'your first lucid practice night', test: s => s.practice >= 1,
      h: 'The 5-minute window', t: 'Of nights when people fell asleep within 5 minutes of finishing MILD, 45.8% were lucid. So do the break, then go to sleep at once: no phone, no checking the time.',
      src: 'Aspy 2017 (NALDIS: 24 nights from 14 people who already had lucid dreams more often than most)' },
    { id: 'recall', when: 'your first journal entry', test: s => s.entries >= 1,
      h: 'Recall is the engine', t: 'Before you move or open your eyes in the morning, stay still and replay the dream backwards. Moving first makes it fade. Better recall predicted who got lucid.',
      src: 'Aspy 2020 (recall as predictor); staying still is common practice, not tested' },
    { id: 'sign-hunt', when: 'tagging the same dream sign 3 times', test: s => s.topTag >= 3,
      h: 'Your strongest trigger', t: 'A sign that keeps coming back in your journal is the best one for MILD. Pick it as tonight\'s dream sign and picture exactly that scene in the break.',
      src: 'LaBerge & Rheingold, Exploring the World of Lucid Dreaming (book, 1990)' },
    { id: 'rem-wake', when: '3 practice nights', test: s => s.practice >= 3,
      h: 'Wake from a dream, not from a clock', t: 'In the lab, waking at a set time without checking for dreams worked 0 times in 20, while waking out of a dream worked often. If you wake on your own from a dream near break time, that is your break: get up and do it then.',
      src: 'Lab study 2022 (time-based waking 0 of 20)' },
    { id: 'long-break', when: '5 practice nights', test: s => s.practice >= 5,
      h: 'Stay up longer', t: 'Labs kept people up 30 to 60 min, and the galantamine trial saw more lucid dreams after at least 30 min up. Costs sleep, so try 30 min on a free morning.',
      src: 'Lab study 2020, LaBerge 2018 (galantamine trial)' },
    { id: 'stay', when: 'your first lucid dream', test: s => s.lucid >= 1,
      h: 'When the dream fades', t: 'Experienced dreamers rub their hands together or spin around when a lucid dream starts to fade, to load the senses with dream input. It comes from early experiments by Stephen LaBerge and is not proven in a proper trial, but it costs nothing.',
      src: 'LaBerge, NightLight newsletter (early 1990s), not peer reviewed' },
    { id: 'cue-longer', when: '3 nights with the red cue', test: s => s.cueNights >= 3,
      h: 'Cues make it last', t: 'In a 60-person lab study the cue didn\'t make more people lucid than a fake cue (38% vs 28%), but verified lucid dreams lasted longer with real cues. Keep the cue quiet: cues disturbed sleep in about a quarter of cued periods.',
      src: 'Multi-centre SSILD + cue study (bioRxiv preprint, 2026 version)' },
    { id: 'baseline', when: '3 lucid dreams', test: s => s.lucid >= 3,
      h: 'It snowballs', t: 'The best predictor of lucid dreams in a 4-week study was how many you already had. Each one makes the next more likely, so keep the streak going.',
      src: 'Schredl 2025' },
  ];

  function statsFrom(log) {
    const practice = log.filter(n => n.lucidPractice);
    const tags = {}; log.forEach(n => (n.tags || []).forEach(t => { tags[t] = (tags[t] || 0) + 1; }));
    return {
      entries: log.length, practice: practice.length,
      lucid: log.filter(n => n.lucid === 'yes').length,
      cueNights: practice.filter(n => (n.cues || 0) > 0).length,
      topTag: Object.keys(tags).reduce((m, k) => Math.max(m, tags[k]), 0),
    };
  }

  window.LUCID = { TECHS, READINGS, SENSES, CHEATS, statsFrom };
})();
