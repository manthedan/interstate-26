import type { NetBridge, NetUi } from '../../types/net';
import type { EscapeStage, InputEventKind, GameWorker, WorkerMessage } from '../../types/worker';
import './playable_layout.mts';
import { createMusicTrackUrlMap } from './playable_intake.mts';
import { createPlayableDisplay } from './playable_display.mts';
import { createAudioRing, createAudioOutput } from './playable_audio.mts';
import { createOverlayStore, decodeBackup, encodeBackup } from './playable_idb.mts';
import { createMusicPlayer } from './playable_music.mts';
import { canHideSoftwareFrame, createHdController } from './playable_hd_bridge.mts';
import { createGamepadBridge } from './playable_gamepad.mts';
import { createAutoReverse, createControlsController } from './playable_controls.mts';
import { nextSession, nextEscape, isPaused, inputMode } from './playable_session.mts';

function importNet(name: 'playable_net.mjs'): Promise<typeof import('../net/playable_net.mts')>;
function importNet(name: 'playable_net_ui.mjs'): Promise<typeof import('../net/playable_net_ui.mts')>;
async function importNet(name: string) {
  const filename = import.meta.url.endsWith('.mts') ? name.replace(/\.mjs$/, '.mts') : name;
  try {
    return await import(`./net/${filename}`);
  } catch {
    return await import(`../net/${filename}`);
  }
}

if (!crossOriginIsolated) {
  throw new Error('COOP/COEP crossOriginIsolated required (Cross-Origin-Opener-Policy + Cross-Origin-Embedder-Policy)');
}

const dropShell = window.playableDrop || null;
let selectedPkg = null;
let profile = 'nitro';
let trackUrls = null;
let revokeMusicUrls: (() => void) | null = null;

const [netMod, netUiMod] = await Promise.all([
  importNet('playable_net.mjs').catch(() => null),
  importNet('playable_net_ui.mjs').catch(() => null),
]);
// Each attempt owns its worker and shared buffers. Install game listeners
// only after ready, so a canceled attempt cannot deliver into the next one.
const bootEvents: MessageEvent<WorkerMessage>[] = [];
function startSession() {
  const inputSab = new SharedArrayBuffer(4096);
  const audioSab = createAudioRing(16384);
  const netRxSab = netMod?.createNetRxRing ? netMod.createNetRxRing(262144) : null;
  const worker = (new Worker('./playable_worker.mjs', { type: 'module' }) as GameWorker);
  return { worker, inputSab, audioSab, netRxSab };
}

let resources;
let pageMeta = { game: 'nitro' };
if (dropShell) {
  while (!selectedPkg) {
    const { pkg, signal } = await dropShell.nextSelection();
    if (signal.aborted) continue;
    window.playableState = { ready: false, error: null };
    try {
      resources = startSession();
      const { worker, inputSab, audioSab, netRxSab } = resources;
      await (new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        worker.onerror = event => reject(new Error(event.message || 'Worker unavailable'));
        worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
          const data = event.data;
          if (data.kind === 'progress') dropShell.progress(data.stage, data.fraction);
          else if (data.kind === 'error') reject(new Error(data.message));
          else {
            bootEvents.push(event);
            if (data.kind === 'ready') resolve();
          }
        };
        worker.postMessage({
          kind: 'start-local', inputSab, audioSab, netRxSab, profile: pkg.game || 'nitro',
          pkg: {
            game: pkg.game,
            exeName: pkg.exeName,
            dllName: pkg.dllName,
            exeFile: pkg.exeFile,
            dllFile: pkg.dllFile,
            exeUrl: pkg.exeUrl,
            dllUrl: pkg.dllUrl,
            exeSize: pkg.exeSize,
            dllSize: pkg.dllSize,
            exeCacheKey: pkg.exeCacheKey,
            dllCacheKey: pkg.dllCacheKey,
            preloadFiles: pkg.preloadFiles,
            lazyFiles: pkg.lazyFiles,
            musicTracks: pkg.musicTracks,
            skipRemoteMovies: Boolean(pkg.skipRemoteMovies),
          },
        });
      }) as Promise<void>);
      selectedPkg = pkg;
    } catch (err) {
      resources?.worker.terminate();
      bootEvents.length = 0;
      if (!signal.aborted) {
        window.playableState.error = err instanceof Error ? err.message : String(err);
        dropShell.fail(err);
      }
    }
  }
  profile = selectedPkg.game || 'nitro';
  if (selectedPkg.musicUrls) {
    trackUrls = selectedPkg.musicUrls instanceof Map
      ? selectedPkg.musicUrls
      : new Map(Object.entries(selectedPkg.musicUrls).map(([k, v]) => [Number(k), v]));
  } else {
    const mapped = createMusicTrackUrlMap(selectedPkg.musicFiles);
    trackUrls = mapped.urls;
    revokeMusicUrls = mapped.revokeAll;
    window.addEventListener('beforeunload', () => revokeMusicUrls?.());
  }
} else {
  try {
    const res = await fetch('./meta.json');
    if (res.ok) pageMeta = await res.json();
  } catch {}
  profile = pageMeta.game || 'nitro';
  resources = startSession();
}
if (!resources) throw Error('Missing session');
const { worker, inputSab, audioSab, netRxSab } = resources;

document.title = profile === 'base' ? "Interstate '76" : "Interstate '76 — Nitro Pack";

// Both playable shells supply the same controls.
function element(id: 'screen'|'hd-screen'|'hd-hud'): HTMLCanvasElement;
function element(id: 'vol'|'input-hd-pack'|'input-import-saves'): HTMLInputElement;
function element(id: 'hd-movie'): HTMLVideoElement;
function element(id: 'hd-style-select'): HTMLSelectElement;
function element(id: `btn-${string}`): HTMLButtonElement;
function element(id: string): HTMLElement;
function element(id: string) {
  return (document.getElementById(id) as HTMLElement);
}

const stageEl = element('stage');
const canvas = element('screen');
const hdCanvas = element('hd-screen');
const hdHudCanvas = element('hd-hud');
const hdMovieEl = element('hd-movie');
const statusEl = element('status');
element('player').append(statusEl);
const perfEl = element('perf');
const audioEl = element('audio-stats');
const logEl = element('log');
const btnViewMode = element('btn-view-mode');
const btnRenderStyle = element('btn-hd-style');
const btnLighting = element('btn-hd-lighting');
const btnFleet = element('btn-hd-fleet');
const btnHudStyle = element('btn-hud-style');
const btnHdPack = element('btn-hd-pack');
const inputHdPack = element('input-hd-pack');
const btnAudio = element('btn-audio');
const volInput = element('vol');
const btnMenuEsc = element('btn-menu-esc');
const btnPause = element('btn-pause');
const btnFull = element('btn-fullscreen');
const btnReset = element('btn-reset-saves');
const btnExport = element('btn-export-saves');
const btnImport = element('btn-import-saves');
const inputImport = element('input-import-saves');
const hudKeysEl = element('hud-keys');

