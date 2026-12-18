// Phase-vocoder pitch shifter. Changes pitch without changing speed.
//
// Works on a stream of samples (one instance per audio channel). The audio is
// cut into overlapping windows, turned into frequencies with an FFT, every
// frequency is moved by the pitch ratio, and the result is turned back into
// sound. Adds fftSize - fftSize/overlap samples of delay (about 32 ms at 48 kHz).
//
// Formants: the "tone shape" (spectral envelope) of a sound is what makes a
// voice sound like that person, or a guitar sound like a guitar. A plain pitch
// shift moves it along with the notes, which gives chipmunk or monster voices.
// We measure the envelope of every frame (cepstral smoothing), shift the
// notes, then put the envelope where the formant setting says: in the same
// place for natural-sounding voices, or moved up or down on purpose.
//
// This file is loaded both inside an AudioWorklet and as a normal script, so it
// only defines a global class and uses no imports.

class PitchShifter {
  constructor(fftSize = 2048, overlap = 4, sampleRate = 48000) {
    this.fftSize = fftSize;
    this.overlap = overlap;
    this.step = fftSize / overlap;
    this.latency = fftSize - this.step;
    this.half = fftSize / 2;

    this.inFifo = new Float32Array(fftSize);
    this.outFifo = new Float32Array(fftSize);
    this.outAccum = new Float32Array(fftSize * 2);
    this.re = new Float32Array(fftSize);
    this.im = new Float32Array(fftSize);
    this.lastPhase = new Float32Array(this.half + 1);
    this.anaMagn = new Float32Array(this.half + 1);
    this.anaPhase = new Float32Array(this.half + 1);
    this.anaFreq = new Float32Array(this.half + 1);
    this.synRe = new Float32Array(this.half + 1);
    this.synIm = new Float32Array(this.half + 1);
    this.peaks = new Int32Array(this.half);
    this.prevPeakBin = new Int32Array(this.half);
    this.prevPeakPhase = new Float64Array(this.half);
    this.prevPeakFreq = new Float64Array(this.half);
    this.newPeakBin = new Int32Array(this.half);
    this.newPeakPhase = new Float64Array(this.half);
    this.newPeakFreq = new Float64Array(this.half);
    this.nPrevPeaks = 0;
    this.rover = this.latency;

    // Spectral envelope (formants)
    this.envRe = new Float32Array(fftSize);
    this.envIm = new Float32Array(fftSize);
    this.logEnv = new Float32Array(this.half + 1);
    this.logEnvTarget = new Float32Array(this.half + 1);
    // Keep detail coarser than ~450 Hz: smooth over the individual harmonics
    // of a voice or instrument but keep its formants. (Tested: finer than
    // this starts following the harmonics of high voices; coarser blurs the
    // formants. Repeated "true envelope" smoothing tested worse here.)
    const lifter = Math.max(8, Math.round(sampleRate / 450));
    this.logMag = new Float32Array(this.half + 1);
    this.lifterWindow = new Float32Array(fftSize);
    for (let n = 0; n < fftSize; n++) {
      const q = Math.min(n, fftSize - n);
      this.lifterWindow[n] = q > lifter ? 0 : (0.5 + 0.5 * Math.cos((Math.PI * q) / (lifter + 1))) / fftSize;
    }

    this.window = new Float32Array(fftSize);
    for (let k = 0; k < fftSize; k++) {
      this.window[k] = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / fftSize);
    }

