import type { Terrain, GeoModel, I76Archive, MapTile, VdfVehicle } from '../../types/hd';
import { classifyRoadSurface, createMaterialTables, drivableSurface, isVirtualSlot } from './hd_material_tables.mts';
export { classifyRoadSurface };

// Synchronous worker/Node readers for user-provided archives. All offsets are
// relative to the supplied view (often a subrange of a much larger package).
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const pathKey = (s: string) => s.replaceAll('\\', '/').replace(/^([.][/]|[/])+/, '').toLowerCase();
const base = (s: string) => pathKey(s).split('/').pop()!;
const stem = (s: string) => base(s).replace(/\.[^.]*$/, '').trimEnd();
const decoder = new TextDecoder();
function field(b: Uint8Array, p: number, size: number) {
  let end = p;
  while (end < p + size && b[end]) end++;
  return decoder.decode(b.subarray(p, end)).trimEnd();
}

// LZO1X and LZO1Y share the literal and long-match instructions. State is
// the preceding literal count, saturated at four (see engine/lzodec.c).
export function decompressLzo(src: Uint8Array, expectedSize: number, isLzo1y = false) {
  if (!Number.isInteger(expectedSize) || expectedSize < 0 || expectedSize > 0xffffff) return null;
  const out = new Uint8Array(expectedSize);
  let ip = 0, op = 0, state = 0;
  function extended(n: number) {
    while (src[ip] === 0) { n += 255; ip++; }
    return n + src[ip++];
  }
  function literals(n: number) {
    if (!(ip + n <= src.length && op + n <= out.length)) return false;
    for (let i = 0; i < n; i++) out[op++] = src[ip++];
    state = Math.min(n, 4);
    return true;
  }
  if (src[0] > 17 && !literals(src[ip++] - 17)) return null;
  while (ip < src.length) {
    const t = src[ip++];
    let length: number, distance: number, tail = t & 3;
    if (t < 16) {
      if (!state) {
        if (!literals(3 + (t || extended(15)))) return null;
        continue;
      }
      distance = 1 + (t >> 2) + 4 * src[ip++];
      length = state === 4 ? 3 : 2;
      if (state === 4) distance += isLzo1y ? 1024 : 2048;
    } else if (t < 64) {
      const mask = t < 32 ? 7 : 31;
      length = 2 + ((t & mask) || extended(mask));
      if (ip + 2 > src.length) return null;
      const word = src[ip++] | (src[ip++] << 8);
      tail = word & 3;
      distance = word >> 2;
      if (t < 32) {
        distance += (t & 8) << 11;
        if (!distance) return ip === src.length && op === out.length ? out : null;
        distance += 16384;
      } else distance++;
    } else if (isLzo1y) {
      length = (t >> 4) - 1;
      distance = 1 + ((t >> 2) & 3) + 4 * src[ip++];
    } else {
      length = (t >> 5) + 1;
      distance = 1 + ((t >> 2) & 7) + 8 * src[ip++];
    }
    if (ip > src.length || distance > op || op + length > out.length) return null;
    // Forward copy is required for overlapping runs.
    for (let i = 0; i < length; i++, op++) out[op] = out[op - distance];
    if (!literals(tail)) return null;
  }
  return null;
}

