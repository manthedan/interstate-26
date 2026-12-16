import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSampleGlb, createRemasterPack, createHdPackLoader, parseGlb } from '../../web/hd/hd_pack_loader.mjs'

const positions = [0,0,0, 1,0,0, 0,1,0]
const png = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
const glb = buildSampleGlb({
  name: 'TestBody',
  nodes: [
    { translation: [10,20,30], rotation: [0,0,Math.SQRT1_2,Math.SQRT1_2], children: [1] },
    { scale: [2,3,4], translation: [1,0,0], mesh: 0 },
  ],
  materials: [
    { pbrMetallicRoughness: { metallicFactor: 0.9, roughnessFactor: 0.2, baseColorFactor: [0.5,0.25,1,0.8] },
      embeddedTexture: { mimeType: 'image/png', bytes: png } },
    { emissiveFactor: [1,0.2,0.1] },
  ],
  primitives: [
    { positions, normals: [1,1,0, 1,1,0, 1,1,0].map(x => x * Math.SQRT1_2),
      colors: new Uint8Array([255,128,0,128, 0,0,0,255, 255,255,255,255]),
      uvs: new Uint16Array([65535,32768, 0,0, 0,65535]),
      material: 0, indices: new Uint16Array([0,1,2]), interleaved: true },
    { positions, material: 1, indices: new Uint32Array([2,1,0]) },
  ],
})

function near(actual, expected) {
  assert.equal(actual.length, expected.length)
  expected.forEach((v, i) => assert.ok(Math.abs(actual[i]-v) < 1e-6, actual[i] + ' != ' + v))
}

// Change just the container JSON to exercise inputs beyond the sample writer.
function rewrite(bytes, edit, omitBin = false) {
  const end = 20 + new DataView(bytes.buffer).getUint32(12, true)
  const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, end)))
  edit(doc)
  const json = new TextEncoder().encode(JSON.stringify(doc))
  const next = 20 + 4 * Math.ceil(json.length / 4)
  const out = new Uint8Array(next + (omitBin ? 0 : bytes.length-end))
  out.set(bytes.subarray(0,20))
  const data = new DataView(out.buffer)
  data.setUint32(8, out.length, true)
  data.setUint32(12, next-20, true)
  out.fill(32, 20, next)
  out.set(json, 20)
  if (!omitBin) out.set(bytes.subarray(end), next)
  return out
}

test('multi-material GLB, hierarchical TRS, normals, interleaving, PBR and PNG', () => {
  rewrite(glb, doc => {
    const [a,b] = doc.meshes[0].primitives
    assert.equal(doc.accessors[a.indices].componentType, 5123)
    assert.equal(doc.accessors[b.indices].componentType, 5125)
    assert.equal(doc.bufferViews[doc.accessors[a.attributes.POSITION].bufferView].byteStride, 32)
  })
  const padded = new Uint8Array(glb.length+7)
  padded.set(glb, 3)
  const geo = parseGlb(padded.subarray(3, -4))
  assert.equal(geo.name, 'testbody')
  assert.deepEqual(geo.bounds, { min: [7,21,30], max: [10,23,30], radius: Math.sqrt(1529) })
  assert.equal(geo.batches.length, 2)
  const [a,b] = geo.batches
  assert.ok(a.vertices instanceof Float32Array)
  assert.equal(a.vertexCount, 3)
  assert.equal(a.vertices.byteLength, 3*48)
  near(a.vertices.slice(0,12), [10,21,30, -2/Math.sqrt(13),3/Math.sqrt(13),0,
    1,32768/65535, 0.5,0.25*128/255,0,0.8*128/255])
  near(a.vertices.slice(12,15), [10,23,30])
  near(a.vertices.slice(24,27), [7,21,30])
  assert.equal(a.materialClass, 'chrome')
  assert.equal(a.metallic, 0.9)
  assert.equal(a.roughness, 0.2)
  assert.deepEqual(a.embeddedTexture, { mimeType: 'image/png', bytes: png })
  assert.equal(b.materialClass, 'emissive')
  assert.deepEqual(b.emissive, [1,0.2,0.1])
  near(b.vertices.slice(0,12), [7,21,30, 0,0,-1, 0,0, 1,1,1,1])
  near(b.vertices.slice(27,30), [0,0,-1])
})

test('32-bit indices can select vertices beyond the 16-bit range', () => {
  const large = new Float32Array(65537 * 3)
  large.set([1,0,0], 3)
  large.set([0,1,0], 65536 * 3)
  const bytes = buildSampleGlb({ positions: large, indices: new Uint32Array([0,1,65536]) })
  near(parseGlb(bytes).batches[0].vertices.slice(24,30), [0,1,0, 0,0,1])
})

