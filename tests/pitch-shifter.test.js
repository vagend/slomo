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