const display = createPlayableDisplay(canvas);
const ctrl = new Int32Array(inputSab);
const evBuf = new Int32Array(inputSab, 64);
const audioOut = createAudioOutput(audioSab, new URL('./playable_audio_worklet.mjs', import.meta.url).href);
const overlayStore = createOverlayStore({ profile });
let idbQueue = Promise.resolve();
let replacingSaves = false;
// Set when the worker booted without the stored saves. Nothing this session
// writes may reach IndexedDB, or it would replace saves the player still has.
let savesLocked = false;
let deadline = 0, pacingTimer = 0;
const simFrameTimes: number[] = [];
function recordSimFrame(nowWall: number) {
  simFrameTimes.push(nowWall);
  if (simFrameTimes.length > 60) simFrameTimes.shift();
}
function getSimFps() {
  if (simFrameTimes.length < 2) return 0;
  const span = simFrameTimes[simFrameTimes.length - 1] - simFrameTimes[0];
  return span > 0 ? ((simFrameTimes.length - 1) * 1000) / span : 0;
}
const flushChannel = new MessageChannel();
flushChannel.port1.onmessage = () => flushToWorker();

const queue: [InputEventKind, number, number, number][] = [];
const MAX_EVENTS = 240;
let session = nextSession('idle', 'start');
let audioUnlocked = false;
let musicWasPlaying = false;
let guestMs = 0, lastWake = performance.now();
let drivingPeriod = 0, lastStep = 0, polls = 0;
let curWidth = 640;
let curHeight = 480;
let mouseButtons = 0;

const musicPlayer = createMusicPlayer({
  baseUrl: '/assets/music',
  trackUrls,
  onEnded: () => enqueue(6, 0, 0, 0),
});
musicPlayer.setMuted(true);
musicPlayer.setMasterVolume(Number(volInput.value) / 100);

const urlParams = new URLSearchParams(location.search);
const fastSim = urlParams.get('fastsim') !== '0';
const requestedRate = urlParams.get('simfps');
let simRate = 20;
try { if (localStorage.getItem('i76-simfps') === '30') simRate = 30; } catch {}
if (['0', '20', '30', '60'].includes(requestedRate || '')) simRate = Number(requestedRate);
const simButton = element('btn-sim-rate');
function updateSimButton() {
  const rate = simRate === 20 ? '1997, 20 Hz' : simRate ? `${simRate} Hz` : 'uncapped';
  simButton.setAttribute('aria-label', 'Physics rate: ' + rate);
  simButton.textContent = simRate === 20 ? "Sim: '97 20Hz" : simRate ? `Sim: ${simRate}Hz` : 'Sim: Free';
}
updateSimButton();
simButton.onclick = () => {
  simRate = simRate === 20 ? 30 : 20;
  saveSetting('i76-simfps', simRate);
  updateSimButton();
  simFrameTimes.length = 0;
};
const initialHdMode = urlParams.get('mode') || (urlParams.get('hd') === '1' ? 'hd' : 'classic');
const initialRenderStyle = urlParams.get('style') || 'cinema';
const initialLighting = urlParams.get('light') || 'mission';
let initialFleetMode = urlParams.get('fleet') || urlParams.get('models');
try { initialFleetMode ||= localStorage.getItem('i76-fleet'); } catch {}

window.playableState = {
  profile, mode: dropShell ? 'local-recomp' : 'server',
  simStepMs: 0, simFps: 0, fastSimActive: false, ready: false, frames: 0, lastFrameSeq: 0, recomp: null, hd: null,
  audio: null, media: null, music: musicPlayer.getState(), net: null, anet: null, error: null, done: null,
  saves: { locked: false, persisted: null },
};

function appendLog(msg: string) {
  logEl.style.display = 'block';
  logEl.textContent += msg + '\n';
  if (logEl.textContent && logEl.textContent.length > 32000) logEl.textContent = logEl.textContent.slice(-24000);
  logEl.scrollTop = logEl.scrollHeight;
}

function idleStatus() {
  if (isPaused(session)) return 'Paused';
  return savesLocked ? 'Saves unavailable. This session will not be saved. Reload to try again.' : '';
}

function saveSetting(key: string, value: unknown) {
  try {
    localStorage.setItem(key, String(value));
    statusEl.textContent = idleStatus();
  } catch {
    statusEl.textContent = 'Storage unavailable. Setting applies to this session only.';
  }
}
const hdController = createHdController({
  saveSetting,
  onNotice: message => { statusEl.textContent = message || idleStatus(); },
  stageEl,
  classicCanvas: canvas,
  hdCanvas,
  hdHudCanvas,
  hdMovieEl,
  btnViewMode,
  btnRenderStyle,
  btnLighting,
  btnFleet,
  btnHudStyle,
  btnHdPack,
  inputHdPack,
  initialMode: initialHdMode,
  initialRenderStyle,
  initialLighting,
  initialFleetMode,
  btnLabs: element('btn-hd-labs'),
  btnCamera: element('btn-hd-camera'),
  styleSelect: element('hd-style-select'),
  onLog: appendLog,
  onStateChange: (s) => { window.playableState.hd = s; },
});
window.playableHd = hdController;
window.playableState.hd = hdController.getState();

const toolbarElForControls = element('toolbar');
const settings = element('settings');
settings.addEventListener('beforetoggle', event => {
  if ('newState' in event && event.newState === 'open') {
    settings.prepend(statusEl);
    releaseAllInputs();
  } else {
    disarm?.();
    element('player').append(statusEl);
  }
});
// Native popovers allow Tab to leave. Close when focus moves back to play.
for (const surface of [canvas, stageEl]) surface?.addEventListener('focus', () => {
  if (settings.matches(':popover-open')) settings.hidePopover();
});
// Pointer users can resume driving immediately after a quick toggle.
toolbarElForControls.addEventListener('click', event => {
  if (event.detail && [btnViewMode, btnRenderStyle, btnAudio, volInput].some(button => button === event.target)) focusGame();
});
const activeKeys = new Map<string, string>();
const heldAutoKeys = new Set();
let lastEscapeMs = 0;
let escapeStage: EscapeStage = 'idle';
const keyDownFrame = new Map<number, { frame: number, yield: number, t: number }>();
const mouseDownYield = new Map<number, { yield: number, t: number }>();
let workerYields = 0, presentations = 0;
let actionFrame = -1;
const releasedFrame = new Map<number, number>();
let clickOrigin: { id: number, x: number, y: number, point: [number, number] } | null = null;

