import { READ, WRITE, MUTED, PAUSED, GAIN, UNDERRUNS, MODE,
  ACTIVE, DRAIN, DISCARD, HEADER_WORDS } from './playable_audio.mts';

class PlayableAudio extends AudioWorkletProcessor {
  declare control: Int32Array;
  declare data: Float32Array;
  declare capacity: number;
  declare gain: number;
  constructor({ processorOptions: { sab } }: { processorOptions: { sab: SharedArrayBuffer } }) {
    super();
    this.control = new Int32Array(sab, 0, HEADER_WORDS);
    this.data = new Float32Array(sab, this.control.byteLength);
    this.capacity = this.data.length / 2;
    this.gain = Atomics.load(this.control, GAIN) / 10000;
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const left = outputs[0][0], right = outputs[0][1];
    const control = this.control, data = this.data;
    // Pause preserves queued audio. Mute continues advancing in real time.
    if (Atomics.load(control, PAUSED)) {
      left.fill(0);
      right.fill(0);
      return true;
    }
    const read = Atomics.load(control, READ);
    const wrap = 2 * this.capacity;
    const mode = Atomics.load(control, MODE);
    const write = Atomics.load(control, WRITE);
    if (mode === DISCARD) {
      left.fill(0);
      right.fill(0);
      this.gain = 0;
      Atomics.store(control, READ, write);
      Atomics.store(control, MODE, DRAIN);
      return true;
    }
    const available = (write - read + wrap) % wrap;
    const count = Math.min(left.length, available);
    // Fade out the last quantum of an intentional drain, then ramp back
    // up when fresh audio arrives. Actual starvation is still metered.
    const ending = mode === DRAIN && count === available;
    const target = ending ? 0 : Atomics.load(control, GAIN) / 10000;
    if (Atomics.load(control, MUTED)) {
      left.fill(0);
      right.fill(0);
      this.gain = 0;
    } else {
      let offset = (read % this.capacity) * 2;
      let gain = this.gain;
      const step = (target - gain) / Math.max(1, count);
      for (let i = 0; i < count; ++i) {
        gain += step;
        left[i] = data[offset++] * gain;
        right[i] = data[offset++] * gain;
        if (offset === data.length) offset = 0;
      }
      this.gain = target;
      if (count < left.length) {
        left.fill(0, count);
        right.fill(0, count);
        if (mode === ACTIVE) Atomics.add(control, UNDERRUNS, 1);
      }
    }
    Atomics.store(control, READ, (read + count) % wrap);
    return true;
  }
}

registerProcessor('i76-playable-audio', PlayableAudio);
