// Run with: npm test
const test = require('node:test');
const assert = require('node:assert');
const { PitchShifter } = require('../src/dsp/pitch-shifter.js');

const SR = 48000;

function sine(freq, seconds) {
  const out = new Float32Array(Math.round(SR * seconds));
  for (let i = 0; i < out.length; i++) out[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
}

// Run the shifter in 128-sample blocks, like an AudioWorklet does.
function shift(input, ratio) {
  const ps = new PitchShifter();
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 128) {
    ps.process(input.subarray(i, i + 128), out.subarray(i, i + 128), ratio);
  }
  return out;
}

// Frequency from counting upward zero crossings, skipping the start-up delay.
function measureFreq(buf) {
  const start = Math.round(SR * 0.2);
  let crossings = 0, first = -1, last = -1;
  for (let i = start + 1; i < buf.length; i++) {
    if (buf[i - 1] < 0 && buf[i] >= 0) {
      const t = i - 1 + buf[i - 1] / (buf[i - 1] - buf[i]);
      if (first < 0) first = t; else crossings++;
      last = t;
    }
  }
  return (crossings * SR) / (last - first);
}

function rms(buf) {
  const start = Math.round(SR * 0.2);
  let s = 0;
  for (let i = start; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / (buf.length - start));
}

for (const semitones of [-12, -5, -1, 1, 2, 7, 12]) {
  test(`shifts 440 Hz by ${semitones} semitones`, () => {
    const ratio = Math.pow(2, semitones / 12);
    const out = shift(sine(440, 1.5), ratio);
    const freq = measureFreq(out);
    const expected = 440 * ratio;
    const centsOff = 1200 * Math.log2(freq / expected);
    assert.ok(Math.abs(centsOff) < 5, `got ${freq.toFixed(2)} Hz, wanted ${expected.toFixed(2)} Hz (${centsOff.toFixed(1)} cents off)`);
    const gain = rms(out) / rms(sine(440, 1.5));
    assert.ok(gain > 0.8 && gain < 1.2, `volume changed: gain ${gain.toFixed(2)}`);
  });
}

test('fine-tune of +25 cents', () => {
  const ratio = Math.pow(2, 25 / 1200);
  const freq = measureFreq(shift(sine(440, 1.5), ratio));
  const centsOff = 1200 * Math.log2(freq / 440);
  assert.ok(Math.abs(centsOff - 25) < 3, `got ${centsOff.toFixed(1)} cents`);
});

test('ratio 1 leaves the tone alone', () => {
  const out = shift(sine(440, 1.5), 1);
  assert.ok(Math.abs(measureFreq(out) - 440) < 0.5);
});

// ---------- formants ----------

// A voice-like sound: harmonics of f0 shaped by a resonance (formant) at 800 Hz.
function voice(f0, seconds) {
  const out = new Float32Array(Math.round(SR * seconds));
  for (let h = 1; h * f0 < 8000; h++) {
    const f = h * f0;
    const amp = 0.1 / (1 + Math.pow((f - 800) / 150, 2));
    for (let i = 0; i < out.length; i++) out[i] += amp * Math.sin((2 * Math.PI * f * i) / SR + h);
  }
  return out;
}

function runShift(input, ratio, formantRatio) {
  const ps = new PitchShifter(2048, 4, SR);
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 128) {
    ps.process(input.subarray(i, i + 128), out.subarray(i, i + 128), ratio, formantRatio);
  }
  return out;
}

// Frequency where most of the energy is (spectral centroid), and the loudest frequency.
function spectrum(buf) {
  const N = 32768;
  const fftHelper = new PitchShifter(N);
  const re = new Float32Array(N), im = new Float32Array(N);
  const start = Math.round(SR * 0.3);
  for (let i = 0; i < N; i++) re[i] = (buf[start + i] || 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  fftHelper.fft(-1, re, im);
  let num = 0, den = 0, best = 0, bestK = 0;
  for (let k = 1; k < N / 2; k++) {
    const p = re[k] * re[k] + im[k] * im[k];
    num += p * k; den += p;
    if (p > best) { best = p; bestK = k; }
  }
  return { centroid: (num / den) * SR / N, loudest: bestK * SR / N };
}

test('formants stay put when pitch goes up (no chipmunk)', () => {
  const input = voice(150, 1.2);
  const ratio = Math.pow(2, 7 / 12);
  const original = spectrum(input);
  const classic = spectrum(runShift(input, ratio, ratio));
  const natural = spectrum(runShift(input, ratio, 1));
  assert.ok(classic.centroid / original.centroid > 1.35, `classic should move formants up: ${classic.centroid.toFixed(0)} vs ${original.centroid.toFixed(0)}`);
  assert.ok(Math.abs(natural.centroid / original.centroid - 1) < 0.2, `natural should keep formants: ${natural.centroid.toFixed(0)} vs ${original.centroid.toFixed(0)}`);
  const naturalErr = Math.abs(Math.log(natural.centroid / original.centroid));
  const classicErr = Math.abs(Math.log(classic.centroid / original.centroid));
  assert.ok(naturalErr < classicErr / 2, 'natural should undo most of the formant shift');
});

test('formants stay put when pitch goes down (no monster)', () => {
  const input = voice(220, 1.2);
  const ratio = Math.pow(2, -7 / 12);
  const original = spectrum(input);
  const classic = spectrum(runShift(input, ratio, ratio));
  const natural = spectrum(runShift(input, ratio, 1));
  assert.ok(classic.centroid / original.centroid < 0.75, `classic should move formants down: ${classic.centroid.toFixed(0)} vs ${original.centroid.toFixed(0)}`);
  assert.ok(Math.abs(natural.centroid / original.centroid - 1) < 0.2, `natural should keep formants: ${natural.centroid.toFixed(0)} vs ${original.centroid.toFixed(0)}`);
});

test('formant control moves the tone without changing pitch', () => {
  const input = voice(150, 1.2);
  const up = Math.pow(2, 4 / 12);
  const original = spectrum(input);
  const out = runShift(input, 1, up);
  const shifted = spectrum(out);
  assert.ok(Math.abs(shifted.centroid / original.centroid - up) < 0.15, `formants should move by ${up.toFixed(2)}x, got ${(shifted.centroid / original.centroid).toFixed(2)}x`);
  // the harmonics themselves stay on multiples of 150 Hz
  const nearest = Math.round(shifted.loudest / 150) * 150;
  assert.ok(Math.abs(shifted.loudest - nearest) < 5, `pitch changed: loudest ${shifted.loudest.toFixed(1)} Hz`);
});

// Harmonics move away from the resonance peak, so some level change is
// expected; this guards against blow-ups and dropouts.
test('natural formants keep the volume reasonable', () => {
  const input = voice(150, 1.2);
  for (const st of [-7, -3, 3, 7]) {
    const out = runShift(input, Math.pow(2, st / 12), 1);
    const gain = rms(out) / rms(input);
    assert.ok(gain > 0.5 && gain < 2, `${st} semitones: gain ${gain.toFixed(2)}`);
  }
});