// The directory contains both standalone files and PIX manifests. Index only
// the manifest text and inflate the corresponding PAK on first member access.
export function parseZfs(source: Uint8Array | null) {
  if (!source || source.length < 28 || field(source, 0, 4) !== 'ZFSF') return null;
  const bytes = source;
  const d = view(bytes), u32 = (p: number) => d.getUint32(p, true);
  if (u32(4) !== 1 || u32(12) !== 100) return null;
  const xorKey = u32(20), entries = new Map(), visited = new Set();
  let block = u32(24), left = u32(16);
  while (left) {
    const count = Math.min(left, 100);
    if (block < 28 || visited.has(block) || block + 4 + count * 36 > bytes.length) return null;
    visited.add(block);
    for (let i = 0; i < count; i++) {
      const p = block + 4 + i * 36, flags = u32(p + 32);
      if (!bytes[p] || (flags & 1)) continue;
      const name = field(bytes, p, 16).toLowerCase();
      entries.set(name, { name, offset: u32(p + 16), index: u32(p + 20),
        size: u32(p + 24), timestamp: u32(p + 28), flags });
    }
    left -= count;
    block = u32(block);
  }
  function read(name: string) {
    const e = entries.get(name);
    if (!e || e.offset + e.size > bytes.length) return null;
    const src = bytes.subarray(e.offset, e.offset + e.size);
    const data = e.flags & 6 ? decompressLzo(src, e.flags >>> 8, !!(e.flags & 4))
                             : new Uint8Array(src);
    if (data && xorKey) {
      const v = view(data);
      for (let p = 0; p + 4 <= data.length; p += 4)
        v.setUint32(p, v.getUint32(p, true) ^ xorKey, true);
    }
    return data;
  }
  const members = new Map(), packages = new Map();
  for (const pix of [...entries.keys()].sort()) {
    if (!pix.endsWith('.pix')) continue;
    const pak = stem(pix) + '.pak', entry = entries.get(pak);
    if (!entry) continue;
    const size = entry.flags & 6 ? entry.flags >>> 8 : entry.size;
    const manifest = read(pix);
    if (!manifest) continue;
    for (const [, file, start, len] of decoder.decode(manifest).matchAll(/^([^\s]+)[ \t]+(\d+)[ \t]+(\d+)/gm)) {
      const name = file.toLowerCase(), offset = Number(start), length = Number(len);
      if (length && offset + length <= size && !members.has(name))
        members.set(name, { pak, offset, length });
    }
  }
  function getBytes(path: string) {
    const name = base(path);
    if (entries.has(name)) return read(name);
    const m = members.get(name);
    if (!m) return null;
    if (!packages.has(m.pak)) packages.set(m.pak, read(m.pak));
    return packages.get(m.pak)?.subarray(m.offset, m.offset + m.length) ?? null;
  }
  return { entries, members, getBytes };
}

const desert = new Uint8Array(768);
for (let i = 0; i < 256; i++) desert.set([i, i * 0.82, i * 0.58], i * 3);

const validImage = (w: number, h: number) => w > 0 && h > 0 && w * h <= (64 << 20);

export function parseM16(bytes: Uint8Array | null) {
  if (!bytes || bytes.length < 12) return null;
  const d = view(bytes), width = d.getUint32(0, true), height = d.getUint32(4, true) & 0xffffff;
  const n = width * height;
  if (!validImage(width, height) || 12 + n > bytes.length) return null;
  const count = d.getUint32(8 + n, true);
  if (12 + n + count * 2 > bytes.length) return null;
  const rgba = new Uint8Array(4 * n);
  for (let i = 0; i < n; i++) {
    const index = bytes[8 + i];
    if (index === 255 && index >= count) continue;
    const c = index < count ? d.getUint16(12 + n + index * 2, true) : 0;
    rgba[4 * i] = (c >> 11) * 255 / 31;
    rgba[4 * i + 1] = ((c >> 5) & 63) * 255 / 63;
    rgba[4 * i + 2] = (c & 31) * 255 / 31;
    rgba[4 * i + 3] = 255;
  }
  return { width, height, rgba };
}

function indexed(width: number, height: number, pixels: Uint8Array, palette: Uint8Array, key?: number) {
  const rgba = new Uint8Array(4 * width * height);
  for (let i = 0; i < pixels.length; i++) {
    const index = pixels[i];
    for (let c = 0; c < 3; c++) rgba[4 * i + c] = palette[index * 3 + c];
    rgba[4 * i + 3] = index === key ? 0 : 255;
  }
  return { width, height, rgba };
}

export function parseMapTile(bytes: Uint8Array | null, paletteRgb?: Uint8Array | null): MapTile | null {
  if (!bytes || bytes.length < 8) return null;
  const d = view(bytes), width = d.getUint32(0, true), height = d.getUint32(4, true);
  if (!validImage(width, height) || 8 + width * height > bytes.length) return null;
  // Native MAP uses 255. Preserve black at index 0 unless explicitly magenta-keyed.
  const pal = paletteRgb && paletteRgb.length >= 768 ? paletteRgb : desert;
  const key = pal[0] === 255 && !pal[1] && pal[2] === 255 ? 0 : 255;
  return indexed(width, height, bytes.subarray(8, 8 + width * height), pal, key);
}

export function parsePcx(bytes: Uint8Array | null) {
  if (!bytes || bytes.length < 897 || bytes[0] !== 10 || bytes[2] !== 1 ||
      bytes[3] !== 8 || bytes[65] !== 1) return null;
  const d = view(bytes), u16 = (p: number) => d.getUint16(p, true);
  const width = u16(8) - u16(4) + 1, height = u16(10) - u16(6) + 1;
  const stride = u16(66), end = bytes.length - 769;
  if (!validImage(width, height) || stride < width || bytes[end] !== 12) return null;
  const pixels = new Uint8Array(width * height);
  let p = 128;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < stride;) {
      if (p >= end) return null;
      const code = bytes[p++], n = code >= 192 ? code & 63 : 1;
      const value = code >= 192 ? bytes[p++] : code;
      if (!n || p > end || x + n > stride) return null;
      if (x < width) pixels.fill(value, y * width + x, y * width + Math.min(width, x + n));
      x += n;
    }
  }
  return indexed(width, height, pixels, bytes.subarray(end + 1));
}

