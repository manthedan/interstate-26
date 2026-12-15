// node tools/lift/test_playable_audio.mjs
import assert from 'node:assert/strict';
import { createAudioOutput, createAudioProducer, createAudioPump, createAudioRing }
  from '../../web/native_worker/playable_audio.mjs';

let Processor;
globalThis.AudioWorkletProcessor = class {};
globalThis.registerProcessor = (name, cls) => {
  assert.equal(name, 'i76-playable-audio');
  Processor = cls;
};
await import('../../web/native_worker/playable_audio_worklet.mjs');

function setup(capacity) {
  const sab = createAudioRing(capacity);
  const producer = createAudioProducer(sab);
  const processor = new Processor({ processorOptions: { sab } });
  function render(n = 128) {
    const channels = [new Float32Array(n).fill(NaN), new Float32Array(n).fill(NaN)];
    assert(processor.process([], [channels]));
    return channels;
  }
  return { producer, render, output: createAudioOutput(sab) };
}

function silent(channels) {
  for (const samples of channels) assert(samples.every(x => x === 0));
}

// Force both physical wrap and counter wrap many times, including partial
// reads, overflow, and an empty callback after nonzero samples.
for (const capacity of [1, 37, 256]) {
  const { producer, render } = setup(capacity);
  assert.throws(() => producer.pushStereoF32([1]), RangeError);
  let id = 0, dropped = 0, starved = 0;
  const queue = [];
  for (let i = 0; i < 1000; ++i) {
    const n = (i * 47) % (capacity + 19);
    const data = Array.from({ length: n }, () => ++id);
    const take = Math.min(n, capacity - queue.length);
    assert.equal(producer.pushStereoF32(data.flatMap(x => [x, -x])), take);
    queue.push(...data.slice(0, take));
    dropped += n - take;
    const size = 1 + (i * 13) % 129;
    const [left, right] = render(size);
    if (size > queue.length) ++starved;
    for (let j = 0; j < size; ++j) {
      const sample = queue.shift() ?? 0;
      assert.equal(left[j], sample);
      assert.equal(right[j], sample ? -sample : 0);
    }
    assert.equal(producer.getBufferedFrames(), queue.length);
  }
  assert.equal(producer.getMeter().overruns, dropped);
  assert.equal(producer.getMeter().underruns, starved);
}

function game() {
  const ring = setup();
  let now = 0, voice = 0.5, mixed = 0;
  const mod = {
    HEAPF32: new Float32Array(2048),
    _malloc: () => 0,
    _playable_mix_audio(ptr, frames) {
      this.HEAPF32.fill(voice);
      mixed += frames;
      return frames;
    },
  };
  const pump = createAudioPump(mod, ring.producer, () => now);
  return { ...ring, mixed: () => mixed,
    tick(ms, value) { voice = value; pump.tick(now = ms); },
    wait(ms) { now = ms; pump.service(); },
  };
}

// Vary tick spacing across 20–60 FPS, with short bursts of back-to-back
// yields and 100 ms hitches. Normal gameplay must never drain or skip.
{
  const g = game();
  let now = 0;
  for (let i = 0; i < 300; ++i) {
    g.tick(now, 0.5);
    const quanta = [6, 17, 0, 0, 34, 10][i % 6];
    for (let j = 0; j < quanta; ++j) {
      assert(g.render()[0].every(x => x === 0.5));
      now += 128 / 44.1;
      if (j === 16) g.wait(now);
    }
  }
  assert.equal(g.producer.getMeter().overruns, 0);
  assert.equal(g.producer.getMeter().underruns, 0);
}

// One second per rate, switching without resetting the producer or worklet.
{
  const g = game();
  let ms = 0;
  g.tick(ms, 0.5);
  for (const hz of [20, 30, 20]) {
    const before = g.mixed();
    for (let i = 0; i < hz; i++) {
      const frames = 44100 / hz;
      assert(g.render(frames)[0].every(x => x === 0.5));
      ms += 1000 / hz;
      g.tick(Math.round(ms), 0.5);
      g.tick(Math.round(ms), 0.5); // intermediate poll
      assert.equal(g.mixed() - before, (i + 1) * frames);
    }
  }
  assert.equal(g.producer.getMeter().underruns, 0);
  assert.equal(g.producer.getMeter().overruns, 0);
}

// A delayed first unlock should hear the current scene.
{
  const g = game();
  g.tick(0, 0.5);
  g.tick(33, 0.5);
  g.tick(66, -0.5);
  silent(g.render());
  g.tick(99, -0.5);
  assert.equal(g.render()[0].at(-1), -0.5);
}

// The guest freezes while a loop is playing. The worker still wakes every
// 50 ms. After a short bridging interval the loop must fade to silence.
{
  const g = game();
  g.tick(0, 0.5);
  g.render();
  g.tick(3, 0.5);
  for (let ms = 50; ms <= 1800; ms += 50) {
    for (let i = 0; i < 17; ++i) {
      const channels = g.render();
      if (ms <= 200) assert(channels[0].every(x => x === 0.5));
      if (ms >= 400) silent(channels);
    }
    g.wait(ms);
  }
  assert.equal(g.producer.getBufferedFrames(), 0);
  assert.equal(g.producer.getMeter().underruns, 0);
  g.tick(1810, -0.25);
  assert.equal(g.render()[0].at(-1), -0.25);
  assert.equal(g.render()[0][0], -0.25);
}

// An explicit pause freezes both clocks, mute consumes, and a suspended
// context that wakes after the guest moved on must skip the old queue.
{
  const g = game();
  g.tick(0, 0.5);
  g.render();
  g.tick(3, 0.5);
  const mixed = g.mixed();
  g.output.setPaused(true);
  g.wait(500);
  silent(g.render());
  assert.equal(g.mixed(), mixed);
  g.output.setPaused(false);
  assert.equal(g.render()[0][0], 0.5);
  g.output.setMuted(true);
  silent(g.render());
  assert.equal(g.producer.getBufferedFrames(), 8192 - 256);
  g.output.setMuted(false);
  g.tick(520, 0.5);
  g.tick(900, -0.5);
  silent(g.render());
  assert.equal(g.producer.getBufferedFrames(), 0);
  g.tick(920, -0.5);
  assert.equal(g.render()[0].at(-1), -0.5);
}
console.log('PASS playable audio ring, stall, pause, mute and suspension');
