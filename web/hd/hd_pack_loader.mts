import type { GlbPrimitive, SampleGlb } from '../../types/hd';
interface GlbNode { children?: number[], mesh?: number, matrix?: number[], translation?: number[], rotation?: number[], scale?: number[] }
interface Primitive { attributes: Record<string, number>, mode?: number, indices?: number, material?: number }
interface DocumentData {
  bufferViews: { buffer: number, byteOffset?: number, byteLength: number, byteStride?: number }[]
  accessors: { count: number, componentType: number, type: string, bufferView?: number, byteOffset?: number, normalized: boolean,
    sparse?: { count: number, indices: {bufferView: number, byteOffset?: number, componentType: number}, values: {bufferView: number, byteOffset?: number} } }[]
  materials: { emissiveFactor?: number[], alphaMode?: string, pbrMetallicRoughness?: { baseColorFactor?: number[], metallicFactor?: number, roughnessFactor?: number, baseColorTexture?: {index: number, texCoord?: number} } }[]
  images: { name?: string, uri?: string, mimeType?: string, bufferView?: number }[]
  textures: { name?: string, source: number, extensions?: { EXT_texture_webp?: {source: number} } }[]
  nodes: GlbNode[]
  meshes: {name?: string, primitives: Primitive[]}[]
  scenes: {nodes: number[]}[]
  scene?: number
}
type PackedBatch = ReturnType<typeof materialInfo>['info'] & { vertices: Float32Array, vertexCount: number }
type PackedMesh = ReturnType<typeof parseGlb>
type RawEntry = {name?: string, relPath?: string, bytes?: Uint8Array | ArrayBuffer, buffer?: ArrayBuffer}

// Static glTF 2.0 triangle meshes. No network requests or external buffer reads.
const MAGIC = 0x46546c67, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942
const components: Record<number, [number, "getInt8" | "getUint8" | "getInt16" | "getUint16" | "getUint32" | "getFloat32", number?]> = {
  5120: [1, 'getInt8', 127], 5121: [1, 'getUint8', 255],
  5122: [2, 'getInt16', 32767], 5123: [2, 'getUint16', 65535],
  5125: [4, 'getUint32'], 5126: [4, 'getFloat32'],
}
const unsigned = [5121, 5123, 5125]
const basename = (path: unknown) => (String(path ?? '').split(/[\\/]/).pop() ?? '').toLowerCase()
const stem = (path: unknown) => basename(path).replace(/\.[^.]*$/, '')
const natural = (n: number) => Number.isSafeInteger(n) && n >= 0

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}

function at<T>(list: T[], index: number, label: string) {
  check(Array.isArray(list) && natural(index) && list[index] != null, 'Invalid ' + label)
  return list[index]
}

function readContainer(bytes: Uint8Array | ArrayBuffer) {
  if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes)
  check(bytes instanceof Uint8Array && bytes.length >= 20, 'Truncated GLB')
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const u32 = (offset: number) => data.getUint32(offset, true)
  check(u32(0) === MAGIC && u32(4) === 2 && u32(8) === bytes.length, 'Invalid GLB header')
  let doc, bin, jsonEnd: number | undefined
  for (let p = 12; p < bytes.length;) {
    check(p + 8 <= bytes.length, 'Truncated GLB chunk')
    const length = u32(p), type = u32(p + 4)
    check(length % 4 === 0 && p + 8 + length <= bytes.length, 'Invalid GLB chunk length')
    const chunk = bytes.subarray(p + 8, p + 8 + length)
    if (p === 12) {
      check(type === JSON_CHUNK, 'Expected JSON chunk')
      jsonEnd = p + 8 + length
      doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(chunk))
      check(doc?.asset?.version === '2.0', 'Expected glTF 2.0')
    } else if (type === BIN_CHUNK) {
      check(p === jsonEnd && length > 0, 'Invalid BIN chunk')
      bin = chunk
    } else check(type !== JSON_CHUNK, 'Duplicate JSON chunk')
    p += 8 + length
  }
  const buffer = doc.buffers?.[0]
  check(bin || !buffer || buffer.uri != null, 'Missing BIN chunk')
  for (const ext of doc.extensionsRequired ?? []) {
    check(['KHR_mesh_quantization', 'EXT_texture_webp'].includes(ext), 'Unsupported required extension ' + ext)
  }
  if (bin) {
    check(buffer && buffer.uri == null && natural(buffer.byteLength) &&
      bin.length - buffer.byteLength >= 0 && bin.length - buffer.byteLength <= 3, 'Invalid GLB buffer')
    bin = bin.subarray(0, buffer.byteLength)
  }
  return { doc, bin }
}

