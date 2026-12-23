// Run with node tools/lift/test_playable_states.mjs. No game data or DOM.
import assert from 'node:assert/strict';
import { nextSession, nextEscape, inputMode, isPaused } from '../../web/native_worker/playable_session.mts';
import { createHdController, guestSurface, nextRenderer, presentation } from '../../web/native_worker/playable_hd_bridge.mts';
import { gearStep, nextBinding } from '../../web/native_worker/playable_controls.mts';
import { audioStep, nextOutput, createAudioOutput, createAudioRing } from '../../web/native_worker/playable_audio.mts';

// Explore every reachable pair including self-loops. Unlisted events are
// ignored. The progress word supplies awaited completions (or cancels);
// repeated user pauses and an indefinitely stalled host are outside the claim.
function explore(name, step, initial, rows, progress, settled) {
  const events = new Set(Object.values(rows).flatMap(Object.keys));
  const reached = new Set([initial]);
  for (const from of reached) {
    for (const event of events) reached.add(step(from, event));
  }
  assert.deepEqual(reached, new Set(Object.keys(rows)), name + ' unreachable');
  let changes = 0;
  for (const from of reached) {
    const end = progress.reduce((state, event) => step(state, event), from);
    assert(settled.includes(end), name + ' stuck from ' + from);
    for (const event of events) {
      const to = step(from, event);
      assert.equal(to, rows[from][event] ?? from, [name, from, event].join(' '));
      if (from !== to) changes++;
    }
  }
  console.log(name, reached.size, 'states,', reached.size * events.size, 'edges,', changes, 'changes');
  return reached;
}

const sessions = explore('session', nextSession, 'idle', {
  idle: { start: 'booting', end: 'shutdown' },
  booting: { ready: 'running', pause: 'boot-paused', end: 'shutdown' },
  'boot-paused': { ready: 'paused', resume: 'booting', end: 'shutdown' },
  running: { yield: 'waiting', pause: 'paused', end: 'shutdown' },
  waiting: { flush: 'running', pause: 'paused-waiting', end: 'shutdown' },
  paused: { yield: 'paused-waiting', resume: 'running', end: 'shutdown' },
  'paused-waiting': { resume: 'waiting', end: 'shutdown' },
  shutdown: {},
}, ['start', 'ready', 'resume', 'flush'], ['running', 'shutdown']);

explore('Escape', nextEscape, 'idle', {
  idle: { fast: 'redraw', request: 'down' },
  redraw: { present: 'down', cancel: 'idle' },
  down: { flush: 'up', cancel: 'idle' },
  up: { flush: 'idle', cancel: 'idle' },
}, ['present', 'flush', 'flush'], ['idle']);

explore('renderer', nextRenderer, 'idle', {
  idle: { init: 'initializing', destroy: 'destroyed' },
  initializing: { ready: 'ready', fail: 'error', destroy: 'destroyed' },
  ready: { lose: 'idle', destroy: 'destroyed' }, error: { destroy: 'destroyed' }, destroyed: {},
}, ['init', 'ready'], ['ready', 'error', 'destroyed']);

explore('audio output', (tag, event) => nextOutput({ tag }, event).tag, 'locked', {
  locked: { unlock: 'connecting', close: 'closed' },
  connecting: { connected: 'connected', fail: 'locked', close: 'closed' },
  connected: { close: 'closed' }, closed: {},
}, ['unlock', 'connected'], ['connected', 'closed']);

// Action identities only participate in equality: cover same and different.
explore('bindings', (state, event) => ['a', 'b'].includes(event)
  ? nextBinding(state, 'capture', event) : nextBinding(state, event), 'closed', {
  closed: { open: 'browse' },
  browse: { a: 'a', b: 'b', close: 'closed' },
  a: { a: 'browse', b: 'b', finish: 'browse', close: 'closed' },
  b: { a: 'a', b: 'browse', finish: 'browse', close: 'closed' },
}, ['close'], ['closed']);

