import type { ControlsOptions, ControlsState, Shift, Pedals } from '../../types/worker';
// Remapping activates during 3D driving so 2D menus and text entry keep normal typing.

const STORAGE_KEY = 'i76-controls-v1';

export const CONTROL_ACTIONS = [
  { id: 'throttle', label: 'Accelerate', target: 'Numpad8', wasd: 'KeyW', alt: ['ArrowUp', 'Numpad8'], classic: 'Numpad8' },
  { id: 'brake', label: 'Brake / Reverse', target: 'Numpad2', wasd: 'KeyS', alt: ['ArrowDown', 'Numpad2'], classic: 'Numpad2' },
  { id: 'steerLeft', label: 'Steer Left', target: 'Numpad4', wasd: 'KeyA', alt: ['ArrowLeft', 'Numpad4'], classic: 'Numpad4' },
  { id: 'steerRight', label: 'Steer Right', target: 'Numpad6', wasd: 'KeyD', alt: ['ArrowRight', 'Numpad6'], classic: 'Numpad6' },
  { id: 'handbrake', label: 'Handbrake (E-Brake)', target: 'KeyZ', wasd: 'ShiftLeft', alt: ['KeyZ'], classic: 'KeyZ' },
  { id: 'reverse', label: 'Reverse / Drive Gear', target: 'Tab', wasd: 'Tab', alt: ['KeyR'], classic: 'Tab' },
  { id: 'firePrimary', label: 'Fire Primary', target: 'Space', wasd: 'Space', alt: [], classic: 'Space' },
  { id: 'fireSecondary', label: 'Fire Secondary', target: 'Digit2', wasd: 'KeyF', alt: ['Digit2', 'MouseRight'], classic: 'Digit2' },
  { id: 'dropSpecial', label: 'Drop Special (Mines/Oil)', target: 'Digit6', wasd: 'KeyQ', alt: ['Digit6'], classic: 'Digit6' },
  { id: 'cycleWeapon', label: 'Cycle Weapon', target: 'Enter', wasd: 'KeyE', alt: ['Enter'], classic: 'Enter' },
  { id: 'linkWeapons', label: 'Link / Unlink Weapons', target: 'KeyL', wasd: 'KeyL', alt: [], classic: 'KeyL' },
  { id: 'targetEnemy', label: 'Target Nearest Enemy', target: 'KeyT', wasd: 'KeyT', alt: [], classic: 'KeyT' },
  { id: 'frontalTarget', label: 'Target Under Reticle', target: 'KeyQ', wasd: '', alt: [], classic: 'KeyQ' },
  { id: 'shiftUp', label: 'Shift Gear Up', target: 'Period', wasd: 'Period', alt: ['KeyX'], classic: 'Period' },
  { id: 'shiftDown', label: 'Shift Gear Down', target: 'Comma', wasd: 'Comma', alt: ['KeyC'], classic: 'Comma' },
  { id: 'cameraToggle', label: 'Camera View (F1/F2/F3)', target: '__CAMERA_CYCLE__', wasd: 'KeyV', alt: [], classic: 'F1' },
  { id: 'lights', label: 'Headlights', target: 'KeyH', wasd: 'KeyH', alt: [], classic: 'KeyH' },
  { id: 'horn', label: 'Honk Horn', target: 'KeyG', wasd: 'KeyG', alt: [], classic: 'KeyG' },
  { id: 'map', label: 'Toggle Map', target: 'KeyM', wasd: 'KeyM', alt: [], classic: 'KeyM' },
  { id: 'engine', label: 'Start / Stop Engine', target: 'KeyS', wasd: 'KeyI', alt: [], classic: 'KeyS' },
  { id: 'poetry', label: 'Recite Poetry', target: 'KeyC', wasd: 'KeyP', alt: [], classic: 'KeyC' },
  { id: 'hdMode', label: 'HD / Split / Classic', target: '__HD_MODE__', wasd: 'F9', alt: [], classic: 'F9' },
  { id: 'hdClassic', label: 'Classic / HD', target: '__HD_CLASSIC__', wasd: 'Backslash', alt: [], classic: 'Backslash' },
  { id: 'hdPrevious', label: 'Previous style', target: '__HD_PREV__', wasd: 'Backquote', alt: [], classic: 'Backquote' },
  { id: 'hdStyle', label: 'Next style', target: '__HD_STYLE__', wasd: 'F7', alt: [], classic: 'F7' },
  { id: 'hdLight', label: 'Lighting: Time of Day', target: '__HD_LIGHT__', wasd: 'F8', alt: [], classic: 'F8' },
  { id: 'hdHud', label: 'HUD Mode (HD/Classic/Off)', target: '__HD_HUD__', wasd: 'Equal', alt: ['F10'], classic: 'F10' },
  { id: 'menu', label: 'Pause / Menu', target: 'Escape', wasd: 'Escape', alt: [], classic: 'Escape' },
];