// Some effects have no hardware or raw tile. VQM stores 4x4 blocks
// as either solid palette indices or references into a companion codebook.
function parseVqm(bytes: Uint8Array | null, palette: Uint8Array | undefined, getBytes: (path: string) => Uint8Array | null) {
  if (!bytes || bytes.length < 24) return null;
  const d = view(bytes), width = d.getUint32(0, true), height = d.getUint32(4, true);
  const bw = Math.ceil(width / 4), bh = Math.ceil(height / 4);
  if (!validImage(width, height) || 24 + 2 * bw * bh > bytes.length) return null;
  const pixels = new Uint8Array(width * height);
  let book;
  for (let i = 0; i < bw * bh; i++) {
    const code = d.getUint16(24 + 2 * i, true), solid = code & 0x8000;
    const offset = 4 + code * 16;
    if (!solid) {
      book ??= getBytes(base(field(bytes, 8, 12)));
      if (!book || offset + 16 > book.length) return null;
    }
    for (let j = 0; j < 16; j++) {
      const x = i % bw * 4 + j % 4, y = Math.floor(i / bw) * 4 + Math.floor(j / 4);
      if (x < width && y < height) pixels[y * width + x] = solid ? code & 255 : book![offset + j];
    }
  }
  return indexed(width, height, pixels, palette!, 255);
}

function unit([x, y, z]: number[]) {
  const len = Math.hypot(x, y, z);
  return len > 1e-7 && Number.isFinite(len) ? [x / len, y / len, z / len] : null;
}

function faceNormal(corners: number[][]) {
  const [a] = corners;
  for (let i = 2; i < corners.length; i++) {
    const b = corners[i - 1], c = corners[i];
    const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
    const u = c[0] - a[0], v = c[1] - a[1], w = c[2] - a[2];
    const normal = unit([y * w - z * v, z * u - x * w, x * v - y * u]);
    if (normal) return normal;
  }
  return null;
}

// Material tags are rendering hints. Flags2 bit 2 indicates cutout surfaces,
// including lights, so require a warm highlight before inferring emission.
function material(name: string, texture: string | null, [r, g, b]: number[], flags2: number) {
  if (drivableSurface(name)) return 'road';
  const label = name + ' ' + (texture || '');
  if (/^[a-z0-9]{2}51(dash|bdym|bdyt|rest|seat|rtcb|rtc6)$/.test(name)) return 'matte';
  const body = /^[a-z0-9]{2}(11|21|31|51)|bdy|body|chass|hood|tur/.test(name);
  // The separate sidewall tile includes the rim and hub. Keep the
  // untextured tread rubber and let the shader distinguish bright metal.
  if (/whl|wl|wheel|tir|tyre/.test(name)) return 'rubber';
  if (/cact|bush|tree|plnt|plant|fenc|^sh/.test(label)) return 'foliage';
  if (/flsh|flash|fire|expl|trac|bul|lite|[hbt]lgt|headlight|taillight|muz[fs]/.test(label) ||
      ((flags2 & 4) && r > 0.85 && b < 0.35)) return 'emissive';
  const cyan = b > r + 0.16 && g > r + 0.1 && b >= g;
  const darkSpecular = (flags2 & 4) && b < 0.35 && b > r && b >= g;
  if (/wind|glass|glaz|wnd|wshld/.test(label) ||
      (body && !texture && (cyan || darkSpecular))) return 'glass';
  if (/gun|bmpr|bmp[bf]|bumper|pip[elr]|exhaust|weap|mg|can|rk|chrome|\d\dgn$/.test(name) ||
      (body && !texture && Math.min(r, g, b) > 0.68 && Math.max(r, g, b) - Math.min(r, g, b) < 0.09))
    return 'chrome';
  return body ? 'paint' : 'matte';
}

const creaseCos = Math.cos(55 * Math.PI / 180);

// OEG stores RGB directly, independent of the mission palette.
export function parseGeo(bytes: Uint8Array, name: string, paletteRgb?: Uint8Array): GeoModel | null {
  return decodeGeo(bytes, name);
}

