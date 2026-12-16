// Only the WebGPU surface used by the shipping renderers.
interface Navigator {
  readonly gpu?: {
    requestAdapter(options?: object): Promise<{ requestDevice(options?: object): Promise<GPUDevice> } | null>
    getPreferredCanvasFormat(): string
  }
}
interface GPUBuffer {
  readonly size: number
  destroy(): void
  mapAsync(mode: number, offset?: number, size?: number): Promise<void>
  getMappedRange(offset?: number, size?: number): ArrayBuffer
  unmap(): void
}
declare var GPUBuffer: { prototype: GPUBuffer; [Symbol.hasInstance](value: unknown): value is GPUBuffer }
interface GPUTexture {
  readonly width: number
  readonly height: number
  readonly format: string
  createView(options?: object): GPUTextureView
  destroy(): void
}
interface GPUTextureView { label: string }
interface GPURenderPipeline { getBindGroupLayout(index: number): object }
interface GPUComputePipeline { getBindGroupLayout(index: number): object }
interface GPUCanvasContext {
  configure(config: { device: GPUDevice; format: string; alphaMode?: string; usage?: number }): void
  unconfigure(): void
  getCurrentTexture(): GPUTexture
}
interface HTMLCanvasElement { getContext(id: 'webgpu'): GPUCanvasContext | null }
interface GPUQueue {
  copyExternalImageToTexture(source: object, destination: object, size: object): void
  writeBuffer(buffer: GPUBuffer, offset: number, data: BufferSource | SharedArrayBuffer, start?: number, size?: number): void
  writeTexture(destination: object, data: BufferSource, layout: object, size: object): void
  submit(commands: object[]): void
  onSubmittedWorkDone(): Promise<void>
}
interface GPUCommandEncoder {
  resolveQuerySet(set: object, first: number, count: number, dst: GPUBuffer, offset: number): void
  beginRenderPass(options: object): GPURenderPassEncoder
  beginComputePass(options?: object): GPUComputePassEncoder
  copyBufferToBuffer(src: GPUBuffer, offset: number, dst: GPUBuffer, dstOffset: number, size: number): void
  copyTextureToBuffer(src: object, dst: object, size: object): void
  copyTextureToTexture(src: object, dst: object, size: object): void
  clearBuffer(buffer: GPUBuffer, offset?: number, size?: number): void
  finish(): object
}
interface GPUPass {
  setBindGroup(index: number, group: object, offsets?: number[] | Uint32Array, start?: number, count?: number): void
  end(): void
}
interface GPUComputePassEncoder extends GPUPass {
  setPipeline(pipeline: GPUComputePipeline): void
  dispatchWorkgroups(x: number, y?: number, z?: number): void
}
interface GPURenderPassEncoder extends GPUPass {
  setPipeline(pipeline: GPURenderPipeline): void
  setVertexBuffer(index: number, buffer: GPUBuffer, offset?: number, size?: number): void
  setIndexBuffer(buffer: GPUBuffer, format: string): void
  draw(count: number, instances?: number, first?: number, start?: number): void
  drawIndexed(count: number, instances?: number, first?: number, base?: number, start?: number): void
}
interface GPUDevice {
  createQuerySet(options: { type: string; count: number }): { destroy(): void }
  readonly queue: GPUQueue
  readonly limits: Readonly<Record<string, number>>
  readonly features: ReadonlySet<string>
  readonly lost: Promise<{ message: string; reason: string }>
  createBuffer(options: { size: number; usage: number; mappedAtCreation?: boolean; label?: string }): GPUBuffer
  createTexture(options: { size: object; format: string; usage: number; sampleCount?: number; mipLevelCount?: number; dimension?: string; label?: string }): GPUTexture
  createSampler(options?: object): object
  createBindGroup(options: object): object
  createBindGroupLayout(options: object): object
  createPipelineLayout(options: object): object
  createShaderModule(options: { code: string; label?: string }): { getCompilationInfo(): Promise<{ messages: { lineNum: number, type: string; message: string }[] }> }
  createRenderPipelineAsync(options: object): Promise<GPURenderPipeline>
  createRenderPipeline(options: object): GPURenderPipeline
  createComputePipeline(options: object): GPUComputePipeline
  createCommandEncoder(options?: object): GPUCommandEncoder
  pushErrorScope(filter: string): void
  popErrorScope(): Promise<{ message: string } | null>
  destroy(): void
}
declare const GPUTextureUsage: Record<'COPY_SRC' | 'COPY_DST' | 'TEXTURE_BINDING' | 'STORAGE_BINDING' | 'RENDER_ATTACHMENT', number>
declare const GPUBufferUsage: Record<'COPY_SRC' | 'COPY_DST' | 'MAP_READ' | 'MAP_WRITE' | 'INDEX' | 'VERTEX' | 'UNIFORM' | 'STORAGE' | 'INDIRECT' | 'QUERY_RESOLVE', number>
declare const GPUShaderStage: Record<'VERTEX' | 'FRAGMENT' | 'COMPUTE', number>
declare const GPUMapMode: Record<'READ' | 'WRITE', number>
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean
}
declare function registerProcessor(name: string, processor: new (options: AudioWorkletNodeOptions & { processorOptions: { sab: SharedArrayBuffer } }) => AudioWorkletProcessor): void
declare class FileReaderSync { readAsArrayBuffer(blob: Blob): ArrayBuffer }
interface Window {
  showDirectoryPicker?(options?: { mode?: 'read' | 'readwrite' }): Promise<FileSystemDirectoryHandle>
  playableDrop?: import('./worker').DropShell
  playableState: import('./worker').PlayableState
  playableHd: import('./hd').HdController
  playableNet?: import('./net').NetBridge
  playableNetUi?: import('./net').NetUi
  playableControls: import('./worker').Controls
}
// Emscripten generates these entry points during the build.
declare module '*/playable.mjs' { export default function create(options: object): Promise<RuntimeModule> }
declare module '*/playable_runtime.mjs' { export default function create(options: object): Promise<RuntimeModule> }
interface RuntimeModule {
  HEAPU8: Uint8Array
  HEAPU32: Uint32Array
  HEAPF32: Float32Array
  FS: { readdir(path: string): string[]; analyzePath(path: string): { exists: boolean }; lookupPath?(path: string): {node: {contents?: Uint8Array}}; unlink(path: string): void; readFile(path: string): Uint8Array; mkdirTree(path: string): void; mkdir(path: string): void; writeFile(path: string, bytes: Uint8Array, options?: { canOwn?: boolean }): void }
  onVfsEnsure(path: string): unknown
  onVfsDirty(path: string, deleted: boolean): void
  onPlayableMusic(cmd: number, track: number, volume: number): void
  onPlayableAnetTx(channel: number, id: number, type: number, ptr: number, len: number): void
  onPlayableAudio(): void
  onPlayableYield(now: number, seq: number, frame: number): void
  wasmMemory: WebAssembly.Memory
  wasmExports: WebAssembly.Exports
  wasmTable: WebAssembly.Table
  ccall(name: string, result: "string", types: string[], args: unknown[]): string
  ccall(name: string, result: string | null, types: string[], args: unknown[]): unknown
  [entry: `_${string}`]: (...args: number[]) => number
}
