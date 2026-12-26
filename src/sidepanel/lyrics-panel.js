// The side panel's Lyrics tab. sidepanel.js owns the connection to the page;
// we get its state through 'slomo-state' events and talk through
// window.SloMoPanel.send().

import { parseLyrics, toLrc, guessSong, searchLyrics, formatLrcTime } from '../shared/lyrics-util.js';

const $ = (id) => document.getElementById(id);
const panel = () => window.SloMoPanel;

let ly = null; // lyrics summary from the page
let lines = []; // all lines (fetched when the version changes)
let linesVersion = -1;
let songKey = null;
let editIndex = null; // the line being re-timed (Lines list)
let guessedFor = null; // song the Find boxes were filled in for
let showFind = false; // "Find other" / "Edit" opened while lyrics exist
let showPaste = false;
let renderedList = '';

const { FONTS, ANIMS, DEFAULT_STYLE, LOOKS } = globalThis.SloMoLooks;
let style = { ...DEFAULT_STYLE };
let customFonts = []; // names of fonts you added

const send = (msg) => panel().send(msg);

function fmt(t) {
  if (t == null) return '\u2013:\u2013\u2013';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

// ---------- following the page ----------

window.addEventListener('slomo-state', (e) => {
  const st = e.detail;
  if (!st || !st.lyrics) {
    ly = null;
    // the page is running a SloMo from before lyrics existed
    if (st) $('lyricsStatus').textContent = 'Lyrics can\u2019t reach this tab yet: reload the tab (see the message at the top).';
    return;
  }
  if (st.key !== songKey) {
    songKey = st.key;
    editIndex = null;
    showFind = showPaste = false;
    $('findResults').textContent = '';
    $('findStatus').hidden = true;
    $('pasteText').value = '';
    linesVersion = -1;
    renderedList = '';
  }
  ly = st.lyrics;
  if (ly.lines) {
    lines = ly.lines;
    linesVersion = ly.version;
    renderedList = '';
  } else if (ly.version !== linesVersion && panel().tab === 'lyrics') {
    linesVersion = ly.version; // ask once; the answer arrives with the lines
    send({ type: 'lyricsGet' });
  }
  if (panel().tab === 'lyrics') render(st);
});

window.addEventListener('slomo-tab', (e) => {
  if (e.detail === 'lyrics' && panel().state) {
    linesVersion = -1;
    send({ type: 'lyricsGet' });
  }
});

// ---------- rendering ----------

function render(st) {
  const has = ly.has;
  const synced = ly.synced;

  // status line
  let status = 'No lyrics for this song yet. Find them below, or paste your own.';
  if (has) {
    const name = ly.meta && (ly.meta.track || ly.meta.artist)
      ? `${ly.meta.artist || ''}${ly.meta.artist && ly.meta.track ? ' \u2013 ' : ''}${ly.meta.track || ''}`
      : 'Your lyrics';
    const from = ly.source === 'lrclib' ? 'from LRCLIB' : 'added by you';
    status = synced === ly.count
      ? `${name}, ${from}. All ${ly.count} lines synced.`
      : `${name}, ${from}. ${synced} of ${ly.count} lines synced.`;
  }
  $('lyricsStatus').textContent = status;
  $('lyricsActions').hidden = !has;

  // find / paste: always when there are no lyrics, on request otherwise
  $('lyricsFind').hidden = has && !showFind;
  $('lyricsPaste').hidden = has && !showPaste;
  if (guessedFor !== songKey && ly.mediaInfo) {
    guessedFor = songKey;
    const guess = guessSong(ly.mediaInfo);
    $('findArtist').value = (ly.meta && ly.meta.artist) || guess.artist;
    $('findTrack').value = (ly.meta && ly.meta.track) || guess.track;
  }

  // sync
  $('lyricsSync').hidden = !has;
  const tapping = has && ly.tapIndex != null;
  $('syncActive').hidden = !tapping;
  $('syncIdle').hidden = tapping;
  if (tapping && lines.length) {
    const line = lines[ly.tapIndex];
    $('tapLine').textContent = line ? line.text || '(instrumental break)' : '';
    const after = lines[ly.tapIndex + 1];
    $('tapAfter').textContent = after ? `then: ${after.text}` : 'last line';
  }

  // timing
  $('lyricsTiming').hidden = !has || synced === 0;
  $('offsetValue').textContent = `${ly.offset > 0 ? '+' : ''}${ly.offset.toFixed(1)} s`;

  // lines
  $('lyricsLines').hidden = !has;
  $('linesHint').textContent = tapping ? 'Click a line to sync from there' : 'Click a line to jump there and change its time';
  renderLines();
  highlightLines(st);
  showRetime();
}

// ---------- changing one line's time ----------


// "1:23.45", "83.4" -> seconds
function parseTime(text) {
  const m = String(text).trim().match(/^(?:(\d+):)?(\d+(?:[.,]\d*)?)$/);
  if (!m) return null;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2].replace(',', '.'));
}

