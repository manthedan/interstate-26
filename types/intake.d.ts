// Browser Files and server-side metadata go through the same classifier.
export interface FileInfo { name: string; size: number; webkitRelativePath?: string }
export interface FileEntry<T> { relPath: string; file: T; size: number; ver?: string }
export interface Install<T> {
  game: string
  label: string
  rootPrefix: string
  exeName: string
  dllName: string
  exeFile: T
  dllFile: T
  preloadFiles: Array<{ path: string; file: T; size: number; ver?: string }>
  lazyFiles: Array<{ path: string; file: T; size: number; ver?: string }>
  musicFiles: Map<number, T>
  remasterFiles: FileEntry<T>[]
  musicTracks: number
}
export interface Directory extends FileSystemDirectoryHandle {
  queryPermission?(options: { mode: 'read' }): Promise<PermissionState>
  requestPermission?(options: { mode: 'read' }): Promise<PermissionState>
}
declare global {
  interface FileSystemDirectoryHandle {
    values(): AsyncIterableIterator<FileSystemDirectoryHandle | FileSystemFileHandle>
  }
}
