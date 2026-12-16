// One record per Windows path. A null payload is a tombstone, so replacing a
// file and clearing its tombstone are always one atomic IndexedDB operation.
function relative(path) {
  if (typeof path !== 'string' || path.includes(':') || path.includes('\0'))
    throw new TypeError('Invalid overlay path')
  const parts = path.replaceAll('\\', '/').split('/')
  if (parts.some(part => !part || part === '.' || part === '..'))
    throw new TypeError('Expected a relative overlay path')
  return parts.join('/')
}

const fold = path => path.replace(/[A-Z]/g, c => c.toLowerCase())

function indexedBackend(idb, name, profile) {
  let opening
  function open() {
    return opening ??= new Promise((resolve, reject) => {
      const request = idb.open(name, 1)
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('entries', { keyPath: ['profile', 'key'] })
        store.createIndex('profile', 'profile')
      }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => {
          db.close()
          opening = undefined
        }
        resolve(db)
      }
    }).catch(error => {
      // A synchronous denial must be retryable too.
      opening = undefined
      throw error
    })
  }

  async function transaction(mode, run) {
    const db = await open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('entries', mode)
      tx.onabort = () => reject(tx.error ?? new Error('Overlay transaction aborted'))
      const request = run(tx.objectStore('entries'))
      tx.oncomplete = () => resolve(request.result)
    })
  }

  return {
    list: () => transaction('readonly', store => store.index('profile').getAll(profile)),
    put: record => transaction('readwrite', store => store.put(record)),
    clear: () => transaction('readwrite', store => {
      const request = store.index('profile').openCursor(profile)
      request.onsuccess = () => {
        const cursor = request.result
        if (cursor) {
          cursor.delete()
          cursor.continue()
        }
      }
      return request
    }),
  }
}

// Pass a shared Map as idb for in-memory tests, including simulated reloads.
function memoryBackend(map, name, profile) {
  const key = JSON.stringify([name, profile])
  if (!map.has(key)) map.set(key, new Map())
  const entries = map.get(key)
  return {
    list: () => entries.values(),
    put: record => entries.set(record.key, record),
    clear: () => entries.clear(),
  }
}

/** @returns {import('../../types/worker').OverlayStore} */
export function createOverlayStore({
  dbName = 'i76-playable-overlay', profile = 'nitro', idb = globalThis.indexedDB,
} = {}) {
  if (!idb) throw new Error('IndexedDB unavailable. Pass a Map for in-memory storage.')
  const backend = idb instanceof Map
    ? memoryBackend(idb, dbName, profile)
    : indexedBackend(idb, dbName, profile)

  async function put(path, bytes) {
    path = relative(path)
    await backend.put({ profile, key: fold(path), path, bytes })
  }

  return {
    async loadAll() {
      const files = new Map()
      const tombstones = new Set()
      for (const { path, bytes } of await backend.list()) {
        if (bytes === null) tombstones.add(path)
        else files.set(path, new Uint8Array(bytes))
      }
      return { files, tombstones }
    },
    async putFile(path, bytes) {
      if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected Uint8Array')
      await put(path, new Uint8Array(bytes))
    },
    async deleteFile(path) { await put(path, null) },
    async clearAll() { await backend.clear() },
  }
}

function overlayPath(root, path) {
  return root.replace(/\/+$/, '') + '/' + relative(path)
}

/**
 * @param {RuntimeModule['FS']} fs
 * @param {string} overlayRoot
 * @param {Awaited<ReturnType<import('../../types/worker').OverlayStore['loadAll']>>} snapshot
 * @param {(path: string) => void} addTombstoneFn
 */
export function hydrateToEmscriptenFS(fs, overlayRoot, snapshot, addTombstoneFn) {
  for (const [path, bytes] of snapshot.files) {
    const full = overlayPath(overlayRoot, path)
    fs.mkdirTree(full.slice(0, full.lastIndexOf('/')) || '/')
    fs.writeFile(full, bytes)
  }
  for (const path of snapshot.tombstones) addTombstoneFn(relative(path))
}

// Snapshot synchronously at fflush/close, before another guest operation can
// mutate MEMFS. Serialize each path independently and retain only its newest
// pending change. Callers can await onDirty.flush() at a checkpoint.
/**
 * @param {import('../../types/worker').OverlayStore} store
 * @param {(error: unknown, path: string) => void} onError
 * @param {RuntimeModule['FS']} fs
 * @param {string} overlayRoot
 */
export function attachDirtySync(fs, overlayRoot, store, onError = () => {}) {
  const active = new Map()
  const pending = new Map()
  const failures = new Map()
  async function drain(key) {
    try {
      while (pending.has(key)) {
        const { path, bytes } = pending.get(key)
        pending.delete(key)
        try {
          if (bytes === null) await store.deleteFile(path)
          else await store.putFile(path, bytes)
          failures.delete(key)
        } catch (error) {
          // A newer snapshot supersedes the failed write. Still drain it.
          if (!pending.has(key)) {
            failures.set(key, error)
            throw error
          }
        }
      }
    } finally {
      active.delete(key)
    }
  }

  function onDirty(path, deleted) {
    path = relative(path)
    const key = fold(path)
    const bytes = deleted ? null : new Uint8Array(fs.readFile(overlayPath(overlayRoot, path)))
    pending.set(key, { path, bytes })
    if (!active.has(key)) {
      const task = Promise.resolve().then(() => drain(key))
      active.set(key, task)
      // C callbacks cannot consume promises. Keep failures visible there too.
      task.catch(error => onError(error, path))
    }
    return active.get(key)
  }
  onDirty.flush = async () => {
    await Promise.allSettled(active.values())
    if (failures.size) throw failures.values().next().value
  }
  return onDirty
}