function decodeGeo(bytes: Uint8Array | null, name: string, resolveSlot?: I76Archive["resolveMaterialFrame"]) {
  if (!bytes || bytes.length < 36) return null;
  const d = view(bytes), u32 = (p: number) => d.getUint32(p, true), f = (p: number) => d.getFloat32(p, true);
  const vec = (p: number) => [f(p), f(p + 4), f(p + 8)];
  const nv = u32(24), nf = u32(28);
  let p = 36 + 24 * nv;
  if (u32(0) !== 0x2e47454f || nv > 100000 || nf > 100000 ||
      p + 55 * nf > bytes.length) return null;
  name = stem(name || field(bytes, 8, 16));
  const min = [Infinity, Infinity, Infinity], max = min.map(v => -v);
  const positions = [], normals = [], batches = new Map();
  if (!nv) {
    min.fill(0);
    max.fill(0);
  }
  let radius = 0;
  for (let i = 0; i < nv; i++) {
    const pos = vec(36 + 12 * i);
    if (!pos.every(Number.isFinite)) return null;
    positions.push(pos);
    normals.push(unit(vec(36 + 12 * (nv + i))));
    radius = Math.max(radius, Math.hypot(...pos));
    for (let j = 0; j < 3; j++) {
      min[j] = Math.min(min[j], pos[j]);
      max[j] = Math.max(max[j], pos[j]);
    }
  }
  for (let i = 0; i < nf; i++) {
    if (p + 55 > bytes.length) return null;
    const count = u32(p + 4), end = p + 55 + count * 16;
    if (count > 64 || end > bytes.length) return null;
    const corners = [], vertexNormals: ReturnType<typeof unit>[] = [], uv: number[][] = [];
    for (let q = p + 55; q < end; q += 16) {
      const vi = u32(q), ni = u32(q + 4), u = f(q + 8), v = f(q + 12);
      if (vi >= nv || ni >= nv || !Number.isFinite(u + v)) return null;
      corners.push(positions[vi]);
      vertexNormals.push(normals[ni]);
      uv.push([u, v]);
    }
    if (count < 3) { p = end; continue; }
    const face = unit(vec(p + 11)) || faceNormal(corners);
    const rgb = [bytes[p + 8] / 255, bytes[p + 9] / 255, bytes[p + 10] / 255];
    const rawTexName = base(field(bytes, p + 34, 13)) || null;
    const virtual = isVirtualSlot(rawTexName);
    const binding = virtual ? resolveSlot?.(rawTexName!, name) : undefined;
    const texName = binding?.texName ?? rawTexName;
    const tmtName = binding?.tmtName ?? (rawTexName?.endsWith('.tmt') ? rawTexName : null);
    const materialClass = material(name, texName, rgb, bytes[p + 32]);
    const alphaTest = Boolean(bytes[p + 32] & 4) || materialClass === 'foliage' ||
      /^(zretc_|zswl|hl)/.test(texName!);
    // Left and right panels often share an intact tile but diverge later.
    const key = materialClass + ':' + rawTexName + ':' + alphaTest;
    if (!batches.has(key)) batches.set(key, { rawTexName, isVirtualSlot: virtual, tmtName,
      texName, materialClass, alphaTest, faceColorFallback: true, vertices: [] });
    const batch = batches.get(key);
    const vertices = corners.map((pos, k) => {
      let n = vertexNormals[k];
      if (face && (!n || n[0] * face[0] + n[1] * face[1] + n[2] * face[2] < creaseCos)) n = face;
      return [...pos, ...(n || [0, 1, 0]), ...uv[k], ...rgb, 1];
    });
    for (let k = 1; k + 1 < count; k++)
      batch.vertices.push(...vertices[0], ...vertices[k], ...vertices[k + 1]);
    p = end;
  }
  for (const batch of batches.values()) {
    batch.vertices = new Float32Array(batch.vertices);
    batch.vertexCount = batch.vertices.length / 12;
  }
  const ground = drivableSurface(name);
  return { name, bounds: { min, max, radius }, batches: [...batches.values()],
    drivableSurface: ground, surfaceType: ground ? classifyRoadSurface(name) : null };
}

