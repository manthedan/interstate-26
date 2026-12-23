import type { HdScene, ControllerState } from './hd'
import type { NetState } from './net'

export type Session = 'idle' | 'booting' | 'boot-paused' | 'running' | 'paused' | 'waiting' | 'paused-waiting' | 'shutdown'
export type SessionEvent = 'start' | 'ready' | 'pause' | 'resume' | 'yield' | 'flush' | 'end'
export type InputMode = 'modal-controls' | 'modal-net' | 'modal-settings' | 'blocked' | 'driving-3d' | 'menu-2d'
export type Shift = 'idle' | 'manual' | 'to-r' | 'to-d'
export type Pedals = 'coast' | 'both' | 'forward' | 'backward'
export interface ControlsState { preset: string; autoReverse: boolean; bindings: Record<string, string>; modalOpen: boolean }
export interface ControlsOptions {
  toolbarEl?: HTMLElement
  containerEl?: HTMLElement
  hudKeysEl?: HTMLElement | null
  onOpen?: (() => void) | null
  onClose?: (() => void) | null
  onChange?: ((state: ControlsState) => void) | null
}
export interface GamepadState { connected: boolean; id: string; activeButtons: number[] }
export interface GamepadOptions {
  onKey?(code: string, down: boolean): void
  onAction?(action: 'cycleViewMode' | 'cycleLighting' | 'cycleStyle'): void
  onStatus?(state: GamepadState): void
}
export interface AssetRow { path: string; size: number; file?: File; url?: string; cacheKey?: string }
export interface GamePackage {
  game: string
  exeName: string
  dllName: string
  exeFile?: File
  dllFile?: File
  exeUrl?: string
  dllUrl?: string
  exeSize?: number
  dllSize?: number
  exeCacheKey?: string
  dllCacheKey?: string
  preloadFiles: AssetRow[]
  lazyFiles: AssetRow[]
  musicTracks: number
  skipRemoteMovies?: boolean
}
export interface Selection extends GamePackage {
  musicFiles: Map<number, File>
  musicUrls?: Map<number, string> | Record<string, string>
  remasterFiles: Array<{ relPath: string; file: File; size: number }>
}
export interface DropShell {
  nextSelection(): Promise<{ pkg: Selection; signal: AbortSignal }>
  progress(stage: string, fraction: number | null): void
  fail(reason: unknown): void
  ready(): void
}
export interface Rings {
  inputSab: SharedArrayBuffer
  audioSab: SharedArrayBuffer
  netRxSab: SharedArrayBuffer | null
}
export type PageMessage = Rings & { profile: string } & (
  | { kind: 'start' }
  | { kind: 'start-local'; pkg: GamePackage }
)
export interface IndexedFrame {
  width: number
  height: number
  frameSeq: number
  paletteSeq: number
  indices: Uint8Array
  palette: Uint8Array
}
export interface FrameMessage {
  kind: 'frame'
  hasFrame: number | boolean
  simStepMs: number
  fastSimActive: boolean
  nowMs: number
  frameSeq: number
  frame: IndexedFrame | null
  hdScene: HdScene | null
  audio: { active: number; plays: number; buffers: number; mixed: number; meter: ReturnType<AudioProducer['getMeter']> }
  media: { activeSmack: string; smackOpens: number; smackFrames: number; smackBlits: number; smackPcmBytes: number
    mciTrack: number; mciPlaying: boolean; mciPlays: number; mciVolume: number }
  anet: AnetStats | null
}
export type WorkerMessage = FrameMessage
  | { kind: 'progress'; stage: string; fraction: number | null }
  | { kind: 'load'; loaded: number; total: number }
  | { kind: 'stdout' | 'stderr'; text: string }
  | { kind: 'ready'; recomp: RecompInfo | null }
  | { kind: 'error'; message: string }
  | { kind: 'saves-unavailable'; reason: string }
  | { kind: 'done'; code: number; error: string | null }
  | { kind: 'vfs-dirty'; path: string; deleted: true; bytes: null }
  | { kind: 'vfs-dirty'; path: string; deleted: false; bytes: Uint8Array }
  | { kind: 'music'; cmd: number; track: number; volume: number }
  | { kind: 'anet-tx'; channel: number; targetPeerId: number; msgType: number; bytes: Uint8Array }
