import { sendToTab, activeTab } from '../shared/messaging.js';

const $ = (id) => document.getElementById(id);
let tabId = null;
let st = null; // last state from the page
let view = null; // the zoomed part of the loop timeline, { start, end } in seconds (null = whole song)
let viewFor = null; // the song that view belongs to
let busy = false; // a request is in flight
let dragging = null; // 'a' or 'b' while a loop handle is dragged
let dragTime = null;
let renderedLoops = '';
let tab = 'controls'; // which tab is showing: 'controls' or 'lyrics'

// ---------- talking to the page ----------

async function request(msg) {
  const tab = await activeTab();
  tabId = tab ? tab.id : null;
  if (tabId == null) return null;
  return sendToTab(tabId, msg);
}

async function refresh() {
  if (busy) return;
  busy = true;
  try {
    render(await request({ type: 'getState' }));
  } finally {
    busy = false;
  }
}

async function set(patch) {
  render(await request({ type: 'set', patch }));
}

async function transport(action, value) {
  render(await request({ type: 'transport', action, value }));
}

setInterval(refresh, 250);
chrome.tabs.onActivated.addListener(() => { renderedLoops = ''; refresh(); });
chrome.tabs.onUpdated.addListener((id, info) => {
  if (id === tabId && info.status === 'complete') refresh();
});
refresh();

// ---------- formatting ----------

function fmtTime(t, decimals = 0) {
  if (t == null || !Number.isFinite(t)) return '\u2013';
  const sign = t < 0 ? '-' : '';
  t = Math.abs(t);
  const m = Math.floor(t / 60);
  const sec = t - m * 60;
  const secText = decimals ? sec.toFixed(decimals).padStart(3 + decimals, '0') : String(Math.floor(sec)).padStart(2, '0');
  return `${sign}${m}:${secText}`;
}
const signed = (n) => (n > 0 ? '+' + n : String(n));
const formantText = (n) => (n === 0 ? 'Natural' : signed(n));

const VERSION = `SloMo v${chrome.runtime.getManifest().version}`;
const ENGINE_NAMES = { rubberband: 'Rubber Band engine', signalsmith: 'Signalsmith engine', worklet: 'basic engine', script: 'basic engine (slow mode)' };
const engineLabel = (audio) => {
  if (audio.mode === 'signalsmith' && audio.choice === 'tight') return 'Signalsmith engine, tight';
  if (audio.mode !== 'rubberband' && audio.choice === 'studio' && audio.active) return `${ENGINE_NAMES[audio.mode]} (Studio couldn\u2019t start here)`;
  return ENGINE_NAMES[audio.mode];
};
$('version').textContent = VERSION;

// ---------- power switch ----------

let powerOn = true;
function showPower() {
  $('power').checked = powerOn;
  $('powerLabel').textContent = powerOn ? 'On' : 'Off';
  $('controls').classList.toggle('off', !powerOn);
  $('lyricsTab').classList.toggle('off', !powerOn);
  $('offNotice').hidden = powerOn;
}
chrome.storage.local.get('enabled').then((got) => { powerOn = got.enabled !== false; showPower(); });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.enabled) { powerOn = changes.enabled.newValue !== false; showPower(); }
});
$('power').addEventListener('change', (e) => chrome.storage.local.set({ enabled: e.target.checked }));

// ---------- pitch engine choice (shared by all tabs) ----------

function showEngineChoice(choice) {
  document.querySelectorAll('#engineButtons button').forEach((b) => b.classList.toggle('on', b.dataset.engine === (choice || 'studio')));
}
chrome.storage.local.get('engineChoice').then((got) => showEngineChoice(got.engineChoice));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.engineChoice) showEngineChoice(changes.engineChoice.newValue);
});
document.querySelectorAll('#engineButtons button').forEach((b) => b.addEventListener('click', () => {
  showEngineChoice(b.dataset.engine);
  chrome.storage.local.set({ engineChoice: b.dataset.engine });
}));

// Shared with lyrics-panel.js
window.SloMoPanel = {
  // send a message to the page and show the state it answers with
  async send(msg) {
    const res = await request(msg);
    render(res);
    return res;
  },
  get state() { return st; },
  get tab() { return tab; },
  setValue: (el, value) => setValue(el, value),
};

// Don't overwrite a control the user is touching right now.
function setValue(el, value) {
  if (el.dataset.held === '1' || document.activeElement === el) return;
  el.value = value;
}
for (const el of document.querySelectorAll('input[type=range]')) {
  el.addEventListener('pointerdown', () => { el.dataset.held = '1'; });
  el.addEventListener('pointerup', () => { el.dataset.held = '0'; el.blur(); });
}