function terrainFrom(zone: Uint8Array | undefined, bytes: Uint8Array | null | undefined) {
  if (!zone || !bytes?.length || bytes.length % 32768) return null;
  const d = view(bytes), blocks: Uint16Array[] = [];
  for (let p = 0; p < bytes.length; p += 32768) {
    const block = new Uint16Array(128 * 128);
    for (let i = 0; i < block.length; i++) block[i] = d.getUint16(p + 2 * i, true);
    blocks.push(block);
  }
  let cellX0 = 80, cellX1 = -1, cellZ0 = 80, cellZ1 = -1, usedCells = 0;
  for (let i = 0; i < zone.length; i++) {
    if (zone[i] === 255 || !blocks[zone[i]]) continue;
    const x = i % 80, z = Math.floor(i / 80);
    cellX0 = Math.min(cellX0, x);
    cellX1 = Math.max(cellX1, x);
    cellZ0 = Math.min(cellZ0, z);
    cellZ1 = Math.max(cellZ1, z);
    usedCells++;
  }
  function decimeters(x: number, z: number) {
    if (x < 0 || z < 0 || x >= 10240 || z >= 10240) return undefined;
    const index = zone![(z >> 7) * 80 + (x >> 7)];
    if (index === 255) return undefined;
    const raw = blocks[index]?.[(z & 127) * 128 + (x & 127)];
    return raw === undefined ? undefined : raw & 4095;
  }
  function sample(x: number, z: number) {
    const h = decimeters(x, z);
    return h === undefined ? undefined : h * 0.1;
  }
  // Read across patch seams before applying any edits. Only a lone sample
  // outside a tight group qualifies. Retain the upper terrain flag bits.
  const repairs: [Uint16Array, number, number][] = [];
  for (let cell = 0; cell < zone.length; cell++) {
    const block = blocks[zone[cell]];
    if (zone[cell] === 255 || !block) continue;
    const x0 = (cell % 80) * 128, z0 = Math.floor(cell / 80) * 128;
    for (let i = 0; i < block.length; i++) {
      const x = x0 + (i & 127), z = z0 + (i >> 7);
      const h = block[i] & 4095;
      const left = decimeters(x - 1, z);
      if (left === undefined || Math.abs(h - left) <= 350) continue;
      const adjacent = [left, decimeters(x + 1, z), decimeters(x, z - 1), decimeters(x, z + 1)];
      if (!adjacent.every(y => y !== undefined) || !adjacent.every(y => Math.abs(h - y) > 350)) continue;
      adjacent.sort((a, b) => a - b);
      if (adjacent[3] - adjacent[0] <= 250)
        repairs.push([block, i, Math.round((adjacent[1] + adjacent[2]) / 2)]);
    }
  }
  for (const [block, i, value] of repairs) block[i] = (block[i] & 0xf000) | value;
  function heightAt(wx: number, wz: number) {
    if (!(wx >= 0 && wz >= 0 && wx < 51200 && wz < 51200)) return 0;
    const x = Math.floor(wx / 5), z = Math.floor(wz / 5);
    const a = sample(x, z);
    if (a === undefined) return 0;
    // Weld 127 to the next patch's 0. Clamp absent edges and reject
    // the whole seam quad when only its diagonal corner is missing.
    const b = sample(x + 1, z), c = sample(x, z + 1);
    const last = sample(b === undefined ? x : x + 1, c === undefined ? z : z + 1);
    if (last === undefined) return a;
    const fx = wx / 5 - x, fz = wz / 5 - z;
    const lo = a + ((b ?? a) - a) * fx;
    const hi = (c ?? a) + (last - (c ?? a)) * fx;
    return lo + (hi - lo) * fz;
  }
  return { gridDim: 80, patchDim: 128, sampleStep: 5, patchSize: 640, heightScale: 0.1,
    blocks, zone, usedCells, cellX0, cellX1, cellZ0, cellZ1, heightAt };
}

// BWD2 lengths include the eight-byte tag and length header.
function* chunks(bytes: Uint8Array, start = 0): Generator<[string, Uint8Array]> {
  const d = view(bytes);
  for (let p = start; p + 8 <= bytes.length;) {
    const tag = field(bytes, p, 4), len = d.getUint32(p + 4, true);
    if (len < 8 || p + len > bytes.length || tag === 'EXIT') return;
    yield [tag, bytes.subarray(p + 8, p + len)];
    p += len;
  }
}

