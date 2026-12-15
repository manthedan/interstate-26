import { BUILT_IN_PACK_VERSION, buildSculptedGroup } from './hd_pack_loader.mjs'

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async ({ data: { kind, group, cache, version } }) => {
    if (kind !== 'build') return
    try {
      if (version !== BUILT_IN_PACK_VERSION) throw Error('Sculpted pack version mismatch')
      // buildSampleGlb allocates an exact, independent buffer for each model.
      const entries = (await buildSculptedGroup(group)).map(({ name, relPath, bytes }) =>
        ({ name, relPath, buffer: bytes.buffer }))
      const transfers = entries.map(entry => entry.buffer)
      // Snapshot cache bytes off-thread before transferring ownership. Blob
      // composition in the coordinator then needs only three immutable handles.
      const blob = cache ? new Blob(transfers) : undefined
      self.postMessage({ kind: 'built', group, entries, blob }, transfers)
    } catch (error) {
      self.postMessage({ kind: 'error', group, message: error.message })
    }
  }
}
