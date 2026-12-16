// All sources return lightweight { relPath, file, size } entries. Only the
// worker reads asset bytes, including movies on demand via FileReaderSync.
const games = [
  { game: 'nitro', label: 'Nitro Pack', exeName: 'nitro.exe', dllName: 'nitshell.dll' },
  { game: 'base', label: "Interstate '76", exeName: 'i76.exe', dllName: 'i76shell.dll' },
]

const skip = new Set([
  'goglauncher.exe', 'manual.pdf', 'customer_support.htm',
  'gameuxinstallhelper.dll', 'msvcr90.dll', 'msvcp90.dll',
  'audiere.dll', 'glide.dll', 'glide2x.dll', 'glide2x.ovl',
  'dsetup.dll', 'dsetup16.dll', 'dsetup32.dll', 'webcache.zip',
  'dkupddll.dll', 'detect3d.dll', 'get3d.dll', 'getinfo.dll',
])

function partition(pkg, row) {
  const low = row.path.toLowerCase()
  const top = low.split('/', 1)[0]
  if (top === 'remaster') {
    pkg.remasterFiles.push({ relPath: row.path, file: row.file, size: row.size })
    return
  }
  if (top === 'music') {
    const match = /^music\/(\d+)\.mp3$/.exec(low)
    if (match) {
      const track = Number(match[1])
      pkg.musicFiles.set(track, row.file)
      pkg.musicTracks = Math.max(pkg.musicTracks, track)
    }
    return
  }
  if (skip.has(low) || low.startsWith('goggame-') || /\.(ico|hashdb|info|pdf|htm)$/.test(low)) return
  const lazy = ['smk', 'miss16', 'splash'].includes(top) || low.endsWith('.smk') || low.endsWith('.ter')
  if (lazy) pkg.lazyFiles.push(row)
  else pkg.preloadFiles.push(row)
}

function parent(path) {
  return path.slice(0, path.lastIndexOf('/') + 1)
}

/** @import { FileInfo, FileEntry, Install, Directory } from '../../types/intake' */
/**
 * @template {FileInfo} T
 * @param {Iterable<FileEntry<T> | (T & {file?: never, relPath?: string})>} fileEntries
 * @returns {{packages: Install<T>[], warnings: string[]}}
 */
export function collectFilesFromList(fileEntries) {
  const packages = [], warnings = []
  const files = new Map()
  for (const entry of fileEntries) {
    const file = entry.file ?? /** @type {T} */ (entry)
    const relPath = (entry.relPath || file.webkitRelativePath || file.name).replaceAll('\\', '/')
    if (relPath.split('/').some(part => !part || part === '.' || part === '..' || /[:\0]/.test(part))) {
      warnings.push('Skipped invalid path ' + relPath)
      continue
    }
    const key = relPath.toLowerCase()
    if (files.has(key)) {
      warnings.push('Skipped duplicate ' + relPath)
      continue
    }
    files.set(key, { relPath, file, size: entry.size ?? file.size })
  }

  const roots = new Map()
  for (const game of games) {
    for (const [key, exe] of files) {
      const prefix = parent(key)
      if (key !== prefix + game.exeName) continue
      const dll = files.get(prefix + game.dllName)
      if (!dll) {
        warnings.push('Missing ' + game.dllName + ' beside ' + exe.relPath)
        continue
      }
      /** @type {Install<T>} */
      const pkg = { ...game, rootPrefix: parent(exe.relPath), exeFile: exe.file, dllFile: dll.file,
        preloadFiles: [], lazyFiles: [], remasterFiles: [], musicFiles: new Map(), musicTracks: 0 }
      packages.push(pkg)
      if (!roots.has(prefix)) roots.set(prefix, [])
      roots.get(prefix).push(pkg)
    }
  }

  if (!packages.length) {
    if (!warnings.length)
      warnings.push('Choose a folder containing nitro.exe and nitshell.dll or i76.exe and i76shell.dll.')
    return { packages, warnings }
  }

  // The nearest complete install owns each path, even for nested installs.
  for (const key of [...files.keys()].sort()) {
    let prefix = parent(key)
    while (prefix && !roots.has(prefix)) prefix = parent(prefix.slice(0, -1))
    const { relPath, file, size } = files.get(key)
    for (const pkg of roots.get(prefix) ?? []) {
      partition(pkg, { path: relPath.slice(pkg.rootPrefix.length), file, size })
    }
  }
  return { packages, warnings }
}

/** @param {Map<number, File>} musicFiles */
export function createMusicTrackUrlMap(musicFiles) {
  /** @type {Map<number, string>} */
  const urls = new Map()
  function revokeAll() {
    for (const url of urls.values()) URL.revokeObjectURL(url)
    urls.clear()
  }
  try {
    for (const [track, file] of musicFiles) urls.set(track, URL.createObjectURL(file))
    return { urls, revokeAll }
  } catch (error) {
    revokeAll()
    throw error
  }
}

/** @param {Directory} handle @param {AbortSignal} [signal] @returns {Promise<FileEntry<File>[]>} */
export async function readDirectoryHandle(handle, signal) {
  // Only ask for renewed access from the user's resume click.
  if (handle.queryPermission && handle.requestPermission) {
    const options = /** @type {const} */ ({ mode: 'read' })
    let permission = await handle.queryPermission(options)
    if (permission === 'prompt') permission = await handle.requestPermission(options)
    if (permission !== 'granted') throw new Error('Folder access denied. Open the folder again.')
  }
  const files = []
  /** @param {FileSystemDirectoryHandle} dir @param {string} prefix */
  async function walk(dir, prefix) {
    for await (const entry of dir.values()) {
      signal?.throwIfAborted()
      const relPath = prefix + entry.name
      if (entry.kind === 'directory') await walk(entry, relPath + '/')
      else {
        const file = await entry.getFile()
        files.push({ relPath, file, size: file.size })
      }
    }
  }
  await walk(handle, '')
  return files
}

/** @param {DataTransfer} dataTransfer @param {AbortSignal} [signal] */
export async function readDataTransfer(dataTransfer, signal) {
  // Snapshot every item before the first await. The drag store becomes
  // protected as soon as the synchronous drop handler returns.
  const entries = Array.from(dataTransfer.items ?? [], item => item.webkitGetAsEntry?.() ?? item.getAsFile?.())
    .filter(Boolean)
  const files = []
  async function walk(entry, prefix) {
    signal?.throwIfAborted()
    if (entry.isDirectory) {
      const reader = entry.createReader()
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
        if (!batch.length) break
        for (const child of batch) await walk(child, prefix + entry.name + '/')
      }
    } else {
      const file = entry.isFile ? await new Promise((resolve, reject) => entry.file(resolve, reject)) : entry
      files.push({ relPath: prefix + (file.webkitRelativePath || file.name), file, size: file.size })
    }
  }
  for (const item of entries.length ? entries : Array.from(dataTransfer.files)) await walk(item, '')
  return files
}

// Remember a handle only. A denied storage request must not prevent play.
async function folderStore(mode, run) {
  let db
  try {
    db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('i76-folder-handles', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('handles')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve(request.result)
    })
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('handles', mode)
      tx.onabort = () => reject(tx.error)
      const request = run(tx.objectStore('handles'))
      tx.oncomplete = () => resolve(request.result ?? null)
    })
  } catch {
    return null
  } finally {
    db?.close()
  }
}

export const loadRememberedFolder = () => folderStore('readonly', store => store.get('last'))
export const saveRememberedFolder = handle => folderStore('readwrite', store => store.put(handle, 'last'))
export const clearRememberedFolder = () => folderStore('readwrite', store => store.delete('last'))