function showRetime() {
  const box = $('retime');
  const line = editIndex != null && ly && ly.tapIndex == null ? lines[editIndex] : null;
  box.hidden = !line;
  if (!line) return;
  $('retimeLine').textContent = `Line ${editIndex + 1}: ${line.text || '\u266A'}`;
  if (document.activeElement !== $('retimeTime')) $('retimeTime').value = line.t == null ? '' : fmt(line.t);
  for (const b of document.querySelectorAll('[data-retime]')) b.disabled = line.t == null;
  $('retimeUndo').disabled = !ly.canUndoRetime;
}

const retime = (fields) => editIndex != null && send({ type: 'lyricsRetime', index: editIndex, ripple: $('retimeRipple').checked, ...fields });
for (const b of document.querySelectorAll('[data-retime]')) b.addEventListener('click', () => retime({ delta: Number(b.dataset.retime) }));
$('retimeNow').addEventListener('click', () => retime({ t: 'now' }));
$('retimeUndo').addEventListener('click', () => send({ type: 'lyricsRetimeUndo' }));
$('retimeClose').addEventListener('click', () => { editIndex = null; showRetime(); lastHighlight = null; highlightLines(); });
$('retimeTime').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') e.target.blur();
  if (e.key === 'Escape') { e.target.value = ''; e.target.blur(); }
});
$('retimeTime').addEventListener('change', (e) => {
  const t = parseTime(e.target.value);
  if (t != null) retime({ t });
  else showRetime();
});

function renderLines() {
  const key = `${linesVersion}:${songKey}`;
  if (key === renderedList) return;
  renderedList = key;
  const list = $('lineList');
  list.textContent = '';
  lines.forEach((line, i) => {
    const li = document.createElement('li');
    li.dataset.index = i;
    const time = document.createElement('span');
    time.className = 'lt';
    time.textContent = fmt(line.t);
    const text = document.createElement('span');
    text.className = 'tx';
    text.textContent = line.text || '\u266A';
    li.append(time, text);
    li.addEventListener('click', () => {
      if (ly.tapIndex != null) { send({ type: 'lyricsSyncFrom', index: i }); return; }
      editIndex = i;
      showRetime();
      // jump a moment before the line so you hear it come in
      if (lines[i].t != null) send({ type: 'transport', action: 'seek', value: Math.max(0, lines[i].t + (ly.offset || 0) - 1) });
    });
    list.append(li);
  });
}

let lastHighlight = null;
function highlightLines() {
  const list = $('lineList');
  const cur = ly.current;
  const tap = ly.tapIndex;
  const sig = `${cur}:${tap}:${renderedList}:${editIndex}`;
  if (sig === lastHighlight) return;
  lastHighlight = sig;
  for (const li of list.children) {
    const i = Number(li.dataset.index);
    li.classList.toggle('sel', i === editIndex);
    li.classList.toggle('current', i === cur && tap == null);
    li.classList.toggle('tap', i === tap);
  }
  const focus = list.querySelector(tap != null ? '.tap' : '.current');
  if (focus) {
    const top = focus.offsetTop - list.offsetTop - list.clientHeight / 2 + focus.clientHeight / 2;
    list.scrollTo({ top, behavior: 'smooth' });
  }
}