// RSEG identifies surfaces by ordinal only. Use terrain.c's filename
// conventions for paved, dirt and riverbed references.
const roadTextures = ['r2ayr_51.map', 'r2dnr_37.map', 'r2wnr_39.map'];
function roadFrom(bytes: Uint8Array, terrain: Terrain | null) {
  if (bytes.length < 8) return null;
  const d = view(bytes), type = d.getUint32(0, true), count = d.getUint32(4, true);
  const f = (p: number) => d.getFloat32(p, true);
  if (type > 2 || count < 2 || count > 1048576 || 8 + count * 24 !== bytes.length) return null;
  const points = new Float64Array(count * 3);
  const leftPos = new Float64Array(points.length), rightPos = new Float64Array(points.length);
  let width = 0;
  for (let i = 0, p = 8; i < count; i++, p += 24) {
    const lx = f(p), lz = f(p + 8), rx = f(p + 12), rz = f(p + 20);
    const x = (lx + rx) / 2, z = (lz + rz) / 2;
    if (!Number.isFinite(x + z)) return null;
    width += Math.hypot(rx - lx, rz - lz);
    // Native junction Y fields can contain garbage. Reproject the whole
    // centerline when terrain is available, just as for the native edges.
    const y = terrain ? terrain.heightAt(x, z) : (f(p + 4) + f(p + 16)) / 2;
    const ly = terrain ? terrain.heightAt(lx, lz) : f(p + 4);
    const ry = terrain ? terrain.heightAt(rx, rz) : f(p + 16);
    points.set([x, Number.isFinite(y) ? y : 0, z], i * 3);
    leftPos.set([lx, Number.isFinite(ly) ? ly : 0, lz], i * 3);
    rightPos.set([rx, Number.isFinite(ry) ? ry : 0, rz], i * 3);
  }
  const texName = roadTextures[type];
  return { texName, surfaceType: classifyRoadSurface(texName), width: width / count || 12,
    points, leftPos, rightPos };
}

function meanRgb(image: MapTile | null | undefined | "", fallback: number[]) {
  if (!image) return fallback;
  const rgb = [0, 0, 0], pixels = image.rgba;
  let weight = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue;
    for (let c = 0; c < 3; c++) rgb[c] += pixels[i + c];
    weight += 255;
  }
  return weight ? rgb.map(v => v / weight) : fallback;
}

// The game lights a mission from its start hour: eight three-hour slots, each
// with a fixed tilt from straight up. The light always leans toward +X.
const lightSlots = [
  { tilt: 0.5236, moon: true }, // 22-0
  { tilt: 1.2217, moon: true }, // 1-3
  { tilt: 1.309, moon: false }, // 4-6
  { tilt: 0.9599, moon: false }, // 7-9
  { tilt: 0.1745, moon: false }, // 10-12
  { tilt: 0.7854, moon: false }, // 13-15
  { tilt: 1.2217, moon: false }, // 16-18
  { tilt: 1.309, moon: false }, // 19-21
];
export function missionLight(hour: number) {
  const { tilt, moon } = lightSlots[Math.floor((hour + 2) % 24 / 3)];
  return { sunDir: [Math.sin(tilt), Math.cos(tilt), 0], moon };
}

function missionSky(archive: I76Archive, worldName: (offset: number) => string | null, palette: Uint8Array | undefined, hour: number) {
  const sky = worldName(82), hzd = worldName(134);
  const list = hzd && archive.getBytes(hzd);
  const horizon = list && decoder.decode(list).split(/[\s,]+/).find(Boolean);
  const tile = (name: string | null | undefined) => name && archive.loadTexture(name, palette);
  // Artwork is sRGB. Convert the zenith before blending the sunlit haze.
  return {
    zenithRgb: meanRgb(tile(sky), [0.22, 0.48, 0.79]).map(c => c ** 2.2),
    horizonRgb: meanRgb(tile(horizon), [0.96, 0.78, 0.58]),
    ...missionLight(hour),
    sunRgb: [1, 0.91, 0.76], ambientRgb: [0.32, 0.33, 0.37], fogStart: 70, fogEnd: 1600,
  };
}

// Mission OBJ records reference a structure, not an individual mesh.
// Index the intact first LOD of each SGEO for ground/prop queries. Live
// poses and damage/LOD swaps remain the scene extractor's responsibility.
function missionObjects(structures: string[], archive: I76Archive) {
  const parts = new Map(), objects = [];
  for (const [objectIndex, sdfName] of structures.entries()) {
    if (!parts.has(sdfName)) {
      const names = [], bytes = archive.getBytes(sdfName);
      if (bytes && field(bytes, 0, 4) === 'BWD2') {
        for (const [id, data] of chunks(bytes, 8)) {
          if (id !== 'SGEO' || data.length < 4) continue;
          const count = view(data).getUint32(0, true);
          if (4 + count * 120 > data.length) continue;
          for (let i = 0; i < count; i++) {
            const name = field(data, 4 + i * 120, 8).toLowerCase();
            if (name && name !== 'null') names.push(name);
          }
        }
      }
      parts.set(sdfName, names);
    }
    for (const name of parts.get(sdfName)) {
      const ground = drivableSurface(name);
      objects.push({ objectIndex, sdfName, geoName: name + '.geo', drivableSurface: ground,
        surfaceType: ground ? classifyRoadSurface(name) : null });
    }
  }
  return objects;
}

