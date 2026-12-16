import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGamepadBridge } from '../../web/native_worker/playable_gamepad.mts';
import { createHdHudOverlay } from '../../web/hd/hd_hud.mts';

function fixture(t) {
  const pad = {
    index: 1,
    id: 'Test controller',
    mapping: 'standard',
    connected: true,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
  };
  const win = new EventTarget();
  const nav = { getGamepads: () => [null, pad] };
  for (const [name, value] of Object.entries({ window: win, navigator: nav })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old);
      else delete globalThis[name];
    });
  }
  const keys = [],
    actions = [],
    statuses = [],
    held = new Set();
  const bridge = createGamepadBridge({
    onKey(code, down) {
      assert.notEqual(held.has(code), down, 'duplicate key transition for ' + code);
      if (down) held.add(code);
      else held.delete(code);
      keys.push([code, down]);
    },
    onAction: action => actions.push(action),
    onStatus: status => statuses.push(status),
  });
  t.after(bridge.dispose);
  return { pad, win, nav, keys, held, actions, statuses, ...bridge };
}

test('stick deadzone, proportional steering and trigger pulses at different polling rates', t => {
  const { pad, poll, held, keys, statuses } = fixture(t);
  pad.axes[0] = 0.18;
  pad.axes[1] = -0.18;
  pad.buttons[7].value = 0.1;
  poll(0);
  assert.deepEqual(keys, []);
  let now = 0;
  for (const step of [5, 10, 20]) {
    pad.axes[0] = -0.59;
    pad.buttons[7] = { pressed: true, value: 0.59 };
    let left = 0,
      gas = 0;
    for (let ms = 0; ms < 600; ms += step) {
      poll(now);
      if (held.has('Numpad4')) left += step;
      if (held.has('Numpad8')) gas += step;
      now += step;
    }
    assert.equal(left, 300);
    assert.equal(gas, 300);
  }
  pad.axes[0] = 1;
  pad.axes[1] = -1;
  pad.buttons[7].value = 0.3;
  poll(now);
  const count = keys.length;
  poll(now + 110);
  assert.equal(keys.length, count);
  assert.deepEqual(held, new Set(['Numpad6', 'Numpad8']));
  assert.equal(statuses.length, 1);
});

test('d-pad overrides pulses, shoulder aliases share keys, and Y and shortcuts fire once per press', t => {
  const { pad, poll, keys, held, actions, statuses } = fixture(t);
  const press = (...indices) =>
    pad.buttons.forEach((b, i) => {
      b.pressed = indices.includes(i);
    });
  press(0, 1, 2, 3, 8, 9, 10, 11, 12, 14);
  poll(0);
  press(4, 5, 2, 3, 8, 9, 10, 11, 12, 14);
  poll(100);
  assert.deepEqual(held, new Set(['Space', 'Digit2', 'Enter', 'F2', 'Escape', 'Numpad8', 'Numpad4']));
  assert.equal(keys.length, held.size);
  assert.deepEqual(actions, ['cycleViewMode', 'cycleLighting', 'cycleStyle']);
  assert.deepEqual(statuses, [
    { connected: true, id: pad.id, activeButtons: [0, 1, 2, 3, 8, 9, 10, 11, 12, 14] },
  ]);
  press();
  poll(110);
  assert.equal(held.size, 0);
  press(3, 8, 13, 15);
  poll(120);
  assert.deepEqual(held, new Set(['F1', 'Numpad2', 'Numpad6']));
  assert.equal(actions.length, 4);
});

test('no API, denied access, fallback axes, and standard pad priority', t => {
  const { pad, nav, poll, statuses, held, actions } = fixture(t);
  delete nav.getGamepads;
  poll(0);
  nav.getGamepads = () => {
    throw new DOMException('Denied', 'SecurityError');
  };
  poll(1);
  assert.deepEqual(statuses, []);
  const raw = { index: 0, id: 'raw', mapping: '', buttons: [], axes: [0, 0, 1, 0, 0, -1] };
  nav.getGamepads = () => [raw, pad];
  poll(2);
  assert.equal(statuses[0].id, pad.id);
  pad.connected = false;
  poll(3);
  assert.deepEqual(held, new Set(['Numpad2']));
  raw.axes[2] = -1;
  raw.axes[5] = 1;
  poll(4);
  assert.deepEqual(held, new Set(['Numpad8']));
  raw.axes[5] = 0;
  raw.buttons = [0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 1];
  poll(90);
  assert.deepEqual(held, new Set(['Escape']));
  poll(124);
  assert.deepEqual(held, new Set(['Escape', 'Numpad8']));
  assert.deepEqual(actions, ['cycleViewMode', 'cycleLighting', 'cycleStyle']);
  nav.getGamepads = () => [];
  poll(130);
  poll(140);
  assert.equal(held.size, 0);
  assert.deepEqual(
    statuses.map(s => s.connected),
    [true, false, true, false],
  );
});

test('blur suspends input, unplug and dispose clear held keys immediately', t => {
  const { pad, win, poll, dispose, held, statuses, actions } = fixture(t);
  pad.buttons[6].value = 1;
  pad.buttons[0].pressed = pad.buttons[11].pressed = true;
  poll(10);
  assert.equal(held.size, 2);
  win.dispatchEvent(new Event('blur'));
  poll(20);
  assert.equal(held.size, 0);
  win.dispatchEvent(new Event('focus'));
  poll(30);
  assert.equal(held.size, 2);
  assert.deepEqual(actions, ['cycleStyle']);
  assert.equal(statuses.length, 1);
  win.dispatchEvent(Object.assign(new Event('gamepaddisconnected'), { gamepad: pad }));
  assert.equal(held.size, 0);
  assert.deepEqual(statuses.at(-1), { connected: false, id: '', activeButtons: [] });
  poll(40);
  dispose();
  poll(50);
  assert.equal(held.size, 0);
});

