// The local HTTP server imports the same folder classifier as the page.
// Keep Node's additional globals confined to the server project.
declare const process: { argv: string[] }
interface Buffer extends Uint8Array {
  readUInt16BE(offset?: number): number
  readUInt32BE(offset?: number): number
  writeUInt16BE(value: number, offset: number): number
  writeUInt32BE(value: number, offset: number): number
  copy(target: Buffer, offset: number): number
  subarray(start?: number, end?: number): Buffer
}
declare const Buffer: {
  alloc(size: number): Buffer
  allocUnsafe(size: number): Buffer
  from(data: string | number[], encoding?: string): Buffer
  concat(parts: Uint8Array[]): Buffer
}
interface Heartbeat { unref(): void }
declare function setInterval(callback: () => void, ms: number): Heartbeat
declare function clearInterval(timer: Heartbeat): void
declare module 'node:buffer' { export function isUtf8(data: Uint8Array): boolean }
declare module 'node:url' { export function pathToFileURL(path: string): URL }
declare module 'node:crypto' {
  export function randomInt(max: number): number
  export function createHash(name: string): { update(data: string): { digest(encoding: 'base64'): string } }
}
declare module 'node:http' {
  export interface IncomingMessage { url: string; method: string; headers: Record<string, string | undefined> }
  interface ServerResponse {
    setHeader(key: string, value: string): void
    writeHead(status: number, headers?: Record<string, string>): this
    end(body?: string | Uint8Array): void
  }
  export interface Socket {
    writable: boolean
    writableLength: number
    destroy(): void
    end(body?: string): void
    write(body: string | Buffer): boolean
    setTimeout(ms: number, callback: () => void): void
    on(event: 'data', callback: (chunk: Buffer) => void): void
    on(event: 'end' | 'close' | 'error', callback: () => void): void
    unshift(chunk: Buffer): void
  }
  export type Upgrade = (req: IncomingMessage, socket: Socket, head: Buffer) => void
  export interface Server {
    listenerCount(event: string): number
    on(event: 'upgrade', listener: Upgrade): void
    once(event: 'close', listener: () => void): void
    off(event: 'upgrade' | 'close', listener: Upgrade | (() => void)): void
    listen(port: number, callback: () => void): void
    listen(port: number, host: string, callback: () => void): void
    address(): { port: number }
  }
  export function createServer(callback: (req: IncomingMessage, res: ServerResponse) => void): Server
}
declare module 'node:path' {
  export const sep: string
  export function join(...parts: string[]): string
  export function resolve(...parts: string[]): string
  export function isAbsolute(path: string): boolean
  export function extname(path: string): string
}
declare module 'node:fs/promises' {
  interface Entry { isDirectory(): boolean; isFile(): boolean }
  export function realpath(path: string): Promise<string>
  export function stat(path: string): Promise<Entry & { size: number; mtimeMs: number }>
  export function readdir(path: string, options: { withFileTypes: true }): Promise<Array<Entry & { name: string }>>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function readFile(path: string): Promise<Buffer>
  export function open(path: string, mode: 'r'): Promise<{
    read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
    close(): Promise<void>
  }>
}
declare module 'node:zlib' {
  export function gzip(data: Uint8Array, options: { level: number }, cb: (err: Error | null, data: Buffer) => void): void
}
declare module 'node:util' {
  export function promisify(fn: typeof import('node:zlib').gzip): (data: Uint8Array, options: { level: number }) => Promise<Buffer>
}