// ---------- finding lyrics ----------

async function search() {
  const artist = $('findArtist').value.trim();
  const track = $('findTrack').value.trim();
  if (!artist && !track) return;
  const status = $('findStatus');
  const results = $('findResults');
  status.hidden = false;
  status.textContent = 'Searching\u2026';
  results.textContent = '';
  let found;
  try {
    const st = panel().state;
    found = await searchLyrics({ artist, track, duration: st ? st.duration : 0 });
  } catch (err) {
    status.textContent = `Couldn't reach LRCLIB (${err.message}). Check your internet connection. If you just updated SloMo, click its reload arrow in chrome://extensions first.`;
    return;
  }
  if (!found.length) {
    status.textContent = 'No lyrics found. Try a shorter song name, check the spelling, or paste your own below.';
    return;
  }
  status.textContent = `${found.length} found. Synced ones (with timing) are listed first.`;
  const videoLength = panel().state ? panel().state.duration : 0;
  for (const r of found) {
    const li = document.createElement('li');
    const info = document.createElement('div');
    info.className = 'ri';
    const title = document.createElement('div');
    title.className = 'rt';
    title.textContent = `${r.track} \u2013 ${r.artist}`;
    const sub = document.createElement('div');
    sub.className = 'rs';
    const len = r.duration ? `${Math.floor(r.duration / 60)}:${String(Math.round(r.duration % 60)).padStart(2, '0')}` : '';
    const diff = videoLength && r.duration ? Math.round(r.duration - videoLength) : null;
    const diffText = diff == null || Math.abs(diff) < 3 ? '' : ` (${diff > 0 ? '+' : ''}${diff}s vs video)`;
    sub.textContent = [r.album, len + diffText, r.synced ? 'Synced' : 'Text only'].filter(Boolean).join(' \u00b7 ');
    info.append(title, sub);
    const use = document.createElement('button');
    use.textContent = 'Use';
    use.className = r.synced ? 'primary' : '';
    use.addEventListener('click', () => {
      const parsed = parseLyrics(r.syncedText || r.plainText);
      send({
        type: 'lyricsSave',
        doc: {
          lines: parsed.lines,
          source: 'lrclib',
          meta: { artist: r.artist, track: r.track, album: r.album, lrclibId: r.id },
          offset: parsed.offset,
        },
      });
      showFind = false;
      results.textContent = '';
      status.hidden = true;
    });
    li.append(info, use);
    results.append(li);
  }
}

$('findGo').addEventListener('click', search);
for (const id of ['findArtist', 'findTrack']) {
  $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
}

// ---------- your own lyrics ----------

function saveText(text) {
  const parsed = parseLyrics(text);
  if (!parsed.lines.length) return;
  send({
    type: 'lyricsSave',
    doc: {
      lines: parsed.lines,
      source: 'manual',
      meta: {
        artist: parsed.meta.ar || $('findArtist').value.trim(),
        track: parsed.meta.ti || $('findTrack').value.trim(),
      },
      offset: parsed.offset,
    },
  });
  showPaste = false;
  $('pasteText').value = '';
}
$('pasteSave').addEventListener('click', () => saveText($('pasteText').value));
$('loadLrc').addEventListener('click', () => $('lrcFile').click());
$('lrcFile').addEventListener('change', async () => {
  const file = $('lrcFile').files[0];
  if (file) saveText(await file.text());
  $('lrcFile').value = '';
});

// ---------- actions on existing lyrics ----------