// ---------- rendering ----------

function showTab() {
  $('playing').hidden = !st;
  $('controls').hidden = !st || tab !== 'controls';
  $('lyricsTab').hidden = !st || tab !== 'lyrics';
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
}
for (const b of document.querySelectorAll('[data-tab]')) {
  b.addEventListener('click', () => {
    tab = b.dataset.tab;
    showTab();
    window.dispatchEvent(new CustomEvent('slomo-tab', { detail: tab }));
  });
}

// ---------- half-finished updates ----------
// After pulling a new version, Chrome keeps running the old one until SloMo
// is reloaded in chrome://extensions, and pages keep the old version until
// they're reloaded. Spot both and say what to do.

const RUNNING = chrome.runtime.getManifest().version;
let onDisk = RUNNING;
fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })
  .then((r) => r.json())
  .then((m) => { onDisk = m.version; showUpdate(); })
  .catch(() => {});

function showUpdate() {
  let text = '', label = '', action = null;
  if (onDisk !== RUNNING) {
    text = `A new SloMo (v${onDisk}) is in your folder, but Chrome is still running v${RUNNING}. Reload SloMo to finish updating, then reload this tab.`;
    label = 'Open chrome://extensions';
    action = () => chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id });
  } else if (st && st.version !== RUNNING) {
    text = 'This tab is still running an older SloMo, so some features (like lyrics) won\u2019t work here yet.';
    label = 'Reload this tab';
    action = () => tabId != null && chrome.tabs.reload(tabId);
  }
  $('updateNotice').hidden = !text;
  $('updateText').textContent = text;
  $('updateAction').textContent = label;
  $('updateAction').onclick = action;
}

function render(state) {
  if (state === undefined) return;
  st = state && state.ok ? state : null;
  if (st && st.key !== viewFor) { viewFor = st.key; view = null; } // a new song: show all of it
  $('empty').hidden = !!st;
  showUpdate();
  showTab();
  $('title').textContent = st ? st.title : '';
  // the lyrics tab (lyrics-panel.js) listens for this
  window.dispatchEvent(new CustomEvent('slomo-state', { detail: st }));
  if (!st) return;
  const s = st.settings;

  // which pitch engine is running (only known once pitch/EQ has been used)
  const engine = engineLabel(st.audio);
  $('version').textContent = engine ? `${VERSION} \u00b7 ${engine}` : VERSION;

  // notice about pitch/EQ availability
  const message = st.audio.message;
  $('notice').hidden = !message;
  $('notice').textContent = message || '';

  // transport
  $('playPause').innerHTML = st.paused ? '&#9654;' : '&#10074;&#10074;';
  $('time').textContent = `${fmtTime(st.currentTime)} / ${fmtTime(st.duration)}`;

  // pitch
  $('pitchValue').textContent = signed(s.semitones);
  setValue($('cents'), s.cents);
  $('centsValue').textContent = `${signed(s.cents)} cents`;
  $('formantOn').checked = s.formantOn;
  $('formant').disabled = !s.formantOn;
  setValue($('formant'), s.formant);
  $('formantValue').textContent = s.formantOn ? formantText(s.formant) : 'Off';

  // speed
  const pct = Math.round(s.speed * 100);
  $('speedValue').textContent = `${pct}%`;
  setValue($('speed'), pct);
  for (const b of document.querySelectorAll('[data-speed]')) {
    b.classList.toggle('on', Math.abs(Number(b.dataset.speed) - s.speed) < 1e-3);
  }

  // eq
  for (const band of ['low', 'mid', 'high']) {
    setValue(document.querySelector(`[data-eq="${band}"]`), s.eq[band]);
    document.querySelector(`[data-eq-out="${band}"]`).textContent = `${signed(s.eq[band])} dB`;
  }

  renderLoop();
}