const autoReverse = createAutoReverse((code, down) => {
  const [vk, scan, extended] = KEY_MAP[code];
  enqueue(1, vk, scan | (extended << 16), Number(down));
});

function driving() {
  return currentInput() === 'driving-3d';
}

function currentInput() {
  return inputMode(session, controls.isOpen(), !!netUi?.dialog.open,
    window.playableState.hd?.active3d && !hdController.isPausePeek(), settings.matches(':popover-open'));
}

function acceptsInput(mode = currentInput()) {
  return mode === 'driving-3d' || mode === 'menu-2d';
}

function autoReverseEnabled() {
  return !!window.playableState.controls?.autoReverse && escapeStage === 'idle' && currentInput() === 'driving-3d';
}

function releaseAllInputs() {
  clickOrigin = null;
  releasedFrame.clear();
  actionFrame = -1;
  autoReverse.reset();
  activeKeys.clear();
  heldAutoKeys.clear();
  keyDownFrame.clear();
  mouseDownYield.clear();
  mouseButtons = 0;
  escapeStage = nextEscape(escapeStage, 'cancel');
  // A full queue or deferred shell tap must never swallow release-all.
  // Preserve non-input notifications such as music completion.
  const notifications = queue.filter(([kind]) => kind === 6);
  queue.length = 0;
  queue.push(...notifications.slice(0, MAX_EVENTS - 1));
  hdController.cancelSplitDrag();
  enqueue(5, 0, 0, 0);
}

function focusGame() {
  const surface = canvas.hidden && stageEl ? stageEl : canvas;
  if (!surface.hasAttribute('tabindex')) surface.tabIndex = -1;
  surface.focus({ preventScroll: true });
}

function openDialog() {
  // Keyboard activation outside a popover does not light-dismiss it.
  if (settings.matches(':popover-open')) settings.hidePopover();
  releaseAllInputs();
}

let netBridge: NetBridge | null = null;
let netUi: NetUi | null = null;
if (netMod?.createNetBridge) {
  const iceMode = urlParams.get('ice');
  const signalParam = urlParams.get('signal') || '/signal';
  const initialRoomCode = (urlParams.get('room') || '').trim().toUpperCase();
  netBridge = netMod.createNetBridge({
    ...(iceMode === 'local' ? { iceServers: [] } : {}),
    signalUrl: signalParam,
    onLinkChange(connected, localPeerId, isHost) {
      netMod.pushNetRxEvent(netRxSab, 1, connected, localPeerId, isHost);
    },
    onPeerEvent(peerId, joined) {
      netMod.pushNetRxEvent(netRxSab, 2, peerId, joined, 0);
      if (joined) hdController.showToast('PLAYER CONNECTED', `PEER #${peerId} JOINED P2P MESH`);
      else hdController.showToast('PLAYER DISCONNECTED', `PEER #${peerId} LEFT ROOM`);
    },
    onMessage(fromPeerId, msgType, payload) {
      netMod.pushNetRxEvent(netRxSab, 3, fromPeerId, msgType, payload.byteLength, payload);
    },
    onStatus(st) {
      window.playableState.net = st;
      hdController.setMultiplayer(st.connected && st.peerCount > 0, st.rttMs || 0);
    },
  });
  window.playableNet = netBridge;
  window.playableState.net = netBridge.getState();
  const toolbarEl = element('toolbar');
  if (netUiMod?.createNetUi && toolbarEl) {
    netUi = netUiMod.createNetUi({
      netBridge,
      toolbarEl,
      containerEl: document.body,
      initialRoomCode: initialRoomCode || undefined,
      onOpen: openDialog,
      onClose: focusGame,
      onLog: appendLog,
    });
    window.playableNetUi = netUi;
  }
}

// Keep feedback visible over the modal, including in Classic view without an HD HUD.
const driveToast = element('drive-toast');
let driveToastTimer: number | undefined;
function showDriveToast(enabled: boolean) {
  const title = enabled ? 'AUTO-REVERSE: ON' : 'MANUAL SHIFT: ON';
  if (!driveToast) return hdController.showToast(title);
  driveToast.textContent = title;
  driveToast.hidden = false;
  clearTimeout(driveToastTimer);
  driveToastTimer = setTimeout(() => { driveToast.hidden = true; }, 1900);
}

const controls = createControlsController({
  toolbarEl: toolbarElForControls,
  containerEl: document.body,
  hudKeysEl,
  onOpen: () => {
    openDialog();
    element('player').inert = true;
  },
  onClose: () => {
    element('player').inert = false;
    focusGame();
  },
  onChange: (st) => {
    if (st.autoReverse !== window.playableState.controls?.autoReverse) {
      releaseAllInputs();
      showDriveToast(st.autoReverse);
    }
    window.playableState.controls = st;
  },
});
window.playableControls = controls;
window.playableState.controls = controls.getState();

function triggerEscape() {
  if (!acceptsInput()) return;
  const now = performance.now();
  if (escapeStage !== 'idle' || now - lastEscapeMs < 300) return;
  lastEscapeMs = now;
  releaseAllInputs();
  hdController.onKeyDown('Escape');
  // The first GDI present can reuse the last software back buffer.
  escapeStage = nextEscape(escapeStage, window.playableState.fastSimActive ? 'fast' : 'request');
}
if (btnMenuEsc) {
  btnMenuEsc.onclick = () => {
    focusGame();
    triggerEscape();
  };
}

function enqueue(kind: InputEventKind, a: number, b: number, c: number) {
  if (kind === 3 && queue.at(-1)?.[0] === 3) queue.pop();
  // The single music player can finish while the guest is waiting for
  // input. Keep its notification and the synthetic Escape edge deliverable.
  const reserve = escapeStage !== 'idle' && !(kind === 1 && a === 27);
  const limit = reserve ? MAX_EVENTS - 1 : MAX_EVENTS;
  if (queue.length >= limit) return;
  if (kind !== 6 && queue.length === limit - 1 && !queue.some(([k]) => k === 6)) return;
  queue.push([kind, a | 0, b | 0, c | 0]);
  if (kind === 1 && c && actionKeys.has(a) && driving()) hdController.confirmInput(actionKeys.get(a)!);

}