export interface GameWorker extends Pick<Worker, 'terminate' | 'onerror'> {
  onmessage(event: MessageEvent<WorkerMessage>): void
  postMessage(data: PageMessage): void
}
export type AudioProducer = ReturnType<typeof import('../web/native_worker/playable_audio.mts').createAudioProducer>
export interface OverlaySnapshot { files: Map<string, Uint8Array>; tombstones: Set<string> }
export interface OverlayStore {
  loadAll(): Promise<OverlaySnapshot>
  putFile(path: string, bytes: Uint8Array): Promise<void>
  deleteFile(path: string): Promise<void>
  clearAll(): Promise<void>
  replaceAll(snapshot: OverlaySnapshot): Promise<void>
}
export type Controls = ReturnType<typeof import('../web/native_worker/playable_controls.mts').createControlsController>
type MusicPlayer = ReturnType<typeof import('../web/native_worker/playable_music.mts').createMusicPlayer>
export interface PlayableState {
  ready: boolean
  error: string | null
  profile?: string
  mode?: string
  frames?: number
  lastFrameSeq?: number
  simStepMs?: number
  simFps?: number
  fastSimActive?: boolean
  recomp?: RecompInfo | null
  hd?: ControllerState | null
  net?: NetState | null
  controls?: ControlsState
  gamepad?: GamepadState
  audio?: FrameMessage['audio'] | null
  media?: FrameMessage['media'] | null
  anet?: FrameMessage['anet']
  music?: ReturnType<MusicPlayer['getState']>
  done?: WorkerMessage | null
  saves?: { locked: boolean; persisted: boolean | null }
}
export interface WorkerContext {
  mod: RuntimeModule
  ctrl: Int32Array
  evBuf: Int32Array
  netRxSab: SharedArrayBuffer | null
  audioProducer: AudioProducer
  pendingEvictSmks: string[]
  profile: string
  exeName: string
  musicTracks: number
  recompInfo: RecompInfo | null
}
export interface WorkerPort {
  postMessage(data: WorkerMessage, transfer?: Transferable[]): void
  onmessage(event: MessageEvent<PageMessage>): void
}
export type AudioOutput =
  | { tag: 'locked' | 'closed'; node?: never; loading?: never }
  | { tag: 'connecting'; loading: Promise<void>; node?: never }
  | { tag: 'connected'; node: AudioWorkletNode; loading?: never }
export type InputEventKind = 1 | 2 | 3 | 4 | 5 | 6
export type InputHeader = [state: 0 | 1 | 2, nowMs: number, eventCount: number, hideSoftware: 0 | 1]
export type AudioHeader = [read: number, write: number, muted: number, paused: number,
  gain: number, underruns: number, mode: 0 | 1 | 2]
export type EscapeStage = 'idle' | 'redraw' | 'down' | 'up'
export type EscapeEvent = 'cancel' | 'fast' | 'request' | 'present' | 'flush'
export interface RecompInfo {
  compilerVersion: string
  raster: boolean
  exeHit: boolean
  dllHit: boolean
  exeMs: number
  dllMs: number
  totalMs: number
  exeWasmBytes: number
  dllWasmBytes: number
  exeCompiled: number | null
  dllCompiled: number | null
}
export interface AnetStats {
  connected: boolean
  localPeerId: number
  isHost: boolean
  sessionOpen: boolean
  peerCount: number
  playerCount: number
  localDpid: number
  txPackets: number
  rxPackets: number
  txBytes: number
  rxBytes: number
  rttMs: number
}