const bit = [false, true];
function product(...axes) {
  return axes.reduce((rows, axis) => rows.flatMap(row => [...axis].map(x => [...row, x])), [[]]);
}

const inputs = product(sessions, bit, bit, bit);
for (const [session, controls, net, driving] of inputs) {
  assert.equal(isPaused(session), session.includes('paused'));
  const mode = inputMode(session, controls, net, driving);
  assert.equal(inputMode(session, controls, net, driving, true),
    controls ? 'modal-controls' : net ? 'modal-net' : 'modal-settings');
  const guest = ['running', 'waiting'].includes(session) && !controls && !net;
  assert.equal(mode, guest ? (driving ? 'driving-3d' : 'menu-2d')
    : controls ? 'modal-controls' : net ? 'modal-net' : 'blocked');
}

// Include inconsistent raw observations. Movies supersede GDI, which
// supersedes the atlas, which requires an active mission.
const views = product(bit, bit, bit, bit, ['classic', 'hd', 'split'], bit, bit, bit, bit);
for (const [active3d, gdiOverlay, mapOpen, movie, mode, ready, atlas, override, paused] of views) {
  const surface = guestSurface({ active3d, gdiOverlay, mapOpen }, movie);
  const expected = !active3d ? 'menu' : gdiOverlay ? 'pause-peek' : mapOpen ? 'map' : 'drive';
  assert.equal(surface, movie ? 'movie' : expected);
  const screen = presentation(surface, mode, ready, atlas, override, paused);
  const hd = ready && mode !== 'classic' && active3d && !movie && !gdiOverlay;
  let want = 'classic';
  if (movie && override) want = paused ? 'movie-paused' : 'movie';
  if (hd && mapOpen && atlas) want = 'hd-map';
  if (hd && !mapOpen) want = mode === 'split' ? 'hd-split' : 'hd-3d';
  assert.equal(screen, want);
}

// Cut at every speed, acknowledgement, throttle and retry boundary.
const gears = product(['idle', 'manual', 'to-r', 'to-d'], ['coast', 'both', 'forward', 'backward'],
  [null, 'D', 'R', '2'], [NaN, 0, 2.499, 2.5, 2.501, 80], [0, 179, 180, 349, 350, 351]);
for (const [shift, request, gear, mph, elapsed] of gears) {
  const { shift: next, pedal, pulse } = gearStep(shift, request, gear, mph, elapsed);
  const target = request === 'backward' ? 'to-r' : 'to-d';
  const actual = !gear ? null : gear === 'R' ? 'to-r' : 'to-d';
  const single = request === 'forward' || request === 'backward';
  const known = actual && Number.isFinite(mph);
  const mismatch = single && known && actual !== target;
  const retry = Boolean(mismatch && mph <= 2.5 && elapsed >= 350 && shift !== 'manual');
  assert.equal(pulse, retry);
  const expired = shift !== 'manual' && (elapsed >= 350 || shift === actual);
  assert.equal(next, retry ? target : expired ? 'idle' : shift);
  let want = null;
  if (request === 'both') want = 'Numpad2';
  if (single && !known) want = request === 'forward' ? 'Numpad8' : 'Numpad2';
  if (single && known && !mismatch) want = 'Numpad8';
  if (mismatch && mph > 2.5) want = 'Numpad2';
  if (mismatch && mph <= 2.5 && shift === target && elapsed >= 180 && elapsed < 350) want = 'Numpad8';
  assert.equal(pedal, want);
  // A delivered shift settles immediately. Without telemetry, coasting
  // expires the pending request without another pulse.
  if (next === 'to-d' || next === 'to-r') {
    const reverse = next === 'to-r';
    assert.deepEqual(gearStep(next, reverse ? 'backward' : 'forward', reverse ? 'R' : 'D', 0, 1),
      { shift: 'idle', pulse: false, pedal: 'Numpad8' });
    assert.deepEqual(gearStep(next, 'coast', null, NaN, 350),
      { shift: 'idle', pulse: false, pedal: null });
  }
}
// Live-history gear paths: manual shift cooldown blocks an immediate duplicate forward Tab.
for (const [stopped, brakeMs, manualWait] of product(bit, [0, 99, 100], bit)) {
  const res = gearStep('idle', 'forward', 'R', 0, 20, { stopped, brakeMs, manualWait });
  assert.equal(res.pulse, Boolean(stopped && !manualWait));
  assert.equal(res.pedal, stopped ? null : 'Numpad2');
}