function flushToWorker() {
  if (session !== 'waiting') return;
  session = nextSession(session, 'flush');
  // Accumulate fractional milliseconds before rounding for the integer Win32
  // clock. A driving frame can yield several times while polling input.
  const wake = performance.now();
  if (drivingPeriod) {
    if (polls === 0) {
      guestMs += drivingPeriod;
      lastStep = wake;
    } else if (polls > 1 && wake - lastStep >= drivingPeriod) {
      // A blocking guest timer may keep polling without presenting. Give
      // it a tick only after a full period, never once per polling yield.
      guestMs += drivingPeriod;
      lastStep = deadline = wake;
    }
  } else {
    guestMs += wake - lastWake;
  }
  polls++;
  lastWake = wake;
  const nowMs = Math.max(1, Math.round(guestMs));
  if (escapeStage === 'down' || escapeStage === 'up') {
    const [vk, scan, ext] = KEY_MAP.Escape;
    enqueue(1, vk, scan | (ext << 16), Number(escapeStage === 'down'));
    escapeStage = nextEscape(escapeStage, 'flush');
  }
  // Guarantee quick keyboard taps and mouse clicks stay held across at least one
  // guest poll cycle (and one rendered frame in 3D), so modal GetAsyncKeyState
  // dialogs (Garage, Save/Load Bookmark) and DirectInput never swallow a click or tap.
  const is3dDriving = currentInput() === 'driving-3d';
  const curFrame = presentations;
  let actionBlocked = actionFrame === curFrame;
  const wallNow = performance.now();
  autoReverse.update(autoReverseEnabled(), hdController.getLatestScene()?.telemetry, wallNow);
  const send = [];
  const defer = [];
  const deferredKeys = new Set();
  const sentKeyDown = new Set();
  const deferredMouseButtons = new Set();
  const sentMouseDown = new Set();
  for (let i = 0; i < queue.length; i++) {
    const ev = queue[i];
    const [k, a, b, c] = ev;
    if (k === 1) {
      const ordered = is3dDriving && actionKeys.has(a);
      // DirectInput samples levels. Separate successive downs and leave a
      // sampled up between taps of the same key, including RMB / Digit2.
      if (ordered && c && (actionBlocked || releasedFrame.get(a) === curFrame || deferredKeys.has(a))) {
        actionBlocked = true;
        deferredKeys.add(a);
      }
      if (deferredKeys.has(a)) {
        defer.push(ev);
        continue;
      }
      if (c === 0) {
        const down = keyDownFrame.get(a);
        if (sentKeyDown.has(a) || (down && (workerYields <= down.yield || (is3dDriving && curFrame <= down.frame && wallNow - down.t < 120)))) {
          // Shell editors consume key messages in order. If a release must
          // wait for a poll, later typing (including Enter) must wait too.
          if (!is3dDriving) {
            defer.push(...queue.slice(i));
            break;
          }
          deferredKeys.add(a);
          defer.push(ev);
          continue;
        }
        if (ordered && down) releasedFrame.set(a, curFrame);
        keyDownFrame.delete(a);
      } else if (c === 1) {
        if (ordered) {
          actionFrame = curFrame;
          actionBlocked = true;
        }
        keyDownFrame.set(a, { frame: curFrame, yield: workerYields, t: wallNow });
        sentKeyDown.add(a);
      }
    } else if (k === 4) {
      if (deferredMouseButtons.has(a)) {
        defer.push(ev);
        continue;
      }
      if (b === 0) {
        const down = mouseDownYield.get(a);
        if (sentMouseDown.has(a) || (down && workerYields <= down.yield + 1 && wallNow - down.t < 120)) {
          deferredMouseButtons.add(a);
          defer.push(ev);
          continue;
        }
        mouseDownYield.delete(a);
      } else if (b === 1) {
        mouseDownYield.set(a, { yield: workerYields, t: wallNow });
        sentMouseDown.add(a);
      }
    } else if (k === 3 && (sentMouseDown.size || deferredMouseButtons.size)) {
      let mask = c;
      if (sentMouseDown.has(0) || deferredMouseButtons.has(0)) mask |= 1;
      if (sentMouseDown.has(2) || deferredMouseButtons.has(2)) mask |= 2;
      if (sentMouseDown.has(1) || deferredMouseButtons.has(1)) mask |= 4;
      if (send.length < MAX_EVENTS) send.push([k, a, b, mask]);
      else defer.push(ev);
      continue;
    } else if (k === 5) {
      keyDownFrame.clear();
      mouseDownYield.clear();
      deferredKeys.clear();
      deferredMouseButtons.clear();
      defer.length = 0;
    }
    if (send.length < MAX_EVENTS) send.push(ev);
    else defer.push(ev);
  }
  const n = send.length;
  for (let i = 0; i < n; i++) {
    const [k, a, b, c] = send[i];
    evBuf[i * 4] = k;
    evBuf[i * 4 + 1] = a;
    evBuf[i * 4 + 2] = b;
    evBuf[i * 4 + 3] = c;
  }
  queue.length = 0;
  for (let i = 0; i < defer.length; i++) queue.push(defer[i]);
  const hd = hdController.getState();
  Atomics.store(ctrl, 3, +(fastSim && escapeStage === 'idle' && canHideSoftwareFrame(hd)));
  Atomics.store(ctrl, 1, nowMs);
  Atomics.store(ctrl, 2, n);
  Atomics.store(ctrl, 0, 2);
  Atomics.notify(ctrl, 0, 1);
}

// Complete US keyboard code -> [Win32 VK, AT Set-1 scancode, extended]
const KEY_MAP: Record<string, number[]> = {
  Escape: [0x1b, 0x01, 0], Enter: [0x0d, 0x1c, 0], Tab: [0x09, 0x0f, 0],
  Backspace: [0x08, 0x0e, 0], Space: [0x20, 0x39, 0],
  ShiftLeft: [0x10, 0x2a, 0], ShiftRight: [0x10, 0x36, 0],
  ControlLeft: [0x11, 0x1d, 0], ControlRight: [0x11, 0x1d, 1],
  AltLeft: [0x12, 0x38, 0], AltRight: [0x12, 0x38, 1],
  ArrowUp: [0x26, 0x48, 1], ArrowDown: [0x28, 0x50, 1],
  ArrowLeft: [0x25, 0x4b, 1], ArrowRight: [0x27, 0x4d, 1],
  Insert: [0x2d, 0x52, 1], Delete: [0x2e, 0x53, 1],
  Home: [0x24, 0x47, 1], End: [0x23, 0x4f, 1],
  PageUp: [0x21, 0x49, 1], PageDown: [0x22, 0x51, 1],
  Numpad0: [0x60, 0x52, 0], Numpad1: [0x61, 0x4f, 0], Numpad2: [0x62, 0x50, 0],
  Numpad3: [0x63, 0x51, 0], Numpad4: [0x64, 0x4b, 0], Numpad5: [0x65, 0x4c, 0],
  Numpad6: [0x66, 0x4d, 0], Numpad7: [0x67, 0x47, 0], Numpad8: [0x68, 0x48, 0],
  Numpad9: [0x69, 0x49, 0], NumpadAdd: [0x6b, 0x4e, 0], NumpadSubtract: [0x6d, 0x4a, 0],
  NumpadMultiply: [0x6a, 0x37, 0], NumpadDivide: [0x6f, 0x35, 1], NumpadEnter: [0x0d, 0x1c, 1],
  Minus: [0xbd, 0x0c, 0], Equal: [0xbb, 0x0d, 0], BracketLeft: [0xdb, 0x1a, 0],
  BracketRight: [0xdd, 0x1b, 0], Backslash: [0xdc, 0x2b, 0], Semicolon: [0xba, 0x27, 0],
  Quote: [0xde, 0x28, 0], Backquote: [0xc0, 0x29, 0], Comma: [0xbc, 0x33, 0],
  Period: [0xbe, 0x34, 0], Slash: [0xbf, 0x35, 0],
};
const DIGIT_SC = [0x0b, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a];
for (let d = 0; d <= 9; d++) KEY_MAP['Digit' + d] = [0x30 + d, DIGIT_SC[d], 0];
const ALPHA_SC = {
  A:0x1e,B:0x30,C:0x2e,D:0x20,E:0x12,F:0x21,G:0x22,H:0x23,I:0x17,J:0x24,
  K:0x25,L:0x26,M:0x32,N:0x31,O:0x18,P:0x19,Q:0x10,R:0x13,S:0x1f,T:0x14,
  U:0x16,V:0x2f,W:0x11,X:0x2d,Y:0x15,Z:0x2c,
};
for (const [ch, sc] of Object.entries(ALPHA_SC)) KEY_MAP['Key' + ch] = [ch.charCodeAt(0), sc, 0];
for (let f = 1; f <= 12; f++) KEY_MAP['F' + f] = [0x6f + f, f <= 10 ? 0x3a + f : (f === 11 ? 0x57 : 0x58), 0];