$('lyricsFindOther').addEventListener('click', () => { showFind = !showFind; showPaste = false; });
$('lyricsEdit').addEventListener('click', () => {
  showPaste = !showPaste;
  showFind = false;
  if (showPaste) {
    // synced lines as LRC, so the timing survives editing
    const allTimed = lines.every((l) => l.t != null);
    $('pasteText').value = allTimed
      ? lines.map((l) => `[${formatLrcTime(l.t)}]${l.text}`).join('\n')
      : lines.map((l) => l.text).join('\n');
  }
});
$('lyricsExport').addEventListener('click', () => {
  const meta = (ly && ly.meta) || {};
  const blob = new Blob([toLrc(lines, meta, ly ? ly.offset : 0)], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const name = [meta.artist, meta.track].filter(Boolean).join(' - ') || 'lyrics';
  a.download = `${name.replace(/[\\/:*?"<>|]/g, '')}.lrc`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
let removeArmed = null;
$('lyricsRemove').addEventListener('click', () => {
  const btn = $('lyricsRemove');
  if (removeArmed) {
    clearTimeout(removeArmed);
    removeArmed = null;
    btn.textContent = 'Remove';
    send({ type: 'lyricsClear' });
    return;
  }
  btn.textContent = 'Click again to remove';
  removeArmed = setTimeout(() => { removeArmed = null; btn.textContent = 'Remove'; }, 3000);
});

// ---------- sync ----------

$('syncStart').addEventListener('click', () => send({ type: 'lyricsSyncFrom', index: 0 }));
$('tapBtn').addEventListener('click', () => send({ type: 'lyricsTap' }));
$('tapUndo').addEventListener('click', () => send({ type: 'lyricsUndo' }));
$('tapStop').addEventListener('click', () => send({ type: 'lyricsStopSync' }));
document.addEventListener('keydown', (e) => {
  if (panel().tab !== 'lyrics' || !ly || ly.tapIndex == null) return;
  if (e.target.closest('input, textarea, select')) return;
  if (e.code === 'Space' || e.key === 'Enter') {
    e.preventDefault();
    send({ type: 'lyricsTap' });
  } else if (e.key === 'Backspace') {
    e.preventDefault();
    send({ type: 'lyricsUndo' });
  }
});

for (const b of document.querySelectorAll('[data-offset]')) {
  b.addEventListener('click', () => ly && send({ type: 'lyricsOffset', value: ly.offset + Number(b.dataset.offset) }));
}
$('offsetReset').addEventListener('click', () => send({ type: 'lyricsOffset', value: 0 }));

// ---------- look ----------

const readStyle = (saved) => (saved && saved.styleVersion === DEFAULT_STYLE.styleVersion
  ? { ...DEFAULT_STYLE, ...saved } : { ...DEFAULT_STYLE, show: saved ? saved.show !== false : true });

// Show each font button in its own font.
const panelFonts = {};
function previewFont(name) {
  if (panelFonts[name]) return;
  const f = FONTS.find((x) => x.name === name);
  const bytes = f
    ? fetch(chrome.runtime.getURL(f.file)).then((r) => r.arrayBuffer())
    : chrome.storage.local.get('lyricsFont:' + name).then((got) => b64ToBytes(got['lyricsFont:' + name]));
  panelFonts[name] = bytes
    .then((buf) => new FontFace(`SloMo ${name}`, buf, f && f.variable ? { weight: '100 900' } : {}).load())
    .then((face) => document.fonts.add(face))
    .catch(() => {});
}

function b64ToBytes(b64) {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
}
function bytesToB64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function buildButtons() {
  $('lookButtons').replaceChildren(...LOOKS.map((look) => {
    const b = document.createElement('button');
    b.textContent = look.name;
    b.dataset.look = look.name;
    previewFont(look.set.font);
    b.style.fontFamily = `"SloMo ${look.set.font}", system-ui, sans-serif`;
    b.style.fontSize = '15px';
    b.addEventListener('click', () => setStyle({ ...look.set }));
    return b;
  }));
  const fontButton = (name, label, custom) => {
    const b = document.createElement('button');
    b.dataset.font = name;
    b.title = label;
    const text = document.createElement('span');
    text.textContent = label;
    b.append(text);
    const f = FONTS.find((x) => x.name === name);
    b.style.fontFamily = `"SloMo ${name}", system-ui, sans-serif`;
    if (f && f.weight) b.style.fontWeight = f.weight;
    previewFont(name);
    if (custom) {
      const x = document.createElement('span');
      x.className = 'remove';
      x.textContent = '\u00d7';
      x.title = `Remove ${name}`;
      x.addEventListener('click', (e) => { e.stopPropagation(); removeFont(name); });
      b.append(x);
    }
    b.addEventListener('click', () => setStyle({ font: name }));
    return b;
  };
  $('fontButtons').replaceChildren(
    ...FONTS.map((f) => fontButton(f.name, f.label || f.name, false)),
    ...customFonts.map((name) => fontButton(name, name, true)),
  );
  $('animButtons').replaceChildren(...ANIMS.map(([id, label]) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.dataset.anim = id;
    b.addEventListener('click', () => setStyle({ anim: id }));
    return b;
  }));
  showStyle();
}

function showStyle() {
  $('lyricsShow').checked = style.show;
  const lookOn = LOOKS.find((l) => Object.entries(l.set).every(([k, v]) => style[k] === v));
  for (const b of document.querySelectorAll('[data-look]')) b.classList.toggle('on', !!lookOn && b.dataset.look === lookOn.name);
  for (const b of document.querySelectorAll('[data-font]')) b.classList.toggle('on', b.dataset.font === style.font);
  for (const b of document.querySelectorAll('[data-anim]')) b.classList.toggle('on', b.dataset.anim === style.anim);
  for (const b of document.querySelectorAll('[data-pos]')) b.classList.toggle('on', b.dataset.pos === style.position);
  panel().setValue($('lyrSize'), style.size);
  $('lyrSizeValue').textContent = `${style.size}%`;
  panel().setValue($('lyrDim'), style.dim);
  $('lyrDimValue').textContent = `${style.dim}%`;
  panel().setValue($('lyrGlow'), style.glow);
  $('lyrGlowValue').textContent = `${Math.round(style.glow * 100)}%`;
  if (document.activeElement !== $('lyrColor')) $('lyrColor').value = style.color;
  if (document.activeElement !== $('lyrGlowColor')) $('lyrGlowColor').value = style.glowColor;
  $('lyrOutline').checked = style.outline;
  $('lyrCaps').checked = style.caps;
  $('lyrChrome').checked = style.chrome;
  $('lyrShake').checked = style.shake;
  $('lyrShake').disabled = style.anim !== 'slam';
  $('lyrNext').checked = style.showNext;
}

let saveTimer = null;
function setStyle(patch) {
  style = { ...style, ...patch };
  showStyle();
  // colour pickers and sliders fire many times a second: save at most ~12x/s
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => chrome.storage.local.set({ lyricsStyle: style }), 80);
}

chrome.storage.local.get(['lyricsStyle', 'lyricsFonts']).then((got) => {
  style = readStyle(got.lyricsStyle);
  customFonts = got.lyricsFonts || [];
  buildButtons();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.lyricsFonts) { customFonts = changes.lyricsFonts.newValue || []; buildButtons(); }
});

