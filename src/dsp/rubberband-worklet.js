// Real-time pitch shifting with the Rubber Band Library (GPL), running on
// the browser's audio thread. The page sends the .wasm file's bytes in
// processorOptions.wasm, and pitch settings through the port:
//   { pitch: ratio, formantOn: bool, formant: ratio, rate: number }
// rate: the video's playback rate when the browser slows it down like a
// record (pitch drops with it). We then raise the pitch and the formants back
// by 1/rate, so slowed-down music keeps its pitch and tone.
// It answers { ready: true, latency: seconds } once it's running, or
// { error: message }.

import { RubberBandInterface, RubberBandOption as O } from '../../vendor/rubberband/index.esm.js';

const CHANNELS = 2;
const MAX_BLOCK = 4096;
const FIFO = 1 << 15; // output queue per channel (samples)

class RubberBandProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.rb = null;
    this.state = 0;
    this.pending = { pitch: 1, formantOn: true, formant: 1, rate: 1 };
    this.applied = null;
    this.fifo = [new Float32Array(FIFO), new Float32Array(FIFO)];
    this.read = 0;
    this.write = 0;
    this.toSkip = 0; // the engine's start delay: output we throw away
    this.underruns = 0;
    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (d.stats) { this.port.postMessage({ stats: { underruns: this.underruns, maxMs: this.maxMs } }); return; }
      Object.assign(this.pending, d);
    };
    this.maxMs = 0;
    this.init(options.processorOptions || {}).catch((err) => this.port.postMessage({ error: String(err && err.message || err) }));
  }

  async init({ wasm, engine }) {
    const module = await WebAssembly.compile(wasm);
    const rb = await RubberBandInterface.initialize(module);
    const opts = O.RubberBandOptionProcessRealTime
      | (engine === 'faster' ? O.RubberBandOptionEngineFaster : O.RubberBandOptionEngineFiner)
      | O.RubberBandOptionChannelsTogether
      | O.RubberBandOptionPitchHighConsistency
      | O.RubberBandOptionFormantPreserved;
    const state = rb.rubberband_new(sampleRate, CHANNELS, opts, 1, 1);
    rb.rubberband_set_max_process_size(state, MAX_BLOCK);
    // channel buffers in the wasm memory, and the float** arrays pointing at them
    this.inBufs = [rb.malloc(MAX_BLOCK * 4), rb.malloc(MAX_BLOCK * 4)];
    this.outBufs = [rb.malloc(MAX_BLOCK * 4), rb.malloc(MAX_BLOCK * 4)];
    this.inPtrs = rb.malloc(CHANNELS * 4);
    this.outPtrs = rb.malloc(CHANNELS * 4);
    for (let c = 0; c < CHANNELS; c++) {
      rb.memWritePtr(this.inPtrs + c * 4, this.inBufs[c]);
      rb.memWritePtr(this.outPtrs + c * 4, this.outBufs[c]);
    }
    this.rb = rb;
    this.state = state;
    this.applySettings();
    // Prime with silence as the library asks, and drop its start delay, so
    // output lines up with input.
    const pad = rb.rubberband_get_preferred_start_pad(state);
    this.toSkip = rb.rubberband_get_start_delay(state);
    for (let done = 0; done < pad; done += MAX_BLOCK) {
      const n = Math.min(MAX_BLOCK, pad - done);
      for (let c = 0; c < CHANNELS; c++) this.heapF32(this.inBufs[c], n).fill(0);
      rb.rubberband_process(state, this.inPtrs, n, 0);
      this.drain();
    }
    // keep a little extra queued so uneven output from the engine never runs dry
    this.cushion = 1024;
    this.started = false;
    const latency = (pad + this.cushion) / sampleRate;
    this.port.postMessage({ ready: true, latency });
  }

  heapF32(ptr, n) {
    // views must be made fresh: the wasm memory can grow and move
    return new Float32Array(this.rb.wasm.exports.memory.buffer, ptr, n);
  }

  applySettings() {
    const p = this.pending;
    const rb = this.rb, st = this.state;
    const rate = p.rate > 0 ? p.rate : 1;
    const scale = p.pitch / rate; // total pitch change the engine makes
    rb.rubberband_set_pitch_scale(st, scale);
    if (rate === 1 && !p.formantOn) {
      // classic: the tone moves with the pitch
      rb.rubberband_set_formant_option(st, O.RubberBandOptionFormantShifted);
      rb.rubberband_set_formant_scale(st, 0);
    } else {
      // Where the formants should end up, relative to the input. A video
      // slowed like a record already has them moved by `rate`.
      const want = rate === 1 ? p.formant : (p.formantOn ? p.formant : p.pitch) / rate;
      // Rubber Band's formant scale is applied on top of the pitch change.
      rb.rubberband_set_formant_option(st, O.RubberBandOptionFormantPreserved);
      rb.rubberband_set_formant_scale(st, want / scale);
    }
    this.applied = { ...p };
  }

  // move whatever the engine has ready into our output queue
  drain() {
    const rb = this.rb, st = this.state;
    let avail = rb.rubberband_available(st);
    while (avail > 0) {
      const n = Math.min(avail, MAX_BLOCK);
      const got = rb.rubberband_retrieve(st, this.outPtrs, n);
      if (got <= 0) break;
      let from = 0;
      if (this.toSkip > 0) { from = Math.min(this.toSkip, got); this.toSkip -= from; }
      const L = this.heapF32(this.outBufs[0], got), R = this.heapF32(this.outBufs[1], got);
      for (let i = from; i < got; i++) {
        if (this.write - this.read >= FIFO) break; // queue full: drop
        const w = this.write & (FIFO - 1);
        this.fifo[0][w] = L[i];
        this.fifo[1][w] = R[i];
        this.write++;
      }
      avail -= got;
    }
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const n = out[0] ? out[0].length : 128;
    if (!this.rb) { out.forEach((ch) => ch.fill(0)); return true; }
    const p = this.pending, a = this.applied;
    if (p.pitch !== a.pitch || p.formantOn !== a.formantOn || p.formant !== a.formant || p.rate !== a.rate) this.applySettings();

    const input = inputs[0] || [];
    // not connected (pitch is back at 0): don't spend CPU
    if (!input.length) { out.forEach((ch) => ch.fill(0)); return true; }
    for (let c = 0; c < CHANNELS; c++) {
      const src = input[Math.min(c, input.length - 1)];
      const dst = this.heapF32(this.inBufs[c], n);
      if (src) dst.set(src); else dst.fill(0);
    }
    const t0 = Date.now();
    this.rb.rubberband_process(this.state, this.inPtrs, n, 0);
    this.drain();
    const ms = Date.now() - t0;
    if (ms > this.maxMs) this.maxMs = ms;

    const queued = this.write - this.read;
    if (!this.started) {
      if (queued < this.cushion + n) { out.forEach((ch) => ch.fill(0)); return true; }
      this.started = true;
    }
    if (queued < n) {
      this.underruns++;
      out.forEach((ch) => ch.fill(0));
      this.started = false; // build the cushion back up
      return true;
    }
    for (let c = 0; c < out.length; c++) {
      const q = this.fifo[Math.min(c, CHANNELS - 1)], ch = out[c];
      for (let i = 0; i < n; i++) ch[i] = q[(this.read + i) & (FIFO - 1)];
    }
    this.read += n;
    return true;
  }
}

registerProcessor('slomo-rubberband', RubberBandProcessor);
