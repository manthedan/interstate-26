/** @import { RecompCache } from '../../types/recomp' */
// Guest modules stay local. A compiler revision or a changed PE is a cache miss.
/** @param {Uint8Array} bytes */
export async function sha256Hex(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

function openCache(indexedDB, dbName) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('modules', { keyPath: 'key' })
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

/** @param {{dbName?: string, indexedDB?: IDBFactory | null}} options @returns {RecompCache} */
export function createRecompCache({ dbName = 'i76-recomp-cache', indexedDB } = {}) {
  // Sandboxed origins can throw on the getter itself or reject open().
  const memory = new Map()
  let opening
  async function database() {
    try {
      if (indexedDB === undefined) indexedDB = globalThis.indexedDB
      if (!indexedDB) return null
      return await (opening ??= openCache(indexedDB, dbName).then(db => {
        db.onversionchange = () => {
          db.close()
          opening = undefined
        }
        return db
      }))
    } catch {
      indexedDB = null
      return null
    }
  }

  async function transaction(mode, run, fallback) {
    const db = await database()
    if (!db) return fallback()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('modules', mode)
      tx.onabort = () => reject(tx.error ?? new Error('Cache transaction aborted'))
      const request = run(tx.objectStore('modules'))
      tx.oncomplete = () => resolve(request?.result)
    })
  }

  const keyFor = (version, name, hash) => `${version}:${name}:${hash}`
  return {
    async get(compilerVersion, moduleName, sha256) {
      const key = keyFor(compilerVersion, moduleName, sha256)
      const row = await transaction('readonly', store => store.get(key),
        () => structuredClone(memory.get(key)))
      if (!row) return null
      const { wasmBytes, stats, createdAt } = row
      return { wasmBytes, stats, createdAt }
    },
    async put(compilerVersion, moduleName, sha256, wasmBytes, stats) {
      const key = keyFor(compilerVersion, moduleName, sha256)
      const row = { key, compilerVersion, moduleName, sha256,
        wasmBytes: new Uint8Array(wasmBytes), stats, createdAt: Date.now() }
      await transaction('readwrite', store => store.put(row),
        () => memory.set(key, structuredClone(row)))
    },
    async clear({ requireStorage = false } = {}) {
      if (requireStorage && !await database()) throw new Error('IndexedDB unavailable')
      await transaction('readwrite', store => store.clear(), () => memory.clear())
    },
    async list() {
      const metadata = ({ key, compilerVersion, moduleName, sha256, wasmBytes, createdAt }) =>
        ({ key, compilerVersion, moduleName, sha256, byteLength: wasmBytes.byteLength, createdAt })
      // Walk one module at a time so listing never materializes the whole cache.
      const rows = []
      await transaction('readonly', store => {
        const request = store.openCursor()
        request.onsuccess = () => {
          const cursor = request.result
          if (!cursor) return
          rows.push(metadata(cursor.value))
          cursor.continue()
        }
      }, () => {
        for (const row of memory.values()) rows.push(metadata(row))
      })
      return rows
    },
    async deleteByPrefix(compilerVersion) {
      const prefix = compilerVersion + ':'
      await transaction('readwrite', store => {
        const request = store.getAllKeys()
        request.onsuccess = () => {
          for (const key of request.result) if (key.startsWith(prefix)) store.delete(key)
        }
      }, () => {
        for (const key of memory.keys()) if (key.startsWith(prefix)) memory.delete(key)
      })
    },
  }
}