const audio = product(bit, bit, bit, bit, [0, 149, 150, 151], [null, 0, 249, 250, 251],
  [0, 6143, 6144, 8191, 8192, 8193]);
for (const [service, paused, pending, advanced, sinceTick, sinceRead, buffered] of audio) {
  const sample = { service, paused, pending, advanced, sinceTick, sinceRead, buffered };
  const phase = audioStep(sample);
  const bridge = service && sinceRead !== null && buffered < 6144;
  const refill = !pending && buffered < 8192;
  let want = 'idle';
  if (bridge && sinceTick >= 150) want = 'stalled';
  else if (refill && (!service || bridge)) want = 'running';
  else if (!service && advanced && (sinceRead === null || sinceRead > 250)) want = 'suspended';
  // A guest tick after consumer acknowledgement can refill from every regime.
  assert.equal(audioStep({ ...sample, service: false, paused: false, pending: false, buffered: 0 }), 'running');
  assert.equal(phase, paused ? 'paused' : want);
}
console.log('input', inputs.length, 'presentation', views.length, 'gear', gears.length, 'pump', audio.length);

// Destroy between module request and completion. No DOM, GPU or RAF is needed.
const events = [];
const hd = createHdController({ onStateChange: state => events.push(state.phase) });
const loading = hd.setViewMode('hd');
hd.destroy();
await loading;
assert.deepEqual([hd.getState().phase, ...events], ['destroyed']);

// Exercise the actual override path using a synthetic blob and a media spy.
const calls = [];
const movie = {
  play() { calls.push('play'); return Promise.resolve(); },
  pause() { calls.push('pause'); }, removeAttribute() {}, load() { calls.push('load'); },
};
const bridge = createHdController({ hdMovieEl: movie });
await bridge.populateFromLocalPackage({ remasterFiles: [{ file: new Blob(), relPath: 'clip.mp4' }] });
bridge.setPaused(true);
bridge.setActiveSmack('clip.smk');
bridge.setPaused(false);
bridge.setPaused(true);
bridge.setActiveSmack('');
bridge.setPaused(false);
assert.deepEqual(calls, ['pause', 'play', 'pause', 'pause', 'load']);
bridge.destroy();

// Two concurrent gestures must share one module request. A late completion
// must never create an AudioWorkletNode after destroy.
let loads = 0, nodes = 0, finish;
globalThis.AudioContext = class {
  audioWorklet = { addModule() { ++loads; return new Promise(resolve => { finish = resolve; }); } };
  resume() {}
  close() {}
};
globalThis.AudioWorkletNode = class { constructor() { ++nodes; } connect() {} };
const output = createAudioOutput(createAudioRing());
const gestures = [output.unlock(), output.unlock()];
assert.equal(loads, 1);
await output.destroy();
finish();
await Promise.all(gestures);
assert.deepEqual([nodes, output.getState().state], [0, 'closed']);
// Reject a short mailbox before loading the runtime. Dispatch another
// start before the failed boot unwinds, then try again after shutdown.
const messages = [];
globalThis.self = { postMessage: message => messages.push(message.kind) };
globalThis.crossOriginIsolated = true;
await import('../../web/native_worker/playable_worker.mts');
const start = () => self.onmessage({ data: { kind: 'start-local', inputSab: new SharedArrayBuffer(4) } });
await Promise.all([start(), start()]);
await start();
assert.deepEqual(messages, ['error']);
console.log('PASS playable lifecycle exploration and async cancellation');
