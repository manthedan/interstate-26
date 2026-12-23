import { stripTypeScriptTypes } from 'node:module'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { sha256Hex, createRecompCache } from '../../web/native_worker/playable_recomp_cache.mts'
import { collectFilesFromList, createMusicTrackUrlMap, readDirectoryHandle,
  readDataTransfer } from '../../web/native_worker/playable_intake.mts'

const worker = new URL('../../web/native_worker/', import.meta.url)
for (const name of ['playable_recomp_cache.mts', 'playable_intake.mts'])
  execFileSync(process.execPath, ['--check', '--input-type=module'], { input: stripTypeScriptTypes(readFileSync(new URL(name, worker), 'utf8')) })

const html = readFileSync(new URL('playable_drop.html', worker), 'utf8')
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1])
assert.equal(new Set(ids).size, ids.length)
for (const id of [
  'drop-overlay', 'drop-zone', 'btn-pick-folder', 'input-folder', 'btn-resume-folder',
  'game-picker', 'recomp-progress', 'recomp-bar', 'recomp-stage', 'toolbar', 'btn-audio',
  'vol', 'btn-pause', 'btn-fullscreen', 'btn-reset-saves',
  'btn-export-saves', 'btn-import-saves', 'input-import-saves', 'status', 'stage', 'screen',
  'hud', 'perf', 'audio-stats', 'log', 'btn-change-game', 'btn-clear-cache',
]) assert.ok(ids.includes(id), 'missing #' + id)
assert.ok(html.includes('<script type="module" src="./playable_page.mjs"></script>'))
execFileSync(process.execPath, ['--check', '--input-type=module'], {
  input: html.match(/<script type="module">([\s\S]*?)<\/script>/)[1],
})

for (const [input, hash] of [
  ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
]) assert.equal(await sha256Hex(new TextEncoder().encode(input)), hash)

// Minimal async IndexedDB model. Requests fire before transaction completion,
// including cursor continuations and deletes queued from onsuccess.
function mockIndexedDB() {
  const rows = new Map()
  let created = false
  const db = {
    createObjectStore(name, options) {
      assert.equal(name, 'modules')
      assert.equal(options.keyPath, 'key')
      created = true
    },
    transaction(name, mode) {
      assert.ok(created)
      assert.equal(name, 'modules')
      const pending = []
      function request(action, write = false) {
        if (write) assert.equal(mode, 'readwrite')
        const req = {}
        pending.push(() => {
          req.result = action()
          req.onsuccess?.()
        })
        return req
      }
      const store = {
        get: key => request(() => structuredClone(rows.get(key))),
        put: row => request(() => {
          rows.set(row.key, structuredClone(row))
          return row.key
        }, true),
        delete: key => request(() => rows.delete(key), true),
        clear: () => request(() => rows.clear(), true),
        getAllKeys: () => request(() => [...rows.keys()]),
        openCursor() {
          const iterator = rows.values()
          const req = {}
          function advance() {
            const { value, done } = iterator.next()
            req.result = done ? null : { value, continue: () => pending.push(advance) }
            req.onsuccess()
          }
          pending.push(advance)
          return req
        },
      }
      const tx = { objectStore: () => store }
      queueMicrotask(() => {
        while (pending.length) pending.shift()()
        tx.oncomplete()
      })
      return tx
    },
  }
  return {
    open(name) {
      assert.equal(name, 'i76-recomp-cache')
      const req = { result: db }
      queueMicrotask(() => {
        if (!created) req.onupgradeneeded()
        req.onsuccess()
      })
      return req
    },
  }
}

for (const indexedDB of [null, mockIndexedDB(), { open() { throw new Error('restricted') } }]) {
  const cache = createRecompCache({ indexedDB })
  const key = ['v1', 'nitro.exe', 'hash']
  const bytes = new Uint8Array([9, 1, 2, 3]).subarray(1)
  const stats = { functions: 5 }
  assert.equal(await cache.get(...key), null)
  await cache.put(...key, bytes, stats)
  bytes.fill(0)
  stats.functions = 0
  const hit = await cache.get(...key)
  assert.deepEqual(hit.wasmBytes, Uint8Array.of(1, 2, 3))
  assert.deepEqual(hit.stats, { functions: 5 })
  assert.ok(hit.createdAt > 0)
  hit.wasmBytes.fill(0)
  assert.equal((await cache.get(...key)).wasmBytes[0], 1)
  assert.deepEqual(await cache.list(), [{
    key: 'v1:nitro.exe:hash', compilerVersion: 'v1', moduleName: 'nitro.exe',
    sha256: 'hash', byteLength: 3, createdAt: hit.createdAt,
  }])
  for (const other of [['v10', 'nitro.exe', 'hash'], ['v1', 'nitshell.dll', 'hash'],
    ['v1', 'nitro.exe', 'changed']]) {
    assert.equal(await cache.get(...other), null)
    await cache.put(...other, bytes, stats)
  }
  assert.equal((await cache.list()).length, 4)
  await cache.deleteByPrefix('v1')
  assert.equal(await cache.get(...key), null)
  assert.deepEqual((await cache.list()).map(row => row.compilerVersion), ['v10'])
  await cache.clear()
  assert.deepEqual(await cache.list(), [])
}

