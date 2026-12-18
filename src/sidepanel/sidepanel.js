import { sendToTab, activeTab } from '../shared/messaging.js';

const $ = (id) => document.getElementById(id);
let tabId = null;
let st = null; // last state from the page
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
const ENGINE_NAMES = { signalsmith: 'Signalsmith engine', worklet: 'basic engine', script: 'basic engine (slow mode)' };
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
  $('empty').hidden = !!st;
  showUpdate();
  showTab();
  $('title').textContent = st ? st.title : '';
  // the lyrics tab (lyrics-panel.js) listens for this
  window.dispatchEvent(new CustomEvent('slomo-state', { detail: st }));
  if (!st) return;
  const s = st.settings;

  // which pitch engine is running (only known once pitch/EQ has been used)
  const engine = ENGINE_NAMES[st.audio.mode];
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
  $('aTime').textContent = fmtTime(a, 1);
  $('bTime').textContent = fmtTime(b, 1);

  const pctOf = (t) => (dur > 0 ? `${Math.min(100, Math.max(0, (t / dur) * 100))}%` : '0%');
  $('playhead').style.left = pctOf(st.currentTime);
  $('handleA').hidden = a == null;
  $('handleB').hidden = b == null;
  if (a != null) $('handleA').style.left = pctOf(a);
  if (b != null) $('handleB').style.left = pctOf(b);
  const region = $('region');
  region.hidden = a == null || b == null;
  if (a != null && b != null) {
    region.style.left = pctOf(Math.min(a, b));
    region.style.width = dur > 0 ? `${(Math.abs(b - a) / dur) * 100}%` : '0';
  }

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
    const value = Math.max(0, Math.round((current + Number(b.dataset.by)) * 10) / 10);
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

// timeline: click to jump, drag A/B handles
const timeline = $('timeline');
function timeAt(clientX) {
  const rect = timeline.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  return Math.round(frac * (st ? st.duration : 0) * 10) / 10;
}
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