// Match resolved guest keys so aliases, remaps and gamepads share the same
// ordering and feedback without delaying steering or shell typing.
const actionKeys = new Map([
  [KEY_MAP.Tab[0], 'SHIFT'], [KEY_MAP.Enter[0], 'CYCLE'],
  [KEY_MAP.Period[0], 'SHIFT'], [KEY_MAP.Comma[0], 'SHIFT'],
  [KEY_MAP.Space[0], 'FIRE'], [KEY_MAP.KeyL[0], 'LINK'],
]);
for (let i = 1; i <= 9; i++) actionKeys.set(KEY_MAP['Digit' + i][0], 'SLOT ' + i);

function mapMouse(e: PointerEvent) {
  const r = (stageEl || canvas).getBoundingClientRect();
  const x = Math.max(0, Math.min(curWidth - 1, Math.floor(((e.clientX - r.left) * curWidth) / r.width)));
  const y = Math.max(0, Math.min(curHeight - 1, Math.floor(((e.clientY - r.top) * curHeight) / r.height)));
  return [x, y];
}

// Let the browser handle popover dismissal and native control keys. Plain Tab
// still shifts gears while driving. Shift+Tab always reaches the toolbar.
function isUiKey(e: KeyboardEvent) {
  if (!(e.target instanceof Element)) return false;
  if (e.code === 'Tab') return e.shiftKey || (e.target !== canvas && e.target !== stageEl) || !driving();
  if (!toolbarElForControls.contains(e.target)) return false;
  return e.code === 'Enter' || e.code === 'Space' ||
    (e.target.matches('input,select') && /^(Arrow|Page|Home|End)/.test(e.code));
}

window.addEventListener('keydown', (e) => {
  const mode = currentInput();
  if (mode === 'modal-controls') {
    controls.handleModalKeyDown(e);
    return;
  }
  if (!acceptsInput(mode) || isUiKey(e)) return;
  if (e.code === 'F7' || e.code === 'F8' || e.code === 'F9' || e.code === 'F10') {
    if (e.repeat) {
      e.preventDefault();
      return;
    }
    if (hdController.onKeyDown(e.code)) {
      e.preventDefault();
      return;
    }
  }
  if (window.playableState.media?.activeSmack && e.code === 'Space') {
    if (!e.repeat) triggerEscape();
    e.preventDefault();
    return;
  }
  const is3dDriving = mode === 'driving-3d';
  const res = controls.resolveKey(e.code, {
    active3d: is3dDriving, dropSlot: hdController.getLatestScene()?.equipment?.dropSlot,
  });
  if (res.hdAction != null) {
    if (!e.repeat) {
      if (res.hdAction === '__HD_MODE__') hdController.cycleViewMode();
      else if (res.hdAction === '__HD_CLASSIC__')
        hdController.setViewMode(window.playableState.hd?.mode === 'classic' ? 'hd' : 'classic');
      else if (res.hdAction === '__HD_PREV__' && window.playableState.hd?.mode !== 'classic') hdController.cycleRenderStyle(-1);
      else if (res.hdAction === '__HD_STYLE__' && window.playableState.hd?.mode !== 'classic') hdController.cycleRenderStyle();
      else if (res.hdAction === '__HD_LIGHT__' && window.playableState.hd?.mode !== 'classic') hdController.cycleLightingPreset();
      else if (res.hdAction === '__HD_HUD__' && window.playableState.hd?.mode !== 'classic') hdController.onKeyDown('F10');
    }
    e.preventDefault();
    return;
  }
  if (res.isMenu) {
    if (!e.repeat) triggerEscape();
    e.preventDefault();
    return;
  }
  // Let held keys (especially Backspace) repeat in shell editors only.
  if (e.repeat && (is3dDriving || res.remapped || activeKeys.get(e.code) !== e.code)) {
    e.preventDefault();
    return;
  }
  const m = KEY_MAP[res.targetCode];
  if (!m) return;
  if (autoReverse.input(e.code, res.targetCode, true, autoReverseEnabled(), performance.now())) {
    heldAutoKeys.add(e.code);
    e.preventDefault();
    return;
  }
  // The guest can handle WM_KEYDOWN itself or call TranslateMessage.
  // Injecting a parallel WM_CHAR would duplicate translated characters.
  activeKeys.set(e.code, res.targetCode);
  enqueue(1, m[0], m[1] | (m[2] << 16), 1);
  e.preventDefault();
});
window.addEventListener('keyup', (e) => {
  const heldByGame = activeKeys.has(e.code) || heldAutoKeys.has(e.code);
  if (!heldByGame && (!acceptsInput() || isUiKey(e))) return;
  heldAutoKeys.delete(e.code);
  if (e.code === 'Escape' || (!activeKeys.has(e.code) && controls.getState().bindings.menu === e.code)) {
    e.preventDefault();
    return;
  }
  const targetCode = activeKeys.get(e.code) || e.code;
  activeKeys.delete(e.code);
  if (autoReverse.input(e.code, targetCode, false, autoReverseEnabled(), performance.now())) {
    e.preventDefault();
    return;
  }
  const m = KEY_MAP[targetCode];
  if (!m) return;
  // Several physical controls can hold the same rack key.
  if ([...activeKeys.values()].includes(targetCode)) {
    e.preventDefault();
    return;
  }
  enqueue(1, m[0], m[1] | (m[2] << 16), 0);
  e.preventDefault();
});
window.addEventListener('blur', () => {
  releaseAllInputs();
});