function renderLoop() {
  const s = st.settings;
  const dur = st.duration || 0;
  const a = dragging === 'a' ? dragTime : s.a;
  const b = dragging === 'b' ? dragTime : s.b;
  $('loopOn').checked = s.loopOn;
  const fine = isZoomed() && viewRange()[1] - viewRange()[0] <= 20;
  $('aTime').textContent = fmtTime(a, fine ? 2 : 1);
  $('bTime').textContent = fmtTime(b, fine ? 2 : 1);
  for (const btn of document.querySelectorAll('[data-nudge]')) {
    const step = (Number(btn.dataset.by) < 0 ? -1 : 1) * (fine ? 0.01 : 0.1);
    btn.dataset.by = String(step);
    btn.textContent = `${step < 0 ? '\u2212' : '+'}${Math.abs(step)}`;
    btn.setAttribute('aria-label', `Move ${btn.dataset.nudge.toUpperCase()} ${step < 0 ? 'back' : 'forward'} ${Math.abs(step)} seconds`);
  }

  const [v0, v1] = viewRange();
  const span = v1 - v0;
  const frac = (t) => (span > 0 ? (t - v0) / span : 0);
  const inView = (t) => t != null && t >= v0 - span * 0.001 && t <= v1 + span * 0.001;
  const pctOf = (t) => `${Math.min(100, Math.max(0, frac(t) * 100))}%`;
  $('playhead').hidden = !inView(st.currentTime);
  $('playhead').style.left = pctOf(st.currentTime);
  $('handleA').hidden = !inView(a);
  $('handleB').hidden = !inView(b);
  if (a != null) $('handleA').style.left = pctOf(a);
  if (b != null) $('handleB').style.left = pctOf(b);
  const region = $('region');
  region.hidden = a == null || b == null || Math.max(a, b) < v0 || Math.min(a, b) > v1;
  if (a != null && b != null) {
    const l = Math.max(0, frac(Math.min(a, b))), r = Math.min(1, frac(Math.max(a, b)));
    region.style.left = `${l * 100}%`;
    region.style.width = `${Math.max(0, r - l) * 100}%`;
  }
  renderZoom(dur, v0, v1, a, b);

  // saved loops: rebuild only when they change, so typing a name isn't interrupted
  const key = JSON.stringify([st.key, s.loops, s.a, s.b]);
  if (key === renderedLoops) return;
  renderedLoops = key;
  const list = $('savedLoops');
  list.textContent = '';
  for (const loop of s.loops) {
    const li = document.createElement('li');
    li.classList.toggle('active', loop.a === s.a && loop.b === s.b);

    const name = document.createElement('input');
    name.value = loop.name;
    name.setAttribute('aria-label', 'Loop name');
    name.addEventListener('change', () => {
      const loops = st.settings.loops.map((l) => (l.id === loop.id ? { ...l, name: name.value.trim() || l.name } : l));
      set({ loops });
    });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });

    const range = document.createElement('span');
    range.className = 'range';
    range.textContent = `${fmtTime(loop.a, 1)}\u2013${fmtTime(loop.b, 1)}`;

    const play = document.createElement('button');
    play.textContent = 'Use';
    play.title = 'Loop this part';
    play.addEventListener('click', () => set({ a: loop.a, b: loop.b, loopOn: true }));

    const del = document.createElement('button');
    del.textContent = '\u2715';
    del.title = 'Delete this loop';
    del.setAttribute('aria-label', `Delete ${loop.name}`);
    del.addEventListener('click', () => set({ loops: st.settings.loops.filter((l) => l.id !== loop.id) }));

    li.append(name, range, play, del);
    list.append(li);
  }
}

// ---------- controls ----------

$('playPause').addEventListener('click', () => transport('toggle'));
$('back5').addEventListener('click', () => transport('skip', -5));
$('fwd5').addEventListener('click', () => transport('skip', 5));

$('pitchUp').addEventListener('click', () => st && set({ semitones: st.settings.semitones + 1 }));
$('pitchDown').addEventListener('click', () => st && set({ semitones: st.settings.semitones - 1 }));
$('pitchReset').addEventListener('click', () => set({ semitones: 0, cents: 0, formant: 0 }));
$('formantOn').addEventListener('change', (e) => set({ formantOn: e.target.checked }));
$('formant').addEventListener('input', (e) => {
  $('formantValue').textContent = formantText(Number(e.target.value));
  set({ formant: Number(e.target.value) });
});
$('cents').addEventListener('input', (e) => {
  $('centsValue').textContent = `${signed(Number(e.target.value))} cents`;
  set({ cents: Number(e.target.value) });
});

const speedStep = (dir) => {
  if (!st) return;
  // step by 5% and land on round numbers
  const pct = Math.round(st.settings.speed * 100);
  const next = dir > 0 ? Math.floor(pct / 5) * 5 + 5 : Math.ceil(pct / 5) * 5 - 5;
  set({ speed: next / 100 });
};
$('speedUp').addEventListener('click', () => speedStep(1));
$('speedDown').addEventListener('click', () => speedStep(-1));
$('speedReset').addEventListener('click', () => set({ speed: 1 }));
$('speed').addEventListener('input', (e) => {
  $('speedValue').textContent = `${e.target.value}%`;
  set({ speed: Number(e.target.value) / 100 });
});
for (const b of document.querySelectorAll('[data-speed]')) {
  b.addEventListener('click', () => set({ speed: Number(b.dataset.speed) }));
}

