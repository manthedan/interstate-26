type Assets = typeof import('../web/hd/i76_assets.mjs')
type Tables = typeof import('../web/hd/hd_material_tables.mjs')
export type I76Archive = ReturnType<Assets['createAssetArchive']>
export interface GeoModel {
  name: string
  bounds: { min: number[]; max: number[]; radius: number }
  batches: Array<{ vertices: Float32Array; vertexCount: number; texName: string | null
    tmtName?: string | null; rawTexName: string | null; materialClass: string; alphaTest: boolean }>
  drivableSurface: string | null
  surfaceType: string | null
}
export interface MapTile { width: number; height: number; rgba: Uint8Array }
export interface VdfVehicle { name: string; family?: string }
export type VcfInfo = NonNullable<ReturnType<Tables['parseVcfInfo']>>
export type VtfBindings = NonNullable<ReturnType<Tables['parseVtfBindings']>>
export interface TmtTable { kind: number; rows: number; cols: number; frames: string[][] }
export interface MatState {
  rootId?: number
  generation?: number
  family?: string
  vdfName?: string
  tmtRow?: number
  tmtFrame?: number
  wheelSpinRad?: number
  slots?: Record<string, { tmtRow: number; tmtFrame: number }>
  scheme?: number
  vtfName?: string
  vcfName?: string
  row?: number
  frame?: number
  damageTier?: number
}
export interface HdEntity {
  id: number
  asset: string
  classId: number
  vehicleRootId?: number
  parentId?: number
  flight?: { age: number; owner: number; travel: number; ground?: boolean; velocity?: number[] } | null
  isCockpit?: boolean
  xform: Float64Array
  isPlayerPart?: boolean
  matState?: MatState
}
export interface EntityContact {
  id: number
  vehicleRootId?: number
  isPlayer: boolean
  center: ArrayLike<number>
  axle: ArrayLike<number> | string
  radius?: number
  grounded?: boolean
}
export interface WheelContact {
  rootId: number
  entityId: number
  isPlayer: boolean
  side: 'left' | 'right'
  axle: 'front' | 'rear'
  pos: number[]
  dir: number[]
  speedMph: number
  slip: number
  grounded: boolean
  radius: number
}
export interface CockpitMirrorPose {
  eye: ArrayLike<number>
  dir: number[]
  up: number[]
  fovDeg: number
}
export interface MaterialTelemetry {
  wheelContacts: WheelContact[]
  steeringNorm?: number
  chassisHeadingDeg?: number
  cockpitMirrorPose?: CockpitMirrorPose
}
export interface HdTelemetry extends Partial<MaterialTelemetry> {
  gear?: string
  rpm?: number
  throttle?: number
  wrecked?: boolean
  enemies?: { id: number; x: number; y: number; z: number; armorPct: number; chassisPct?: number }[]
  wrecks?: number[]
  playerPos: ArrayLike<number> | null
  speedMph: number
  headingDeg: number
  firing: boolean
  radarContacts: { dx: number; dz: number; kind: string }[]
}
export interface Camera {
  subjectEntity?: number
  eye: ArrayLike<number>
  right: ArrayLike<number>
  up: ArrayLike<number>
  forward: ArrayLike<number>
  fovTanHalf: number
  mode: number
  usable: boolean
}
export interface HdScene {
  timestampMs: number
  active3d: boolean
  missionPath: string
  missionGen: number
  activeSmack: string
  mapOpen: boolean
  gdiOverlay?: boolean
  simPeriodMs?: number
  camera: Camera | null
  entities: HdEntity[]
  vehicleRoots: { id: number; xform: Float64Array; isPlayer: boolean }[]
  telemetry: HdTelemetry
  materialTelemetry: MaterialTelemetry
  flames: object[]
  equipment?: object
}
export interface SceneInterpolator {
  setMultiplayer?(active: boolean, rtt?: number): void
  push(scene: HdScene, wallMs: number): void
  sample(wallMs: number): HdScene | null
  reset(): void
}
export interface ExperimentOptions { device: GPUDevice; format: string; canvas: HTMLCanvasElement; depthFormat?: string }
export type MissionLighting = ReturnType<typeof import('../web/hd/hd_mission_sky.mjs').deriveMissionLighting>
export interface RoadRibbon {
  rearIndices?: Uint32Array
  vertices: Float32Array
  indices: Uint32Array
  vertexCount: number
  surface: string
  surfaceType: string
  kind: 2 | 9
  laneMarkings: boolean
  texName: string
  half: number
  route: number[][]
  xform: number[]
}
export type HdHud = ReturnType<typeof import('../web/hd/hd_hud.mjs').createHdHudOverlay>
export type RoadAtlas = ReturnType<typeof import('../web/hd/hd_map.mjs').createRoadAtlas>
export type HdController = ReturnType<typeof import('../web/native_worker/playable_hd_bridge.mjs').createHdController>
export interface ControllerState {
  mode: string
  phase: string
  presentation: string
  labsEnabled: boolean
  cameraMode: string
  renderStyle: string
  lightingPreset: string
  fleetMode: string
  hudStyle: string
  splitRatio: number
  backend: string | null
  active3d: boolean
  mapOpen: boolean
  mapPending: number
  renderingHd: boolean
  mission: string
  worldLoaded: boolean
  archiveReady: boolean
  stats: { fps: number; backend: string; width: number; height: number; drawCalls: number } | null
  packStats: { models: number; textures: number; movies: number; modelNames: string[]; textureNames: string[]; movieNames: string[] }
  activeAssets: string[]
  error: string | null
}
export interface ControllerOptions {
  stageEl: HTMLElement
  classicCanvas: HTMLCanvasElement
  hdCanvas: HTMLCanvasElement
  hdHudCanvas: HTMLCanvasElement
  hdMovieEl: HTMLVideoElement
  btnViewMode: HTMLButtonElement
  btnRenderStyle: HTMLButtonElement
  styleSelect: HTMLSelectElement
  btnLabs: HTMLButtonElement
  btnCamera: HTMLButtonElement
  btnLighting: HTMLButtonElement
  btnFleet: HTMLButtonElement
  btnHudStyle: HTMLButtonElement
  btnHdPack: HTMLButtonElement
  inputHdPack: HTMLInputElement
  initialMode?: string
  initialRenderStyle?: string
  initialLighting?: string
  initialFleetMode?: string | null
  onLog?(text: string): void
  onNotice?(text: string): void
  saveSetting?(key: string, value: string): void
  onStateChange?(state: ControllerState): void
}
export interface RenderMesh {
  destroy(): void
  stream?: Float32Array
  length?: number
  animate?(data: Float32Array, count: number): void
}
export interface DrawGroup {
  half?: number
  rearCount?: number
  instances: number
  texture: object
  alphaTest: boolean
  mask: number
  size: number
  items: Array<{ start: number; unit: number; source: {
    transforms: ArrayLike<number>[]
    hideRear: boolean[]
    material: ArrayLike<number>
    soot: number[]
  }}>
}
export type GuestSurface = 'movie' | 'menu' | 'pause-peek' | 'map' | 'drive'
export type Presentation = 'classic' | 'movie' | 'movie-paused' | 'hd-map' | 'hd-3d' | 'hd-split'
export interface HdModules {
  'i76_assets.mjs': Assets
  'hd_scene_extract.mjs': typeof import('../web/hd/hd_scene_extract.mjs')
  'hd_net_smooth.mjs': typeof import('../web/hd/hd_net_smooth.mjs')
  'hd_pack_loader.mjs': typeof import('../web/hd/hd_pack_loader.mjs')
  'hd_renderer.mjs': typeof import('../web/hd/hd_renderer.mjs')
  'hd_hud.mjs': typeof import('../web/hd/hd_hud.mjs')
  'hd_map.mjs': typeof import('../web/hd/hd_map.mjs')
}
export interface Terrain {
  heightAt(x: number, z: number): number
  patchSize: number
  gridDim: number
  usedCells?: number
  zone: Uint8Array
  cellX0: number
  cellX1: number
  cellZ0: number
  cellZ1: number
}
export interface Road {
  route?: number[][]
  points: ArrayLike<number>
  texName: string
  width: number
  surfaceType?: string
}
export interface RoadWorld {
  roads: Road[]
  terrain: Terrain | null
  archive?: I76Archive
  paletteRgb?: Uint8Array
}
export type RoadZones = ReturnType<typeof import('../web/hd/hd_road_surface.mjs').buildDrivableExclusionZones>
export interface TireEvent {
  pos: number[]
  vel: number[]
  surface: string
  intensity: number
  isSkidSmoke: boolean
  isPlayer: boolean
}
export interface GlbPrimitive {
  positions: ArrayLike<number>
  normals?: ArrayLike<number>
  colors?: ArrayLike<number>
  uvs?: ArrayLike<number>
  indices?: ArrayLike<number>
  interleaved?: boolean
  material?: number
}
export interface GlbMesh extends Partial<GlbPrimitive> { name?: string; primitives?: GlbPrimitive[] }
export interface SampleGlb extends GlbMesh {
  meshes?: GlbMesh[]
  nodes?: Array<{ children?: number[]; mesh?: number } & Record<string, unknown>>
  materials?: Array<{ pbrMetallicRoughness?: object; embeddedTexture?: { mimeType: string; bytes: Uint8Array } } & Record<string, unknown>>
  scenes?: { nodes: number[] }[]
  scene?: number
}