export function parseMission(bytes: Uint8Array | null, archive: I76Archive, missionPath = '') {
  if (!bytes || bytes.length < 8 || field(bytes, 0, 4) !== 'BWD2') return null;
  let wrld: Uint8Array | undefined, zone, terName;
  const segments: Uint8Array[] = [], structures: string[] = [];
  function section(tag: string, data: Uint8Array) {
    if (tag === 'OBJ' && data.length >= 8) {
      const name = field(data, 0, 8).toLowerCase();
      if (/^[a-z0-9_]+$/.test(name)) structures.push(name + '.sdf');
    }
    if (tag === 'WRLD') wrld = data;
    if (tag === 'ZMAP' && data.length >= 6401) zone = new Uint8Array(data.subarray(1, 6401));
    if (tag === 'ZONE') terName = base(field(data, 1, 13));
    if (tag === 'RSEG') segments.push(data);
    if (tag === 'ROAD') {
      const children = [...chunks(data)].filter(([id]) => id === 'RSEG');
      if (children.length) for (const [, segment] of children) segments.push(segment);
      else segments.push(data);
    }
  }
  for (const start of [8, 28]) {
    for (const [tag, data] of chunks(bytes, start)) {
      if (['WDEF', 'TDEF', 'RDEF', 'ODEF'].includes(tag)) {
        for (const [id, child] of chunks(data)) section(id, child);
      } else section(tag, data);
    }
    if (wrld || zone || segments.length) break;
  }
  if (!wrld && !zone && !segments.length) return null;
  const worldName = (p: number) => wrld && p < wrld.length ? base(field(wrld, p, 13)) || null : null;
  const act = worldName(30), palette = act && archive.getBytes(act);
  const paletteRgb = palette && palette.length >= 768 ? new Uint8Array(palette.subarray(0, 768)) : desert.slice();
  const terrainTexName = worldName(108);
  terName ||= zone && missionPath ? stem(missionPath) + '.ter' : null;
  const dir = missionPath.replaceAll('\\', '/').replace(/[^/]*$/, '');
  const terrain = terrainFrom(zone, terName ? (archive.getBytes(dir + terName) ?? archive.getBytes(terName)) : null);
  return { missionPath, terName, terrain, paletteRgb, terrainTexName,
    terrainTexRgba: terrainTexName && archive.loadTexture(terrainTexName, paletteRgb),
    sky: missionSky(archive, worldName, paletteRgb, wrld && wrld.length >= 151 ? view(wrld).getUint32(147, true) : 15),
    forest: worldName(95) === 'ngscrng2.sdf',
    objects: missionObjects(structures, archive),
    roads: segments.map(data => roadFrom(data, terrain)).filter(value => !!value) };
}