function makeReaders(doc: DocumentData, bin: Uint8Array) {
  function view(index: number) {
    const v = at(doc.bufferViews, index, 'bufferView')
    const start = v.byteOffset ?? 0
    check(bin && v.buffer === 0 && natural(start) && natural(v.byteLength) && v.byteLength > 0 &&
      start + v.byteLength <= bin.length, 'Invalid BIN range')
    return bin.subarray(start, start + v.byteLength)
  }

  function reader(index: number, offset: number, count: number, width: number, type: number, normalized: boolean, packed: boolean) {
    const bytes = view(index)
    const [size, getter, divisor] = components[type]
    const stride = doc.bufferViews[index].byteStride
    check(stride == null || (!packed && natural(stride) && stride % 4 === 0 &&
      stride >= width * size && stride <= 252), 'Invalid byteStride')
    const step = stride ?? width * size
    check(natural(offset) && offset % size === 0 && (bytes.byteOffset - bin.byteOffset) % size === 0 &&
      offset + (count - 1) * step + width * size <= bytes.length, 'Invalid accessor range')
    check(!normalized || divisor, 'Invalid normalized component')
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
    return (i: number, c = 0) => {
      const value = data[getter](offset + i * step + c * size, true)
      return normalized ? Math.max(-1, value / divisor!) : value
    }
  }

  function accessor(index: number, types: string[], count?: number) {
    const a = at(doc.accessors, index, 'accessor')
    const scalar = a.type === 'SCALAR'
    check(types.includes(a.type) && natural(a.count) && a.count > 0 &&
      (count == null || a.count === count) && natural(a.componentType) && components[a.componentType] &&
      (!scalar || (unsigned.includes(a.componentType) && !a.normalized)), 'Invalid accessor')
    const width = scalar ? 1 : Number(a.type[3])
    const base = a.bufferView == null ? () => 0 :
      reader(a.bufferView, a.byteOffset ?? 0, a.count, width, a.componentType, a.normalized, scalar)
    const s = a.sparse
    if (!s) return { count: a.count, width, get: base }
    check(natural(s.count) && s.count > 0 && s.count <= a.count &&
      unsigned.includes(s.indices.componentType), 'Invalid sparse accessor')
    const key = reader(s.indices.bufferView, s.indices.byteOffset ?? 0, s.count, 1,
      s.indices.componentType, false, true)
    const value = reader(s.values.bufferView, s.values.byteOffset ?? 0, s.count, width,
      a.componentType, a.normalized, true)
    const overrides = new Map()
    for (let i = 0; i < s.count; i++) {
      const k = key(i)
      check(k < a.count && (!i || k > key(i - 1)), 'Invalid sparse index')
      overrides.set(k, i)
    }
    return { count: a.count, width, get(i: number, c?: number) {
      const k = overrides.get(i)
      return k == null ? base(i, c) : value(k, c)
    } }
  }
  return { accessor, view }
}

function vector(v: unknown, fallback: number[]): number[] {
  if (v == null) return fallback
  check(Array.isArray(v) && v.length === fallback.length && v.every(Number.isFinite), 'Invalid vector')
  return v
}

const identity = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]
function localMatrix(node: GlbNode) {
  if (node.matrix) return vector(node.matrix, identity)
  const [tx,ty,tz] = vector(node.translation, [0,0,0])
  const [a,b,c] = vector(node.scale, [1,1,1])
  const [x,y,z,w] = vector(node.rotation, [0,0,0,1])
  return [
    a*(1-2*(y*y+z*z)), a*2*(x*y+w*z), a*2*(x*z-w*y), 0,
    b*2*(x*y-w*z), b*(1-2*(x*x+z*z)), b*2*(y*z+w*x), 0,
    c*2*(x*z+w*y), c*2*(y*z-w*x), c*(1-2*(x*x+y*y)), 0,
    tx,ty,tz,1,
  ]
}

// glTF stores columns consecutively. World = parent * local.
function multiply(a: ArrayLike<number>, b: ArrayLike<number>) {
  const out = new Float64Array(16)
  for (let j = 0; j < 16; j += 4)
    for (let i = 0; i < 4; i++)
      for (let k = 0; k < 4; k++) out[j+i] += a[k*4+i] * b[j+k]
  return out
}

function normalMatrix(m: number[] | Float64Array) {
  const [a,b,c,,d,e,f,,g,h,i] = m
  const cof = [e*i-f*h, f*g-d*i, d*h-e*g, h*c-i*b, i*a-g*c, g*b-h*a, b*f-c*e, c*d-a*f, a*e-b*d]
  const det = a*cof[0] + b*cof[1] + c*cof[2]
  return { matrix: det ? cof.map(v => v/det) : null, mirrored: det < 0 }
}

