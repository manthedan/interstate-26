import type { GamepadOptions } from '../../types/worker';
// Nitro input.map uses non-extended arrows (keypad) for driving. Extended
// arrows move the camera. Control inhibits driving and weapon_fire, so use
// hardpoint2_fire for secondary fire (the installed weapon varies by car).
const pulseMs = 120;
const deadzone = 0.18;
const magnitude = (value: number) => Math.max(0, Math.min(1, (value - deadzone) / (1 - deadzone)));

function steer(value: number) {
  const x = magnitude(value);
  return x * x * (3 - 2 * x);
}

function findPad() {
  let pads;
  try {
    pads = globalThis.navigator?.getGamepads?.();
  } catch {
    // Gamepad access can be denied by the embedding page.
    return;
  }
  let fallback;
  for (let i = 0; i < (pads?.length ?? 0); i++) {
    const pad = pads[i];
    if (!pad || pad.connected === false) continue;
    if (pad.mapping === 'standard') return pad;
    fallback ??= pad;
  }
  return fallback;
}

// Poll once per animation frame. onKey(code, down) uses KeyboardEvent.code
// and a boolean, so the page can share its KEY_MAP and worker event queue.
export function createGamepadBridge({ onKey, onAction, onStatus }: GamepadOptions = {}) {
  const held = new Set<string>();
  const starts = new Map<string, number>();
  const triggers = new Set();
  let signedTriggers = false;
  let current: Gamepad | undefined,
    previous = 0,
    camera = 'F1',
    focused = true,
    disposed = false;

  function key(code: string, down: boolean) {
    if (held.has(code) === down) return;
    if (down) held.add(code);
    else held.delete(code);
    onKey?.(code, down);
  }

  // Anchor each PWM train at first movement for immediate response. Time
  // rather than poll count keeps the pulse frequency stable on high-Hz displays.
  function drive(code: string, amount: number, now: number) {
    if (!amount) starts.delete(code);
    else if (!starts.has(code)) starts.set(code, now);
    key(code, amount > 0 && (now - starts.get(code)!) % pulseMs < pulseMs * amount);
  }

  function release() {
    for (const code of held) key(code, false);
    starts.clear();
    triggers.clear();
  }
  function disconnect() {
    release();
    previous = 0;
    signedTriggers = false;
    current = undefined;
    onStatus?.({ connected: false, id: '', activeButtons: [] });
  }
  function blur() {
    focused = false;
    release();
  }
  function focus() {
    focused = true;
  }
  function unplug(event: GamepadEvent) {
    if (current && event.gamepad.index === current.index) disconnect();
  }
  const win = globalThis.window;
  win?.addEventListener('blur', blur);
  win?.addEventListener('focus', focus);
  win?.addEventListener('gamepaddisconnected', unplug);

  function poll(nowMs = performance.now()) {
    if (disposed) return;
    const pad = findPad();
    if (current && (!pad || current.index !== pad.index || current.id !== pad.id)) disconnect();
    if (!pad) return;
    const { buttons = [], axes = [] } = pad;
    let mask = 0;
    for (let i = 0; i < buttons.length && i < 32; i++) {
      const button = buttons[i];
      // Schmitt edges reject analog shoulder chatter without delaying a tap.
      const value = button?.value ?? button;
      if (value ? value >= ((previous & (1 << i)) ? 0.4 : 0.55) : button?.pressed) mask |= 1 << i;
    }
    const down = (i: number) => !!(mask & (1 << i));
    if (!current) {
      current = pad;
      const activeButtons = [];
      for (let i = 0; i < buttons.length && i < 32; i++) if (down(i)) activeButtons.push(i);
      onStatus?.({ connected: true, id: pad.id, activeButtons });
    }
    const edges = mask & ~previous;
    previous = mask;
    if (!focused) return;

    // Common raw six-axis layout: LT/RT on axes 2/5, then
    // Select, Start, Home, L3 and R3 at buttons 6–10.
    const raw = pad.mapping !== 'standard' && axes.length >= 6 && buttons.length <= 11;
    if (raw && (axes[2] < -deadzone || axes[5] < -deadzone)) signedTriggers = true;
    const trigger = (i: number, axis: number) => {
      const b = buttons[i];
      const value = raw ? (signedTriggers ? (axes[axis] + 1) / 2 : axes[axis])
        : (typeof b === 'number' ? b : b?.value) || (down(i) ? 1 : 0);
      if (value >= deadzone) triggers.add(i);
      if (value <= 0.12) triggers.delete(i);
      return triggers.has(i) ? Math.max(0.06, magnitude(value)) : 0;
    };
    const x = axes[0] || 0;
    drive('Numpad4', down(14) ? 1 : steer(-x), nowMs);
    drive('Numpad6', down(15) ? 1 : steer(x), nowMs);
    drive('Numpad8', down(12) ? 1 : Math.max(trigger(7, 5), magnitude(-axes[1] || 0)), nowMs);
    drive('Numpad2', down(13) ? 1 : trigger(6, 2), nowMs);
    key('Space', down(0) || down(5));
    key('Digit2', down(1) || down(4));
    key('Enter', down(2));
    key('Escape', down(raw ? 7 : 9));
    if (edges & (1 << 3)) camera = camera === 'F1' ? 'F2' : 'F1';
    key(camera, down(3));
    if (edges & (1 << (raw ? 6 : 8))) onAction?.('cycleViewMode');
    if (edges & (1 << (raw ? 9 : 10))) onAction?.('cycleLighting');
    if (edges & (1 << (raw ? 10 : 11))) onAction?.('cycleStyle');
  }

  function dispose() {
    disposed = true;
    win?.removeEventListener('blur', blur);
    win?.removeEventListener('focus', focus);
    win?.removeEventListener('gamepaddisconnected', unplug);
    if (current) disconnect();
  }
  return { poll, dispose };
}
