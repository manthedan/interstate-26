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

/** @param {SharedArrayBuffer} sab */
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
    /** @param {Float32Array} samples */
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

const target = 8192; // 186 ms at 44.1 kHz

// Service can bridge a short hitch but only a guest tick can advance
// the mix during suspension. A pending discard belongs to the consumer.
/**
 * @param {{service:boolean, paused:boolean, sinceTick:number, sinceRead:number|null,
 * buffered:number, pending:boolean, advanced:boolean}} state
 */
export function audioStep({ service, paused, sinceTick, sinceRead, buffered, pending, advanced }) {
  if (paused) return 'paused';
  if (service) {
    if (sinceRead === null || buffered >= target * 0.75) return 'idle';
    if (sinceTick >= 150) return 'stalled';
  }
  if (!pending && buffered < target) return 'running';
  if (!service && advanced && (sinceRead === null || sinceRead > 250)) return 'suspended';
  return 'idle';
}

// A yield advances the game. Service calls during loading and mailbox waits
// can bridge a short hitch, but cannot update or stop DirectSound loops.
/** @param {import('../../types/worker').AudioProducer} producer @param {RuntimeModule} mod */
export function createAudioPump(mod, producer, clock = () => performance.now()) {
  const chunk = 1024;
  const ptr = mod._malloc(chunk * 2 * 4);
  let lastTick = clock(), lastRead = null, lastMs = 0;
  let read = producer.getReadPos();

  function mix(frames, publish) {
    while (frames > 0) {
      const got = mod._playable_mix_audio(ptr, Math.min(chunk, frames));
      if (got <= 0) break;
      if (publish) producer.pushStereoF32(new Float32Array(mod.HEAPF32.buffer, ptr, got * 2));
      frames -= got;
    }
  }

  function pump(service, ms) {
    const now = clock();
    if (!service) lastTick = now;
    const paused = producer.isPaused();
    const pos = producer.getReadPos();
    if (!paused && pos !== read) {
      read = pos;
      lastRead = now;
    }
    const buffered = producer.getBufferedFrames();
    const phase = audioStep({
      service, paused, buffered, pending: producer.discardPending(), advanced: ms > lastMs,
      sinceTick: now - lastTick, sinceRead: lastRead === null ? null : now - lastRead,
    });
    switch (phase) {
      case 'paused':
      case 'idle': return;
      case 'stalled': return producer.drain();
      case 'running':
        mix(target - buffered, true);
        break;
      case 'suspended':
        producer.discard();
        mix(Math.min(Math.round((ms - lastMs) * 44.1), 4096), false);
        break;
      default: throw new Error('Unknown pump phase ' + phase);
    }
    lastMs = ms;
  }

  return {
    tick(ms) { pump(false, ms); },
    service() { pump(true, lastMs); },
  };
}

/** @import { AudioOutput } from '../../types/worker' */
/**
 * @overload
 * @param {AudioOutput} output
 * @param {'unlock'} event
 * @param {Promise<void>} resource
 * @returns {AudioOutput}
 */
/**
 * @overload
 * @param {AudioOutput} output
 * @param {'connected'} event
 * @param {AudioWorkletNode} resource
 * @returns {AudioOutput}
 */
/** @overload @param {AudioOutput} output @param {'close'|'fail'} event @returns {AudioOutput} */
/**
 * @param {AudioOutput} output
 * @param {'unlock'|'connected'|'fail'|'close'} event
 * @param [resource]
 * @returns {AudioOutput}
 */
export function nextOutput(output, event, resource) {
  if (event === 'close') return { tag: 'closed' };
  const tag = output.tag;
  switch (tag) {
    case 'locked': return event === 'unlock' ? { tag: 'connecting', loading: resource } : output;
    case 'connecting':
      if (event === 'connected') return { tag: 'connected', node: resource };
      return event === 'fail' ? { tag: 'locked' } : output;
    case 'connected':
    case 'closed': return output;
    default: throw new Error('Unknown audio output ' + tag);
  }
}

/** @param {SharedArrayBuffer} sab @param {URL | string} workletUrl */
export function createAudioOutput(sab, workletUrl = new URL('./playable_audio_worklet.mjs', import.meta.url)) {
  const control = new Int32Array(sab, 0, HEADER_WORDS);
  let context;
  /** @type {AudioOutput} */
  let output = { tag: 'locked' };

  async function connect(ctx) {
    await ctx.audioWorklet.addModule(workletUrl);
    if (output.tag === 'closed') return;
    const node = new AudioWorkletNode(ctx, 'i76-playable-audio', {
      numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
      processorOptions: { sab },
    });
    node.connect(ctx.destination);
    output = nextOutput(output, 'connected', node);
  }

  return {
    async unlock() {
      if (output.tag === 'closed') throw new Error('Audio output is closed');
      context ??= new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
      // Call resume synchronously within the user gesture, before awaiting module I/O.
      const resumed = context.resume();
      if (output.tag === 'locked') {
        const loading = connect(context).catch(error => {
          output = nextOutput(output, 'fail');
          throw error;
        });
        output = nextOutput(output, 'unlock', loading);
      }
      await Promise.all([resumed, output.loading]);
    },
    setMuted(value) { Atomics.store(control, MUTED, value ? 1 : 0); },
    setPaused(value) { Atomics.store(control, PAUSED, value ? 1 : 0); },
    setVolume(value) {
      Atomics.store(control, GAIN, Math.round(10000 * Math.min(1, Math.max(0, value))));
    },
    getState() {
      return {
        state: output.tag === 'closed' ? 'closed' : context?.state ?? 'locked',
        muted: !!Atomics.load(control, MUTED),
        paused: !!Atomics.load(control, PAUSED),
        volume: Atomics.load(control, GAIN) / 10000,
        underruns: Atomics.load(control, UNDERRUNS) >>> 0,
      };
    },
    async destroy() {
      if (output.tag === 'closed') return;
      const { node } = output;
      output = nextOutput(output, 'close');
      node?.disconnect();
      if (context && context.state !== 'closed') await context.close();
      context = undefined;
    },
  };
}
