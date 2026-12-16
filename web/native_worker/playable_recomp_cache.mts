type CacheRow = Omit<Awaited<ReturnType<RecompCache['list']>>[number], 'byteLength'> & Program
import type { Program, RecompCache } from '../../types/recomp';
// Guest modules stay local. A compiler revision or a changed PE is a cache miss.
export async function sha256Hex(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

function openCache(indexedDB: IDBFactory, dbName: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('modules', { keyPath: 'key' })
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

export function createRecompCache({ dbName = 'i76-recomp-cache', indexedDB }: {dbName?: string, indexedDB?: IDBFactory | null} = {}): RecompCache {
  // Sandboxed origins can throw on the getter itself or reject open().
  const memory = new Map<string, CacheRow>()
  let opening: Promise<IDBDatabase> | undefined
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

  async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void, fallback: () => T | void) {
    const db = await database()
    if (!db) return fallback()
    return new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction('modules', mode)
      tx.onabort = () => reject(tx.error ?? new Error('Cache transaction aborted'))
      const request = run(tx.objectStore('modules'))
      tx.oncomplete = () => resolve(request?.result)
    })
  }

  const keyFor = (version: string, name: string, hash: string) => `${version}:${name}:${hash}`
  return {
    async get(compilerVersion, moduleName, sha256) {
      const key = keyFor(compilerVersion, moduleName, sha256)
      const row = await transaction<CacheRow | undefined>('readonly', store => store.get(key),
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
        () => { memory.set(key, structuredClone(row)) })
    },
    async clear({ requireStorage = false } = {}) {
      if (requireStorage && !await database()) throw new Error('IndexedDB unavailable')
      await transaction('readwrite', store => store.clear(), () => memory.clear())
    },
    async list() {
      const metadata = ({ key, compilerVersion, moduleName, sha256, wasmBytes, createdAt }: CacheRow) =>
        ({ key, compilerVersion, moduleName, sha256, byteLength: wasmBytes.byteLength, createdAt })
      // Walk one module at a time so listing never materializes the whole cache.
      const rows: ReturnType<typeof metadata>[] = []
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
          for (const key of request.result) if ((key as string).startsWith(prefix)) store.delete(key)
        }
      }, () => {
        for (const key of memory.keys()) if (key.startsWith(prefix)) memory.delete(key)
      })
    },
  }
}