    // FFT tables
    this.bitRev = new Uint32Array(fftSize);
    const bits = Math.log2(fftSize);
    for (let i = 0; i < fftSize; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.bitRev[i] = r;
    }
    this.cosTable = new Float32Array(this.half);
    this.sinTable = new Float32Array(this.half);
    for (let i = 0; i < this.half; i++) {
      this.cosTable[i] = Math.cos((2 * Math.PI * i) / fftSize);
      this.sinTable[i] = Math.sin((2 * Math.PI * i) / fftSize);
    }
  }

  reset() {
    this.inFifo.fill(0);
    this.outFifo.fill(0);
    this.outAccum.fill(0);
    this.lastPhase.fill(0);
    this.nPrevPeaks = 0;
    this.rover = this.latency;

    // Spectral envelope (formants)
    this.envRe = new Float32Array(fftSize);
    this.envIm = new Float32Array(fftSize);
    this.logEnv = new Float32Array(this.half + 1);
    this.logEnvTarget = new Float32Array(this.half + 1);
    // Keep detail coarser than ~450 Hz: smooth over the individual harmonics
    // of a voice or instrument but keep its formants. (Tested: finer than
    // this starts following the harmonics of high voices; coarser blurs the
    // formants. Repeated "true envelope" smoothing tested worse here.)
    const lifter = Math.max(8, Math.round(sampleRate / 450));
    this.logMag = new Float32Array(this.half + 1);
    this.lifterWindow = new Float32Array(fftSize);
    for (let n = 0; n < fftSize; n++) {
      const q = Math.min(n, fftSize - n);
      this.lifterWindow[n] = q > lifter ? 0 : (0.5 + 0.5 * Math.cos((Math.PI * q) / (lifter + 1))) / fftSize;
    }
  }

  // In-place radix-2 FFT. sign = -1 forward, +1 inverse (not normalized).
  fft(sign, re = this.re, im = this.im) {
    const n = this.fftSize, rev = this.bitRev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const halfSize = size >> 1;
      const tableStep = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < halfSize; k++) {
          const wr = this.cosTable[k * tableStep];
          const wi = sign * this.sinTable[k * tableStep];
          const a = start + k, b = a + halfSize;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  }

  // Smoothed log-magnitude spectrum of the current frame, into this.logEnv.
  computeEnvelope(mag, maxMag) {
    const { half, logEnv, logMag } = this;
    const floor = maxMag * 1e-4 + 1e-12; // ignore anything 80 dB down
    for (let k = 0; k <= half; k++) logMag[k] = Math.log(mag[k] + floor);
    this.smooth(logMag, logEnv);
  }

  // Cepstral smoothing of a log spectrum (half + 1 values) into out.
  smooth(logSpec, out) {
    const { fftSize, half, envRe, envIm } = this;
    for (let k = 0; k <= half; k++) {
      envRe[k] = logSpec[k];
      if (k > 0 && k < half) envRe[fftSize - k] = logSpec[k];
    }
    envIm.fill(0);
    this.fft(1, envRe, envIm); // -> cepstrum
    for (let n = 0; n < fftSize; n++) {
      envRe[n] *= this.lifterWindow[n];
      envIm[n] = 0;
    }
    this.fft(-1, envRe, envIm); // -> smoothed log spectrum
    for (let k = 0; k <= half; k++) out[k] = envRe[k];
  }

  processFrame(ratio, formantRatio) {
    const { fftSize, half, overlap, step, re, im, window } = this;
    const expected = (2 * Math.PI * step) / fftSize; // phase advance per hop, per bin
    const TWO_PI = 2 * Math.PI;
    const mag = this.anaMagn, phase = this.anaPhase, freq = this.anaFreq;

    for (let k = 0; k < fftSize; k++) {
      re[k] = this.inFifo[k] * window[k];
      im[k] = 0;
    }
    this.fft(-1);

    // Analysis: magnitude, phase and true frequency (in bins) of every bin.
    let maxMag = 0;
    for (let k = 0; k <= half; k++) {
      const m = 2 * Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      const ph = Math.atan2(im[k], re[k]);
      let d = ph - this.lastPhase[k] - k * expected;
      this.lastPhase[k] = ph;
      d -= TWO_PI * Math.round(d / TWO_PI);
      mag[k] = m;
      phase[k] = ph;
      freq[k] = k + (overlap * d) / TWO_PI;
      if (m > maxMag) maxMag = m;
    }

    // Where the formants should end up. When they simply move with the pitch
    // (formantRatio === ratio) nothing needs correcting.
    const fixFormants = Math.abs(formantRatio - ratio) > 1e-6;
    const logEnv = this.logEnv, logEnvTarget = this.logEnvTarget;
    if (fixFormants) {
      this.computeEnvelope(mag, maxMag);
      for (let d = 0; d <= half; d++) {
        const x = d / formantRatio;
        if (x >= half) { logEnvTarget[d] = logEnv[half]; continue; }
        const i = Math.floor(x), f = x - i;
        logEnvTarget[d] = logEnv[i] * (1 - f) + logEnv[i + 1] * f;
      }
    }
    const MAX_BOOST = Math.log(8), MAX_CUT = -Math.log(16);

    // Find the peaks (the individual tones in the sound).
    const peaks = this.peaks;
    let nPeaks = 0;
    const floor = Math.max(maxMag * 1e-5, 1e-9);
    for (let k = 1; k < half; k++) {
      if (mag[k] > floor && mag[k] > mag[k - 1] && mag[k] >= mag[k + 1]) peaks[nPeaks++] = k;
    }

    // Move each peak, together with the bins around it, to its new frequency.
    // Bins around a peak keep their phase relative to the peak ("phase
    // locking"), which keeps tones clean and the volume steady.
    const synRe = this.synRe, synIm = this.synIm;
    synRe.fill(0);
    synIm.fill(0);
    let regionStart = 0;
    let prevIdx = 0;
    let nNew = 0;
    for (let p = 0; p < nPeaks; p++) {
      const kp = peaks[p];
      let regionEnd = half;
      if (p + 1 < nPeaks) {
        regionEnd = kp;
        for (let k = kp + 1; k < peaks[p + 1]; k++) if (mag[k] < mag[regionEnd]) regionEnd = k;
      }
      const start = regionStart;
      regionStart = regionEnd + 1;

      const newFreq = freq[kp] * ratio;
      const target = Math.round(newFreq);
      if (target < 1 || target >= half) continue;

      // Continue the phase of the matching peak from the last frame.
      while (prevIdx + 1 < this.nPrevPeaks &&
             Math.abs(this.prevPeakBin[prevIdx + 1] - target) <= Math.abs(this.prevPeakBin[prevIdx] - target)) {
        prevIdx++;
      }
      let peakPhase;
      if (this.nPrevPeaks > 0 && Math.abs(this.prevPeakBin[prevIdx] - target) <= 2) {
        peakPhase = this.prevPeakPhase[prevIdx] + expected * 0.5 * (this.prevPeakFreq[prevIdx] + newFreq);
      } else {
        peakPhase = phase[kp]; // a new tone: any starting phase will do
      }
      peakPhase -= TWO_PI * Math.round(peakPhase / TWO_PI);
      this.newPeakBin[nNew] = target;
      this.newPeakPhase[nNew] = peakPhase;
      this.newPeakFreq[nNew] = newFreq;
      nNew++;

      const shift = target - kp;
      for (let k = start; k <= regionEnd; k++) {
        const dest = k + shift;
        if (dest < 0 || dest > half) continue;
        const ph = peakPhase + phase[k] - phase[kp];
        let m = mag[k];
        if (fixFormants) {
          // take off the tone shape where the sound came from, put back the
          // one wanted where it lands (limited, so noise isn't blown up)
          const g = logEnvTarget[dest] - logEnv[k];
          m *= Math.exp(g > MAX_BOOST ? MAX_BOOST : g < MAX_CUT ? MAX_CUT : g);
        }
        synRe[dest] += m * Math.cos(ph);
        synIm[dest] += m * Math.sin(ph);
      }
    }
    // Remember this frame's peaks for the next one.
    this.prevPeakBin.set(this.newPeakBin.subarray(0, nNew));
    this.prevPeakPhase.set(this.newPeakPhase.subarray(0, nNew));
    this.prevPeakFreq.set(this.newPeakFreq.subarray(0, nNew));
    this.nPrevPeaks = nNew;

    for (let k = 0; k <= half; k++) { re[k] = synRe[k]; im[k] = synIm[k]; }
    for (let k = half + 1; k < fftSize; k++) { re[k] = 0; im[k] = 0; }
    this.fft(1);

    // 1.5 = sum of the squared Hann windows when 4 frames overlap
    const scale = 2 / (half * overlap * 1.5);
    for (let k = 0; k < fftSize; k++) {
      this.outAccum[k] += scale * window[k] * re[k];
    }
    for (let k = 0; k < step; k++) this.outFifo[k] = this.outAccum[k];
    this.outAccum.copyWithin(0, step, step + fftSize);
    this.outAccum.fill(0, fftSize);
    this.inFifo.copyWithin(0, step, fftSize);
  }

  // Shift `input` into `output` (same length). ratio 2 = one octave up.
  // formantRatio: where the formants go. 1 = stay put (natural voices);
  // equal to ratio = move with the pitch (classic chipmunk effect); the
  // default is the classic effect.
  process(input, output, ratio, formantRatio = ratio) {
    for (let i = 0; i < input.length; i++) {
      this.inFifo[this.rover] = input[i];
      output[i] = this.outFifo[this.rover - this.latency];
      this.rover++;
      if (this.rover >= this.fftSize) {
        this.rover = this.latency;
        this.processFrame(ratio, formantRatio);
      }
    }
  }
}

if (typeof globalThis !== 'undefined') globalThis.PitchShifter = PitchShifter;
if (typeof module !== 'undefined') module.exports = { PitchShifter };