function tree(prefix, names) {
  return names.map(name => {
    const file = new File(['test'], name.split('/').at(-1))
    return { relPath: prefix + name, file, size: file.size }
  })
}
const preload = ['NITRO.EXE', 'NITSHELL.dll', 'nitro.zfs', 'nitro.zix', 'Miss8/N01.cbt',
  'addon/scenario.dat', 'Lee.ttf', 'test.cfg', 'other.exe', 'other.dll']
const lazy = ['SMK/extra.dat', 'intro.SMK', 'miss16/test.pcx', 'splash/splash.bmp', 'Miss8/P01.ter']
const junk = ['GogLauncher.exe', 'manual.pdf', 'customer_support.htm', 'gameuxinstallhelper.dll',
  'msvcr90.dll', 'msvcp90.dll', 'audiere.dll', 'glide.dll', 'glide2x.dll', 'glide2x.ovl',
  'dsetup.dll', 'dsetup16.dll', 'dsetup32.dll', 'webcache.zip', 'dkupddll.dll', 'detect3d.dll',
  'get3d.dll', 'getinfo.dll', 'goggame-123.exe', 'a.ICO', 'a.hashdb', 'a.info', 'docs/B.PDF',
  'doc.htm', 'music/readme.txt', 'music/a/1.mp3']
const music = Array.from({ length: 12 }, (_, i) => 'MUSIC/' + (i + 2) + '.MP3')
const nitro = tree('GOG/nitro/app/', [...preload, ...lazy, ...junk, ...music])
const base = tree('GOG/base/app/', ['i76.exe', 'i76shell.dll', 'base.zfs'])
const paths = rows => rows.map(row => row.path).sort()
for (const entries of [nitro, base, [...base, ...nitro, ...tree('GOG/', ['outside.bin'])]]) {
  const { packages, warnings } = collectFilesFromList(entries)
  assert.deepEqual(warnings, [])
  assert.equal(packages.length, entries === nitro || entries === base ? 1 : 2)
  for (const pkg of packages) {
    const source = pkg.game === 'nitro' ? nitro : base
    assert.equal(pkg.rootPrefix, 'GOG/' + pkg.game + '/app/')
    assert.equal(pkg.exeFile, source[0].file)
    assert.equal(pkg.dllFile, source[1].file)
    assert.equal(pkg.exeName, source[0].file.name.toLowerCase())
    assert.equal(pkg.dllName, source[1].file.name.toLowerCase())
    if (pkg.game === 'base') {
      assert.deepEqual(paths(pkg.preloadFiles), ['base.zfs', 'i76.exe', 'i76shell.dll'])
      assert.equal(pkg.musicTracks, 0)
      continue
    }
    assert.deepEqual(paths(pkg.preloadFiles), [...preload].sort())
    assert.deepEqual(paths(pkg.lazyFiles), [...lazy].sort())
    assert.equal(pkg.lazyFiles.find(row => row.path === lazy[0]).file, nitro[preload.length].file)
    assert.equal(pkg.musicTracks, 13)
    assert.equal(pkg.musicFiles.size, 12)
    for (let i = 2; i <= 13; i++) assert.equal(pkg.musicFiles.get(i), nitro.find(row => row.file.name === i + '.MP3').file)
    const { urls, revokeAll } = createMusicTrackUrlMap(pkg.musicFiles)
    assert.match(urls.get(2), /^blob:/)
    revokeAll()
    assert.equal(urls.size, 0)
  }
}

const flat = base.map(row => row.file)
const dropped = await readDataTransfer({ files: flat })
assert.equal(collectFilesFromList(dropped).packages[0].rootPrefix, '')
const partial = collectFilesFromList([nitro[0], ...tree('elsewhere/', ['nitshell.dll'])])
assert.equal(partial.packages.length, 0)
assert.match(partial.warnings[0], /nitshell.dll/)
const nested = collectFilesFromList([...flat, ...nitro, ...tree('', ['../bad'])])
assert.equal(nested.packages.find(pkg => pkg.game === 'base').preloadFiles.length, 3)
assert.equal(nested.warnings.length, 1)

const pages = flat.map(file => [{ isFile: true, file: resolve => resolve(file) }])
const dir = { isDirectory: true, name: 'app', createReader: () => ({
  readEntries: resolve => resolve(pages.shift() ?? []),
}) }
const items = [{ webkitGetAsEntry: () => dir }, { getAsFile: () => flat[0] }]
const walking = readDataTransfer({ items })
items.length = 0
assert.deepEqual((await walking).map(row => row.relPath),
  ['app/i76.exe', 'app/i76shell.dll', 'app/base.zfs', 'i76.exe'])
const handle = {
  queryPermission: async () => 'prompt',
  requestPermission: async ({ mode }) => mode === 'read' ? 'granted' : 'denied',
  async *values() {
    yield { kind: 'directory', name: 'app', async *values() {
      for (const file of flat) yield { kind: 'file', name: file.name, getFile: async () => file }
    } }
  },
}
assert.deepEqual(await readDirectoryHandle(handle),
  flat.map(file => ({ relPath: 'app/' + file.name, file, size: file.size })))
await assert.rejects(readDirectoryHandle({ ...handle, queryPermission: async () => 'denied' }), /denied/)
console.log('PASS: syntax, drop shell, SHA-256, Map and IndexedDB caches, intake, music, drops and permissions')