function putNormal(out: Float32Array, p: number, x: number, y: number, z: number) {
  const len = Math.hypot(x, y, z)
  check(Number.isFinite(len), 'Invalid normal')
  out[p+3] = len ? x/len : 0
  out[p+4] = len ? y/len : 1
  out[p+5] = len ? z/len : 0
}

function flatNormal(v: Float32Array, p: number) {
  const x = v[p+12]-v[p], y = v[p+13]-v[p+1], z = v[p+14]-v[p+2]
  const u = v[p+24]-v[p], w = v[p+25]-v[p+1], t = v[p+26]-v[p+2]
  putNormal(v, p, y*t-z*w, z*u-x*t, x*w-y*u)
  v.copyWithin(p+15, p+3, p+6)
  v.copyWithin(p+27, p+3, p+6)
}

function materialInfo(doc: DocumentData, index: number | undefined, view: (i: number) => Uint8Array) {
  const mat = index == null ? {} : at(doc.materials, index, 'material')
  const pbr = mat.pbrMetallicRoughness ?? {}
  const color = vector(pbr.baseColorFactor, [1,1,1,1])
  const metallic = pbr.metallicFactor ?? 1, roughness = pbr.roughnessFactor ?? 1
  check(Number.isFinite(metallic) && Number.isFinite(roughness), 'Invalid PBR factors')
  const emissive = vector(mat.emissiveFactor, [0,0,0])
  const materialClass = emissive.some(v => v > 0) ? 'emissive' :
    mat.alphaMode === 'BLEND' ? 'glass' : mat.alphaMode === 'MASK' ? 'foliage' :
    metallic >= 0.7 && roughness <= 0.35 ? 'chrome' :
    roughness > 0.7 ? (metallic < 0.2 && Math.max(...color.slice(0,3)) < 0.25 ? 'rubber' : 'matte') : 'paint'
  const info: {metallic: number, roughness: number, emissive: number[], materialClass: string, texName: string | null, embeddedTexture?: {mimeType?: string, bytes: Uint8Array}} = { metallic, roughness, emissive, materialClass, texName: (null as string | null) }
  const ref = pbr.baseColorTexture
  if (ref) {
    const tex = at(doc.textures, ref.index, 'texture')
    const img = at(doc.images, tex.extensions?.EXT_texture_webp?.source ?? tex.source, 'image')
    info.texName = basename(img.name || tex.name || (img.uri?.startsWith('data:') ? '' : img.uri)) || null
    if (img.bufferView != null) {
      // Copy just the image so the mesh does not keep the whole input GLB alive.
      info.embeddedTexture = { mimeType: img.mimeType, bytes: new Uint8Array(view(img.bufferView)) }
    }
  }
  return { info, color, uvKey: 'TEXCOORD_' + (ref?.texCoord ?? 0) }
}

/** Flatten the selected scene to the ParsedGeo layout. Radius is measured
 * from the asset pivot, including any translation baked into its nodes. */