function draw({ speedMph = 120, firing = false, style = 'cinema', ...options } = {}) {
  const calls = [],
    stack = [];
  const ctx = { globalAlpha: 1 };
  for (const method of [
    'clearRect',
    'beginPath',
    'roundRect',
    'rect',
    'clip',
    'fill',
    'stroke',
    'arc',
    'moveTo',
    'lineTo',
    'closePath',
    'fillRect',
    'drawImage',
    'fillText',
    'translate',
    'rotate',
    'scale',
    'createLinearGradient',
    'strokeRect',
    'createConicGradient',
    'createRadialGradient',
  ]) {
    ctx[method] = (...args) => {
      calls.push({ method, args, alpha: ctx.globalAlpha });
      return { addColorStop() {} };
    };
  }
  ctx.save = () => stack.push(ctx.globalAlpha);
  ctx.restore = () => {
    ctx.globalAlpha = stack.pop();
  };
  const hud = createHdHudOverlay({ getContext: () => ctx });
  hud.render({
    width: 1280,
    height: 720,
    mode: 'hd',
    classicCanvas: { width: 640, height: 480 },
    scene: { telemetry: { speedMph, firing }, camera: { mode: 0 } },
    hdStats: { style, backend: 'webgpu', fps: 59.9, glbOverrides: 289, lightingPreset: 'midnight' },
    ...options,
  });
  assert.equal(stack.length, 0);
  assert.equal(ctx.globalAlpha, 1);
  return method => calls.filter(call => call.method === method);
}

test('cinema, pulse, redline and comic streak thresholds', () => {
  const cinema = draw();
  assert.equal(cinema('closePath').filter(call => call.alpha < 1).length, 0);
  assert.equal(cinema('createRadialGradient').length, 1);
  assert.equal(draw({ speedMph: 85 })('createRadialGradient').length, 0);
  assert.equal(cinema('moveTo').at(-1).args[0], 8);
  assert.ok(draw({ firing: true })('moveTo').at(-1).args[0] > 8);
  const sight = { camera: { mode: 0 }, entities: [{ isPlayerPart: true, asset: 'pp51rtc6' }] };
  const resting = draw({ scene: sight });
  const burst = draw({ scene: { ...sight, telemetry: { firing: true } } });
  assert.equal(burst('moveTo').length - resting('moveTo').length, 4);
  const comic = speedMph => draw({ style: 'comic', speedMph })('closePath').filter(call => call.alpha < 1);
  assert.equal(comic(64).length, 0);
  assert.ok(comic(90).length > 0);
  assert.ok(comic(90)[0].alpha < comic(125)[0].alpha);
  assert.equal(comic(125)[0].alpha, comic(180)[0].alpha);
});

test('status, toast formats, split divider and HUD off', () => {
  const options = {
    style: 'comic',
    gamepad: { connected: true },
    toast: { title: 'STYLE', subtitle: 'COMIC', alpha: 0.7 },
  };
  const split = draw({ ...options, mode: 'split', splitRatio: 0.4 });
  assert.equal(split('drawImage').length, 1);
  assert.equal(split('createConicGradient').length, 0);
  assert.equal(split('closePath').length, 0);
  assert.deepEqual(split('moveTo')[0].args, [512, 0]);
  assert.ok(!split('fillText').some(l => l.args[0] === 'PAD'));
  const labels = draw(options)('fillText');
  assert.ok(labels.some(l => l.args[0] === 'HD WEBGPU · 60 FPS · 289 GLB · COMIC · MIDNIGHT'));
  assert.ok(labels.some(l => l.args[0] === 'PAD'));
  assert.deepEqual(
    labels.filter(l => l.alpha === 0.7).map(l => l.args[0]),
    ['STYLE', 'COMIC'],
  );
  const fade = remainingMs => draw({ toast: { text: 'SUNSET', remainingMs } })('fillText');
  assert.equal(fade(175).find(l => l.args[0] === 'SUNSET').alpha, 0.5);
  assert.ok(!fade(0).some(l => ['SUNSET', 'PAD'].includes(l.args[0])));
  assert.equal(draw({ ...options, hudStyle: 'off' })('fillText').length, 0);
  assert.equal(draw({ mode: 'split', hudStyle: 'classic' })('drawImage').length, 2);
});

test('precision steering and trigger / shoulder hysteresis retain clean edges', t => {
  const { pad, poll, keys, held } = fixture(t);
  pad.axes[0] = 0.385; // 25% after deadband, eased to 15.625% duty
  pad.buttons[7].value = 0.2;
  pad.buttons[5].value = 0.56;
  poll(0);
  assert.deepEqual(held, new Set(['Numpad6','Numpad8','Space']));
  pad.buttons[7].value = 0.15;
  pad.buttons[5].value = 0.45;
  poll(4);
  assert.equal(keys.length, 3);
  poll(20);
  assert.deepEqual(held, new Set(['Space']));
  pad.buttons[5].value = 0.39;
  pad.buttons[7].value = 0.12;
  poll(21);
  pad.buttons[5].value = 0.51;
  pad.buttons[7].value = 0.16;
  poll(22);
  assert.equal(held.size, 0);
});
