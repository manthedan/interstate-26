// SPSC counters wrap at twice capacity so full and empty remain distinct,
// including for non-power-of-two capacities. Only the consumer writes READ.
export const READ = 0, WRITE = 1, MUTED = 2, PAUSED = 3, GAIN = 4, UNDERRUNS = 5, MODE = 6;
export const ACTIVE = 0, DRAIN = 1, DISCARD = 2, HEADER_WORDS = 7;
const HEADER = HEADER_WORDS * Int32Array.BYTES_PER_ELEMENT;

export function createAudioRing(capacityFrames = 16384) {
  if (!Number.isInteger(capacityFrames) || capacityFrames < 1 || capacityFrames > 2 ** 30)
    throw new RangeError('Invalid audio ring capacity');
  const sab = new SharedArrayBuffer(HEADER + 8 * capacityFrames);
  Atomics.store(new Int32Array(sab, 0, HEADER_WORDS), GAIN, 10000);
  return sab;
}

export function createAudioProducer(sab) {
  const control = new Int32Array(sab, 0, HEADER_WORDS);
  const data = new Float32Array(sab, HEADER);
  const capacity = data.length / 2, wrap = 2 * capacity;
  let peak = 0, rms = 0, writtenFrames = 0, overruns = 0;
  return {
    isPaused() { return !!Atomics.load(control, PAUSED); },
    drain() { Atomics.compareExchange(control, MODE, ACTIVE, DRAIN); },
    discardPending() { return Atomics.load(control, MODE) === DISCARD; },
    discard() { Atomics.store(control, MODE, DISCARD); },
    pushStereoF32(samples) {
      if (samples.length % 2) throw new RangeError('Incomplete stereo frame');
      const write = Atomics.load(control, WRITE);
      const used = (write - Atomics.load(control, READ) + wrap) % wrap;
      const frames = Math.min(samples.length / 2, capacity - used);
      // Drop the newest excess frames. Never overwrite unconsumed samples.
      overruns += samples.length / 2 - frames;
      let offset = (write % capacity) * 2, sum = 0;
      peak = 0;
      for (let i = 0; i < frames * 2; ++i) {
        const value = samples[i];
        data[offset++] = value;
        if (offset === data.length) offset = 0;
        peak = Math.max(peak, Math.abs(value));
        sum += value * value;
      }
      Atomics.store(control, WRITE, (write + frames) % wrap);
      if (frames) Atomics.store(control, MODE, ACTIVE);
      rms = frames ? Math.sqrt(sum / (2 * frames)) : 0;
      writtenFrames += frames;
      return frames;
    },
    getBufferedFrames() {
      const write = Atomics.load(control, WRITE);
      const read = Atomics.load(control, READ);
      return (write - read + wrap) % wrap;
    },
    getReadPos() {
      return Atomics.load(control, READ);
    },
    getMeter() {
      const underruns = Atomics.load(control, UNDERRUNS) >>> 0;
      return { peak, rms, writtenFrames, overruns, underruns };
    },
  };
}

// A yield advances the game. Service calls during loading and mailbox waits
// can bridge a short hitch, but cannot update or stop DirectSound loops.
export function createAudioPump(mod, producer, clock = () => performance.now()) {
  const chunk = 1024, target = 8192; // 186 ms at the runtime's 44.1 kHz
  const ptr = mod._malloc(chunk * 2 * 4);
  let lastTick = clock(), lastRead = lastTick, lastMs = 0;
  let read = producer.getReadPos(), started = false;

  function mix(frames, publish) {
    while (frames > 0) {
      const got = mod._playable_mix_audio(ptr, Math.min(chunk, frames));
      if (got <= 0) break;
      if (publish) producer.pushStereoF32(new Float32Array(mod.HEAPF32.buffer, ptr, got * 2));
      frames -= got;
    }
  }

  function pump(now, ms) {
    if (producer.isPaused()) return;
    const pos = producer.getReadPos();
    if (pos !== read) {
      read = pos;
      started = true;
      lastRead = now;
    }
    const buffered = producer.getBufferedFrames();
    // A callback already in flight when discard was requested may have
    // consumed only part of the queue. Wait for the worklet's acknowledgement.
    if (buffered < target && !producer.discardPending()) {
      mix(target - buffered, true);
      lastMs = ms;
    } else if (ms > lastMs && (!started || now - lastRead > 250)) {
      // Before unlock or while suspended, the game keeps advancing. Have
      // the consumer drop the old queue once it wakes up.
      producer.discard();
      mix(Math.min(Math.round((ms - lastMs) * 44.1), 4096), false);
      lastMs = ms;
    }
  }

  return {
    tick(ms) {
      lastTick = clock();
      pump(lastTick, ms);
    },
    service() {
      if (!started || producer.isPaused() || producer.getBufferedFrames() >= target * 0.75) return;
      const now = clock();
      if (now - lastTick >= 150) producer.drain();
      else pump(now, lastMs);
    },
  };
}

export function createAudioOutput(sab, workletUrl = new URL('./playable_audio_worklet.mjs', import.meta.url)) {
  const control = new Int32Array(sab, 0, HEADER_WORDS);
  let context, node, loading, destroyed = false;

  async function connect(ctx) {
    await ctx.audioWorklet.addModule(workletUrl);
    if (destroyed) return;
    node = new AudioWorkletNode(ctx, 'i76-playable-audio', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
      processorOptions: { sab },
    });
    node.connect(ctx.destination);
  }

  return {
    async unlock() {
      if (destroyed) throw new Error('Audio output is closed');
      context ??= new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
      // Call resume synchronously within the user gesture, before awaiting module I/O.
      const resumed = context.resume();
      loading ??= connect(context).catch(error => {
        loading = undefined;
        throw error;
      });
      await Promise.all([resumed, loading]);
    },
    setMuted(value) { Atomics.store(control, MUTED, value ? 1 : 0); },
    setPaused(value) { Atomics.store(control, PAUSED, value ? 1 : 0); },
    setVolume(value) {
      Atomics.store(control, GAIN, Math.round(10000 * Math.min(1, Math.max(0, value))));
    },
    getState() {
      return {
        state: destroyed ? 'closed' : context?.state ?? 'locked',
        muted: !!Atomics.load(control, MUTED),
        paused: !!Atomics.load(control, PAUSED),
        volume: Atomics.load(control, GAIN) / 10000,
        underruns: Atomics.load(control, UNDERRUNS) >>> 0,
      };
    },
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      node?.disconnect();
      if (context && context.state !== 'closed') await context.close();
      node = context = loading = undefined;
    },
  };
}