export function parseGlb(bytes: Uint8Array | ArrayBuffer, options: {name?: string, maxVertices?: number} = {}) {
  const { doc, bin }: {doc: DocumentData, bin?: Uint8Array} = readContainer(bytes)
  const { accessor, view } = makeReaders(doc, bin!)
  const batches: PackedBatch[] = [], min = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity]
  const materials = new Map()
  let radius2 = 0, total = 0

  function emit(prim: Primitive, m: number[] | Float64Array) {
    if ((prim.mode ?? 4) !== 4) return
    if (!materials.has(prim.material)) materials.set(prim.material, materialInfo(doc, prim.material, view))
    const { info, color, uvKey } = materials.get(prim.material)
    const attrs = prim.attributes
    const pos = accessor(attrs.POSITION, ['VEC3'])
    const optional = (key: string, ...types: string[]) => attrs[key] == null ? null : accessor(attrs[key], types, pos.count)
    const normals = optional('NORMAL', 'VEC3')
    const uv = optional(uvKey, 'VEC2')
    const colors = optional('COLOR_0', 'VEC3', 'VEC4')
    const indices = prim.indices == null ? null : accessor(prim.indices, ['SCALAR'])
    const count = indices?.count ?? pos.count
    total += count
    check(count % 3 === 0 && total <= (options.maxVertices ?? 10_000_000), 'Invalid or excessive triangle count')
    const { matrix: n, mirrored } = normalMatrix(m)
    const v = new Float32Array(count * 12)
    for (let j = 0; j < count; j++) {
      // A reflection reverses winding. Swap the second and third corners.
      const k = mirrored && j % 3 ? j + (j % 3 === 1 ? 1 : -1) : j
      const i = indices ? indices.get(k) : k
      check(i < pos.count, 'Vertex index out of range')
      const p = j * 12
      const x = pos.get(i), y = pos.get(i,1), z = pos.get(i,2)
      for (let c = 0; c < 3; c++) {
        const f = v[p+c] = Math.fround(m[c]*x + m[c+4]*y + m[c+8]*z + m[c+12])
        min[c] = Math.min(min[c], f)
        max[c] = Math.max(max[c], f)
      }
      radius2 = Math.max(radius2, v[p]**2 + v[p+1]**2 + v[p+2]**2)
      if (normals && n) {
        const a = normals.get(i), b = normals.get(i,1), c = normals.get(i,2)
        putNormal(v, p, n[0]*a+n[3]*b+n[6]*c, n[1]*a+n[4]*b+n[7]*c, n[2]*a+n[5]*b+n[8]*c)
      } else if (j % 3 === 2) flatNormal(v, p-24)
      if (uv) {
        v[p+6] = uv.get(i)
        v[p+7] = uv.get(i,1)
      }
      for (let c = 0; c < 4; c++) v[p+8+c] = color[c] * (colors && c < colors.width ? colors.get(i,c) : 1)
    }
    check(v.every(Number.isFinite), 'Non-finite vertex')
    batches.push({ ...info, vertices: v, vertexCount: count })
  }

  const nodes = doc.nodes ?? []
  let roots
  if (doc.scenes?.length) roots = at(doc.scenes, doc.scene ?? 0, 'scene').nodes ?? []
  else {
    const children = new Set(nodes.flatMap(node => node.children ?? []))
    roots = nodes.map((_, i) => i).filter(i => !children.has(i))
  }
  const pending = roots.map((i): [number, ArrayLike<number>] => [i, identity]).reverse()
  const seen = new Set()
  while (pending.length) {
    const [i, parent] = pending.pop()!
    check(!seen.has(i), 'Repeated or cyclic node')
    seen.add(i)
    const node = at(nodes, i, 'node')
    const m = multiply(parent, localMatrix(node))
    if (node.mesh != null) {
      for (const prim of at(doc.meshes, node.mesh, 'mesh').primitives) emit(prim, m)
    }
    check(node.children == null || Array.isArray(node.children), 'Invalid child list')
    for (let j = (node.children?.length ?? 0) - 1; j >= 0; j--) pending.push([node.children![j], m])
  }
  check(batches.length, 'No triangles in GLB scene')
  return { name: stem(options.name ?? doc.meshes?.[0]?.name ?? 'model'),
    bounds: { min, max, radius: Math.sqrt(radius2) }, batches }
}

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1
const align4 = (n: number) => Math.ceil(n / 4) * 4

/** Build a GLB from { meshes: [{ name, primitives: [{ positions, normals?,
 * uvs?, colors?, indices?, material?, interleaved? }] }], materials?, nodes?,
 * scenes?, scene? }. A single primitive also works as the entire spec.
 * Attributes are flat floats, except normalized Uint8/Uint16 colors or UVs
 * and normalized Int8/Int16 normals. Materials use glTF keys and can include
 * embeddedTexture: { mimeType, bytes }. Indices may be Uint8/16/32Array. */