// ---------- your own fonts ----------

function fontStatus(text) {
  $('fontStatus').hidden = !text;
  $('fontStatus').textContent = text || '';
}

$('addFont').addEventListener('click', () => $('fontFile').click());
$('fontFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const name = file.name.replace(/\.(ttf|otf|woff2?)$/i, '').replace(/[^\w \-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'My font';
  try {
    const buf = await file.arrayBuffer();
    if (buf.byteLength > 8 * 1024 * 1024) throw new Error('That font file is over 8 MB.');
    // check it's really a font before keeping it
    await new FontFace(`SloMo ${name}`, buf).load().then((face) => document.fonts.add(face));
    panelFonts[name] = Promise.resolve();
    await chrome.storage.local.set({
      ['lyricsFont:' + name]: bytesToB64(buf),
      lyricsFonts: [...customFonts.filter((n) => n !== name), name],
    });
    setStyle({ font: name });
    fontStatus(`Added "${name}".`);
  } catch (err) {
    fontStatus(err && err.message && err.message.includes('8 MB') ? err.message : 'That file could not be read as a font. Try a .ttf, .otf or .woff file.');
  }
});

async function removeFont(name) {
  await chrome.storage.local.remove('lyricsFont:' + name);
  await chrome.storage.local.set({ lyricsFonts: customFonts.filter((n) => n !== name) });
  if (style.font === name) setStyle({ font: DEFAULT_STYLE.font });
  fontStatus(`Removed "${name}".`);
}