const gamepadBridge = createGamepadBridge({
  onKey(code, down) {
    if (!acceptsInput()) return;
    if (autoReverse.input('pad:' + code, code, down, autoReverseEnabled(), performance.now())) return;
    if (code === 'Escape') {
      if (down) triggerEscape();
      return;
    }
    if (down && hdController.onKeyDown(code)) return;
    const m = KEY_MAP[code];
    if (!m) return;
    enqueue(1, m[0], m[1] | (m[2] << 16), down ? 1 : 0);
  },
  onAction(action) {
    if (!acceptsInput()) return;
    if (action === 'cycleViewMode') hdController.cycleViewMode();
    else if (action === 'cycleLighting') hdController.cycleLightingPreset();
    else if (action === 'cycleStyle') hdController.cycleRenderStyle();
  },
  onStatus(st) {
    window.playableState.gamepad = st;
    hdController.setGamepadStatus(st);
  },
});
(function pollGamepad(now) {
  if (session !== 'shutdown') {
    if (window.playableState.ready && !isPaused(session)) gamepadBridge.poll(now);
    requestAnimationFrame(pollGamepad);
  }
})(performance.now());

const isShutdown = () => session === 'shutdown';
let audioRequest = 0;
async function enableAudio(toggle = false) {
  if (session === 'shutdown' || (audioUnlocked && !toggle)) return;
  if (!toggle && btnAudio.getAttribute('aria-busy') === 'true') return;
  const id = ++audioRequest;
  if (btnAudio.getAttribute('aria-busy') === 'true') {
    audioOut.setMuted(true);
    btnAudio.removeAttribute('aria-busy');
    btnAudio.textContent = 'Unmute Audio';
    return;
  }
  try {
    const muted = audioUnlocked && !musicPlayer.getState().muted;
    if (!audioUnlocked) {
      audioOut.setMuted(true);
      btnAudio.setAttribute('aria-busy', 'true');
      btnAudio.textContent = 'Starting…';
      await audioOut.unlock();
      if (id !== audioRequest) return;
      btnAudio.removeAttribute('aria-busy');
      if (isShutdown() || audioUnlocked) return;
      audioUnlocked = true;
      audioOut.setVolume(Number(volInput.value) / 100);
    }
    audioOut.setMuted(muted);
    musicPlayer.setMuted(muted);
    if (!muted && !isPaused(session)) musicPlayer.unlock();
    btnAudio.textContent = muted ? 'Unmute Audio' : 'Mute Audio';
    btnAudio.classList.toggle('active', !muted);
  } catch (err) {
    if (id !== audioRequest) return;
    btnAudio.removeAttribute('aria-busy');
    btnAudio.textContent = 'Unmute Audio';
    statusEl.textContent = 'Audio unavailable. Try again.';
  }
}

const pointerTarget = stageEl || canvas;
function releaseSecondary() {
  const target = activeKeys.get('MouseRight');
  if (!target) return false;
  activeKeys.delete('MouseRight');
  if (![...activeKeys.values()].includes(target)) {
    const [vk, scan, ext] = KEY_MAP[target];
    enqueue(1, vk, scan | (ext << 16), 0);
  }
  return true;
}
// Pointerup only arrives after the last button in a chord is released.
pointerTarget.addEventListener('lostpointercapture', () => {
  hdController.cancelSplitDrag();
  releaseSecondary();
});
pointerTarget.addEventListener('pointercancel', releaseAllInputs);
function withinClick(e: PointerEvent) {
  if (clickOrigin?.id !== e.pointerId) return false;
  if (Math.hypot(e.clientX - clickOrigin.x, e.clientY - clickOrigin.y) <= 5) return true;
  clickOrigin = null; // Once dragged, never snap back.
  return false;
}
pointerTarget.addEventListener('pointerdown', (e) => {
  if (!acceptsInput()) return;
  focusGame();
  enableAudio();
  if (hdController.handleSplitPointer(e, 'down')) {
    pointerTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
    return;
  }
  pointerTarget.setPointerCapture(e.pointerId);
  const [x, y] = mapMouse(e);
  if (e.button === 2 && currentInput() === 'driving-3d') {
    const action = controls.resolveKey('MouseRight', { active3d: true });
    if (action.actionId === 'fireSecondary' && action.targetCode !== null) {
      const [vk, scan, ext] = KEY_MAP[action.targetCode];
      activeKeys.set('MouseRight', action.targetCode);
      enqueue(1, vk, scan | (ext << 16), 1);
      e.preventDefault();
      return;
    }
  }
  if (e.button === 0 && !driving())
    clickOrigin = { id: e.pointerId, x: e.clientX, y: e.clientY, point: [x, y] };
  if (e.button === 0) mouseButtons |= 1;
  else if (e.button === 2) mouseButtons |= 2;
  enqueue(4, e.button, 1, (x << 16) | (y & 0xffff));
  e.preventDefault();
});
pointerTarget.addEventListener('pointermove', (e) => {
  if (!acceptsInput()) return;
  if (!(e.buttons & 2)) releaseSecondary();
  if (hdController.handleSplitPointer(e, 'move') || withinClick(e)) return;
  const [x, y] = mapMouse(e);
  enqueue(3, x, y, mouseButtons);
});
pointerTarget.addEventListener('pointerup', (e) => {
  if (!acceptsInput()) return;
  if (e.button === 2 && releaseSecondary()) return;
  if (hdController.handleSplitPointer(e, 'up')) return;
  const [x, y] = withinClick(e) ? clickOrigin!.point : mapMouse(e);
  clickOrigin = null;
  if (e.button === 0) mouseButtons &= ~1;
  else if (e.button === 2) mouseButtons &= ~2;
  enqueue(4, e.button, 0, (x << 16) | (y & 0xffff));
});
pointerTarget.addEventListener('contextmenu', (e) => e.preventDefault());