const ACTION_BY_ID = new Map(CONTROL_ACTIONS.map((a) => [a.id, a]));
const CAMERA_CYCLE = ['F1', 'F2', 'F3'];

export function formatKeyCode(code: string) {
  if (!code) return 'Unbound';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  const pretty: Record<string, string> = {
    Escape: 'Esc',
    Space: 'Space',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Bksp',
    ShiftLeft: 'L-Shift',
    ShiftRight: 'R-Shift',
    ControlLeft: 'L-Ctrl',
    ControlRight: 'R-Ctrl',
    AltLeft: 'L-Alt',
    AltRight: 'R-Alt',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Backquote: '`',
    Comma: ',',
    Period: '.',
    Slash: '/',
    Semicolon: ';',
    Quote: "'",
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Minus: '-',
    Equal: '=',
  };
  return pretty[code] || code;
}

export function buildPresetBindings(preset: string) {
  const out: Record<string, string> = {};
  for (const act of CONTROL_ACTIONS) {
    out[act.id] = preset === 'classic' ? act.classic : act.wasd;
  }
  return out;
}

function presetConfig(preset: string) {
  return { preset, bindings: buildPresetBindings(preset), autoReverse: preset !== 'classic' };
}

function loadSavedConfig() {
  const fallback = presetConfig('wasd');
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const preset = parsed?.preset === 'classic' ? 'classic' : 'wasd';
    const config = presetConfig(preset);
    if (typeof parsed?.autoReverse === 'boolean') config.autoReverse = parsed.autoReverse;
    if (parsed?.bindings && typeof parsed.bindings === 'object') {
      // Migrate only the previous default pair. Retain custom remaps and
      // bindings cleared by conflicts.
      const saved = parsed.bindings;
      if (preset === 'wasd' && !('hdPrevious' in saved) &&
          saved.hdMode === 'BracketLeft' && saved.hdLight === 'Backslash') {
        delete saved.hdMode;
        delete saved.hdLight;
      }
      if (saved.hdPrevious === 'BracketLeft' && saved.hdStyle === 'BracketRight') {
        delete saved.hdPrevious;
        delete saved.hdStyle;
      }
      const base = config.bindings;
      const assigned = new Set(Object.values(parsed.bindings));
      for (const act of CONTROL_ACTIONS) {
        const v = parsed.bindings[act.id];
        if (typeof v === 'string') base[act.id] = v; // Empty means cleared by a conflict.
        else if (assigned.has(base[act.id])) base[act.id] = '';
      }
    }
    return config;
  } catch {
    return fallback;
  }
}

function saveConfig(config: ReturnType<typeof presetConfig>) {
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    return true;
  } catch { return false; }
}