for (const input of document.querySelectorAll('[data-eq]')) {
  input.addEventListener('input', () => {
    const band = input.dataset.eq;
    document.querySelector(`[data-eq-out="${band}"]`).textContent = `${signed(Number(input.value))} dB`;
    set({ eq: { [band]: Number(input.value) } });
  });
}
$('eqReset').addEventListener('click', () => set({ eq: { low: 0, mid: 0, high: 0 } }));

// loop
$('loopOn').addEventListener('change', (e) => {
  if (!st) return;
  const s = st.settings;
  if (e.target.checked && (s.a == null || s.b == null)) {
    // no loop yet: loop the next 10 seconds from here
    const a = st.currentTime;
    set({ a, b: Math.min(a + 10, st.duration || a + 10), loopOn: true });
  } else {
    set({ loopOn: e.target.checked });
  }
});
$('setA').addEventListener('click', () => set({ a: 'now' }));
$('setB').addEventListener('click', () => set({ b: 'now', loopOn: true }));
$('clearLoop').addEventListener('click', () => set({ a: null, b: null, loopOn: false }));
for (const b of document.querySelectorAll('[data-nudge]')) {
  b.addEventListener('click', () => {
    if (!st) return;
    const which = b.dataset.nudge;
    const current = st.settings[which];
    if (current == null) return;
    const value = Math.max(0, Math.round((current + Number(b.dataset.by)) * 100) / 100);
    set({ [which]: value });
  });
}
$('saveLoop').addEventListener('click', () => {
  if (!st) return;
  const s = st.settings;
  if (s.a == null || s.b == null) return;
  const loop = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: `Part ${s.loops.length + 1}`,
    a: s.a,
    b: s.b,
  };
  set({ loops: [...s.loops, loop] });
});

// ---------- timeline zoom ----------

// The part of the song the timeline shows: null = the whole song.
const MIN_SPAN = 1; // seconds: the closest you can zoom in

function viewRange() {
  const dur = st ? st.duration || 0 : 0;
  if (!view || !dur) return [0, dur];
  return [view.start, view.end];
}
const isZoomed = () => !!view && !!st && st.duration > 0;

function setView(start, end) {
  const dur = st ? st.duration || 0 : 0;
  if (!dur) { view = null; return; }
  let span = Math.max(MIN_SPAN, Math.min(dur, end - start));
  if (span >= dur * 0.999) { view = null; renderLoop(); return; }
  start = Math.max(0, Math.min(dur - span, start));
  view = { start, end: start + span };
  renderLoop();
}

function zoomBy(factor, around) {
  const [v0, v1] = viewRange();
  const center = around != null ? around : (v0 + v1) / 2;
  const span = (v1 - v0) * factor;
  const k = (center - v0) / (v1 - v0 || 1);
  setView(center - span * k, center - span * k + span);
}

// Nice tick spacing: about 4 to 10 ticks across the view.
const TICK_STEPS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
let renderedTicks = '';
function renderZoom(dur, v0, v1, a, b) {
  const zoomed = isZoomed();
  const span = v1 - v0;
  $('zoomInfo').textContent = zoomed ? `${fmtTime(v0, span < 20 ? 2 : 0)} \u2013 ${fmtTime(v1, span < 20 ? 2 : 0)}` : '';
  $('zoomAll').disabled = !zoomed;
  $('zoomOut').disabled = !zoomed;
  $('zoomIn').disabled = !dur || span <= MIN_SPAN * 1.01;
  $('zoomLoop').disabled = a == null || b == null;

  // ticks
  const tickKey = `${v0.toFixed(3)}|${v1.toFixed(3)}`;
  if (tickKey !== renderedTicks) {
    renderedTicks = tickKey;
    const ticks = $('ticks');
    ticks.textContent = '';
    if (zoomed && span > 0) {
      const step = TICK_STEPS.find((x) => span / x <= 10) || 600;
      const major = step * (step < 1 ? (step === 0.25 ? 4 : 5) : 5);
      const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
      for (let t = Math.ceil(v0 / step) * step; t <= v1 + 1e-9; t += step) {
        const tick = document.createElement('div');
        const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6 || span / step <= 5;
        tick.className = isMajor ? 'tick major' : 'tick';
        tick.style.left = `${((t - v0) / span) * 100}%`;
        if (isMajor) {
          const label = document.createElement('span');
          label.textContent = fmtTime(t, decimals);
          tick.append(label);
        }
        ticks.append(tick);
      }
    }
  }

  // overview strip: the whole song, with a box showing the zoomed part
  $('overview').hidden = !zoomed;
  if (zoomed) {
    const p = (t) => `${Math.min(100, Math.max(0, (t / dur) * 100))}%`;
    $('ovView').style.left = p(v0);
    $('ovView').style.width = `${(span / dur) * 100}%`;
    $('ovPlayhead').style.left = p(st.currentTime);
    const r = $('ovRegion');
    r.hidden = a == null || b == null;
    if (a != null && b != null) { r.style.left = p(Math.min(a, b)); r.style.width = `${(Math.abs(b - a) / dur) * 100}%`; }
  }
}