btnAudio.onclick = () => enableAudio(true);
volInput.oninput = () => {
  const vol = Number(volInput.value) / 100;
  if (audioUnlocked) audioOut.setVolume(vol);
  musicPlayer.setMasterVolume(vol);
};
btnPause.onclick = () => {
  if (session === 'shutdown') return;
  const paused = !isPaused(session);
  session = nextSession(session, paused ? 'pause' : 'resume');
  hdController.setPaused(paused);
  btnPause.textContent = paused ? 'Resume' : 'Pause';
  btnPause.setAttribute('aria-pressed', String(paused));
  if (paused || statusEl.textContent === 'Paused') statusEl.textContent = idleStatus();
  if (paused) {
    releaseAllInputs();
    clearTimeout(pacingTimer);
    deadline = 0;
    audioOut.setPaused(true);
    musicWasPlaying = musicPlayer.getState().playing;
    if (musicWasPlaying) musicPlayer.pause();
  } else {
    focusGame();
    lastWake = lastStep = performance.now();
    audioOut.setPaused(false);
    if (musicWasPlaying) musicPlayer.resume();
    else if (!musicPlayer.getState().muted) musicPlayer.unlock();
    musicWasPlaying = false;
    flushToWorker();
  }
};
btnFull.onclick = async () => {
  if (btnFull.getAttribute('aria-busy') === 'true') return;
  btnFull.setAttribute('aria-busy', 'true');
  btnFull.textContent = 'Switching…';
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await (stageEl || canvas).requestFullscreen();
  } catch {
    statusEl.textContent = 'Fullscreen unavailable. Try again.';
  } finally {
    btnFull.removeAttribute('aria-busy');
    btnFull.textContent = 'Fullscreen';
  }
};
const errorText = (err: unknown) => err instanceof Error ? err.message : String(err);

// Replacing saves cannot be undone, so it takes a second, separate click.
// A double click keeps moving lastClick and never confirms. Key repeat is
// dropped, because its first repeat can come later than any double click.
let disarm: (() => void) | null = null;
let armedButton: HTMLButtonElement | null = null;
let lastClick = 0;
for (const button of [btnReset, btnImport]) {
  button.addEventListener('keydown', e => { if (e.repeat && e.key !== 'Tab') e.preventDefault(); });
}
function confirmed(button: HTMLButtonElement, label: string, prompt: string) {
  const now = performance.now(), separate = now - lastClick > 500;
  lastClick = now;
  if (armedButton === button) {
    if (separate) disarm?.();
    return separate;
  }
  disarm?.();
  const original = button.textContent;
  const timer = setTimeout(() => disarm?.(), 10000);
  armedButton = button;
  button.textContent = label;
  statusEl.textContent = prompt;
  disarm = () => {
    clearTimeout(timer);
    disarm = armedButton = null;
    button.textContent = original;
    if (statusEl.textContent === prompt) statusEl.textContent = idleStatus();
  };
  return false;
}

async function replaceSaves(button: HTMLButtonElement, busy: string, failure: string, run: () => Promise<void>) {
  const original = button.textContent;
  replacingSaves = true;
  statusEl.textContent = '';
  button.textContent = busy;
  try {
    const replaced = idbQueue.then(run);
    // Hold new dirty snapshots until the outcome is known. Replay them
    // on failure and discard them only when the replacement committed.
    idbQueue = replaced.catch(() => { replacingSaves = false; });
    await replaced;
    location.reload();
  } catch (err) {
    button.textContent = original;
    statusEl.textContent = failure + errorText(err);
  }
}

btnReset.onclick = () => {
  if (replacingSaves || !confirmed(btnReset, 'Erase All Saves?',
    'This erases every save for this game in this browser. Click again to erase.')) return;
  replaceSaves(btnReset, 'Resetting…', 'Reset failed: ', () => overlayStore.clearAll());
};