export function nextBinding(modal: string, event: 'capture', action: string): string;
export function nextBinding(modal: string, event: 'open'|'close'|'finish'): string;
export function nextBinding(modal: string, event: 'open'|'close'|'capture'|'finish', action?: string) {
  switch (event) {
    case 'close': return 'closed';
    case 'open': return modal === 'closed' ? 'browse' : modal;
    case 'capture':
      if (modal === 'closed') return modal;
      return modal === action ? 'browse' : action;
    case 'finish': return modal === 'closed' ? modal : 'browse';
    default: throw new Error('Unknown binding event ' + event);
  }
}

export function createControlsController({
  toolbarEl,
  containerEl = globalThis.document?.body,
  hudKeysEl = null,
  onOpen = null,
  onClose = null,
  onChange = null,
}: ControlsOptions = {}) {
  let config = loadSavedConfig();
  let codeToAction = new Map<string, typeof CONTROL_ACTIONS[number]>();
  let cameraIdx = 0;
  let modal = 'closed';

  function rebuildIndex() {
    codeToAction = new Map<string, typeof CONTROL_ACTIONS[number]>();
    if (config.preset === 'classic') {
      // In Classic mode, still honor any user-edited binding that differs from stock
      // and keep Escape mapped to menu.
      for (const act of CONTROL_ACTIONS) {
        const bound = config.bindings[act.id];
        if (bound && (bound !== act.classic || act.id === 'menu' || act.target.startsWith('__HD_'))) {
          codeToAction.set(bound, act);
        }
      }
      return;
    }
    // Primary user bindings take precedence over fallback alts.
    for (const act of CONTROL_ACTIONS) {
      const bound = config.bindings[act.id];
      if (bound) codeToAction.set(bound, act);
    }
    for (const act of CONTROL_ACTIONS) {
      for (const alt of act.alt) {
        if (!codeToAction.has(alt)) codeToAction.set(alt, act);
      }
    }
  }

  let drivingLegend = true;
  function setDrivingLegend(enabled: boolean) {
    if (drivingLegend === enabled) return;
    drivingLegend = enabled;
    updateHudLegend();
  }

  function updateHudLegend() {
    if (!hudKeysEl) return;
    if (!drivingLegend) {
      hudKeysEl.textContent = 'Custom variant · click Rename · hold Backspace to clear · type a name · Enter · Done · Yes';
      return;
    }
    const b = config.bindings;
    const key = (id: string) => formatKeyCode(b[id]);
    const drive = config.preset === 'classic' ? 'Classic 1997 · Numpad'
      : ['throttle', 'steerLeft', 'brake', 'steerRight'].map(key).join('') + '/Arrows';
    const shift = config.autoReverse ? '·rev' : ` · ${key('reverse')} rev`;
    hudKeysEl.textContent =
      `${drive} drive${shift} · ${key('firePrimary')} fire · 1-5 wpn · ${key('cycleWeapon')} wep · ${key('linkWeapons')} link · ${key('targetEnemy')} lock`
      + ` · ${key('fireSecondary')}${config.preset === 'wasd' ? '/RMB' : ''} sec · ${key('dropSpecial')} spec · ${key('cameraToggle')} cam · [ ] instruments · ${key('hdClassic')} HD · ${key('menu')} menu`;
  }

  rebuildIndex();

  function setPreset(preset: string) {
    config = presetConfig(preset === 'classic' ? 'classic' : 'wasd');
    commitConfig();
  }

  function setAutoReverse(enabled: boolean) {
    config.autoReverse = Boolean(enabled);
    commitConfig();
  }

  function commitConfig() {
    const saved = saveConfig(config);
    const notice = overlay?.querySelector('#i76-persistence');
    if (notice) notice.textContent = saved ? 'Settings saved.' : 'Storage denied. Session only.';
    rebuildIndex();
    updateHudLegend();
    renderModal();
    onChange?.(getState());
  }

  function setBinding(actionId: string, code: string) {
    if (!ACTION_BY_ID.has(actionId) || !code) return;
    // Clear any conflict on another action so each physical key has one clear role.
    for (const act of CONTROL_ACTIONS) {
      if (act.id !== actionId && config.bindings[act.id] === code) {
        config.bindings[act.id] = '';
      }
    }
    config.bindings[actionId] = code;
    commitConfig();
  }

  function resolveKey(physicalCode: string, { active3d = false, dropSlot }: {active3d?: boolean, dropSlot?: number} = {}) {
    const act = codeToAction.get(physicalCode);
    if (!act || (!active3d && act.id === 'menu')) {
      return { actionId: null, targetCode: physicalCode, remapped: false, isMenu: physicalCode === 'Escape' };
    }
    if (act.id === 'menu') {
      return { actionId: 'menu', targetCode: 'Escape', remapped: physicalCode !== 'Escape', isMenu: true, hdAction: null };
    }
    if (act.target.startsWith('__HD_')) {
      const isFKey = /^F\d+$/.test(physicalCode);
      if (!active3d && !isFKey) {
        return { actionId: null, targetCode: physicalCode, remapped: false, isMenu: false, hdAction: null };
      }
      return { actionId: act.id, targetCode: null, remapped: true, isMenu: false, hdAction: act.target };
    }
    if (!active3d) {
      return { actionId: null, targetCode: physicalCode, remapped: false, isMenu: false, hdAction: null };
    }
    if (act.target === '__CAMERA_CYCLE__') {
      cameraIdx = (cameraIdx + 1) % CAMERA_CYCLE.length;
      return { actionId: act.id, targetCode: CAMERA_CYCLE[cameraIdx], remapped: true, isMenu: false, hdAction: null };
    }
    // Guest number keys fire rack positions. Keep direct digit bindings
    // literal, including 6, even when the special is in another slot.
    const targetCode = act.id === 'dropSpecial' && physicalCode !== 'Digit6' &&
      dropSlot != null && Number.isInteger(dropSlot) && dropSlot >= 0 && dropSlot < 5
      ? 'Digit' + (dropSlot + 1) : act.target;
    return {
      actionId: act.id,
      targetCode,
      remapped: targetCode !== physicalCode,
      isMenu: false,
      hdAction: null,
    };
  }

  function getState(): ControlsState {
    return {
      preset: config.preset,
      autoReverse: config.autoReverse,
      bindings: { ...config.bindings },
      modalOpen: modal !== 'closed',
    };
  }

  let btnOpen: HTMLButtonElement | null = null;
  let overlay: HTMLElement | null = null;
  let listEl: HTMLElement | null = null;
  let btnWasd: HTMLButtonElement | null = null;
  let btnClassic: HTMLButtonElement | null = null;

  function ensureStyles() {
    const doc = globalThis.document;
    if (!doc || doc.getElementById('i76-controls-style')) return;
    const style = doc.createElement('style');
    style.id = 'i76-controls-style';
    style.textContent = `
      #i76-ctrl-backdrop {
        position: fixed; inset: 0; z-index: 950;
        background: rgba(10, 9, 8, 0.82); display: grid; place-items: center; padding: 16px;
      }
      #i76-ctrl-backdrop[hidden] { display: none !important; }
      #i76-ctrl-modal {
        width: min(760px, 100%); min-width: 0; max-height: 90vh; overflow: auto;
        background: #171614; color: #f8ebcf; border: 1px solid #6c5b43; border-radius: 8px;
        box-shadow: 0 24px 64px rgba(0,0,0,0.75); padding: 18px 20px;
        font: 13px/1.45 ui-monospace, monospace;
      }
      #i76-ctrl-head {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
        gap: 10px; border-bottom: 1px solid #3f362a; padding-bottom: 10px; margin-bottom: 12px;
      }
      #i76-ctrl-head h2 { margin: 0; font: 800 18px/1.2 system-ui, sans-serif; color: #ffbd55; }
      #i76-ctrl-presets { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; align-items: center; }
      #i76-persistence { display:block; min-height:1.5em; color:#ffbd55 }
      #i76-ctrl-note { color: #bfb5a3; font-size: 12px; margin: 0 0 12px; }
      #i76-ctrl-grid {
        display: grid; grid-template-columns: repeat(auto-fill, minmax(min(310px, 100%), 1fr)); gap: 8px;
      }
      .i76-ctrl-row {
        display: flex; align-items: center; justify-content: space-between; gap: 10px;
        background: #211e1a; border: 1px solid #3a3228; border-radius: 5px; padding: 7px 10px;
      }
      .i76-ctrl-row span { min-width:0; overflow-wrap:anywhere; color: #e9dec7; }
      .i76-ctrl-bind {
        min-width: 96px; text-align: center; background: #302b25; color: #ffbd55;
        border: 1px solid #74644e; border-radius: 4px; padding: 4px 10px; cursor: pointer;
        font: bold 12px ui-monospace, monospace;
      }
      .i76-ctrl-bind.capturing {
        background: #5b3b14; border-color: #ffbd55; color: #fff4d6;
      }
    `;
    doc.head.appendChild(style);
  }

  function renderModal() {
    if (!listEl) return;
    btnWasd?.classList.toggle('active', config.preset === 'wasd');
    btnClassic?.classList.toggle('active', config.preset === 'classic');
    if (btnOpen) {
      btnOpen.textContent = config.preset === 'wasd' ? 'Controls: WASD' : 'Controls: Classic';
    }
    (overlay!.querySelector('#i76-auto-reverse') as HTMLInputElement).checked = config.autoReverse;
    const activeBind = globalThis.document?.activeElement?.closest?.('.i76-ctrl-bind');
    const restoreAction = activeBind instanceof HTMLElement && listEl.contains(activeBind) ? activeBind.dataset.action : null;
    listEl.replaceChildren();
    for (const act of CONTROL_ACTIONS) {
      const row = document.createElement('div');
      row.className = 'i76-ctrl-row';
      const label = document.createElement('span');
      label.textContent = act.label;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'i76-ctrl-bind' + (modal === act.id ? ' capturing' : '');
      btn.dataset.action = act.id;
      const bound = config.bindings[act.id];
      const aliases = act.alt.filter(code => code !== bound && codeToAction.get(code) === act);
      btn.textContent = modal === act.id ? 'Press key…'
        : [bound, ...aliases].map(formatKeyCode).join(' / ');
      btn.onclick = () => {
        modal = nextBinding(modal, 'capture', act.id);
        renderModal();
      };
      row.append(label, btn);
      listEl.append(row);
    }
    if (restoreAction) {
      listEl.querySelector<HTMLElement>(`.i76-ctrl-bind[data-action="${restoreAction}"]`)?.focus?.({ preventScroll: true });
    }
  }

  function openModal() {
    if (!overlay || modal !== 'closed') return;
    modal = nextBinding(modal, 'open');
    overlay.hidden = false;
    renderModal();
    onOpen?.();
    (overlay!.querySelector('#i76-ctrl-modal') as HTMLElement).scrollTop = 0;
    (overlay!.querySelector('#i76-ctrl-close') as HTMLElement).focus({ preventScroll: true });
  }

  function closeModal() {
    if (!overlay || modal === 'closed') return;
    modal = nextBinding(modal, 'close');
    overlay.hidden = true;
    onClose?.();
  }

  function handleModalKeyDown(e: KeyboardEvent) {
    if (modal === 'closed') return false;
    e.stopPropagation();
    if (modal === 'browse' && e.code !== 'Escape') {
      if (e.code === 'Tab') {
        const items = overlay!.querySelectorAll<HTMLElement>('button:not(:disabled), input');
        const first = items[0], last = items[items.length - 1];
        if (document.activeElement === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
      return true; // Allow native keyboard activation and navigation.
    }
    e.preventDefault();
    if (modal !== 'browse') {
      if (e.code === 'Escape') {
        modal = nextBinding(modal, 'finish');
        renderModal();
        return true;
      }
      const targetId = modal;
      modal = nextBinding(modal, 'finish');
      setBinding(targetId, e.code);
      return true;
    }
    if (e.code === 'Escape') {
      closeModal();
      return true;
    }
    return true;
  }

  if (globalThis.document && containerEl) {
    ensureStyles();
    if (toolbarEl) {
      btnOpen = document.createElement('button');
      btnOpen.id = 'btn-controls';
      btnOpen.type = 'button';
      btnOpen.title = 'Switch WASD / Classic preset or click any key to rebind';
      btnOpen.onclick = () => openModal();
      toolbarEl.insertBefore(btnOpen, toolbarEl.querySelector('#btn-settings'));
    }
    overlay = document.createElement('div');
    overlay.id = 'i76-ctrl-backdrop';
    overlay.hidden = true;
    overlay.innerHTML = `
      <div id="i76-ctrl-modal" role="dialog" aria-modal="true" aria-label="Driving and Combat Controls">
        <div id="i76-ctrl-head">
          <h2>Controls & Keybindings</h2>
          <button type="button" id="i76-ctrl-close">Done</button>
        </div>
        <div id="i76-ctrl-presets">
          <button type="button" id="i76-preset-wasd">Laptop WASD + Arrows</button>
          <button type="button" id="i76-preset-classic">Classic 1997 (Numpad)</button>
          <button type="button" id="i76-ctrl-reset">Reset Preset</button>
        </div>
        <label><input id="i76-auto-reverse" type="checkbox"> 2026 Arcade Auto-Reverse (S brakes then backs up)</label>
        <p id="i76-ctrl-note">Click any action to rebind. Remapping applies during 3D driving; 2D menus and text fields always type normally. <strong id="i76-persistence" role="status">Settings save automatically.</strong></p>
        <div id="i76-ctrl-grid"></div>
      </div>
    `;
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal();
    });
    containerEl.appendChild(overlay);
    listEl = (overlay!.querySelector('#i76-ctrl-grid') as HTMLElement);
    btnWasd = (overlay!.querySelector('#i76-preset-wasd') as HTMLButtonElement);
    btnClassic = (overlay!.querySelector('#i76-preset-classic') as HTMLButtonElement);
    (overlay!.querySelector('#i76-ctrl-close') as HTMLElement).onclick = () => closeModal();
    (overlay!.querySelector('#i76-auto-reverse') as HTMLInputElement).onchange = e => setAutoReverse((e.target as HTMLInputElement).checked);
    btnWasd.onclick = () => setPreset('wasd');
    btnClassic.onclick = () => setPreset('classic');
    (overlay!.querySelector('#i76-ctrl-reset') as HTMLElement).onclick = () => setPreset(config.preset);
    renderModal();
  }

  updateHudLegend();

  return {
    resolveKey,
    setDrivingLegend,
    setPreset,
    setAutoReverse,
    setBinding,
    open: openModal,
    close: closeModal,
    isOpen: () => modal !== 'closed',
    handleModalKeyDown,
    getState,
  };
}

