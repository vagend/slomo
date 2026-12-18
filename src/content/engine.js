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

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.sources = new WeakMap(); // media element -> MediaElementSourceNode
      this.ratio = 1;
      this.formant = 1;
      this.eq = { low: 0, mid: 0, high: 0 };
      this.mode = null; // 'worklet' or 'script'
      this.setupPromise = null;
    }

    isAttached(media) {
      return !!media && this.sources.has(media);
    }

    async setup() {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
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

      try {
        // Some sites' security rules block loading worklets; fall back if so.
        await ctx.audioWorklet.addModule(PITCH_SHIFTER_URL);
        await ctx.audioWorklet.addModule(WORKLET_URL);
        this.shifter = new AudioWorkletNode(ctx, 'pitch-shift', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        this.shifter.parameters.get('ratio').value = this.ratio;
        this.shifter.parameters.get('formant').value = this.formant;
        this.mode = 'worklet';
      } catch (err) {
        const node = ctx.createScriptProcessor(2048, 2, 2);
        const shifters = [new PitchShifter(2048, 4, ctx.sampleRate), new PitchShifter(2048, 4, ctx.sampleRate)];
        node.onaudioprocess = (e) => {
          const inBuf = e.inputBuffer, outBuf = e.outputBuffer;
          for (let c = 0; c < outBuf.numberOfChannels; c++) {
            const src = inBuf.getChannelData(Math.min(c, inBuf.numberOfChannels - 1));
            shifters[c].process(src, outBuf.getChannelData(c), this.ratio, this.formant);
          }
        };
        this.shifter = node;
        this.mode = 'script';
      }
      this.ctx = ctx;
      this.route();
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
        const source = this.ctx.createMediaElementSource(media);
        source.connect(this.input);
        this.sources.set(media, source);
      }
      return null;
    }

    // Skip the pitch shifter entirely when pitch and formant are unchanged:
    // cleanest sound.
    shifting() {
      return this.ratio !== 1 || this.formant !== 1;
    }

    route() {
      if (!this.ctx) return;
      this.input.disconnect();
      this.shifter.disconnect();
      if (this.shifting()) {
        this.input.connect(this.shifter);
        this.shifter.connect(this.low);
      } else {
        this.input.connect(this.low);
      }
    }

    // ratio: pitch change. formant: where formants go (1 = natural voice).
    setPitch(ratio, formant = 1) {
      const wasShifting = this.shifting();
      this.ratio = ratio;
      this.formant = formant;
      if (this.mode === 'worklet' && this.ctx) {
        this.shifter.parameters.get('ratio').setValueAtTime(ratio, this.ctx.currentTime);
        this.shifter.parameters.get('formant').setValueAtTime(formant, this.ctx.currentTime);
      }
      if (wasShifting !== this.shifting()) this.route();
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