btnExport.onclick = async () => {
  if (btnExport.getAttribute('aria-busy') === 'true') return;
  disarm?.();
  btnExport.setAttribute('aria-busy', 'true');
  try {
    await idbQueue;
    const snapshot = await overlayStore.loadAll();
    if (!snapshot.files.size) throw Error('There are no saves yet.');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([encodeBackup(profile, snapshot)], { type: 'application/json' }));
    link.download = `interstate-26-${profile}-saves-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    statusEl.textContent = 'Backup downloaded: ' + link.download;
  } catch (err) {
    statusEl.textContent = 'Backup failed: ' + errorText(err);
  } finally {
    btnExport.removeAttribute('aria-busy');
  }
};

let restore: ReturnType<typeof decodeBackup> | null = null;
let restoreChoice = 0;
btnImport.onclick = () => {
  if (replacingSaves) return;
  if (armedButton !== btnImport || !restore) return inputImport.click();
  if (!confirmed(btnImport, '', '')) return;
  const snapshot = restore;
  replaceSaves(btnImport, 'Restoring…', 'Restore failed: ', () => overlayStore.replaceAll(snapshot));
};
inputImport.onchange = async () => {
  const file = inputImport.files?.[0];
  inputImport.value = '';
  if (!file || replacingSaves) return;
  disarm?.();
  restore = null;
  // A slow read must not replace the backup named in a newer prompt.
  const choice = ++restoreChoice;
  const stale = () => choice !== restoreChoice || replacingSaves;
  try {
    if (file.size > 64 * 1024 * 1024) throw Error('This file is too large to be a save backup.');
    const text = await file.text();
    if (stale()) return;
    restore = decodeBackup(text, profile);
    const made = new Date(restore.createdAt);
    const when = Number.isNaN(made.getTime()) ? 'this backup' : 'the backup from ' + made.toLocaleString();
    confirmed(btnImport, 'Replace Saves?', `This replaces your current saves with ${when}. Click again to replace.`);
  } catch (err) {
    if (stale()) return;
    restore = null;
    statusEl.textContent = 'Restore failed: ' + errorText(err);
  }
};

// Without this, the browser may evict saves when the disk runs low. Ask once
// there is something to keep, since some browsers show a prompt.
let persistence: Promise<void> | undefined;
async function keepStorage() {
  let persisted = null;
  try { persisted = await navigator.storage.persisted() || await navigator.storage.persist(); } catch {}
  window.playableState.saves = { locked: savesLocked, persisted };
}

function endSession() {
  session = nextSession(session, 'end');
  clearTimeout(pacingTimer);
  releaseAllInputs();
  audioOut.setPaused(true);
  audioOut.destroy().catch(appendLog);
  gamepadBridge.dispose();
  musicPlayer.stop();
  hdController.destroy();
  netUi?.destroy?.();
  netBridge?.disconnect?.();
  // Reloading is the only way to run the game again. The button is inside the
  // stage so that fullscreen shows it. It takes no focus, because a held fire
  // key would press it.
  const restart = document.createElement('button');
  restart.id = 'btn-restart';
  restart.textContent = 'Start Again';
  restart.onclick = async () => {
    restart.disabled = true;
    await idbQueue;
    location.reload();
  };
  stageEl.append(restart);
}
worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
  if (session === 'shutdown') return;
  if (data.kind === 'progress') {
    statusEl.textContent = data.stage;
    dropShell?.progress(data.stage, data.fraction);
  } else if (data.kind === 'load') {
    statusEl.textContent = `Loading assets ${data.loaded}/${data.total}…`;
  } else if (data.kind === 'ready') {
    lastWake = performance.now();
    session = nextSession(session, 'ready');
    window.playableState.ready = true;
    window.playableState.recomp = data.recomp || null;
    statusEl.textContent = idleStatus();
    dropShell?.ready();
    if (selectedPkg) hdController.populateFromLocalPackage(selectedPkg);
    else hdController.populateFromServerMeta(pageMeta);
  } else if (data.kind === 'saves-unavailable') {
    savesLocked = true;
    window.playableState.saves = { locked: true, persisted: null };
    appendLog(`Your saves could not be loaded (${data.reason}). They have not been changed. Nothing from this session will be saved. Reload to try again.`);
  } else if (data.kind === 'vfs-dirty') {
    if (savesLocked) return;
    const { path, deleted, bytes } = data;
    const gated = replacingSaves;
    idbQueue = idbQueue
      .then(() => gated && replacingSaves ? undefined : (deleted ? overlayStore.deleteFile(path) : overlayStore.putFile(path, bytes)))
      .then(() => { persistence ??= keepStorage(); })
      .catch((err: unknown) => appendLog(`IDB save error (${path}): ${err}`));
  } else if (data.kind === 'music') {
    if (data.cmd === 1) musicPlayer.play(data.track);
    else if (data.cmd === 2) musicPlayer.stop();
    else if (data.cmd === 3) musicPlayer.pause();
    else if (data.cmd === 4) musicPlayer.resume();
    else if (data.cmd === 5) musicPlayer.setMusicVolume(data.volume);
    // Commands from the current guest step can arrive after the pause click.
    if (isPaused(session) && data.cmd !== 5) {
      musicWasPlaying = data.cmd === 1 || data.cmd === 4;
      if (musicWasPlaying) musicPlayer.pause();
    }
    window.playableState.music = musicPlayer.getState();
  } else if (data.kind === 'anet-tx') {
    netBridge?.send(data.channel, data.targetPeerId, data.msgType, data.bytes);
  } else if (data.kind === 'frame') {
    workerYields++;
    const nowWall = performance.now();
    const hdBefore = hdController.getState();
    const hasGdiMenu = Boolean(data.hdScene?.gdiOverlay);
    if (data.frame) {
      curWidth = data.frame.width;
      curHeight = data.frame.height;
      // Avoid uploading 640x480 classic frames to a hidden WebGL canvas in full HD mode,
      // but always present when a GDI menu/pause overlay is active.
      if (hasGdiMenu || data.hdScene?.mapOpen || !data.hdScene?.active3d || (!data.fastSimActive && !canHideSoftwareFrame(hdBefore))) {
        display.present(data.frame.indices, data.frame.palette, curWidth, curHeight, data.frame.paletteSeq);
      }
      window.playableState.frames = (window.playableState.frames ?? 0) + 1;
      window.playableState.lastFrameSeq = data.frame.frameSeq;
      recordSimFrame(nowWall);
      if (!data.fastSimActive) escapeStage = nextEscape(escapeStage, 'present');
    }
    if (data.hasFrame) {
      presentations++;
      drivingPeriod = simRate && data.hdScene?.active3d && !hasGdiMenu
        ? 1000 / simRate : 0;
      polls = 0;
    }
    if (data.hdScene) {
      data.hdScene.simPeriodMs = drivingPeriod;
      hdController.onSceneFrame(data.hdScene, nowWall);
      controls.setDrivingLegend(Boolean(data.hdScene.active3d));
    } else if (data.media) {
      hdController.setActiveSmack(data.media.activeSmack);
    }
    const st = display.getStats();
    const hdSt = hdController.getState();
    const simFps = getSimFps() || st.fps;
    const { simStepMs, fastSimActive } = data;
    Object.assign(window.playableState, { simFps, simStepMs, fastSimActive });
    perfEl.textContent = hdSt.renderingHd && hdSt.stats
      ? `hd: ${hdSt.stats.fps.toFixed(1)} fps | ${hdSt.stats.backend} (${hdSt.stats.width}x${hdSt.stats.height}) | draws: ${hdSt.stats.drawCalls} | sim: ${simFps.toFixed(1)} fps (${simStepMs.toFixed(1)} ms${fastSimActive ? ' · fast' : ''})`
      : `fps: ${simFps.toFixed(1)} | p95: ${st.p95Ms.toFixed(1)} ms | mode: ${st.mode} (${st.width}x${st.height})`;
    window.playableState.audio = data.audio;
    window.playableState.media = data.media || null;
    window.playableState.anet = data.anet || null;
    window.playableState.music = musicPlayer.getState();
    if (data.audio) {
      const rms = data.audio.meter?.rms ?? 0;
      const m = window.playableState.music;
      const mStr = m.playing ? ` | music: trk ${m.track}` : '';
      audioEl.textContent = `audio: ${m.muted ? 'muted' : 'live'} | voices: ${data.audio.active} | plays: ${data.audio.plays} | rms: ${rms.toFixed(3)}${mStr}`;
    }
    session = nextSession(session, 'yield');
    if (session !== 'waiting') return;
    // Keep an absolute frame clock. Polling yields never consume a frame
    // budget. Sample queued input at wake-up, while the worklet keeps draining.
    if (!data.hasFrame || !simRate) {
      flushChannel.port2.postMessage(null);
    } else {
      const period = drivingPeriod || 1000 / 60;
      // Recover short scheduling stalls without stretching the virtual step.
      // Re-anchor after suspension or a long load to avoid a catch-up burst.
      if (!deadline || nowWall - deadline > 250 || (!drivingPeriod && deadline < nowWall - period))
        deadline = nowWall;
      deadline += period;
      const wait = deadline - performance.now();
      if (wait > 0) pacingTimer = setTimeout(flushToWorker, wait);
      else flushChannel.port2.postMessage(null);
    }
  } else if (data.kind === 'done') {
    endSession();
    window.playableState.done = data;
    statusEl.textContent = data.code ? `The game stopped (code ${data.code}).` : 'The game has closed.';
    if (data.error) appendLog(data.error);
  } else if (data.kind === 'error') {
    endSession();
    window.playableState.error = data.message;
    statusEl.textContent = 'Error';
    dropShell?.fail(data.message);
    appendLog(data.message);
  } else if (data.kind === 'stderr') {
    if (data.text.includes('UNHANDLED') || data.text.includes('failed')) {
      appendLog(data.text);
    }
  }
};
worker.onerror = (e) => {
  endSession();
  window.playableState.error = e.message;
  statusEl.textContent = 'Worker Error';
  dropShell?.fail(e.message);
  appendLog(e.message);
};

if (dropShell) {
  for (const event of bootEvents) worker.onmessage(event);
} else {
  focusGame();
  worker.postMessage({ kind: 'start', inputSab, audioSab, netRxSab, profile });
}
