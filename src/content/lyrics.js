// Lyrics: keeps each song's lyrics, handles tap-to-sync, and draws the
// current line over the video. Loaded after content.js.

(() => {
  const KS = globalThis.KS;
  if (!KS || !KS.page || KS.lyricsLoaded) return;
  KS.lyricsLoaded = true;
  const page = KS.page;

  const DEFAULT_STYLE = {
    show: true,
    preset: 'clean', // clean | karaoke | boxed | metal | poster
    size: 100, // %
    position: 'bottom', // top | middle | bottom
    showNext: true,
    caps: false,
    dim: 0, // darken the video behind the lyrics, %
  };
  const FONTS = {
    metal: { family: 'SloMo Metal', file: 'fonts/MetalMania-Regular.ttf' },
    poster: { family: 'SloMo Poster', file: 'fonts/BebasNeue-Regular.ttf' },
  };

  // doc: { lines: [{t, text}], source, meta: {artist, track, album, lrclibId},
  //        offset (s, + = later), tapIndex (next line to tap, or null) }
  let doc = null;
  let docKey = null;
  let version = 0;
  let style = { ...DEFAULT_STYLE };
  let sendLines = false; // include all lines in the next state reply

  const storageKey = () => 'lyrics:' + page.songKey();

  // ---------- storage ----------

  async function loadDoc() {
    const key = page.songKey();
    docKey = key;
    let saved = null;
    try { saved = (await chrome.storage.local.get('lyrics:' + key))['lyrics:' + key] || null; } catch { /* ignore */ }
    if (key !== page.songKey()) return;
    doc = saved;
    version++;
    render(true);
  }

  let saveTimer = null;
  function saveDoc() {
    version++;
    const key = storageKey();
    const snapshot = doc ? JSON.parse(JSON.stringify(doc)) : null;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        if (snapshot) chrome.storage.local.set({ [key]: snapshot });
        else chrome.storage.local.remove(key);
      } catch { /* extension reloaded */ }
    }, 200);
    render(true);
  }

  chrome.storage.local.get('lyricsStyle').then((got) => {
    style = { ...DEFAULT_STYLE, ...(got.lyricsStyle || {}) };
    render(true);
  }, () => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.lyricsStyle) {
      style = { ...DEFAULT_STYLE, ...(changes.lyricsStyle.newValue || {}) };
      render(true);
    }
  });

  page.on('song', () => { doc = null; version++; render(true); loadDoc(); });
  page.on('power', () => render(true));

  // ---------- timing ----------

  // The song position the listener is hearing right now, in the lyrics' time.
  function lyricTime() {
    const media = page.media();
    if (!media) return 0;
    const lag = page.audioDelay() * (media.playbackRate || 1);
    return media.currentTime - lag - (doc ? doc.offset || 0 : 0);
  }

  // Index of the line being sung at time t, or -1 before the first one.
  function lineAt(t) {
    if (!doc) return -1;
    let current = -1;
    for (let i = 0; i < doc.lines.length; i++) {
      const lt = doc.lines[i].t;
      if (lt == null) continue;
      if (lt <= t) current = i;
      else break;
    }
    return current;
  }

  function nextTimedLine(from) {
    for (let i = from + 1; i < doc.lines.length; i++) if (doc.lines[i].t != null) return i;
    return -1;
  }

  // ---------- messages from the side panel ----------

  function seekTo(t) {
    const media = page.media();
    if (media && Number.isFinite(t)) media.currentTime = Math.max(0, t);
  }

  Object.assign(page.handlers, {
    lyricsGet: async () => { sendLines = true; },
    lyricsSave: async (msg) => {
      const { lines, source, meta, offset } = msg.doc;
      const synced = lines.some((l) => l.t != null);
      doc = { lines, source, meta: meta || {}, offset: offset || 0, tapIndex: synced ? null : 0 };
      sendLines = true;
      saveDoc();
    },
    lyricsClear: async () => { doc = null; sendLines = true; saveDoc(); },
    lyricsOffset: async (msg) => {
      if (!doc) return;
      doc.offset = Math.round(Math.max(-30, Math.min(30, msg.value)) * 10) / 10;
      saveDoc();
    },
    // tap-to-sync
    lyricsTap: async () => {
      if (!doc || doc.tapIndex == null) return;
      const media = page.media();
      if (!media) return;
      const lag = page.audioDelay() * (media.playbackRate || 1);
      doc.lines[doc.tapIndex].t = Math.max(0, Math.round((media.currentTime - lag - (doc.offset || 0)) * 100) / 100);
      doc.tapIndex = doc.tapIndex + 1 < doc.lines.length ? doc.tapIndex + 1 : null;
      sendLines = true;
      saveDoc();
    },
    lyricsUndo: async () => {
      if (!doc) return;
      const i = doc.tapIndex == null ? doc.lines.length - 1 : doc.tapIndex - 1;
      if (i < 0) return;
      const was = doc.lines[i].t;
      doc.lines[i].t = null;
      doc.tapIndex = i;
      // go back a little so the line can be tapped again
      if (was != null) seekTo(was + (doc.offset || 0) - 3);
      sendLines = true;
      saveDoc();
    },
    lyricsSyncFrom: async (msg) => {
      if (!doc) return;
      const i = Math.max(0, Math.min(doc.lines.length - 1, msg.index));
      doc.tapIndex = i;
      // start a few seconds before the line (or the line before it)
      let t = doc.lines[i].t;
      if (t == null) for (let j = i - 1; j >= 0 && t == null; j--) t = doc.lines[j].t;
      seekTo(t == null ? 0 : t + (doc.offset || 0) - 3);
      saveDoc();
    },
    lyricsStopSync: async () => { if (doc) { doc.tapIndex = null; saveDoc(); } },
  });

  page.extraState.lyrics = () => {
    const synced = doc ? doc.lines.filter((l) => l.t != null).length : 0;
    const out = {
      has: !!doc,
      version,
      count: doc ? doc.lines.length : 0,
      synced,
      source: doc ? doc.source : null,
      meta: doc ? doc.meta : null,
      offset: doc ? doc.offset || 0 : 0,
      tapIndex: doc ? doc.tapIndex : null,
      current: doc ? lineAt(lyricTime()) : -1,
      mediaInfo: mediaInfo(),
    };
    if (sendLines) {
      out.lines = doc ? doc.lines : [];
      sendLines = false;
    }
    return out;
  };

  // What the page says is playing (helps guess artist and song).
  function mediaInfo() {
    const m = navigator.mediaSession && navigator.mediaSession.metadata;
    return {
      title: globalThis.KS_PLAYER_TITLE || (m && m.title) || '',
      artist: (m && m.artist) || '',
      pageTitle: document.title,
    };
  }

  // ---------- fonts ----------

  const loadedFonts = {};
  function ensureFont(preset) {
    const font = FONTS[preset];
    if (!font || loadedFonts[preset]) return;
    // Load the font file ourselves: a site's security rules can't block that.
    loadedFonts[preset] = fetch(chrome.runtime.getURL(font.file))
      .then((r) => r.arrayBuffer())
      .then((buf) => new FontFace(font.family, buf).load())
      .then((face) => document.fonts.add(face))
      .catch(() => {});
  }

  // ---------- overlay ----------

  const CSS = `
    :host { all: initial; }
    .stage {
      position: absolute; inset: 0; box-sizing: border-box;
      display: flex; flex-direction: column; align-items: center;
      padding: 5cqh 5cqw; pointer-events: none; overflow: hidden;
      container-type: size;
      background: rgba(0, 0, 0, var(--dim, 0));
      transition: background 0.3s;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .pos-top { justify-content: flex-start; }
    .pos-middle { justify-content: center; }
    .pos-bottom { justify-content: flex-end; padding-bottom: 13cqh; }
    .line { text-align: center; max-width: 92cqw; line-height: 1.15; overflow-wrap: anywhere; }
    .cur { font-size: calc(8.6cqh * var(--scale)); font-weight: 800; color: #fff; }
    .next { font-size: calc(5.2cqh * var(--scale)); font-weight: 600; color: #fff; opacity: 0.6; margin-top: 1.4cqh; }
    .pos-top .next { order: 2; }
    .caps .line { text-transform: uppercase; }
    .cur.enter { animation: enter 0.28s ease-out; }
    @keyframes enter { from { opacity: 0; transform: translateY(0.25em) scale(0.97); } to { opacity: 1; transform: none; } }

    /* Clean: white with a soft shadow */
    .clean .line { text-shadow: 0 0.06em 0.25em rgba(0,0,0,0.85), 0 0 0.08em rgba(0,0,0,0.9); }

    /* Karaoke: yellow, thick outline */
    .karaoke .line { font-family: "Arial Black", "Arial Bold", Impact, sans-serif; font-weight: 900;
      -webkit-text-stroke: 0.09em #000; paint-order: stroke fill; }
    .karaoke .cur { color: #ffe14d; }
    .karaoke .next { color: #fff; opacity: 0.85; }

    /* Boxed: subtitle style */
    .boxed .line { background: rgba(0,0,0,0.72); padding: 0.12em 0.45em; border-radius: 0.18em; }
    .boxed .cur { font-weight: 700; }
    .boxed .next { opacity: 0.75; }

    /* Metal */
    .metal .line { font-family: "SloMo Metal", Impact, "Arial Black", serif; font-weight: 400; letter-spacing: 0.02em; }
    .metal .cur {
      font-size: calc(10cqh * var(--scale));
      background: linear-gradient(#ffffff 0%, #d9dde3 42%, #7d8590 52%, #e8ebef 75%, #9aa1aa 100%);
      -webkit-background-clip: text; background-clip: text; color: transparent;
      filter: drop-shadow(0 0 0.06em #000) drop-shadow(0 0 0.22em rgba(190, 0, 0, 0.9));
    }
    .metal .next { color: #c9ced6; opacity: 0.7; filter: drop-shadow(0 0 0.15em #000); }
    .metal .cur.enter { animation: slam 0.32s cubic-bezier(.2,1.4,.4,1); }
    @keyframes slam { from { opacity: 0; transform: scale(1.35); filter: blur(4px); } to { opacity: 1; transform: none; } }

    /* Poster: tall condensed capitals */
    .poster .line { font-family: "SloMo Poster", "Bebas Neue", Impact, sans-serif; font-weight: 400;
      text-transform: uppercase; letter-spacing: 0.04em; text-shadow: 0 0.04em 0.2em rgba(0,0,0,0.8); }
    .poster .cur { font-size: calc(11.5cqh * var(--scale)); }
    .poster .next { font-size: calc(6.2cqh * var(--scale)); }
  `;

  let host = null, stage = null, curEl = null, nextEl = null;
  let shownCur = null, shownNext = null;
  let mountedOn = null; // the video element the overlay follows
  let raf = 0;

  function makeOverlay() {
    host = document.createElement('div');
    host.setAttribute('data-slomo-lyrics', '');
    host.style.cssText = 'position:absolute;z-index:2147483000;pointer-events:none;left:0;top:0;width:0;height:0;';
    const root = host.attachShadow({ mode: 'closed' });
    const css = document.createElement('style');
    css.textContent = CSS;
    stage = document.createElement('div');
    curEl = document.createElement('div');
    nextEl = document.createElement('div');
    curEl.className = 'line cur';
    nextEl.className = 'line next';
    stage.append(curEl, nextEl);
    root.append(css, stage);
  }

  function wanted() {
    const media = page.media();
    return !!(media && doc && style.show && page.enabled() && media.tagName === 'VIDEO' &&
      doc.lines.some((l) => l.t != null));
  }

  // Keep the overlay exactly on top of the video, also in fullscreen.
  function place() {
    const media = page.media();
    const parent = media && media.offsetParent;
    if (!parent) { host.style.display = 'none'; return; }
    if (host.parentNode !== parent) parent.appendChild(host);
    const v = media.getBoundingClientRect();
    const p = parent.getBoundingClientRect();
    host.style.display = '';
    host.style.left = `${v.left - p.left - parent.clientLeft + parent.scrollLeft}px`;
    host.style.top = `${v.top - p.top - parent.clientTop + parent.scrollTop}px`;
    host.style.width = `${v.width}px`;
    host.style.height = `${v.height}px`;
  }

  function applyStyle() {
    if (style.preset in FONTS) ensureFont(style.preset);
    stage.className = `stage ${style.preset} pos-${style.position}${style.caps ? ' caps' : ''}`;
    stage.style.setProperty('--scale', String(Math.max(0.4, Math.min(2.5, style.size / 100))));
    stage.style.setProperty('--dim', String(Math.max(0, Math.min(0.9, style.dim / 100))));
    nextEl.style.display = style.showNext ? '' : 'none';
  }

  function setLine(el, text, animate) {
    el.textContent = text;
    el.style.visibility = text ? '' : 'hidden';
    if (animate) {
      el.classList.remove('enter');
      void el.offsetWidth; // restart the animation
      el.classList.add('enter');
    }
  }

  function draw() {
    const t = lyricTime();
    const i = lineAt(t);
    let cur = '', next = '';
    if (i >= 0) {
      cur = doc.lines[i].text;
      const n = nextTimedLine(i);
      if (n >= 0) next = doc.lines[n].text;
    } else {
      // before the first line: show it as "coming up" for a few seconds
      const n = nextTimedLine(-1);
      if (n >= 0 && doc.lines[n].t - t < 4) next = doc.lines[n].text;
    }
    if (cur !== shownCur) { setLine(curEl, cur, !!cur); shownCur = cur; }
    if (next !== shownNext) { setLine(nextEl, next, false); shownNext = next; }
  }

  function loop() {
    raf = 0;
    if (!wanted()) return;
    draw();
    raf = requestAnimationFrame(loop);
  }

  let placeTimer = null;
  function render(styleChanged) {
    if (!wanted()) {
      if (host) host.style.display = 'none';
      clearInterval(placeTimer); placeTimer = null;
      return;
    }
    if (!host) makeOverlay();
    if (styleChanged) { applyStyle(); shownCur = shownNext = null; }
    place();
    if (!placeTimer) placeTimer = setInterval(() => (wanted() ? place() : render(false)), 250);
    if (!raf) raf = requestAnimationFrame(loop);
  }
  window.addEventListener('resize', () => host && wanted() && place());
  document.addEventListener('fullscreenchange', () => host && wanted() && place());
  // the video started (e.g. YouTube loaded the next one): make sure we're shown
  document.addEventListener('play', () => setTimeout(() => render(false), 0), true);

  if (page.songKey()) loadDoc();
})();