test('scene selection, matrix, reflection, non-indexed triangles and root discovery', () => {
  const bytes = buildSampleGlb({ positions, nodes: [
    { mesh: 0 }, { matrix: [-1,0,0,0, 0,1,0,0, 0,0,1,0, 3,4,5,1], children: [2] }, { mesh: 0 },
  ], scenes: [{ nodes: [0] }, { nodes: [1] }], scene: 1 })
  const [batch] = parseGlb(bytes.buffer).batches
  near(batch.vertices.slice(0,6), [3,4,5, 0,0,1])
  near(batch.vertices.slice(12,18), [3,5,5, 0,0,1])
  assert.deepEqual(parseGlb(rewrite(bytes, d => delete d.scene)).bounds.min, [0,0,0])
  const both = parseGlb(rewrite(bytes, d => { delete d.scenes; delete d.scene }))
  assert.equal(both.batches.length, 2)
  assert.deepEqual(both.bounds.max, [3,5,5])
})

test('normalized signed attributes, RGB alpha default, WebP source and alpha classification', () => {
  const bytes = buildSampleGlb({ positions, indices: new Uint8Array([0,1,2]),
    normals: new Int16Array([-32768,0,0, 0,32767,0, 0,0,32767]),
    colors: new Uint8Array([5,10,20, 0,0,0, 255,255,255]), interleaved: true,
    material: 0, materials: [{ alphaMode: 'BLEND',
      embeddedTexture: { mimeType: 'image/webp', bytes: Uint8Array.of(1,2,3) } }] })
  const [b] = parseGlb(bytes).batches
  near(b.vertices.slice(3,12), [-1,0,0, 0,0, 5/255,10/255,20/255,1])
  assert.equal(b.materialClass, 'glass')
  assert.equal(b.embeddedTexture.mimeType, 'image/webp')
  assert.deepEqual([...b.embeddedTexture.bytes], [1,2,3])
  assert.equal(parseGlb(rewrite(bytes, d => { d.materials[0].alphaMode = 'MASK' })).batches[0].materialClass, 'foliage')
})

test('sparse data, and implicit zero accessor with no BIN chunk', () => {
  const bytes = buildSampleGlb({ positions, indices: new Uint8Array([0,1,2]) })
  const sparse = rewrite(bytes, d => {
    const a = d.accessors[0]
    a.sparse = { count: 3, indices: { bufferView: 1, componentType: 5121 }, values: { bufferView: 0 } }
    delete d.bufferViews[0].byteStride
    delete a.bufferView
    delete a.byteOffset
    delete d.meshes[0].primitives[0].indices
  })
  assert.deepEqual(parseGlb(sparse), parseGlb(bytes))
  const zero = rewrite(sparse, d => {
    delete d.buffers
    delete d.bufferViews
    delete d.accessors[0].sparse
    d.accessors[0].max = [0,0,0]
    d.accessors.pop()
  }, true)
  assert.equal(parseGlb(zero).bounds.radius, 0)
})

test('invalid headers, chunks, accessor ranges, indices, cyclic graphs and vertex limits', () => {
  for (const offset of [0,4,8,12,16]) {
    const broken = glb.slice()
    broken[offset] ^= 1
    assert.throws(() => parseGlb(broken))
  }
  for (const edit of [
    d => { d.bufferViews[0].byteLength = glb.length },
    d => { d.bufferViews[1].byteStride = 8 },
    d => { d.accessors[0].byteOffset = glb.length },
    d => { d.nodes[1].children = [0] },
    d => { d.extensionsRequired = ['KHR_draco_mesh_compression'] },
    d => { d.nodes[0].children = { length: 1e20 } },
    d => { d.asset.version = '1.0' },
  ]) assert.throws(() => parseGlb(rewrite(glb, edit)))
  const broken = buildSampleGlb({ positions, indices: [0,1,2] })
  broken[broken.length-4] = 3
  assert.throws(() => parseGlb(broken), /index/)
  assert.throws(() => parseGlb(glb, { maxVertices: 5 }), /triangle count/)
})

function entry(relPath, bytes = new Uint8Array(1)) {
  const file = new Blob([bytes])
  return { relPath, file, size: file.size }
}