export function buildSampleGlb(spec: SampleGlb) {
  const meshes = spec.meshes ?? [spec]
  const nodes: GlbNode[] = spec.nodes ?? meshes.map((_, mesh) => ({ mesh }))
  const children = new Set(nodes.flatMap(node => node.children ?? []))
  const roots = nodes.map((_, i) => i).filter(i => !children.has(i))
  const doc: { asset: {version: string}, nodes: GlbNode[], scene: number, scenes: {nodes: number[]}[],
    meshes: object[], accessors: object[], bufferViews: object[], buffers: {byteLength: number}[],
    materials?: object[], textures?: object[], images?: object[], extensionsUsed?: string[], extensionsRequired?: string[] } = {
    asset: { version: '2.0' }, nodes, scene: spec.scene ?? 0, scenes: spec.scenes ?? [{ nodes: roots }],
    meshes: ([] as object[]),
    accessors: ([] as object[]),
    bufferViews: ([] as object[]),
    buffers: [{ byteLength: 0 }],
  }
  const chunks: Uint8Array[] = []
  let length = 0
  function append(bytes: Uint8Array, extra = {}) {
    const index = doc.bufferViews.length
    doc.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length, ...extra })
    chunks.push(bytes)
    length += align4(bytes.length)
    return index
  }

  if (spec.materials?.length) doc.materials = spec.materials.map(({ embeddedTexture, ...mat }) => {
    if (embeddedTexture) {
      const { mimeType, bytes } = embeddedTexture
      const source = (doc.images ??= []).push({ mimeType, bufferView: append(bytes) }) - 1
      const texture: {source?: number, extensions?: object} = { source }
      if (mimeType === 'image/webp') {
        doc.extensionsUsed = doc.extensionsRequired = ['EXT_texture_webp']
        texture.extensions = { EXT_texture_webp: { source } }
        delete texture.source
      }
      const index = (doc.textures ??= []).push(texture) - 1
      mat.pbrMetallicRoughness = { ...mat.pbrMetallicRoughness, baseColorTexture: { index } }
    }
    return mat
  })

  function primitive(p: Partial<GlbPrimitive>) {
    const count = p.positions!.length / 3
    check(natural(count) && count, 'Expected XYZ positions')
    const fields: {key: string, values: ArrayLike<number>, type: number, width: number, size: number}[] = []
    function add(key: string, values: ArrayLike<number> | undefined, width: number) {
      if (!values) return
      check(values.length === width * count, 'Wrong attribute length for ' + key)
      const type = values instanceof Uint8Array ? 5121 : values instanceof Uint16Array ? 5123 :
        values instanceof Int8Array ? 5120 : values instanceof Int16Array ? 5122 : 5126
      check(type === 5126 || (key === 'NORMAL' ? [5120,5122] : [5121,5123]).includes(type) &&
        key !== 'POSITION', 'Invalid component for ' + key)
      fields.push({ key, values, width, type, size: components[type][0] })
    }
    add('POSITION', p.positions, 3)
    add('NORMAL', p.normals, 3)
    add('TEXCOORD_0', p.uvs, 2)
    add('COLOR_0', p.colors, p.colors?.length === count * 3 ? 3 : 4)
    const attributes: Record<string, number> = {}
    const groups = (p.interleaved ?? spec.interleaved) ? [fields] : fields.map(f => [f])
    for (const group of groups) {
      const stride = group.reduce((sum, f) => sum + align4(f.size * f.width), 0)
      const bytes = new Uint8Array(count * stride)
      const data = new DataView(bytes.buffer)
      const bufferView = append(bytes, { target: 34962, byteStride: stride })
      let offset = 0
      for (const { key, values, type, width, size } of group) {
        const a: {bufferView: number, byteOffset: number, count: number, componentType: number, type: string, normalized?: boolean, min?: number[], max?: number[]} = { bufferView, byteOffset: offset, count, componentType: type, type: 'VEC' + width }
        if (type !== 5126) a.normalized = true
        if (key === 'POSITION') {
          a.min = [Infinity,Infinity,Infinity]
          a.max = [-Infinity,-Infinity,-Infinity]
        }
        const setter = components[type][1].replace('get', 'set') as 'setUint8' | 'setInt8' | 'setUint16' | 'setInt16' | 'setUint32' | 'setFloat32'
        if (littleEndian && type === 5126 && stride === width * 4) {
          // The generators emit tightly packed float arrays. Convert in bulk,
          // validating and measuring the actual rounded floats written to GLB.
          const floats = new Float32Array(bytes.buffer)
          floats.set(values)
          for (let i = 0; i < floats.length; i++) {
            const value = floats[i]
            check(Number.isFinite(value), 'Non-finite attribute')
            if (a.min) {
              const c = i % 3
              a.min[c] = Math.min(a.min[c], value)
              a.max![c] = Math.max(a.max![c], value)
            }
          }
        } else {
          for (let i = 0; i < count; i++) {
            for (let c = 0; c < width; c++) {
              const value = Math.fround(values[i*width+c])
              check(Number.isFinite(value), 'Non-finite attribute')
              data[setter](i*stride + offset + c*size, value, true)
              if (a.min) {
                a.min[c] = Math.min(a.min[c], value)
                a.max![c] = Math.max(a.max![c], value)
              }
            }
          }
        }
        attributes[key] = doc.accessors.push(a) - 1
        offset += align4(size * width)
      }
    }
    const result: Primitive = { attributes, material: p.material, mode: 4 }
    const indices = p.indices
    check((indices?.length ?? count) % 3 === 0, 'Expected triangles')
    if (indices) {
      const type = p.indexComponentType ?? (indices instanceof Uint32Array || count > 65535 ? 5125 :
        indices instanceof Uint8Array ? 5121 : 5123)
      check(unsigned.includes(type) && indices.length, 'Invalid index type or count')
      const [size, getter] = components[type]
      const bytes = new Uint8Array(indices.length * size)
      const data = new DataView(bytes.buffer)
      const setter = getter.replace('get', 'set') as 'setUint8' | 'setInt8' | 'setUint16' | 'setInt16' | 'setUint32' | 'setFloat32'
      const shorts = littleEndian && size === 2 ? new Uint16Array(bytes.buffer) : null
      const limit = Math.min(count, 2**(size*8)-1)
      for (let i = 0; i < indices.length; i++) {
        const v = indices[i]
        check(natural(v) && v < limit, 'Invalid vertex index')
        if (shorts) shorts[i] = v
        else data[setter](i*size, v, true)
      }
      result.indices = doc.accessors.push({ bufferView: append(bytes, { target: 34963 }),
        componentType: type, count: indices.length, type: 'SCALAR' }) - 1
    }
    return result
  }

  doc.meshes = meshes.map(m => ({ name: m.name ?? spec.name, primitives: (m.primitives ?? [m]).map(primitive) }))
  doc.buffers[0].byteLength = length
  const json = new TextEncoder().encode(JSON.stringify(doc))
  const end = 20 + align4(json.length)
  const out = new Uint8Array(end + 8 + length)
  const data = new DataView(out.buffer)
  ;[MAGIC, 2, out.length, end-20, JSON_CHUNK].forEach((v, i) => data.setUint32(i*4, v, true))
  out.set(json, 20)
  out.fill(32, 20 + json.length, end)
  data.setUint32(end, length, true)
  data.setUint32(end+4, BIN_CHUNK, true)
  let offset = end + 8
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += align4(chunk.length)
  }
  return out
}