// ---------- look controls ----------

$('lyricsShow').addEventListener('change', (e) => setStyle({ show: e.target.checked }));
$('lookReset').addEventListener('click', () => setStyle({ ...DEFAULT_STYLE, show: style.show }));
for (const b of document.querySelectorAll('[data-pos]')) b.addEventListener('click', () => setStyle({ position: b.dataset.pos }));
$('lyrSize').addEventListener('input', (e) => { setStyle({ size: Number(e.target.value) }); });
$('lyrDim').addEventListener('input', (e) => setStyle({ dim: Number(e.target.value) }));
$('lyrGlow').addEventListener('input', (e) => setStyle({ glow: Number(e.target.value) }));
$('lyrColor').addEventListener('input', (e) => setStyle({ color: e.target.value }));
$('lyrGlowColor').addEventListener('input', (e) => setStyle({ glowColor: e.target.value }));
$('lyrOutline').addEventListener('change', (e) => setStyle({ outline: e.target.checked }));
$('lyrCaps').addEventListener('change', (e) => setStyle({ caps: e.target.checked }));
$('lyrChrome').addEventListener('change', (e) => setStyle({ chrome: e.target.checked }));
$('lyrShake').addEventListener('change', (e) => setStyle({ shake: e.target.checked }));
$('lyrNext').addEventListener('change', (e) => setStyle({ showNext: e.target.checked }));

// ---------- make a video ----------

let recMode = 'song';
for (const b of document.querySelectorAll('[data-rec]')) {
  b.addEventListener('click', () => {
    recMode = b.dataset.rec;
    for (const x of document.querySelectorAll('[data-rec]')) x.classList.toggle('on', x === b);
  });
}
let recState = 'idle';
$('recGo').addEventListener('click', () => {
  if (recState === 'recording') send({ type: 'recordStop' });
  else if (recState === 'idle') send({ type: 'recordStart', mode: recMode });
});

window.addEventListener('slomo-state', (e) => {
  const st = e.detail;
  const r = st && st.recording;
  if (!r) return;
  recState = r.state;
  const go = $('recGo');
  go.disabled = r.state === 'starting' || r.state === 'saving';
  go.classList.toggle('recording', r.state === 'recording');
  go.textContent = r.state === 'recording' ? '\u25a0 Stop and save' : r.state === 'saving' ? 'Saving\u2026' : r.state === 'starting' ? 'Starting\u2026' : '\u25cf Record';
  $('recFormat').textContent = r.format ? `${r.format.toUpperCase()} file` : '';
  $('recLive').hidden = r.state !== 'recording';
  if (r.state === 'recording') {
    $('recTime').textContent = r.length ? `${fmt(r.position)} / ${fmt(r.length)}` : fmt(r.position);
    $('recProgress').style.width = r.length ? `${Math.min(100, (r.position / r.length) * 100)}%` : '0';
    $('recSize').textContent = r.bytes ? `${Math.round(r.bytes / 1e6)} MB` : '';
  }
  let msg = r.message, warn = false;
  if (r.state === 'recording' && r.hidden) { msg = 'The video\u2019s tab is hidden, so the recording has paused its picture. Switch back to that tab.'; warn = true; }
  $('recStatus').hidden = !msg;
  $('recStatus').textContent = msg || '';
  $('recStatus').classList.toggle('warn', warn || (!!msg && !/^Saved/.test(msg)));
});
