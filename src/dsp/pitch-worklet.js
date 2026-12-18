// AudioWorklet processor that runs one PitchShifter per channel.
// pitch-shifter.js is loaded into the same worklet scope first.

class PitchShiftProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' },
      // where formants go: 1 = natural (stay put), otherwise shifted by this factor
      { name: 'formant', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.shifters = [];
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) {
      for (const ch of output) ch.fill(0);
      return true;
    }
    const ratio = parameters.ratio[0];
    const formant = parameters.formant[0];
    for (let c = 0; c < output.length; c++) {
      const src = input[Math.min(c, input.length - 1)];
      if (!this.shifters[c]) this.shifters[c] = new PitchShifter(2048, 4, sampleRate);
      this.shifters[c].process(src, output[c], ratio, formant);
    }
    return true;
  }
}

registerProcessor('pitch-shift', PitchShiftProcessor);