async function browserImage(file: Blob) {
  const bitmap = await createImageBitmap(file)
  try {
    const { width, height } = bitmap
    const canvas = typeof OffscreenCanvas === 'function' ?
      new OffscreenCanvas(width, height) : document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
    if (!ctx) throw Error('No image decoding context')
    ctx.drawImage(bitmap, 0, 0)
    const { data } = ctx.getImageData(0, 0, width, height)
    return { width, height, rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) }
  } finally {
    bitmap.close()
  }
}

const folders: Record<string, string> = { glb: 'models', png: 'textures', webp: 'textures', jpg: 'textures',
  jpeg: 'textures', webm: 'movies', mp4: 'movies' }

// Exterior stems use LOD 1–4, then state (1 intact, 2 lamps, 3 crushed
// panels, 4 wreck). Only rewrite known vehicle parts. Cockpits (5), collision
// hulls (c), props and unrelated numeric names stay in their own namespaces.
// Roof props have a four-character family and a two-character suffix.
const roofProp = /^(g[a-z0-9_]{3})[23]1(gn|tu|mz)$/
const exterior = /^([a-z]{2})[1-4][1-4](bdy[fmbt]|[htb]lgt|[lr]wl[0-9a]|[fb]wll|horn|mir[lr]|sirn|chas|bmp[fb]|pip[lr]|gas[lr]|axl[fb]|[bf]ax[lr]|gunm|mnt[lr]|mrtr|trtr|rot[bm]|nose|bean|slht|hmp_|lgt[a-d]|cbed|engn|exst|pipe|spar|rack|tbx[lr]|skd[lr]|feed|boxl|padd)$/

