// Audio engine: routes a page's <video>/<audio> through the pitch shifter and
// a 3-band EQ.
//
// Once a media element is routed into Web Audio it can never be un-routed, so
// we only do it the first time the user actually changes pitch or EQ. Speed and
// loops never need it.

(() => {
  const KS = (globalThis.KS = globalThis.KS || {});

  const PITCH_SHIFTER_URL = chrome.runtime.getURL('src/dsp/pitch-shifter.js');
  const WORKLET_URL = chrome.runtime.getURL('src/dsp/pitch-worklet.js');

  // Why pitch/EQ can't work on this media element, or null if they can.
  function blockedReason(media) {
    if (media.mediaKeys) {
      return 'This site protects its audio (DRM), so pitch and EQ can\u2019t be changed here. Speed and loops still work.';
    }
    const src = media.currentSrc || media.src;
    if (!src) return null; // nothing loaded yet; check again later
    if (src.startsWith('blob:') || src.startsWith('data:')) return null;
    let url;
    try { url = new URL(src, location.href); } catch { return null; }
    if (url.origin === location.origin) return null;
    if (media.crossOrigin !== null) return null;
    return 'This site streams its audio from another server that doesn\u2019t allow changes, so pitch and EQ can\u2019t be used here. Speed and loops still work.';
  }

  const SIGNALSMITH_URL = chrome.runtime.getURL('vendor/signalsmith-stretch/SignalsmithStretch.mjs');
  const RUBBERBAND_URL = chrome.runtime.getURL('src/dsp/rubberband-worklet.js');
  const RUBBERBAND_WASM_URL = chrome.runtime.getURL('vendor/rubberband/rubberband.wasm');

  const withTimeout = (promise, ms) =>
    Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))]);

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.sources = new WeakMap(); // media element -> MediaElementSourceNode
      this.pitch = { semitones: 0, formantOn: true, formant: 0 };
      this.eq = { low: 0, mid: 0, high: 0 };
      this.bypassed = false;
      // 'signalsmith' (best), 'worklet' (our own shifter), or 'script'
      // (our own shifter on the main thread, for sites that block worklets)
      this.mode = null;
      this.setupPromise = null;
      this.latency = 0; // seconds of delay the pitch shifter adds
      // which engine the user picked: 'smooth' (Signalsmith, default),
      // 'tight' (Signalsmith with a short window: better on vibrato and fast
      // notes, less delay) or 'basic' (SloMo's own shifter)
      this.choice = 'studio';
      this.rbNode = undefined; // Rubber Band node, once tried (null if it can't load)
      this.rbLatency = 0.064;
      // playback rate when the video is slowed like a record and the Studio
      // engine puts the pitch back (1 = not doing that)
      this.rate = 1;
      this.ss = undefined; // Signalsmith node, once tried (null if it can't load)
      this.ssBlock = 0;
      this.ssLatency = 0.12;
      this.own = null; // { node, mode, latency } for SloMo's own shifter
      this.shifter = null;
      this.switching = Promise.resolve();
    }

    // How far the sound lags the picture right now.
    audioDelay() {
      return this.shifting() ? this.latency : 0;
    }

    isAttached(media) {
      return !!media && this.sources.has(media);
    }

    async setup() {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      this.ctx = ctx;
      this.input = ctx.createGain();

      this.low = ctx.createBiquadFilter();
      this.low.type = 'lowshelf';
      this.low.frequency.value = 200;
      this.mid = ctx.createBiquadFilter();
      this.mid.type = 'peaking';
      this.mid.frequency.value = 1000;
      this.mid.Q.value = 0.8;
      this.high = ctx.createBiquadFilter();
      this.high.type = 'highshelf';
      this.high.frequency.value = 4000;
      this.low.connect(this.mid);
      this.mid.connect(this.high);
      this.high.connect(ctx.destination);

      await this.useChoice();
    }

    // Pick the engine for this.choice, falling back to our own if
    // Signalsmith can't load on this site.
    async useChoice() {
      const want = this.choice;
      let node, mode, latency;
      if (want === 'studio' && this.rbNode === undefined) this.rbNode = await this.tryRubberBand();
      if (want !== 'basic' && (want !== 'studio' || !this.rbNode) && this.ss === undefined) this.ss = await this.trySignalsmith();
      if (want === 'studio' && this.rbNode) {
        node = this.rbNode; mode = 'rubberband'; latency = this.rbLatency;
      } else if (want !== 'basic' && this.ss) {
        const blockMs = want === 'tight' ? 50 : 0;
        if (this.ssBlock !== blockMs) {
          try {
            await withTimeout(Promise.resolve(this.ss.configure({ blockMs, preset: 'default' })), 2000);
            this.ssLatency = await withTimeout(this.ss.latency(), 2000);
          } catch { /* keep the old latency estimate */ }
          this.ssBlock = blockMs;
        }
        node = this.ss; mode = 'signalsmith'; latency = this.ssLatency;
      } else {
        if (!this.own) this.own = (await this.tryOwnWorklet()) || this.ownScriptProcessor();
        ({ node, mode, latency } = this.own);
      }
      if (this.shifter && this.shifter !== node) {
        this.input.disconnect();
        this.shifter.disconnect();
        if (this.shifter === this.ss) this.ss.schedule({ active: false });
      }
      this.shifter = node;
      this.mode = mode;
      this.latency = latency;
      this.applyPitch();
      this.route();
    }

    setChoice(choice) {
      if (!['studio', 'smooth', 'tight', 'basic'].includes(choice) || choice === this.choice) return this.switching;
      this.choice = choice;
      if (!this.setupPromise) return this.switching;
      this.switching = this.switching.then(() => this.setupPromise).then(() => this.useChoice()).catch(() => {});
      return this.switching;
    }

    // Signalsmith Stretch (MIT licence): high-quality pitch shifting with
    // formant correction. Needs WebAssembly, which some sites block.
    async trySignalsmith() {
      try {
        const { default: SignalsmithStretch } = await import(SIGNALSMITH_URL);
        SignalsmithStretch.moduleUrl = SIGNALSMITH_URL;
        const node = await withTimeout(SignalsmithStretch(this.ctx, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        }), 4000);
        this.ssLatency = await withTimeout(node.latency(), 2000).catch(() => 0.12);
        return node;
      } catch {
        return null;
      }
    }

    // Rubber Band Library (GPL): studio-grade pitch shifting with formant
    // preservation, best on guitar bends and vibrato. Needs WebAssembly.
    async tryRubberBand() {
      try {
        await withTimeout(this.ctx.audioWorklet.addModule(RUBBERBAND_URL), 4000);
        const wasm = await (await fetch(RUBBERBAND_WASM_URL)).arrayBuffer();
        const node = new AudioWorkletNode(this.ctx, 'slomo-rubberband', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          processorOptions: { wasm },
        });
        const reply = await withTimeout(new Promise((resolve) => {
          node.port.onmessage = (e) => { if (e.data && (e.data.ready || e.data.error)) resolve(e.data); };
        }), 4000);
        if (!reply.ready) throw new Error(reply.error);
        node.port.onmessage = null;
        this.rbLatency = reply.latency;
        return node;
      } catch {
        return null;
      }
    }

    async tryOwnWorklet() {
      try {
        await this.ctx.audioWorklet.addModule(PITCH_SHIFTER_URL);
        await this.ctx.audioWorklet.addModule(WORKLET_URL);
        const node = new AudioWorkletNode(this.ctx, 'pitch-shift', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        return { node, mode: 'worklet', latency: 1536 / this.ctx.sampleRate };
      } catch {
        return null;
      }
    }

    ownScriptProcessor() {
      const node = this.ctx.createScriptProcessor(2048, 2, 2);
      const sr = this.ctx.sampleRate;
      const shifters = [new PitchShifter(2048, 4, sr), new PitchShifter(2048, 4, sr)];
      node.onaudioprocess = (e) => {
        const inBuf = e.inputBuffer, outBuf = e.outputBuffer;
        const { ratio, formantRatio } = this.ratios();
        for (let c = 0; c < outBuf.numberOfChannels; c++) {
          const src = inBuf.getChannelData(Math.min(c, inBuf.numberOfChannels - 1));
          shifters[c].process(src, outBuf.getChannelData(c), ratio, formantRatio);
        }
      };
      return { node, mode: 'script', latency: (1536 + 2048) / this.ctx.sampleRate };
    }

    // Returns null on success or a message saying why it can't work.
    async attach(media) {
      const reason = blockedReason(media);
      if (reason) return reason;
      if (!this.setupPromise) this.setupPromise = this.setup();
      await this.setupPromise;

      if (this.ctx.state !== 'running') {
        await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 800))]);
      }
      if (this.ctx.state !== 'running') {
        return 'Click anywhere on the page (or press play) once, then try again. Browsers block sound changes until you interact with the page.';
      }
      if (!this.sources.has(media)) {
        let source;
        try {
          source = this.ctx.createMediaElementSource(media);
        } catch {
          // an older copy of SloMo (from before an update) still holds this
          // video's sound
          return 'Something else is already using this video\u2019s sound, so SloMo can\u2019t change pitch or EQ, or record. On YouTube, turn off Stable Volume (gear icon on the video), and turn off any sound extensions (equalizers, volume boosters). Then reload this tab (F5 or Ctrl+R).';
        }
        source.connect(this.input);
        this.sources.set(media, source);
      }
      return null;
    }

    // Our own shifter works with ratios.
    ratios() {
      const { semitones, formantOn, formant } = this.pitch;
      const ratio = Math.pow(2, semitones / 12);
      return { ratio, formantRatio: formantOn ? Math.pow(2, formant / 12) : ratio };
    }

    // Skip the pitch shifter entirely when pitch and formant are unchanged:
    // cleanest sound, no delay.
    shifting() {
      const { semitones, formantOn, formant } = this.pitch;
      return !this.bypassed && (semitones !== 0 || (formantOn && formant !== 0) || this.rateCompensating());
    }

    // Studio engine: it can put back the pitch of a video slowed like a record.
    canCompensate() {
      return this.mode === 'rubberband' && !this.bypassed;
    }
    // ...and will be used for that if this.choice is honoured
    wantsStudio() {
      return this.choice === 'studio' && this.rbNode !== null;
    }
    rateCompensating() {
      return this.mode === 'rubberband' && this.rate !== 1;
    }
    setRate(rate) {
      if (rate === this.rate) return;
      const wasShifting = this.shifting();
      this.rate = rate;
      this.applyPitch();
      if (wasShifting !== this.shifting()) this.route();
    }

    route() {
      if (!this.ctx || !this.shifter) return;
      this.input.disconnect();
      this.shifter.disconnect();
      if (this.bypassed) {
        this.input.connect(this.ctx.destination); // power off: original sound
      } else if (this.shifting()) {
        this.input.connect(this.shifter);
        this.shifter.connect(this.low);
      } else {
        this.input.connect(this.low);
      }
      if (this.mode === 'signalsmith') {
        // only spend CPU on it while it's in use
        this.shifter.schedule({ active: this.shifting() });
      }
    }

    applyPitch() {
      if (!this.ctx || !this.shifter) return;
      if (this.mode === 'rubberband') {
        const { semitones, formantOn, formant } = this.pitch;
        this.shifter.port.postMessage({ pitch: Math.pow(2, semitones / 12), formantOn, formant: Math.pow(2, formant / 12), rate: this.rate });
      } else if (this.mode === 'signalsmith') {
        const { semitones, formantOn, formant } = this.pitch;
        this.shifter.schedule({
          semitones,
          formantCompensation: formantOn,
          formantSemitones: formantOn ? formant : 0,
          formantBaseHz: 0, // track the voice's pitch automatically
        });
      } else if (this.mode === 'worklet') {
        const { ratio, formantRatio } = this.ratios();
        const t = this.ctx.currentTime;
        this.shifter.parameters.get('ratio').setValueAtTime(ratio, t);
        this.shifter.parameters.get('formant').setValueAtTime(formantRatio, t);
      }
      // 'script' mode reads this.pitch directly
    }

    // semitones may include cents (e.g. 2.15). formantOn: keep voices
    // natural. formant: extra formant shift in semitones.
    setPitch(pitch) {
      const wasShifting = this.shifting();
      this.pitch = { ...pitch };
      this.applyPitch();
      if (wasShifting !== this.shifting()) this.route();
    }

    // The sound as you hear it (after pitch, speed and EQ), for recording.
    recordStream() {
      if (!this.ctx) return null;
      if (!this.recDest) {
        this.recDest = this.ctx.createMediaStreamDestination();
        this.high.connect(this.recDest);
      }
      return this.recDest.stream;
    }

    // Power switch: pass the original sound straight through.
    setBypass(bypassed) {
      if (this.bypassed === bypassed) return;
      this.bypassed = bypassed;
      this.route();
    }

    setEq(eq) {
      this.eq = { ...eq };
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      this.low.gain.setTargetAtTime(eq.low, t, 0.02);
      this.mid.gain.setTargetAtTime(eq.mid, t, 0.02);
      this.high.gain.setTargetAtTime(eq.high, t, 0.02);
    }
  }

  KS.AudioEngine = AudioEngine;
  KS.blockedReason = blockedReason;
})();