// Shift acknowledgement and virtual pedal are independent: the driver
// can brake, release both pedals or change direction while Tab is in flight.
export function gearStep(shift: Shift, request: Pedals, gear: string | undefined, speed: number, elapsed: number, history: {stopped: boolean, brakeMs: number, manualWait: boolean}) {
  const engaged = gear && gear !== 'N' && gear !== 'P';
  if (shift === 'to-r' || shift === 'to-d') {
    if (elapsed >= 350 || (engaged && (gear === 'R') === (shift === 'to-r'))) shift = 'idle';
  }
  const hold = (pedal: string | null) => ({ shift, pedal, pulse: false });
  switch (request) {
    case 'coast': return hold(null);
    case 'both': return hold('Numpad2');
    case 'forward':
    case 'backward': break;
    default: throw new Error('Unknown pedal request ' + request);
  }
  const reverse = request === 'backward';
  if (!gear || !Number.isFinite(speed)) return hold(reverse ? 'Numpad2' : 'Numpad8');
  const pending = shift === 'to-r' || shift === 'to-d';
  if (engaged && (gear === 'R') === reverse) {
    // With live pedal history, wait for any opposite Tab still in flight.
    return hold(history && pending ? null : 'Numpad8');
  }
  const stopped = history?.stopped ?? speed <= 2.5;
  if (!stopped || (reverse && speed > 0.35 && history?.brakeMs < 100)) return hold('Numpad2');
  const target: Shift = reverse ? 'to-r' : 'to-d';
  if (shift === 'manual' || history?.manualWait || (elapsed < 350 && (!history || pending || reverse)))
    return hold(shift === target && elapsed >= 180 ? 'Numpad8' : null);
  return { shift: target, pedal: null, pulse: true };
}

