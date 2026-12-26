// Lyrics: keeps each song's lyrics, handles tap-to-sync, and draws the
// current line over the video. Loaded after content.js.

(() => {
  const KS = globalThis.KS;
  if (!KS || !KS.page || KS.lyricsLoaded) return;
  KS.lyricsLoaded = true;
  const page = KS.page;

  const { FONTS, DEFAULT_STYLE } = globalThis.SloMoLooks;

  // Older versions stored a different kind of style: start fresh from those.
  const readStyle = (saved) => (saved && saved.styleVersion === DEFAULT_STYLE.styleVersion
    ? { ...DEFAULT_STYLE, ...saved } : { ...DEFAULT_STYLE, show: saved ? saved.show !== false : true });

  // doc: { lines: [{t, text}], source, meta: {artist, track, album, lrclibId},
  //        offset (s, + = later), tapIndex (next line to tap, or null) }
  let doc = null;
  let docKey = null;
  let version = 0;
  let style = { ...DEFAULT_STYLE };
  let sendLines = false; // include all lines in the next state reply
  let retimeUndo = null; // line times before the last timing edit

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
    style = readStyle(got.lyricsStyle);
    render(true);
  }, () => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.lyricsStyle) {
      style = readStyle(changes.lyricsStyle.newValue);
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
    // Change one line's time. ripple: move every later line by the same
    // amount (keeps their spacing), e.g. after a solo where all are late.
    // msg.t: a time in the lyrics' own time, or 'now' (what you hear now);
    // or msg.delta: seconds to move by.
    lyricsRetime: async (msg) => {
      if (!doc) return;
      const i = msg.index;
      const line = doc.lines[i];
      if (!line) return;
      let target;
      if (msg.t === 'now') {
        const media = page.media();
        if (!media) return;
        target = media.currentTime - page.audioDelay() * (media.playbackRate || 1) - (doc.offset || 0);
      } else if (typeof msg.t === 'number' && Number.isFinite(msg.t)) {
        target = msg.t;
      } else if (line.t != null && Number.isFinite(msg.delta)) {
        target = line.t + msg.delta;
      } else return;
      // stay after the line before it (and, without ripple, before the one after)
      let prev = null, next = null;
      for (let j = i - 1; j >= 0 && prev == null; j--) prev = doc.lines[j].t;
      for (let j = i + 1; j < doc.lines.length && next == null; j++) next = doc.lines[j].t;
      target = Math.max(prev != null ? prev + 0.05 : 0, target);
      if (!msg.ripple && next != null) target = Math.min(target, next - 0.05);
      target = Math.round(target * 100) / 100;
      retimeUndo = { key: docKey, times: doc.lines.map((l) => l.t) };
      if (msg.ripple && line.t != null) {
        const d = target - line.t;
        for (let j = i; j < doc.lines.length; j++) {
          if (doc.lines[j].t != null) doc.lines[j].t = Math.max(0, Math.round((doc.lines[j].t + d) * 100) / 100);
        }
      } else {
        line.t = target;
      }
      sendLines = true;
      saveDoc();
    },
    lyricsRetimeUndo: async () => {
      if (!doc || !retimeUndo || retimeUndo.key !== docKey || retimeUndo.times.length !== doc.lines.length) return;
      retimeUndo.times.forEach((t, j) => { doc.lines[j].t = t; });
      retimeUndo = null;
      sendLines = true;
      saveDoc();
    },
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
      canUndoRetime: !!(doc && retimeUndo && retimeUndo.key === docKey),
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

  // Fonts are loaded from the extension (or, for your own fonts, from
  // storage) as raw bytes: a site's security rules can't block that. Each
  // gets a "SloMo " prefix so it can't clash with the site's own fonts.
  const fontState = {}; // name -> 'loading' | 'ready' | 'failed'
  let fontsVersion = 0; // bumps when a font finishes loading (re-measure text)
  const family = (name) => `SloMo ${name}`;

  function fontInfo(name) {
    return FONTS.find((f) => f.name === name) || null;
  }

  function ensureFont(name) {
    if (fontState[name]) return;
    fontState[name] = 'loading';
    const builtIn = fontInfo(name);
    const bytes = builtIn
      ? fetch(chrome.runtime.getURL(builtIn.file)).then((r) => r.arrayBuffer())
      : chrome.storage.local.get('lyricsFont:' + name).then((got) => {
        const b64 = got['lyricsFont:' + name];
        if (!b64) throw new Error('missing');
        return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
      });
    bytes
      .then((buf) => new FontFace(family(name), buf, builtIn && builtIn.variable ? { weight: '100 900' } : {}).load())
      .then((face) => { document.fonts.add(face); fontState[name] = 'ready'; fontsVersion++; })
      .catch(() => { fontState[name] = 'failed'; });
  }

  function fontStr(px) {
    const f = fontInfo(style.font);
    const weight = f && f.weight ? f.weight : 400;
    return `${weight} ${px.toFixed(1)}px "${family(style.font)}", Impact, Georgia, serif`;
  }

  // ---------- drawing (adapted from the metal lyric video maker) ----------

  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const easeOut = (p) => 1 - (1 - p) ** 3;
  const hs = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const hex = (c) => { const n = parseInt(c.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
  const mix = (a, b, k) => { const x = hex(a), y = hex(b); return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * k)).join(',')})`; };

  // rows: [{ text, scale, row }] -> lines and per-letter positions
  const layoutCache = new Map();
  function layout(c, rows, w, h) {
    const key = JSON.stringify([rows, style.font, style.size, style.caps, style.position, w, h, fontsVersion]);
    if (layoutCache.has(key)) return layoutCache.get(key);
    const maxW = w * 0.86, out = [];
    for (const r of rows) {
      const txt = style.caps ? r.text.toUpperCase() : r.text;
      const words = txt.split(/\s+/).filter(Boolean);
      if (!words.length) continue;
      let px = h * style.size / 100 * r.scale * (w < h ? 0.8 : 1), wrapped = [];
      for (let pass = 0; pass < 5; pass++) {
        c.font = fontStr(px);
        const widest = Math.max(...words.map((x) => c.measureText(x).width));
        if (widest > maxW) { px *= maxW / widest; c.font = fontStr(px); }
        wrapped = [];
        let cur = '';
        for (const wd of words) {
          const tt = cur ? cur + ' ' + wd : wd;
          if (cur && c.measureText(tt).width > maxW) { wrapped.push(cur); cur = wd; } else cur = tt;
        }
        if (cur) wrapped.push(cur);
        if (wrapped.length <= 3) break;
        px *= 0.86;
      }
      wrapped.forEach((l, i) => out.push({ text: l, px, font: fontStr(px), row: r.row, gap: i === 0 && out.length ? px * 0.35 : 0 }));
    }
    const H = out.reduce((sum, l) => sum + l.px * 1.18 + l.gap, 0);
    const top = style.position === 'bottom' ? h * 0.86 - H : style.position === 'top' ? h * 0.13 : h / 2 - H / 2;
    let y = top, gi = 0, wi = 0;
    const glyphs = [];
    for (const l of out) {
      c.font = l.font;
      y += l.gap;
      const lh = l.px * 1.18;
      l.y = y + lh / 2;
      y += lh;
      const lw = c.measureText(l.text).width;
      l.x0 = (w - lw) / 2;
      if (l.row !== 0) continue;
      for (let i = 0; i < l.text.length; i++) {
        const ch = l.text[i];
        if (ch === ' ') { wi++; continue; }
        glyphs.push({ ch, x: l.x0 + c.measureText(l.text.slice(0, i)).width, cw: c.measureText(ch).width, y: l.y, px: l.px, font: l.font, gi: gi++, wi });
      }
      wi++;
    }
    const main = out.filter((l) => l.row === 0);
    const mainTop = main.length ? main[0].y - main[0].px * 0.59 : top;
    const mainH = main.length ? main[main.length - 1].y + main[main.length - 1].px * 0.59 - mainTop : 0;
    const L = { lines: out, glyphs, top: mainTop, H: mainH, words: wi };
    if (layoutCache.size > 200) layoutCache.clear();
    layoutCache.set(key, L);
    return L;
  }

  function chromeFill(c, y, px) {
    const g = c.createLinearGradient(0, y - px * 0.45, 0, y + px * 0.45);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.42, '#d4d9df'); g.addColorStop(0.5, '#5d646d');
    g.addColorStop(0.72, '#e6eaee'); g.addColorStop(1, '#7d848d');
    return g;
  }

  function drawLines(c, lines, dx, dy, col, alpha, main) {
    c.globalAlpha = alpha;
    for (const l of lines) {
      c.font = l.font;
      c.shadowBlur = main ? l.px * 0.5 * style.glow : 0;
      if (main && style.outline) { c.lineWidth = l.px * 0.09; c.strokeStyle = 'rgba(0,0,0,.85)'; c.strokeText(l.text, l.x0 + dx, l.y + dy); }
      c.fillStyle = main && style.chrome && col === style.color ? chromeFill(c, l.y + dy, l.px) : col;
      c.fillText(l.text, l.x0 + dx, l.y + dy);
    }
  }

  // The upcoming line: small and quiet, no animation.
  function drawNext(c, L, alpha) {
    const lines = L.lines.filter((l) => l.row === 1);
    if (!lines.length) return;
    c.save();
    c.textBaseline = 'middle'; c.textAlign = 'left'; c.lineJoin = 'round';
    c.shadowColor = 'rgba(0,0,0,.9)';
    c.globalAlpha = alpha * 0.6;
    for (const l of lines) {
      c.font = l.font;
      c.shadowBlur = l.px * 0.3;
      if (style.outline) { c.lineWidth = l.px * 0.09; c.strokeStyle = 'rgba(0,0,0,.85)'; c.strokeText(l.text, l.x0, l.y); }
      c.fillStyle = style.color;
      c.fillText(l.text, l.x0, l.y);
    }
    c.restore();
  }

  let shake = 0; // screen shake after a slam, fades out
  let lastSlam = -1;

  // lt: seconds since the line started; dur: how long it stays; t: song time
  function drawBlock(c, L, lt, dur, w, h, t, uid) {
    const s = h / 720, am = style.anim, n = L.glyphs.length || 1;
    const outK = clamp((dur - lt) / Math.min(0.35, dur * 0.25));
    const mainLines = L.lines.filter((l) => l.row === 0);
    c.save();
    c.textBaseline = 'middle'; c.textAlign = 'left'; c.shadowColor = style.glowColor; c.lineJoin = 'round';
    if (am === 'none') { drawLines(c, mainLines, 0, 0, style.color, outK, true); c.restore(); return; }
    if (am === 'glitch') {
      const fr = Math.floor(t * 14), intro = clamp(1 - lt / 0.5), spike = hs(fr) > 0.93 ? 0.6 : 0, g = Math.max(intro, spike, 1 - outK);
      let al = outK;
      if (intro > 0 && hs(Math.floor(lt * 40) + 7) < 0.4 * intro) al *= 0.25;
      if (g > 0) {
        c.globalCompositeOperation = 'lighter';
        const o = g * 14 * s;
        drawLines(c, mainLines, -o, 0, '#ff003c', al * 0.8, false);
        drawLines(c, mainLines, o, 0, '#00dcff', al * 0.7, false);
        c.globalCompositeOperation = 'source-over';
      }
      drawLines(c, mainLines, 0, 0, style.color, al, true);
      if (g > 0.05) {
        const f2 = Math.floor(t * 20);
        for (let b = 0; b < 4; b++) {
          const y = L.top + hs(b + f2) * L.H, bh = (6 + hs(b * 3 + f2) * 26) * s;
          c.save(); c.beginPath(); c.rect(0, y, w, bh); c.clip();
          drawLines(c, mainLines, (hs(b + 9 + f2) - 0.5) * 70 * s * g, 0, style.color, al, false);
          c.restore();
        }
      }
      c.restore();
      return;
    }
    if (am === 'slam' && style.shake && lt >= 0.15 && lt < 0.5 && lastSlam !== uid) { lastSlam = uid; shake = 1; }
    const cx = w / 2, cy = L.top + L.H / 2;
    let last = null;
    const span = Math.min(dur * 0.6, n * 0.045), stag = Math.min(0.05, dur * 0.5 / n), wspan = Math.min(dur * 0.6, L.words * 0.32);
    for (const g of L.glyphs) {
      let al = 1, dx = 0, dy = 0, sc = 1, rot = 0, col = style.color, p;
      switch (am) {
        case 'fade': p = easeOut(clamp(lt / 0.6)); al = p; dy = (1 - p) * 24 * s; break;
        case 'slam':
          p = clamp(lt / 0.16); sc = 1 + 1.8 * (1 - easeOut(p)); al = clamp(lt / 0.06);
          if (lt < 0.12) col = '#ffffff';
          if (outK < 1) sc *= 1 + (1 - outK) * 0.35;
          dx = (g.x + g.cw / 2 - cx) * (sc - 1); dy = (g.y - cy) * (sc - 1);
          break;
        case 'burn': {
          const l2 = lt - g.gi * stag; p = clamp(l2 / 0.25);
          if (p <= 0) continue;
          al = p; sc = 1 + 0.4 * (1 - easeOut(p)); col = mix(style.glowColor, style.color, clamp(l2 / 0.8)); dy = -(1 - p) * 8 * s;
          break;
        }
        case 'shatter': {
          p = easeOut(clamp(lt / 0.75));
          const r1 = hs(g.gi + 1), r2 = hs(g.gi + 77), q = (1 - outK) ** 2;
          dx = (r1 - 0.5) * w * 0.7 * (1 - p) + (r2 - 0.5) * w * 0.5 * q;
          dy = (r2 - 0.5) * h * 0.7 * (1 - p) + (r1 - 0.5) * h * 0.5 * q;
          rot = (r1 - 0.5) * 6 * (1 - p) + (r2 - 0.5) * 4 * q; al = p;
          break;
        }
        case 'words': {
          p = clamp((lt - g.wi * wspan / Math.max(1, L.words)) / 0.12);
          if (p <= 0) continue;
          sc = 1 + 0.6 * (1 - easeOut(p)); dy = (1 - easeOut(p)) * -10 * s;
          break;
        }
        case 'type': if (g.gi >= lt / Math.max(span, 0.01) * n) continue; break;
      }
      if (am !== 'shatter') al *= outK;
      if (al <= 0.005) continue;
      c.save();
      c.globalAlpha = al;
      c.translate(g.x + g.cw / 2 + dx, g.y + dy);
      if (rot) c.rotate(rot);
      if (sc !== 1) c.scale(sc, sc);
      c.font = g.font;
      c.shadowBlur = g.px * 0.5 * style.glow * sc;
      if (style.outline) { c.lineWidth = g.px * 0.09; c.strokeStyle = 'rgba(0,0,0,.85)'; c.strokeText(g.ch, -g.cw / 2, 0); }
      c.fillStyle = style.chrome && col === style.color ? chromeFill(c, 0, g.px) : col;
      c.fillText(g.ch, -g.cw / 2, 0);
      c.restore();
      last = g;
    }
    if (am === 'type' && last && (lt < span + 0.2 || Math.floor(t * 3) % 2)) {
      c.globalAlpha = outK; c.shadowBlur = 0; c.fillStyle = style.glowColor;
      c.fillRect(last.x + last.cw + 4 * s, last.y - last.px * 0.38, last.px * 0.42, last.px * 0.76);
    }
    c.restore();
  }

  // ---------- overlay ----------

  let host = null, canvas = null, ctx2d = null;
  let raf = 0, lastFrame = 0;

  function makeOverlay() {
    host = document.createElement('div');
    host.setAttribute('data-slomo-lyrics', '');
    host.style.cssText = 'position:absolute;z-index:2147483000;pointer-events:none;left:0;top:0;width:0;height:0;';
    const root = host.attachShadow({ mode: 'closed' });
    canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
    root.append(canvas);
    ctx2d = canvas.getContext('2d');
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
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.max(1, Math.round(v.width * dpr)), ch = Math.max(1, Math.round(v.height * dpr));
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  }

  // Once per animation frame (the overlay and the recorder may both draw).
  function tick(now) {
    if (now === lastFrame) return;
    const dt = Math.min(0.1, (now - (lastFrame || now)) / 1000);
    lastFrame = now;
    shake *= Math.exp(-dt * 9);
  }

  function draw(now) {
    tick(now);
    const c = ctx2d, w = canvas.width, h = canvas.height;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, w, h);
    drawLyrics(c, w, h);
  }

  // The lyrics (and the dimming behind them) for this moment, onto any canvas.
  function drawLyrics(c, w, h) {
    if (style.dim > 0) { c.fillStyle = `rgba(0,0,0,${clamp(style.dim / 100, 0, 0.9)})`; c.fillRect(0, 0, w, h); }

    const t = lyricTime();
    const i = lineAt(t);
    const rows = [];
    let lt = 0, dur = 0;
    if (i >= 0) {
      const line = doc.lines[i];
      const n = nextTimedLine(i);
      const end = n >= 0 ? Math.min(doc.lines[n].t, line.t + 12) : line.t + 12;
      lt = t - line.t;
      dur = Math.max(0.3, end - line.t);
      if (lt < dur && line.text.trim()) rows.push({ text: line.text, scale: 1, row: 0 });
      if (style.showNext && n >= 0 && doc.lines[n].text.trim()) rows.push({ text: doc.lines[n].text, scale: 0.55, row: 1 });
    } else {
      // before the first line: show it as "coming up" for a few seconds
      const n = nextTimedLine(-1);
      if (style.showNext && n >= 0 && doc.lines[n].t - t < 4) rows.push({ text: doc.lines[n].text, scale: 0.55, row: 1 });
    }
    if (rows.length) {
      ensureFont(style.font);
      const L = layout(c, rows, w, h);
      c.save();
      const amount = shake * 7 * (h / 720);
      if (amount > 0.3) c.translate((Math.random() - 0.5) * amount, (Math.random() - 0.5) * amount);
      if (rows[0].row === 0) drawBlock(c, L, lt, dur, w, h, t, i);
      drawNext(c, L, 1);
      c.restore();
    }
  }

  // For the lyric video recorder (recorder.js): the same picture as on screen.
  const showing = () => !!(doc && style.show && page.enabled() && doc.lines.some((l) => l.t != null));
  KS.lyrics = {
    showing,
    drawOnto(c, w, h, now) {
      if (!showing()) return;
      tick(now);
      drawLyrics(c, w, h);
    },
    // a file name for the video: "Artist - Song"
    title() {
      const m = doc && doc.meta;
      if (m && m.artist && m.track) return `${m.artist} - ${m.track}`;
      return (mediaInfo().title || mediaInfo().pageTitle || 'SloMo video')
        .replace(/\s*[-|]\s*YouTube\s*$/i, '')
        .replace(/\.(mp4|m4v|mov|mkv|webm|avi|mp3|m4a|wav|flac|ogg|opus|aac)$/i, ''); // a file's extension
    },
  };

  function loop(now) {
    raf = 0;
    if (!wanted()) return;
    draw(now);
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
    if (styleChanged) { ensureFont(style.font); layoutCache.clear(); }
    place();
    if (!placeTimer) placeTimer = setInterval(() => (wanted() ? place() : render(false)), 250);
    if (!raf) raf = requestAnimationFrame(loop);
  }

  // A font you added was replaced or removed: load it again next time.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const k of Object.keys(changes)) {
      if (k.startsWith('lyricsFont:')) { delete fontState[k.slice(11)]; fontsVersion++; }
    }
  });

  window.addEventListener('resize', () => host && wanted() && place());
  document.addEventListener('fullscreenchange', () => host && wanted() && place());
  // the video started (e.g. YouTube loaded the next one): make sure we're shown
  document.addEventListener('play', () => setTimeout(() => render(false), 0), true);

  if (page.songKey()) loadDoc();
})();