test('eager directory intake, bad files isolated, case-insensitive lookups and URL lifecycle', async () => {
  const image = { width: 1, height: 1, rgba: Uint8Array.of(1,2,3,255) }
  const pack = createRemasterPack({ async decodeImage(file) {
    if (file.size !== png.length) throw new Error('Invalid image')
    return image
  } })
  const errors = await pack.loadEntries([
    entry('GOG/Remaster/models/PP11BDYT.glb', glb), entry('remaster/models/broken.glb'),
    entry('remaster/textures/tt021sd_.png', png), entry('textures/broken.jpg'),
    entry('remaster/movies/introf01.webm'), entry('music/ignore.mp4'), entry('data/ignore.png', png),
  ])
  assert.deepEqual(errors.map(e => e.relPath), ['remaster/models/broken.glb', 'textures/broken.jpg'])
  assert.deepEqual(pack.getStats(), { models: 1, textures: 1, movies: 1,
    modelNames: ['pp11bdyt'], textureNames: ['tt021sd_'], movieNames: ['introf01'] })
  const model = pack.getModelOverride('pp11bdyt.geo')
  assert.equal(model.name, 'pp11bdyt')
  assert.equal(pack.getModelOverride('PP11BDYT'), model)
  assert.equal(pack.getModelOverride('broken.geo'), null)
  assert.equal(pack.getTextureOverride('TT021SD_.map'), image)
  const url = pack.getMovieOverrideUrl('smk/INTROF01.SMK')
  assert.match(url, /^blob:/)
  assert.equal(pack.getMovieOverrideUrl('introf01'), url)
  assert.equal((await fetch(url)).status, 200)
  assert.deepEqual(await pack.loadEntries([entry('INTROF01.MP4'), entry('loose.glb', glb),
    entry('remaster\\textures\\extra.JPG', png), entry('other.webp', png)]), [])
  await assert.rejects(fetch(url))
  const replacement = pack.getMovieOverrideUrl('INTROF01.SMK')
  assert.notEqual(replacement, url)
  assert.equal(pack.getTextureOverride('EXTRA.m16'), image)
  assert.equal(pack.getTextureOverride('other'), image)
  assert.equal(pack.getModelOverride('LOOSE.geo').name, 'loose')
  pack.clear()
  pack.clear()
  await assert.rejects(fetch(replacement))
  assert.deepEqual(pack.getStats(), { models: 0, textures: 0, movies: 0,
    modelNames: [], textureNames: [], movieNames: [] })
  assert.equal(pack.getModelOverride('pp11bdyt'), null)
  assert.equal(pack.getMovieOverrideUrl('INTROF01'), null)
  assert.equal(pack.getTextureOverride('tt021sd_'), null)
})

test('clear during decode invalidates the pending load', async () => {
  const pack = createRemasterPack({ decodeImage: async () => ({ width: 1, height: 1, rgba: new Uint8Array(4) }) })
  const pending = pack.loadEntries([entry('a.png'), entry('b.mp4')])
  pack.clear()
  await pending
  assert.equal(pack.getStats().textures, 0)
  assert.equal(pack.getStats().movies, 0)
})

test('external models are parsed only when their stems are requested', async () => {
  const entries = ['pp11bdyf', 'pp51dash'].map(name => ({ name, bytes: glb }))
  const pack = createHdPackLoader()
  const start = performance.now()
  pack.loadRawModelBuffers(entries)
  const elapsed = performance.now() - start
  assert.ok(elapsed < 15, 'Registration took ' + elapsed + ' ms')
  assert.equal(pack.getStats().models, 2)
  assert.equal(pack.getStats().modelNames.length, 2)
  assert.equal(pack.getStats().parsedModels, 0)
  const model = await pack.getModel('PP11BDYF.geo')
  assert.ok(model.batches.length)
  assert.equal(pack.getModelOverride('pp11bdyf'), model)
  assert.equal(await pack.getModel('pp11bdyf'), model)
  assert.equal(pack.getStats().parsedModels, 1)
  pack.clear()
  assert.equal(pack.getStats().models, 0)
  assert.equal(pack.getStats().parsedModels, 0)
})

test('clear cancels deferred parsing even when the same stem is registered again', async () => {
  const pack = createRemasterPack()
  const raw = [{ name: 'body', buffer: glb.buffer }]
  pack.loadRawModelBuffers(raw)
  const pending = pack.getModel('body')
  pack.clear()
  pack.loadRawModelBuffers(raw)
  assert.equal(await pending, null)
  assert.equal(pack.getStats().parsedModels, 0)
  assert.equal(pack.getModelOverride('body').name, 'body')
  pack.loadRawModelBuffers(raw)
  assert.equal(pack.getStats().parsedModels, 0)
  await pack.loadEntries([entry('models/body.glb', glb)])
  assert.equal(pack.getStats().parsedModels, 1)
  assert.equal((await pack.getModel('body')).name, 'body')
})

test('a decoder rejection without an Error stays local to its entry', async () => {
  const pack = createRemasterPack({ async decodeImage() { throw null } })
  const errors = await pack.loadEntries([entry('bad.png'), entry('models/good.glb', glb)])
  assert.deepEqual(errors, [{ relPath: 'bad.png', message: 'null' }])
  assert.ok(pack.getModelOverride('good'))
})