// Keep aliases and gamepad pulses independent. Only the selected virtual pedal
// reaches the guest, even when several sources request the same direction.
export function createAutoReverse(sendKey: (code: string, down: boolean) => void) {
  const forward = new Set();
  const backward = new Set();
  let pedal: string | null = null;
  let lastShift = -Infinity;
  let lastManual = -Infinity;
  let shift: Shift = 'idle';
  let brakeSince = 0, stopped = false;
  let tap: string | null = null, tapUntil = 0;

  function select(next: string | null) {
    if (next === pedal) return;
    if (pedal) sendKey(pedal, false);
    pedal = next;
    if (pedal) sendKey(pedal, true);
  }

  function reset() {
    tap = null;
    stopped = false;
    lastShift = -Infinity;
    lastManual = -Infinity;
    forward.clear();
    backward.clear();
    shift = 'idle';
    select(null);
  }

  function input(source: string, code: string, down: boolean, enabled: boolean, now: number) {
    if (!down && (forward.delete(source) || backward.delete(source))) return true;
    if (!enabled) return false;
    if (code === 'Tab') {
      if (down) {
        tap = null;
        lastShift = now;
        lastManual = now;
        shift = 'manual';
      } else if (shift === 'manual') shift = 'idle';
      return false; // Pass manual shifts through unchanged.
    }
    if (!down || (code !== 'Numpad8' && code !== 'Numpad2')) return false;
    if (code === 'Numpad2' && !backward.size) {
      brakeSince = now;
      stopped = false; // Do not inherit a previous stop when cresting a hill.
    }
    // Preserve a tap between polls. A newer direction replaces the old one.
    tap = code;
    tapUntil = now + 450;
    (code === 'Numpad8' ? forward : backward).add(source);
    return true;
  }

  function update(enabled: boolean, telemetry: {gear?: string, speedMph?: number} | null | undefined, now: number) {
    if (!enabled) return reset();
    const { gear, speedMph } = telemetry ?? {};
    if (now > tapUntil) tap = null;
    if (speedMph! <= 1.5) stopped = true;
    if (speedMph! >= 2.5) stopped = false;

    // A short brake tap brakes for one poll without requesting reverse.
    const brakeTap = tap === 'Numpad2' && !backward.size;
    if (tap === 'Numpad2') tap = null;
    const request = brakeTap || (forward.size && backward.size) ? 'both'
      : backward.size ? 'backward' : forward.size || tap ? 'forward' : 'coast';
    const next = gearStep(shift, request, gear, speedMph!, now - lastShift,
      { stopped, brakeMs: now - brakeSince, manualWait: now - lastManual < 350 });
    shift = next.shift;
    if (next.pedal === 'Numpad8' && (shift === 'idle' || shift === 'manual' ||
        !gear || !Number.isFinite(speedMph))) tap = null;
    select(next.pedal);
    if (!next.pulse) return;
    lastShift = now;
    // flushToWorker defers the up edge until a rendered frame has elapsed.
    sendKey('Tab', true);
    sendKey('Tab', false);
  }

  return { input, update, reset };
}