// The chassis mesh can be shared across variants. Prefer the source
// object family when present and the exact VCF -> VDF reference at lookup.
function vehicleDefinition(bytes: Uint8Array | null): VdfVehicle | undefined {
  if (!bytes || field(bytes, 0, 4) !== 'BWD2') return;
  let name: string | undefined, source, body;
  for (const [tag, data] of chunks(bytes, 8)) {
    if (tag === 'VDFC' && data.length >= 20) name = field(data, 0, 20).trim();
    if (tag === 'SOBJ') source ??= /^([a-z]{2})\d_sor$/i.exec(field(data, 0, 8))?.[1];
    if (tag === 'VGEO') body ??= /^([a-z]{2})\d\dbdy/i.exec(field(data, 4, 8))?.[1];
  }
  if (!name || !/^[a-z][a-z0-9 '()-]+$/i.test(name)) return;
  if (!name.includes(' ') && /\d/.test(name)) return;
  return { name: name.toUpperCase(), family: (source || body)?.toLowerCase() };
}

export function createAssetArchive({ files, readFileSync }: {files?: Iterable<[string, Uint8Array | Blob]>, readFileSync?(path: string): Uint8Array | null} = {}) {
  const loose = new Map(), aliases = new Map(), mounts = new Map(), geos = new Map();
  const tables = createMaterialTables(getBytes);
  let textures = new WeakMap(), vehicleNames: Map<string, string | null> | undefined;
  function getVehicleName(reference: string): string | undefined {
    if (!reference) return;
    if (!vehicleNames) {
      vehicleNames = new Map();
      const files = new Set(aliases.keys());
      for (const zfs of mounts.values()) {
        for (const table of [zfs.entries, zfs.members])
          for (const key of table.keys()) if (key.endsWith('.vdf')) files.add(key);
      }
      for (const key of files) {
        if (!key.endsWith('.vdf')) continue;
        const def = vehicleDefinition(getBytes(key));
        if (!def) continue;
        vehicleNames.set(key, def.name);
        if (def.family) {
          // Ambiguous families need a configuration to distinguish them.
          const prior = vehicleNames.get(def.family);
          vehicleNames.set(def.family, prior === undefined || prior === def.name ? def.name : null);
        }
      }
    }
    const key = base(reference);
    const vdf = key.endsWith('.vcf') ? tables.getVcfInfo(key!)?.vdfName : key;
    return vehicleNames.get(vdf!) ?? undefined;
  }
  function invalidate() {
    vehicleNames = undefined;
    geos.clear();
    tables.clear();
    textures = new WeakMap();
  }
  function addLoose(relPath: string, data: Blob | Uint8Array) {
    const key = pathKey(relPath);
    loose.set(key, { relPath, data });
    aliases.set(base(key), key);
    invalidate();
  }
  function readLoose(path: string) {
    const key = pathKey(path);
    const entry = loose.get(key) ?? loose.get(aliases.get(base(key)));
    if (entry?.data instanceof Uint8Array) return entry.data;
    if (entry?.data && typeof FileReaderSync !== 'undefined') {
      entry.data = new Uint8Array(new FileReaderSync().readAsArrayBuffer(entry.data));
      return entry.data;
    }
    if (!readFileSync) return null;
    for (const rel of new Set([entry?.relPath ?? path, key, base(key)])) {
      const result = readFileSync(rel);
      if (result) return result;
    }
    return null;
  }
  function addZfs(name: string, bytes: Uint8Array | null) {
    const zfs = parseZfs(bytes);
    if (zfs) {
      mounts.set(pathKey(name), zfs);
      invalidate();
    }
    return zfs;
  }
  function getBytes(path: string): Uint8Array | null {
    if (!path || pathKey(path).split('/').includes('..')) return null;
    const data = readLoose(path);
    if (data) return data;
    for (const zfs of mounts.values()) {
      const result = zfs.getBytes(path);
      if (result) return result;
    }
    return null;
  }
  function loadGeo(path: string, paletteRgb?: Uint8Array): GeoModel | null {
    if (!path) return null;
    let key = pathKey(path);
    if (!key.endsWith('.geo')) key += '.geo';
    if (!geos.has(key)) {
      const slots = new Map();
      const mesh = decodeGeo(getBytes(key), key, (texture: string, family: string) => {
        if (!slots.has(texture)) slots.set(texture, tables.resolveMaterialFrame(family, texture));
        return slots.get(texture);
      });
      geos.set(key, mesh);
    }
    return geos.get(key);
  }
  function loadTexture(path: string, paletteRgb = desert): MapTile | null {
    if (!path) return null;
    paletteRgb ??= desert;
    if (!textures.has(paletteRgb)) textures.set(paletteRgb, new Map());
    const cache = textures.get(paletteRgb), key = pathKey(path);
    if (!cache.has(key)) {
      const tile = key.endsWith('.tmt') ? tables.getTmtTable(key)?.frames[0][0] ?? key : key;
      const root = tile.replace(/\.(map|m16|pcx|vqm)$/, '').trimEnd();
      // Tracks and riverbeds have one orange 16-bit tile for every map. The
      // indexed tile takes its color from the mission, like the land around it.
      const soil = /^[ri]2[dw]/.test(root) ? parseMapTile(getBytes(root + '.map'), paletteRgb) : null;
      const image = soil ?? parseM16(getBytes(root + '.m16')) ??
        parseMapTile(getBytes(root + '.map'), paletteRgb) ?? parsePcx(getBytes(root + '.pcx')) ??
        parseVqm(getBytes(root + '.vqm'), paletteRgb, getBytes);
      cache.set(key, image);
    }
    return cache.get(key);
  }
  const archive = { getVehicleName, addLoose, addZfs, getBytes, loadGeo, loadTexture, classifyRoadSurface,
    getTmtTable: tables.getTmtTable, getVtfBindings: tables.getVtfBindings,
    getVcfInfo: tables.getVcfInfo, resolveMaterialFrame: tables.resolveMaterialFrame,
    loadMission: (path: string) => parseMission(getBytes(path), archive, path) };
  if (files) {
    for (const [path, data] of files) addLoose(path, data);
    for (const key of loose.keys()) if (key.endsWith('.zfs')) addZfs(key, readLoose(key));
  }
  return archive;
}