// LOD 3/4 and wrecks replace four panels with one BDYM at the middle
// pivot. Metric offsets (front, rear, roof) relative to that pivot in both
// editions. Keep split attachments for vehicles with different hierarchies.
const panelOffsets: Record<string, number[]> = {
  al: [0, -0.07939, 1.0977, 0, 0.0234, -1.19263, 0, 0.40228, -0.06178],
  az: [0, -0.14675, 1.60281, 0, 0.01888, -1.15322, 0, 0.37323, 0.21646],
  cc: [0, 0.07322, 1.44334, 0.00475, 0.02499, -1.71287, 0, 0.5398, -0.4825],
  cg: [0.00089, -0.10393, 1.42718, 0, 0.005, -1.59173, 0, 0.3697, -0.07233],
  ch: [0, -0.02101, 1.69732, 0, 0.00063, -1.76268, 0, 0.51048, 0.16974],
  cm: [0.00191, -0.18625, 1.66835, 0.00321, 0.00898, -1.55742, 0.00495, 0.337, 0.10154],
  cr: [0, 0.02252, 1.54223, 0, 0.01509, -1.75557, 0, 0.55156, -0.28015],
  cv: [0.00003, 0.0352, 1.80057, 0.00002, 0.03052, -1.87791, 0, 0.89885, 0.00678],
  dl: [0, 0.0493, 1.25746, 0.00001, 0.01439, -1.59721, 0.00005, 0.53693, -0.48665],
  dr: [0, -0.00222, 1.56155, 0, 0.04698, -1.76948, -0.00749, 0.54084, -0.71064],
  ds: [0, -0.05733, 1.78156, 0, 0.0251, -1.94839, 0, 0.7899, -0.06702],
  fc: [0.00001, -0.208, 1.13594, 0, 0.07098, -1.01905, -0.00035, 0.37295, 0.10973],
  fd: [0, -0.22466, 1.29029, 0, 0.05728, -1.5046, 0, 0.39957, -0.03797],
  fp: [0, -0.17002, 1.4986, 0, 0.01891, -1.69492, 0, 0.40285, -0.2695],
  fr: [0, -0.15827, 1.24369, 0, 0.01685, -1.38098, 0, 0.3442, -0.42589],
  fy: [0, -0.16868, 1.26088, 0, 0.06282, -1.28822, 0.0025, 0.41131, 0.05263],
  go: [0, -0.06105, 1.04458, 0, -0.00987, -0.77558, 0.00058, 0.5547, 0],
  jd: [0.00001, 0.03588, 2.44679, 0, 0.02735, -2.32061, 0.00947, 0.56142, 0.083],
  js: [0.00001, 0.0594, 1.68178, 0, 0.02888, -2.0028, 0.00947, 0.53407, -0.25285],
  le: [0, 0.02638, 1.29, 0, 0.02182, -1.46422, -0.00096, 0.4506, -0.44445],
  pj: [0, -0.00222, 1.76158, 0, 0.04698, -1.76948, -0.00749, 0.54084, -0.71064],
  pp: [0, -0.01167, 1.51408, 0.00001, 0.03762, -1.5606, 0.00005, 0.51445, -0.33775],
  rm: [0, -0.1664, 1.66229, 0, -0.01984, -1.60551, 0, 0.35542, -0.01039],
  sv: [0.00004, 0.03521, 1.80058, 0.00002, 0.03052, -1.8779, 0, 0.89885, 0.00679],
  wf: [-0.00198, -0.05099, 1.58927, 0.00458, 0.03578, -1.7333, 0.00011, 0.75543, -0.24464],
  xb: [0.00001, 0, 2.84718, 0, -0.00003, -2.83747, 0, 1.34688, 0],
  xk: [0, -0.00361, 1.46328, 0, -0.00051, -1.0775, 0, 1.22423, -0.99907],
  // The cargo and tanker trailers keep their own pivots at every LOD.
  ml: [0.00624, 0.15463, -0.14303, 0.00663, 1.26307, -0.16212],
  mx: [-0.0068, -0.18117, 1.36162, -0.00048, 0.81844, -0.03081],
  xh: [0, -0.11715, 2.12009, 0, 0.0017, -2.08411, 0, 0.5994, -0.00504],
}

function assembleBody(middle: PackedMesh, panels: PackedMesh[], offsets: number[]) {
  const { min: lo, max: hi, radius } = middle.bounds
  const bounds = { min: lo.slice(), max: hi.slice(), radius }
  const batches = middle.batches.slice()
  let radius2 = radius * radius
  panels.forEach((panel, index) => {
    for (const batch of panel.batches) {
      const vertices = batch.vertices.slice()
      for (let i = 0; i < vertices.length; i += 12) {
        for (let k = 0; k < 3; k++) {
          vertices[i + k] += offsets[index * 3 + k]
          const v = vertices[i + k]
          bounds.min[k] = Math.min(bounds.min[k], v)
          bounds.max[k] = Math.max(bounds.max[k], v)
        }
        radius2 = Math.max(radius2, vertices[i] ** 2 + vertices[i + 1] ** 2 + vertices[i + 2] ** 2)
      }
      batches.push({ ...batch, vertices })
    }
  })
  bounds.radius = Math.sqrt(radius2)
  return { name: middle.name, batches, bounds }
}

/** Incremental loads. Last successful entry wins. A bad file leaves the previous
 * override intact. Await loadEntries before rendering, then all reads are sync. */
