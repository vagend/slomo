// Lyric video recorder: draws the video and the lyrics (exactly as on screen)
// onto a canvas, adds the sound as you hear it (pitch, speed, EQ), and saves
// it as a video file. Loaded after lyrics.js.

(() => {
  const KS = globalThis.KS;
  if (!KS || !KS.page || KS.recorderLoaded) return;
  KS.recorderLoaded = true;
  const page = KS.page;

  const MAX_W = 1920, MAX_H = 1080, FPS = 30;

  let rec = null; // the recording in progress
  let status = { state: 'idle', message: null }; // idle | starting | recording | saving

  function pickFormat() {
    const options = [
      ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'mp4'],
      ['video/mp4;codecs=avc1,mp4a.40.2', 'mp4'],
      ['video/mp4', 'mp4'],
      ['video/webm;codecs=vp9,opus', 'webm'],
      ['video/webm;codecs=vp8,opus', 'webm'],
      ['video/webm', 'webm'],
    ];
    for (const [type, ext] of options) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) return { type, ext };
    }
    return null;
  }

  // Output size: the video's own size (up to 1080p), even numbers.
  function outputSize(media) {
    let w = media.videoWidth || 1280, h = media.videoHeight || 720;
    const k = Math.min(1, MAX_W / w, MAX_H / h);
    w = Math.round((w * k) / 2) * 2;
    h = Math.round((h * k) / 2) * 2;
    return { w, h };
  }

  const fmtSize = (bytes) => (bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
  const safeName = (name) => name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'SloMo video';

  function waitFor(media, event, ms) {
    return new Promise((resolve) => {
      const done = () => { media.removeEventListener(event, done); resolve(); };
      media.addEventListener(event, done);
      setTimeout(done, ms);
    });
  }

  async function start(mode) {
    if (rec || status.state === 'starting' || status.state === 'saving') return;
    const media = page.media();
    if (!media) { status = { state: 'idle', message: 'There is no video playing on this page.' }; return; }
    if (!page.enabled()) { status = { state: 'idle', message: 'Turn SloMo on first (the switch at the top).' }; return; }
    const format = pickFormat();
    if (!format) { status = { state: 'idle', message: 'This browser can\u2019t record video.' }; return; }
    const s = page.settings();
    let from = media.currentTime, to = null;
    if (mode === 'song') from = 0;
    if (mode === 'loop') {
      if (s.a == null || s.b == null || s.b <= s.a) { status = { state: 'idle', message: 'Set a loop (A and B) first.' }; return; }
      from = s.a; to = s.b;
    }
    status = { state: 'starting', message: null };

    const audio = await page.recordAudio();
    if (audio.problem) { status = { state: 'idle', message: audio.problem }; return; }

    const { w, h } = outputSize(media);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const c = canvas.getContext('2d');
    c.fillStyle = '#000';
    c.fillRect(0, 0, w, h);

    const stream = new MediaStream([
      ...canvas.captureStream(FPS).getVideoTracks(),
      ...audio.stream.getAudioTracks(),
    ]);
    const recorder = new MediaRecorder(stream, {
      mimeType: format.type,
      videoBitsPerSecond: h >= 1000 ? 10e6 : h >= 700 ? 6e6 : 3e6,
      audioBitsPerSecond: 256e3,
    });
    const chunks = [];
    let bytes = 0;
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) { chunks.push(e.data); bytes += e.data.size; } };

    // get into position before recording
    media.pause();
    page.loopSuspended = true;
    if (Math.abs(media.currentTime - from) > 0.05) {
      media.currentTime = from;
      await waitFor(media, 'seeked', 3000);
    }

    rec = { media, recorder, chunks, canvas, c, w, h, format, from, to, mode, frames: [], shown: null, raf: 0, wallStart: performance.now(), get bytes() { return bytes; } };
    recorder.onstop = () => save(chunks, format);
    recorder.start(1000);
    rec.raf = requestAnimationFrame(frame);
    status = { state: 'recording', message: null };
    try { await media.play(); } catch { /* the page needs a click; the panel says so */ }
  }

  // Draw one frame: the video picture (held back by the pitch engine's delay,
  // so it lines up with the sound) and the lyrics on top.
  function frame(now) {
    if (!rec) return;
    rec.raf = requestAnimationFrame(frame);
    const { media, c, w, h } = rec;
    if (media.videoWidth && media.readyState >= 2) {
      try { rec.frames.push({ t: now, f: new VideoFrame(media) }); } catch { /* not ready */ }
    }
    const delayMs = page.audioDelay() * 1000;
    while (rec.frames.length && rec.frames[0].t <= now - delayMs) {
      if (rec.shown) rec.shown.f.close();
      rec.shown = rec.frames.shift();
    }
    while (rec.frames.length > 60) rec.frames.shift().f.close(); // never pile up
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#000';
    c.fillRect(0, 0, w, h);
    if (rec.shown) c.drawImage(rec.shown.f, 0, 0, w, h);
    if (KS.lyrics) KS.lyrics.drawOnto(c, w, h, now);

    if (media.ended || (rec.to != null && media.currentTime >= rec.to)) stop();
  }

  function stop() {
    if (!rec) return;
    const r = rec;
    rec = null;
    cancelAnimationFrame(r.raf);
    status = { state: 'saving', message: null };
    // let the sound still in the pitch engine reach the recording
    setTimeout(() => {
      try { r.media.pause(); } catch { /* gone */ }
      page.loopSuspended = false;
      for (const x of r.frames) x.f.close();
      if (r.shown) r.shown.f.close();
      if (r.recorder.state !== 'inactive') r.recorder.stop();
    }, Math.max(150, page.audioDelay() * 1000 + 100));
  }

  function save(chunks, format) {
    const blob = new Blob(chunks, { type: format.type.split(';')[0] });
    if (!blob.size) { status = { state: 'idle', message: 'Nothing was recorded. Keep this tab visible while recording.' }; return; }
    const name = `${safeName(KS.lyrics ? KS.lyrics.title() : document.title)} (SloMo).${format.ext}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    status = { state: 'idle', message: `Saved \u201c${name}\u201d (${fmtSize(blob.size)}) to your Downloads.` };
  }

  // stop and save if the page changes under us
  page.on('song', () => rec && stop());
  page.on('power', () => { if (rec && !page.enabled()) stop(); });

  Object.assign(page.handlers, {
    recordStart: async (msg) => { await start(msg.mode); },
    recordStop: async () => stop(),
    recordDismiss: async () => { if (!rec) status = { state: 'idle', message: null }; },
  });

  page.extraState.recording = () => {
    const out = { ...status, format: (pickFormat() || {}).ext || null, hidden: document.hidden };
    if (rec) {
      const end = rec.to != null ? rec.to : rec.media.duration;
      out.position = Math.max(0, rec.media.currentTime - rec.from);
      out.length = Number.isFinite(end) ? Math.max(0, end - rec.from) : null;
      out.bytes = rec.bytes;
      out.mode = rec.mode;
    }
    return out;
  };
})();
