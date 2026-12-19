// Runs in every page (and in the local file player). Finds the video/audio
// being played, applies pitch/speed/EQ/loop settings to it, and answers the
// side panel's messages.

(() => {
  const KS = (globalThis.KS = globalThis.KS || {});
  if (KS.controllerLoaded) return;
  KS.controllerLoaded = true;

  const LIMITS = {
    semitones: [-12, 12],
    cents: [-50, 50],
    formant: [-12, 12],
    speed: [0.25, 2],
    eq: [-12, 12],
  };

  const defaults = () => ({
    semitones: 0,
    cents: 0,
    formantOn: true, // off = bypass: formants move with the pitch
    formant: 0, // semitones; 0 = natural voice
    speed: 1,
    eq: { low: 0, mid: 0, high: 0 },
    a: null, // loop start (seconds)
    b: null, // loop end (seconds)
    loopOn: false,
    loops: [], // saved loops: { id, name, a, b }
  });

  const isExtensionPage = location.protocol === 'chrome-extension:';
  const engine = new KS.AudioEngine();
  let media = null;
  let songKey = null;
  let s = defaults();
  let audioMessage = null; // why pitch/EQ isn't working, if it isn't
  let loadingSong = null; // promise while saved settings load
  let ownRateChange = false;
  let myTabId = null;
  let enabled = true; // the power switch (shared by all tabs)

  if (isExtensionPage && chrome.tabs && chrome.tabs.getCurrent) {
    chrome.tabs.getCurrent((tab) => { myTabId = tab ? tab.id : null; });
  }

  // Hooks for other modules (lyrics.js): read-only access to what's playing,
  // change notifications, and extra message types.
  const listeners = { song: [], power: [] };
  const emit = (name) => listeners[name].forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
  KS.page = {
    media: () => media,
    songKey: () => songKey,
    enabled: () => enabled,
    // how far the sound we play lags behind the picture (pitch engine delay)
    audioDelay: () => engine.audioDelay(),
    on: (name, fn) => listeners[name].push(fn),
    handlers: {}, // msg.type -> async (msg) => void
    settings: () => s,
    loopSuspended: false, // the recorder plays straight through
    // route the sound through SloMo (if it isn't yet) and get it as a stream
    recordAudio: async () => {
      if (!media) return { problem: 'There is no video playing on this page.' };
      // Sound already going through SloMo: record it as you hear it.
      if (engine.isAttached(media)) {
        await applyAudio();
        return { stream: engine.recordStream() };
      }
      // Nothing to change in the sound: just copy it. This also works when
      // something else on the page (or another extension) holds the sound.
      if (!pitchChanged() && eqIsFlat() && !(s.speed !== 1 && engine.wantsStudio())) {
        try {
          const tracks = media.captureStream().getAudioTracks();
          if (tracks.length) return { stream: new MediaStream(tracks) };
        } catch { /* fall through */ }
      }
      const problem = await engine.attach(media);
      if (problem) return { problem };
      await applyAudio();
      return { stream: engine.recordStream() };
    },
    extraState: {}, // name -> () => value, merged into the state
  };

  const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));
  const pitchChanged = () => s.semitones !== 0 || s.cents !== 0 || (s.formantOn && s.formant !== 0);
  const eqIsFlat = () => s.eq.low === 0 && s.eq.mid === 0 && s.eq.high === 0;

  // ---------- finding the media element ----------

  function allMedia() {
    return Array.from(document.querySelectorAll('video, audio'));
  }

  function bestMedia() {
    const list = allMedia();
    const playing = list.find((m) => !m.paused && !m.ended && m.readyState > 2);
    if (playing) return playing;
    if (media && media.isConnected) return media;
    const withDuration = list.filter((m) => m.duration > 0);
    const videos = withDuration.filter((m) => m.tagName === 'VIDEO');
    const area = (m) => m.clientWidth * m.clientHeight;
    videos.sort((x, y) => area(y) - area(x));
    return videos[0] || withDuration[0] || list[0] || null;
  }

  function useMedia(el) {
    if (!el || el === media) return;
    if (media) media.removeEventListener('ratechange', onRateChange);
    media = el;
    media.addEventListener('ratechange', onRateChange);
    onSourceMaybeChanged();
  }

  function currentMedia() {
    const el = bestMedia();
    if (el) useMedia(el);
    return media;
  }

  // 'play' and 'loadedmetadata' don't bubble, but they can be caught on the
  // way down.
  document.addEventListener('play', (e) => {
    if (e.target instanceof HTMLMediaElement) useMedia(e.target);
  }, true);
  document.addEventListener('loadedmetadata', (e) => {
    if (e.target === media) onSourceMaybeChanged();
  }, true);

  // ---------- one set of settings per song ----------

  function computeKey() {
    if (globalThis.KS_PLAYER_KEY) return globalThis.KS_PLAYER_KEY;
    const host = location.hostname;
    if (/(^|\.)youtube\.com$/.test(host)) {
      const v = new URLSearchParams(location.search).get('v');
      if (v) return 'yt:' + v;
      const shorts = location.pathname.match(/^\/shorts\/([^/?]+)/);
      if (shorts) return 'yt:' + shorts[1];
    }
    let key = location.origin + location.pathname;
    const src = media && (media.currentSrc || media.src);
    if (src && !src.startsWith('blob:') && !src.startsWith('data:')) key += '|' + src;
    return key;
  }

  function onSourceMaybeChanged() {
    if (!media) return;
    const key = computeKey();
    if (key === songKey) {
      applyAll();
      return;
    }
    songKey = key;
    loadingSong = loadSong(key);
    emit('song');
  }

  async function loadSong(key) {
    let saved = null;
    try {
      const got = await chrome.storage.local.get('song:' + key);
      saved = got['song:' + key] || null;
    } catch { /* storage unavailable: use defaults */ }
    if (key !== songKey) return; // the song changed again while loading
    const d = defaults();
    s = saved ? { ...d, ...saved, eq: { ...d.eq, ...(saved.eq || {}) } } : d;
    await applyAll();
  }

  let saveTimer = null;
  function save() {
    if (!songKey) return;
    const key = 'song:' + songKey;
    const snapshot = JSON.parse(JSON.stringify(s));
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const isDefault = JSON.stringify(snapshot) === JSON.stringify(defaults());
      try {
        if (isDefault) chrome.storage.local.remove(key);
        else chrome.storage.local.set({ [key]: { ...snapshot, savedAt: Date.now() } });
      } catch { /* extension was reloaded; nothing to do */ }
    }, 400);
  }

  // ---------- applying settings ----------

  // With the Studio engine, slowed-down (or sped-up) playback sounds much
  // better if the browser changes speed like a record and the engine puts the
  // pitch back, than with the browser's own pitch-keeping.
  function applySpeed() {
    if (!media) return;
    const target = enabled ? s.speed : 1;
    const studio = enabled && engine.isAttached(media) && engine.canCompensate();
    engine.setRate(studio ? target : 1);
    media.preservesPitch = !(studio && target !== 1);
    if (Math.abs(media.playbackRate - target) > 1e-4) {
      ownRateChange = true;
      media.playbackRate = target;
    }
  }

  // If the site itself changes the speed (its own speed menu), follow it.
  function onRateChange() {
    if (ownRateChange) { ownRateChange = false; return; }
    if (!media || !enabled) return;
    const rate = media.playbackRate;
    if (Math.abs(rate - s.speed) > 1e-4 && rate >= LIMITS.speed[0] && rate <= LIMITS.speed[1]) {
      s.speed = rate;
      save();
      applySpeed();
      applyAudio();
    }
  }

  async function applyAudio() {
    if (!media) return;
    if (!enabled) {
      engine.setBypass(true);
      audioMessage = null;
      return;
    }
    if (pitchChanged() || !eqIsFlat() || engine.isAttached(media) || (s.speed !== 1 && engine.wantsStudio())) {
      const problem = await engine.attach(media);
      audioMessage = problem;
      if (problem) return;
    } else {
      audioMessage = null;
    }
    engine.setBypass(false);
    engine.setPitch({ semitones: s.semitones + s.cents / 100, formantOn: s.formantOn, formant: s.formant });
    engine.setEq(s.eq);
    applySpeed(); // the engine may be able to take over the slow-down now
  }

  // ---------- power switch ----------

  function setEnabled(on) {
    if (on === enabled) return;
    enabled = on;
    applyAll();
    emit('power');
  }
  chrome.storage.local.get(['enabled', 'engineChoice']).then((got) => {
    if (got.engineChoice) engine.setChoice(got.engineChoice).then(() => applyAll());
    setEnabled(got.enabled !== false);
  }, () => {});

  // When SloMo is reloaded, updated or removed, this copy of the script is cut
  // off from it: it can't hear the power switch any more. Put the video back
  // to normal straight away instead of leaving it stuck on old settings.
  const watchdog = setInterval(() => {
    let connected = false;
    try { connected = !!chrome.runtime.id; } catch { /* cut off */ }
    if (connected) return;
    clearInterval(watchdog);
    enabled = false;
    applySpeed();
    engine.setBypass(true);
    emit('power');
  }, 1000);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) setEnabled(changes.enabled.newValue !== false);
    if (area === 'local' && changes.engineChoice) engine.setChoice(changes.engineChoice.newValue).then(() => applyAll());
  });

  async function applyAll() {
    applySpeed();
    await applyAudio();
  }

  // ---------- loops ----------

  setInterval(() => {
    if (!media || !enabled || !s.loopOn || s.a == null || s.b == null || s.b <= s.a || KS.page.loopSuspended) return;
    if (media.paused || media.seeking) return;
    if (media.currentTime >= s.b) media.currentTime = s.a;
  }, 15);

  // ---------- changes from the side panel ----------

  function resolveTime(v) {
    if (v === 'now') return media ? media.currentTime : null;
    return v;
  }

  async function applyPatch(patch) {
    const p = { ...patch };
    if ('a' in p) p.a = resolveTime(p.a);
    if ('b' in p) p.b = resolveTime(p.b);
    if ('semitones' in p) p.semitones = clamp(Math.round(p.semitones), LIMITS.semitones);
    if ('cents' in p) p.cents = clamp(Math.round(p.cents), LIMITS.cents);
    if ('formant' in p) p.formant = clamp(Math.round(p.formant * 2) / 2, LIMITS.formant);
    if ('speed' in p) p.speed = clamp(Math.round(p.speed * 100) / 100, LIMITS.speed);
    if ('eq' in p) {
      const eq = { ...s.eq, ...p.eq };
      for (const band of Object.keys(eq)) eq[band] = clamp(eq[band], LIMITS.eq);
      p.eq = eq;
    }
    s = { ...s, ...p };
    // keep A before B
    if (s.a != null && s.b != null && s.a > s.b) [s.a, s.b] = [s.b, s.a];
    if (s.loopOn && s.a != null && s.b != null && media && (media.currentTime < s.a || media.currentTime > s.b)) {
      media.currentTime = s.a;
    }
    save();
    if ('speed' in p) applySpeed();
    if ('formantOn' in p) p.formantOn = !!p.formantOn;
    if ('semitones' in p || 'cents' in p || 'formant' in p || 'formantOn' in p || 'eq' in p || 'speed' in p) await applyAudio();
  }

  function transport(action, value) {
    if (!media) return;
    if (action === 'toggle') {
      if (media.paused) media.play().catch(() => {});
      else media.pause();
    } else if (action === 'seek') {
      media.currentTime = clamp(value, [0, media.duration || 0]);
    } else if (action === 'skip') {
      media.currentTime = clamp(media.currentTime + value, [0, media.duration || 0]);
    }
  }

  // Keyboard shortcuts, forwarded by the background script.
  async function runCommand(name) {
    if (!enabled) return;
    switch (name) {
      case 'pitch-up': return applyPatch({ semitones: s.semitones + 1 });
      case 'pitch-down': return applyPatch({ semitones: s.semitones - 1 });
      case 'speed-up': return applyPatch({ speed: s.speed + 0.05 });
      case 'speed-down': return applyPatch({ speed: s.speed - 0.05 });
      case 'toggle-loop': return applyPatch({ loopOn: !s.loopOn });
      case 'toggle-formant': return applyPatch({ formantOn: !s.formantOn });
      case 'reset': return applyPatch({ semitones: 0, cents: 0, formant: 0, speed: 1, eq: { low: 0, mid: 0, high: 0 } });
    }
  }

  function state() {
    return {
      ok: true,
      version: chrome.runtime.getManifest().version,
      title: globalThis.KS_PLAYER_TITLE || document.title,
      key: songKey,
      isPlayer: isExtensionPage,
      currentTime: media.currentTime,
      duration: Number.isFinite(media.duration) ? media.duration : 0,
      paused: media.paused,
      settings: s,
      enabled,
      audio: {
        message: audioMessage,
        blocked: KS.blockedReason(media),
        active: engine.isAttached(media),
        mode: engine.mode,
        choice: engine.choice,
      },
      ...Object.fromEntries(Object.entries(KS.page.extraState).map(([k, fn]) => [k, fn()])),
    };
  }

  async function handle(msg) {
    if (loadingSong) await loadingSong;
    switch (msg.type) {
      case 'getState': break;
      case 'set': await applyPatch(msg.patch || {}); break;
      case 'transport': transport(msg.action, msg.value); break;
      case 'command': await runCommand(msg.name); break;
      default:
        if (!KS.page.handlers[msg.type]) return null;
        await KS.page.handlers[msg.type](msg);
    }
    return state();
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.to !== 'slomo-page') return false;
    // In the local player (an extension page) messages arrive by broadcast;
    // only the tab they're addressed to answers.
    if (isExtensionPage && msg.targetTabId !== myTabId) return false;
    // In pages with several frames, only a frame that has media answers.
    if (!currentMedia()) return false;
    handle(msg).then(sendResponse, (err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  });
})();