export function createRemasterPack({ decodeImage = browserImage, resolveVariant }: {decodeImage?: typeof browserImage, resolveVariant?(tag: string, name: string): string} = {}) {
  const models = new Map(), textures = new Map(), movies = new Map()
  let generation = 0, parsedModels = 0, rawCatalog = false

  const assembled = new Map()

  function register(key: string, entry: {mesh?: PackedMesh, bytes?: Uint8Array}) {
    if (assembled.size && /11bdy[fmbt]$/.test(key)) assembled.clear()
    if (models.get(key)?.mesh) parsedModels--
    models.set(key, entry)
    if (entry.mesh) parsedModels++
  }

  // Borrow immutable views, including subranges of the shared cache buffer.
  function loadRawModelBuffers(entries: RawEntry[]) {
    rawCatalog = true
    for (const entry of entries) {
      const key = typeof entry.name === 'string' && /^[a-z0-9_]+$/.test(entry.name)
        ? entry.name : stem(entry.name || entry.relPath)
      const bytes = modelBytes(entry)
      check(key && bytes.length, 'Invalid raw model entry')
      register(key, { bytes })
    }
  }

  function getModelOverride(name: string, tag?: string) {
    const key = stem(name)
    // Exact custom LODs win. For stock stems, look up the root-local
    // replacement before falling back to the ordinary model.
    if (models.has(key)) {
      const variant = tag && resolveVariant?.(tag, key)
      return exactModel(variant && models.has(variant) ? variant : key)
    }
    const match = exterior.exec(key)
    if (!match) {
      const prop = roofProp.exec(key)
      return prop ? exactModel(prop[1] + '11' + prop[2]) : null
    }
    const [, family, part] = match
    const base = family + '11'
    const resolve = (suffix: string) => tag && resolveVariant ? resolveVariant(tag, base + suffix) : base + suffix
    const middle = resolve(part)
    const model = exactModel(middle) ?? exactModel(base + part)
    if (!model || part !== 'bdym' || !panelOffsets[family] ||
        (key[2] < '3' && key[3] !== '4')) return model
    if (!assembled.has(middle)) {
      const parts = panelOffsets[family].length === 6 ? ['bdyf', 'bdyt'] : ['bdyf', 'bdyb', 'bdyt']
      const panels = parts.map(suffix => exactModel(resolve(suffix)) ?? exactModel(base + suffix))
      assembled.set(middle, panels.every(Boolean) ? assembleBody(model, panels, panelOffsets[family]) : model)
    }
    return assembled.get(middle)
  }

  function exactModel(key: string) {
    const entry = models.get(key)
    if (!entry) return null
    if (!entry.mesh) {
      entry.mesh = parseGlb(entry.bytes, { name: key })
      entry.bytes = null
      parsedModels++
    }
    return entry.mesh
  }

  async function getModel(name: string, tag?: string) {
    const current = generation
    await Promise.resolve()
    return current === generation ? getModelOverride(name, tag) : null
  }

  const getTextureOverride = (name: string) => textures.get(stem(name)) ?? null

  async function loadEntries(entries: (File | {relPath: string, file: File})[]) {
    const current = generation
    const errors = []
    for (const entry of entries) {
      if (current !== generation) break
      const file = (entry as {file?: File}).file ?? entry as File
      const path = ((entry as {relPath?: string}).relPath || file.webkitRelativePath || file.name || '').replaceAll('\\', '/')
      const parts = path.toLowerCase().split('/').filter(part => part && part !== '.')
      const name = parts.pop() ?? ''
      const key = stem(name)
      const folder = folders[name.slice(name.lastIndexOf('.') + 1)]
      if (typeof folder !== 'string' || !key || !name.includes('.') || parts.includes('..')) continue
      const parent = parts.at(-1)
      if (parent && parent !== 'remaster' && parent !== folder) continue
      try {
        if (folder === 'models') {
          const bytes = file instanceof Uint8Array || file instanceof ArrayBuffer ? file : await file.arrayBuffer()
          if (current === generation) register(key, { mesh: parseGlb(bytes, { name }) })
        } else if (folder === 'textures') {
          const image = await decodeImage(file)
          check(natural(image.width) && natural(image.height) && image.width && image.height &&
            image.rgba instanceof Uint8Array && image.rgba.length === image.width * image.height * 4,
            'Invalid RGBA image')
          if (current === generation) textures.set(key, image)
        } else {
          const url = URL.createObjectURL(file)
          if (movies.has(key)) URL.revokeObjectURL(movies.get(key))
          movies.set(key, url)
        }
      } catch (error) {
        errors.push({ relPath: path, message: error instanceof Error ? error.message : String(error) })
      }
    }
    return errors
  }

  return {
    loadEntries, loadRawModelBuffers, getModelOverride, getModel,
    getTextureOverride, getTexture: getTextureOverride,
    getMovieOverrideUrl: (name: string) => movies.get(stem(name)) ?? null,
    getStats() {
      return { ...(rawCatalog && { parsedModels }), models: models.size, textures: textures.size, movies: movies.size,
        modelNames: [...models.keys()], textureNames: [...textures.keys()], movieNames: [...movies.keys()] }
    },
    clear() {
      generation++
      parsedModels = 0
      for (const url of movies.values()) URL.revokeObjectURL(url)
      assembled.clear()
      models.clear()
      textures.clear()
      movies.clear()
    },
  }
}

export { createRemasterPack as createHdPackLoader }

function modelBytes({ bytes, buffer }: RawEntry) {
  const data: unknown = bytes ?? buffer
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  check(data instanceof Uint8Array, 'Expected GLB bytes')
  return data
}