export interface ExperimentRenderer {
  setAssets(archive: I76Archive): void
  setWorld(world: RoadWorld | null): void
  resize(width: number, height: number): void
  render(scene: HdScene, dtSec?: number, options?: {
    lightingPreset?: string
    dynamicResolution?: boolean
    diagnostics?: boolean
    modelFor?(entity: HdEntity): GeoModel | null
  }): void | Promise<unknown>
  getStats(): { drawCalls?: number; entities?: number; frame?: number; [metric: string]: unknown }
  destroy(): void
}
export type VoxelRenderer = ExperimentRenderer
export type RaytraceRenderer = ExperimentRenderer
export interface SplatRenderer extends ExperimentRenderer {
  parseStandardSplatBuffer(buffer: ArrayBuffer): { count: number; data: Float32Array }
}
export interface StyleProcessor {
  render(options: {
    encoder: GPUCommandEncoder
    colorView: GPUTextureView
    depthView: GPUTextureView
    outView: GPUTextureView
    width: number
    height: number
    mode: string
    invViewProj?: ArrayLike<number>
    viewProj: ArrayLike<number>
    cameraPos: ArrayLike<number>
    timeSec?: number
    stopMotion?: boolean
    timestampWrites?: object
  }): void
  destroy(): void
}
export interface VfxSystem {
  readonly vertices: Float32Array
  readonly cards: Set<HdEntity>
  readonly explosions: { x: number; y: number; z: number; age: number }[]
  readonly combat: object
  vehicle(id: number, transform: ArrayLike<number>, now: number): void
  step(scene: HdScene, dt: number, terrain?: Terrain | null, options?: { tireEvents?: TireEvent[] }): Light | null | undefined
  update(scene: HdScene, dt: number, options?: { terrain?: Terrain; tireEvents?: TireEvent[] }): Light | null | undefined
  view(camera: Camera, split: boolean): Camera
  upload(x: number, z: number): number
  clear(): void
}
export interface Light { x: number; y: number; z: number; until: number }
export interface MaterialTables {
  getTmtTable(name: string): TmtTable | null
  getVtfBindings(name: string): VtfBindings | null
  getVcfInfo(name: string): VcfInfo | null
  resolveMaterialFrame(geo: string, raw: string | null, state?: MatState): ReturnType<Tables['resolveMaterialFrame']>
  clear(): void
}
export interface RenderOptions {
  split?: boolean
  mode?: string
  style?: string
  lightingPreset?: string
  fleetMode?: string
  biome?: boolean
  bloom?: boolean
}
export type HdPack = ReturnType<typeof import('../web/hd/hd_pack_loader.mjs').createRemasterPack>
export interface HdRenderer {
  readonly backend: string
  validateStyle(scene: HdScene, now: number, options: RenderOptions): Promise<void>
  setCameraMode(mode: string): void
  setWorld(world: RoadWorld | null): void
  setAssets(archive: I76Archive, pack?: HdPack): void
  resize(width: number, height: number, dpr?: number): void
  render(scene: HdScene, wallMs?: number, options?: RenderOptions): void
  getStats(): NonNullable<ControllerState['stats']> & {
    triangles: number
    entities: number
    lightingPreset: string
    style: string
    vfxParticles: number
    activeExplosions: number
    mirrorSource?: CanvasImageSource | null
    combat?: object
    experiment?: object | null
  }
  isBusy(): boolean
  destroy(): void
}
