export interface PeSection {
  name: string
  va: number
  vSize: number
  rawOffset: number
  rawSize: number
  executable: boolean
  data: Uint8Array
}
export interface Pe32 {
  imageBase: number
  imageSize: number
  entryVa: number | null
  sections: PeSection[]
  codeRanges: number[][]
  iats: Set<number>
  exports: Set<number>
  relocations: Set<number>
}
export interface GuestFunction { pc: number; entries: number[]; ranges: number[][] }
export interface Discovery extends Omit<Pe32, "relocations"> {
  functions: GuestFunction[]
  stats: { roots: number; discovered: number; rejected: number; ms: number }
}
export type Operand = { width: number } & (
  | { kind: 'reg'; r: number }
  | { kind: 'imm'; value: number }
  | { kind: 'rel'; target: number }
  | { kind: 'st'; i: number }
  | { kind: 'es' }
  | { kind: 'mem'; base: number | null; index: number | null; scale: number; disp: number; seg: string | null }
)
export interface Instruction {
  va: number
  opcode: number
  mnemonic: string
  size: number
  opSize: number
  seg: string | null
  rep: number
  lock: boolean
  operands: Operand[]
  modrm: number | null
  cc: number | null
  wait?: boolean
  branch?: number
  fused?: boolean
  deadFlags?: boolean
  saveFp?: boolean
}
export interface CompileStats {
  compiledFunctions: number
  rasterWasm?: Uint8Array
  skippedFunctions: number
  skippedOpcodes: Record<string, number>
  instructions: number
  entries: number
  ms: number
}
export interface Program { wasmBytes: Uint8Array; stats: CompileStats }
export interface RecompCache {
  get(version: string, name: string, hash: string): Promise<(Program & { createdAt: number }) | null>
  put(version: string, name: string, hash: string, bytes: Uint8Array, stats: CompileStats): Promise<void>
  clear(options?: { requireStorage?: boolean }): Promise<void>
  list(): Promise<Array<{ key: string; compilerVersion: string; moduleName: string; sha256: string; byteLength: number; createdAt: number }>>
  deleteByPrefix(version: string): Promise<void>
}
export type WasmWriter = import('../web/recomp/wasm_emit.mts').Writer
export type WasmModule = import('../web/recomp/wasm_emit.mts').WasmModule