$('zoomIn').addEventListener('click', () => {
  const [v0, v1] = viewRange();
  // zoom in around the playhead when it's in view, else the middle
  const ct = st && st.currentTime;
  zoomBy(0.4, ct >= v0 && ct <= v1 ? ct : null);
});
$('zoomOut').addEventListener('click', () => zoomBy(2.5));
$('zoomAll').addEventListener('click', () => { view = null; renderLoop(); });
$('zoomLoop').addEventListener('click', () => {
  const s = st && st.settings;
  if (!s || s.a == null || s.b == null) return;
  const lo = Math.min(s.a, s.b), hi = Math.max(s.a, s.b);
  const pad = Math.max(0.5, (hi - lo) * 0.15);
  setView(lo - pad, hi + pad);
});


// timeline: click to jump, drag A/B handles, scroll to zoom
const timeline = $('timeline');
function timeAt(clientX) {
  const rect = timeline.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const [v0, v1] = viewRange();
  const t = v0 + frac * (v1 - v0);
  // finer steps when zoomed in close
  const res = v1 - v0 <= 20 ? 100 : 10;
  return Math.round(t * res) / res;
}
timeline.addEventListener('wheel', (e) => {
  if (!st || !st.duration) return;
  e.preventDefault();
  const [v0, v1] = viewRange();
  const horizontal = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
  if (horizontal) {
    if (!isZoomed()) return;
    const d = (e.shiftKey ? e.deltaY : e.deltaX) || e.deltaY;
    const shift = (d / timeline.clientWidth) * (v1 - v0);
    setView(v0 + shift, v1 + shift);
  } else {
    const rect = timeline.getBoundingClientRect();
    const at = v0 + ((e.clientX - rect.left) / rect.width) * (v1 - v0);
    zoomBy(Math.exp(e.deltaY * 0.0025), at);
  }
}, { passive: false });

// drag the box in the overview strip to move around
const overview = $('overview');
let ovDrag = null;
overview.addEventListener('pointerdown', (e) => {
  if (!isZoomed()) return;
  const rect = overview.getBoundingClientRect();
  const [v0, v1] = viewRange();
  const t = ((e.clientX - rect.left) / rect.width) * st.duration;
  // grab the box where you clicked it, or centre it on the click
  const grab = t >= v0 && t <= v1 ? t - v0 : (v1 - v0) / 2;
  ovDrag = { grab };
  overview.setPointerCapture(e.pointerId);
  setView(t - grab, t - grab + (v1 - v0));
});
overview.addEventListener('pointermove', (e) => {
  if (!ovDrag) return;
  const rect = overview.getBoundingClientRect();
  const [v0, v1] = viewRange();
  const t = ((e.clientX - rect.left) / rect.width) * st.duration;
  setView(t - ovDrag.grab, t - ovDrag.grab + (v1 - v0));
});
const endOv = () => { ovDrag = null; };
overview.addEventListener('pointerup', endOv);
overview.addEventListener('pointercancel', endOv);
timeline.addEventListener('pointerdown', (e) => {
  if (!st || !st.duration) return;
  const which = e.target.dataset && e.target.dataset.which;
  if (which) {
    dragging = which;
    dragTime = timeAt(e.clientX);
    timeline.setPointerCapture(e.pointerId);
    renderLoop();
  } else {
    transport('seek', timeAt(e.clientX));
  }
});
timeline.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  dragTime = timeAt(e.clientX);
  renderLoop();
});
const endDrag = () => {
  if (!dragging) return;
  const which = dragging;
  dragging = null;
  set({ [which]: dragTime });
};
timeline.addEventListener('pointerup', endDrag);
timeline.addEventListener('pointercancel', endDrag);

// footer
$('openPlayer').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/player/player.html') });
});
$('openShortcuts').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});
