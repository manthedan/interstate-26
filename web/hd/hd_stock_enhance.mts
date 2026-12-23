import type { MapTile, HdEntity, GeoModel } from '../../types/hd';
type Batch = GeoModel['batches'][number];
type EnhanceOptions = { sharpness?: number, packed?: boolean, creaseDegrees?: number };
type Corner = { a: number[], p: number[], id: number, links: Corner[], kind: string, weight: number,
  n: number[], edge: [Corner, Corner][] & {soft?: boolean, mid: number[]}, prev: Corner, next: Corner, lit: number[],
  s: number[], fan: Set<Corner>, mid: number[] };
type Seam = { m: ArrayLike<number>, u: Corner, n: number[] };

// Pure CPU preparation for decoded OEG parts and mission-resolved RGBA tiles.
// Geometry stays in the original pivot frame. Never replace the caller's mesh,
// palette, texture names or damage selection. No DOM or GPU required.
export const ENHANCE_VERSION = 1;
const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const sub = (a: ArrayLike<number>, b: ArrayLike<number>) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross: (a: number[], b: number[]) => number[] = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u];
const length = (a: number[]) => Math.sqrt(dot(a, a));
const unit = (a: number[]) => {
  const s = 1 / (length(a) || 1);
  return [s * a[0], s * a[1], s * a[2]];
};
const batch = (b: Batch, v: number[]) => ({ ...b, vertices: new Float32Array(v), vertexCount: v.length / 12 });
const axes = [0, 1, 2];
const world = (m: ArrayLike<number>, p: ArrayLike<number>) => axes.map((i) => m[9 + i] + m[i] * p[0] + m[3 + i] * p[1] + m[6 + i] * p[2]);
const local = (m: ArrayLike<number>, p: number[]) => axes.map((i) => m[3 * i] * p[0] + m[3 * i + 1] * p[1] + m[3 * i + 2] * p[2]);

// One directional kernel per source cell. Weights sum to 256 so two channels
// can be filtered together in independent 16-bit lanes without carry.
const kernels = new Uint16Array(2 * 33 * 16 * 4);
for (let edge = 0; edge < 2; edge++)
  for (let d = -16; d <= 16; d++)
    for (let j = 0; j < 16; j++) {
      const curve = (t: number) => (edge ? t * t * (3 - 2 * t) : t);
      const u = curve(((j % 4) + 0.5) / 4),
        v = curve(((j >> 2) + 0.5) / 4);
      const s = (d / 18) * (d > 0 ? Math.min(u * (1 - v), v * (1 - u)) : Math.min(u * v, (1 - u) * (1 - v)));
      const b = Math.round(256 * (u * (1 - v) - s)),
        c = Math.round(256 * (v * (1 - u) - s)),
        f = Math.round(256 * (u * v + s));
      kernels.set([256 - b - c - f, b, c, f], (edge * 33 + d + 16) * 64 + j * 4);
    }
const mask = 0xff00ff;
function contrast(a: Uint8Array, i: number, j: number) {
  return (
    Math.abs(a[i] - a[j]) +
    Math.abs(a[i + 1] - a[j + 1]) +
    Math.abs(a[i + 2] - a[j + 2]) +
    Math.abs(a[i + 3] - a[j + 3])
  );
}
// Material inference and bounded unsharp detail run at the native texel
// footprint. Upscaling the masks together avoids stair steps and color fringes.
function classify(a: Uint8Array, w: number, h: number, sharpness: number) {
  const n = w * h,
    lum = new Uint8Array(n),
    data = new Uint8ClampedArray(n * 12);
  for (let p = 0, i = 0; p < n; p++, i += 4) lum[p] = (a[i] * 69 + a[i + 1] * 159 + a[i + 2] * 28) >> 8;
  for (let y = 0, p = 0; y < h; y++)
    for (let x = 0; x < w; x++, p++) {
      const i = p * 4,
        m = i + 4 * n,
        k = m + 4 * n,
        r = a[i],
        g = a[i + 1],
        b = a[i + 2],
        l = lum[p];
      const left = lum[x ? p - 1 : p],
        right = lum[x < w - 1 ? p + 1 : p],
        up = lum[y ? p - w : p],
        down = lum[y < h - 1 ? p + w : p];
      const detail = l - (left + right + up + down) * 0.25;
      const sharp = clamp(sharpness * detail, -10, 10);
      data[i] = r + sharp;
      data[i + 1] = g + sharp;
      data[i + 2] = b + sharp;
      data[i + 3] = a[i + 3];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const glass =
        clamp((95 - chroma) / 37) *
        clamp((b - g - 3) / 14) *
        clamp((b - r - 7) / 19) *
        clamp((l - 15) / 25) *
        clamp((175 - l) / 56);
      const chrome =
        clamp((l - 57) / 81) *
        clamp((44 - chroma) / 32) *
        (1 - glass) *
        (0.25 + 0.75 * clamp(Math.abs(detail) / 24));
      const coat = (1 - glass) * (1 - chrome) * clamp((l - 9) / 27) * (0.48 + 0.52 * clamp(chroma / 22));
      data[m] = 152 - 91 * coat - 115 * chrome - 112 * glass;
      data[m + 1] = 242 * chrome + 55 * coat;
      data[m + 2] = 255 * coat;
      data[m + 3] = 255 * Math.max(clamp((l - 116) / 125), clamp((r - Math.max(g, b) - 48) / 154));
      // Tangent normal XY (positive Z reconstructed), tinted glass, occlusion.
      const slope = (1 - glass) * (0.24 + 0.43 * clamp((128 - l) / 96));
      data[k] = 128 + clamp((left - right) * slope, -82, 82);
      data[k + 1] = 128 + clamp((up - down) * slope, -82, 82);
      data[k + 2] = 255 * glass;
      data[k + 3] = 255 + Math.min(0, detail * 0.48);
    }
  return new Uint32Array(data.buffer);
}

// 4x RGBA8 albedo, source-resolution material (roughness, metallic,
// clearcoat, emission) and normal (XY, glass, AO). Let the GPU bilinear
// sampler reconstruct low-frequency masks. packed adds a padded bottom
// strip for both auxiliary textures, sharing the albedo upload.
export function enhanceStockTexture(rgba: Uint8Array, w: number, h: number, { sharpness = 0.19, packed = false } = {}) {
  if (
    !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) ||
    w < 1 ||
    h < 1 ||
    rgba?.BYTES_PER_ELEMENT !== 1 ||
    rgba.length !== 4 * w * h
  )
    throw new RangeError('Expected w × h RGBA8');
  const width = w * 4,
    height = h * 4,
    n = w * h,
    N = n * 16;
  const src = classify(rgba, w, h, sharpness),
    out = new Uint32Array(packed ? N + 8 * n : N);
  for (let y = -1; y < h; y++)
    for (let x = -1; x < w; x++) {
      const a = Math.max(0, y) * w + Math.max(0, x),
        b = a + (x >= 0 && x < w - 1 ? 1 : 0);
      const c = a + (y >= 0 && y < h - 1 ? w : 0),
        d = c + b - a;
      const e = contrast(rgba, a * 4, d * 4),
        f = contrast(rgba, b * 4, c * 4);
      const base = (16 + Math.round((16 * (f - e)) / (e + f + 32)) + (e + f > 155 ? 33 : 0)) * 64;
      const end = x === w - 1 ? 2 : 4;
      const first = x < 0 ? 2 : 0;
      const A = src[a],
        B = src[b],
        C = src[c],
        D = src[d];
      // Use A as the origin, pre-split channels and reuse the differences
      // for all 16 samples. imul keeps the modular arithmetic in int32.
      const lo = A & mask,
        hi = (A >>> 8) & mask;
      const bl = (B & mask) - lo,
        cl = (C & mask) - lo,
        dl = (D & mask) - lo;
      const bh = ((B >>> 8) & mask) - hi,
        ch = ((C >>> 8) & mask) - hi,
        dh = ((D >>> 8) & mask) - hi;
      const l = (lo << 8) + 0x800080,
        r = (hi << 8) + 0x800080;
      for (let j = y < 0 ? 2 : 0; j < (y === h - 1 ? 2 : 4); j++) {
        const p = (4 * y + 2 + j) * width + 4 * x + 2;
        for (let i = first; i < end; i++) {
          const q = base + j * 16 + i * 4;
          const u = kernels[q + 1],
            v = kernels[q + 2],
            t = kernels[q + 3];
          const L = l + Math.imul(bl, u) + Math.imul(cl, v) + Math.imul(dl, t);
          const H = r + Math.imul(bh, u) + Math.imul(ch, v) + Math.imul(dh, t);
          out[p + i] = ((L >>> 8) & mask) | (H & 0xff00ff00);
        }
      }
    }
  const bytes = new Uint8Array(out.buffer),
    aux = new Uint8Array(src.buffer);
  const tile: MapTile & { material: Uint8Array, normal: Uint8Array, atlas?: MapTile } = {
    width,
    height,
    rgba: bytes.subarray(0, 4 * N),
    material: aux.subarray(4 * n, 8 * n),
    normal: aux.subarray(8 * n),
  };
  if (packed) {
    for (let y = 0; y < 2 * h; y++) {
      const row = clamp(y - (h >> 1), 0, h - 1) * w;
      for (let x = 0; x < 2 * w; x++) {
        const i = row + clamp(x - (w >> 1), 0, w - 1),
          p = N + y * width + x;
        out[p] = src[n + i];
        out[p + 2 * w] = src[2 * n + i];
      }
    }
    tile.atlas = { width, height: 6 * h, rgba: bytes };
  }
  return tile;
}

// A stock wheel must have a textured circular end cap perpendicular to local X.
// Allow a second pair of tread rings for dual truck tires. Preserve odd pivots.
function wheel({ name, bounds, batches }: GeoModel) {
  if (!bounds || /^w[ocde]/i.test(name)) return;
  const { min, max } = bounds,
    [width, h, d] = sub(max, min);
  if (!(h > 0 && width > 0.12 * h && width < 0.73 * h && Math.abs(d / h - 1) < 0.14)) return;
  const [x, y, z] = axes.map((i) => (min[i] + max[i]) * 0.5),
    r = h * 0.5;
  let cap,
    sign: number | undefined,
    uz: number,
    vy: number,
    dual = false;
  for (const b of batches) {
    const v = b.vertices;
    let plane = true,
      u = 0,
      t = 0;
    const angles = new Set();
    for (let i = 0; i < v.length; i += 12) {
      const off = Math.abs(v[i] - x) / width;
      if (off < 0.4) {
        if (off > 0.05 || width < 0.5 * h) return;
        dual = true;
      }
      const Y = v[i + 1] - y,
        Z = v[i + 2] - z;
      if (Math.abs(v[i] - v[0]) > 0.04 * width || Math.abs(Math.hypot(Y, Z) / r - 1) > 0.23) plane = false;
      angles.add(Math.round(Math.atan2(Y, Z) * 100));
      u += Z * (v[i + 6] - 0.5);
      t += Y * (v[i + 7] - 0.5);
    }
    if (plane && b.texName && angles.size >= 6 && u * t !== 0) {
      cap = b;
      sign = Math.sign(v[0] - x);
      uz = Math.sign(u);
      vy = Math.sign(t);
    }
  }
  if (!cap || !sign) return;
  // Radius, position across axle, normal tilt, rubber brightness.
  const profile = [
    [0, -1, -90],
    [0.9, -1, -90],
    [0.98, -0.9, -38],
    [1, -0.72, 0],
  ];
  if (dual)
    profile.push(
      [1, -0.13, 0],
      [0.96, -0.04, 50],
      [0.78, -0.02, 90],
      [0.78, 0.02, -90],
      [0.96, 0.04, -50],
      [1, 0.13, 0],
    );
  else profile.push([1, -0.1, 0], [0.982, 0, 0, 0.055], [1, 0.1, 0]);
  profile.push(
    [1, 0.72, 0],
    [0.98, 0.91, 38],
    [0.91, 1, 90],
    [0.72, 0.995, 90],
    [0.66, 0.952, 76],
    [0, 0.952, 90],
  );
  const hub: number[] = [],
    rubber: number[] = [];
  const rings = profile.map(([f, t, angle, gray = 0.17]) =>
    Array.from({ length: 32 }, (_, i) => {
      const c = Math.cos((i * Math.PI) / 16),
        s = Math.sin((i * Math.PI) / 16),
        a = (angle * Math.PI) / 180;
      return [
        x + (sign * t * width) / 2,
        y + r * f * c,
        z + r * f * s,
        sign * Math.sin(a),
        Math.cos(a) * c,
        Math.cos(a) * s,
        0.5 + 0.49 * uz * s * f,
        0.5 + 0.49 * vy * c * f,
        gray,
        gray,
        gray,
        1,
      ];
    }),
  );
  for (let j = 1; j < rings.length; j++) {
    const v = j >= rings.length - 3 ? hub : rubber,
      a = rings[j - 1],
      b = rings[j];
    for (let i = 0; i < 32; i++) {
      const k = (i + sign + 32) % 32;
      if (j > 1) v.push(...a[i], ...a[k], ...b[i]);
      if (j < rings.length - 1) v.push(...a[k], ...b[k], ...b[i]);
    }
  }
  return [
    batch({ materialClass: 'rubber' } as Batch, rubber),
    batch({ ...cap, materialClass: 'rubber', alphaTest: false }, hub),
  ];
}

// Ray in the card's local Z direction. Reject remote surfaces across the cabin.
function panelDepth(p: number[], dir: number, panels: number[][]) {
  let best = -0.36;
  for (const v of panels)
    for (let i = 0; i < v.length; i += 9) {
      const x = p[0] - v[i],
        y = p[1] - v[i + 1],
        a = v[i + 3] - v[i],
        b = v[i + 4] - v[i + 1],
        c = v[i + 6] - v[i],
        d = v[i + 7] - v[i + 1],
        det = a * d - b * c;
      if (Math.abs(det) < 1e-9) continue;
      const u = (x * d - y * c) / det,
        t = (a * y - b * x) / det;
      if (u < 0 || t < 0 || u + t > 1) continue;
      const dz = dir * (v[i + 2] * (1 - u - t) + u * v[i + 5] + t * v[i + 8] - p[2]);
      if (dz < 0.08 && dz > best) best = dz;
    }
  return best > -0.36 ? best : 0;
}
// Only car lamps get a molded lens: headlights, tail lamps and brake lamps.
const isLamp = (b: Batch) => /^(hl\d|\w\w\d\db[bk][ox]\d)/i.test(b.texName!);
// Flames, smoke, scorch marks and lit bulbs show their own cut-out art.
const isPicture = (b: Batch) => /^(x[a-z]{2}\d_|blast\.)/i.test(b.texName!) || (b.materialClass === 'emissive' && !isLamp(b));
function lenses(b: Batch, panels: number[][]) {
  const v = b.vertices;
  if (!v.length || v.length % 72) return;
  const out = [];
  for (let i = 0; i < v.length; i += 72) {
    const pt = (k: number) => Array.from(v.subarray(i + k, i + k + 12));
    const a = pt(0),
      c = pt(24),
      u = sub(pt(12), a),
      w = sub(pt(60), a);
    if (
      length(sub(a, pt(36))) > 0.0001 ||
      length(sub(c, pt(48))) > 0.0001 ||
      Math.min(length(u), length(w)) < 0.015 ||
      Math.max(length(u), length(w)) > 0.95
    )
      return;
    const rear = a[8] > a[9] + 0.18,
      dir = rear ? -1 : 1,
      center = a.map((x, k) => (x + c[k]) * 0.5);
    // Cards should face along the vehicle, never turn a side marker into a headlamp.
    if (Math.abs(unit(cross(u, w))[2]) < 0.7) return;
    let depth = panelDepth(center, dir, panels);
    if (!rear && depth < -0.075) {
      // Look for a stable grille surface below a steep hood. Do not snap to
      // the projecting bumper if the original center already sits on a panel.
      const sample = (dy: number) => panelDepth([center[0], center[1] + dy, center[2]], dir, panels);
      if (Math.abs(sample(-0.045) - depth) > 0.06) {
        for (const drop of [0.09, 0.12, 0.15]) {
          const hit = sample(-drop);
          if (hit < 0 && hit > depth + 0.045 && Math.abs(sample(0.04 - drop) - hit) < 0.04) {
            center[1] -= drop;
            depth = hit;
            break;
          }
        }
      }
    }
    // Carry the bezel back to recessed reflector panels, keeping the lens
    // visible above the bumper from oblique viewing angles.
    const recess = rear ? 0 : Math.max(0, -0.085 - depth);
    depth += recess;
    const size = Math.min(length(u), length(w)),
      height = Math.min(0.018, size * 0.07);
    const point = (j: number, r: number, h: number, tilt: number) => {
      const angle = (j * Math.PI) / 12;
      let s = Math.cos(angle),
        t = Math.sin(angle);
      if (rear) {
        s = Math.sign(s) * Math.abs(s) ** 0.36;
        t = Math.sign(t) * Math.abs(t) ** 0.36;
      }
      const radial = axes.map((k) => u[k] * s + w[k] * t);
      const p = center.slice(),
        n = unit([(tilt * radial[0]) / size, (tilt * radial[1]) / size, dir]);
      for (const k of axes) {
        p[k] += radial[k] * r * 0.5;
        p[k + 3] = n[k];
      }
      p[2] += dir * (depth + h);
      for (const k of [6, 7]) p[k] += r * 0.5 * ((v[i + 12 + k] - a[k]) * s + (v[i + 60 + k] - a[k]) * t);
      return p;
    };
    const pole = point(0, 0, height, 0),
      rim = rear ? 0.99 : 0.67;
    const rings = [
      [rim * 0.8, height * 0.7, 0.28],
      [rim, height * 0.35, 1.45],
      [rim, -height * 1.7 - recess, 5],
    ].map((args) => Array.from({ length: 24 }, (_, j) => point(j, ...args as [number, number, number])));
    for (let j = 0; j < 24; j++) {
      const k = (j + 1) % 24;
      out.push(...pole, ...rings[0][j], ...rings[0][k]);
      for (let l = 1; l < 3; l++) {
        const a = rings[l - 1],
          b = rings[l];
        out.push(...a[j], ...b[j], ...b[k], ...a[j], ...b[k], ...a[k]);
      }
    }
  }
  return batch({ ...b, materialClass: 'emissive', stockLens: true, alphaTest: false }, out);
}
// Split the welded corner fans at boundaries, creases and non-manifold edges.
function refine(model: {batches: Batch[], bounds: {min: number[], max: number[]}}, { axles = [], xform: m, seams, panels = [], creaseDegrees = 46 }: {axles?: number[][], xform?: ArrayLike<number>, seams?: Map<string, Seam[]>, panels?: number[][], creaseDegrees?: number}) {
  function arch(a: number[], b: number[]) {
    for (let [x, y, z, r] of axles) {
      let radial = (p: number[]) => [p[1] - y, p[2] - z],
        u = radial(a),
        v = radial(b);
      if (
        ![a, b].every(
          (p) =>
            (p[0] - x) * Math.sign(x) > -0.31 * r && Math.abs(p[0] - x) < 0.72 * r && p[1] > y - 0.55 * r,
        )
      )
        continue;
      let ru = Math.hypot(...u),
        rv = Math.hypot(...v);
      if (Math.min(ru, rv) < 1.07 * r || Math.max(ru, rv) > 1.51 * r) continue;
      let cosine = (u[0] * v[0] + u[1] * v[1]) / (ru * rv);
      if (cosine < 0.69 || cosine > 0.985) continue;
      let mid = [u[0] + v[0], u[1] + v[1]];
      let sag = Math.min(0.059 * r, (ru + rv - Math.hypot(...mid)) * 0.46);
      return [0, ...mid.map((t) => (t * sag) / Math.hypot(...mid))];
    }
  }
  const nodes = new Map(),
    special = new Map<number, Batch>(),
    edges = new Map(),
    faces: {n: number[], c: Corner[], k: number}[] = [],
    out = model.batches.map((): number[] => []);
  function weld(p: number[]) {
    const key = p.map((v) => Math.round(v * 10000)).join('/');
    if (!nodes.has(key)) nodes.set(key, { id: nodes.size, p });
    return nodes.get(key);
  }
  for (const [k, b] of model.batches.entries()) {
    const v = b.vertices;
    if (isLamp(b)) {
      const lens = lenses(b, panels);
      if (lens) {
        special.set(k, lens);
        continue;
      }
    }
    for (let i = 0; i < v.length; i += 36) {
      const c = [0, 12, 24].map((j) => {
        let a = Array.from(v.subarray(i + j, i + j + 12)),
          p = a.slice(0, 3);
        const node = weld(p);
        a.splice(0, 3, ...node.p);
        return { a, ...node, links: [], kind: b.materialClass } as Corner;
      });
      const area = cross(sub(c[1].p, c[0].p), sub(c[2].p, c[0].p));
      if (length(area) < 1e-9) continue;
      let n = unit(area);
      if (dot(n, c[0].a.slice(3, 6)) < 0) n = n.map((x) => -x);
      const f = { n, c, k };
      faces.push(f);
      c.forEach((u, j) => {
        let w = c[(j + 1) % 3],
          z = c[(j + 2) % 3],
          key = Math.min(u.id, w.id) * 1000000 + Math.max(u.id, w.id);
        u.weight = Math.acos(clamp(dot(unit(sub(w.p, u.p)), unit(sub(z.p, u.p))), -1, 1));
        u.n = n;
        if (!edges.has(key)) edges.set(key, []);
        u.edge = edges.get(key);
        u.edge.push([u, w]);
      });
    }
  }
  for (let edge of edges.values())
    if (
      edge.length === 2 &&
      edge[0][0].kind === edge[1][0].kind &&
      dot(edge[0][0].n, edge[1][0].n) > Math.cos((creaseDegrees * Math.PI) / 180)
    ) {
      edge.soft = true;
      for (let a of edge[0])
        for (let b of edge[1])
          if (a.id === b.id) {
            a.links.push(b);
            b.links.push(a);
          }
    }
  for (let { c } of faces)
    for (let u of c) {
      if (u.fan) continue;
      let fan = new Set([u]),
        sum = [0, 0, 0];
      for (let p of fan) {
        for (let q of p.links) fan.add(q);
        sum = sum.map((x, i) => x + p.weight * p.n[i]);
      }
      const normal = length(sum) > 1e-6 ? unit(sum) : u.n;
      for (const p of fan) {
        p.s = normal;
        p.fan = fan;
      }
    }
  // Relax the shading normals over the fan without crossing a hard edge.
  for (let { c } of faces)
    c.forEach((u, i) => {
      u.next = c[(i + 1) % 3];
      u.prev = c[(i + 2) % 3];
    });
  for (let { c } of faces)
    for (let u of c) {
      if (u.lit) continue;
      let sum = [0, 0, 0],
        weight = 0;
      for (let p of u.fan)
        for (let q of [p.next, p.prev]) {
          let w = p.weight / Math.max(0.09, Math.hypot(...sub(p.p, q.p)));
          sum = sum.map((x, i) => x + w * q.s[i]);
          weight += w;
        }
      const lit = unit(u.s.map((x, i) => x + (0.36 * sum[i]) / (weight || 1)));
      for (const p of u.fan) p.lit = lit;
    }
  // Match shading at coincident panel boundaries in assembled space. Do not move the seam.
  for (let { c, k } of faces)
    if (m && seams && model.batches[k].materialClass === 'paint')
      for (let u of c) {
        if (u.edge.length !== 1 && u.prev.edge.length !== 1) continue;
        let world = (v: number[]) => [0, 1, 2].map((i) => dot(v, [m[i], m[3 + i], m[6 + i]]));
        let key = world(u.p)
          .map((v, i) => Math.round((v + m[9 + i]) * 2000))
          .join('/');
        if (!seams.has(key)) seams.set(key, []);
        seams.get(key)?.push({ m, u, n: world(u.lit) });
      }
  // Evaluate each cubic PN edge once at t=.5. Both sides split together,
  // with independent UVs. Bound travel by the smaller incident altitude.
  for (const edge of edges.values()) {
    const [a, b] = edge[0],
      d = sub(b.p, a.p),
      size = length(d);
    if (size < 0.045 || edge.length > 2 || !['rubber', 'paint', 'matte'].includes(a.kind)) continue;
    let bend = arch(a.p, b.p);
    if (!bend) {
      if (!edge.soft || a.kind === 'rubber' || dot(a.s, b.s) > 0.9998) continue;
      bend = axes.map((i) => (b.s[i] * dot(d, b.s) - a.s[i] * dot(d, a.s)) * 0.125);
    }
    const mag = length(bend);
    if (mag < 0.0004) continue;
    let limit = Math.min(0.014, size * 0.08);
    for (const [u] of edge) limit = Math.min(limit, (0.16 * length(cross(d, sub(u.prev.p, a.p)))) / size);
    if (limit < 0.0004) continue;
    edge.mid = axes.map((i) =>
      clamp(
        (a.p[i] + b.p[i]) * 0.5 + bend[i] * Math.min(1, limit / mag),
        model.bounds.min[i],
        model.bounds.max[i],
      ),
    );
  }
  return () => {
    for (const { c, k } of faces) {
      const v = out[k];
      for (const a of c) {
        a.a.splice(3, 3, ...a.lit);
        if (a.edge.mid) {
          const b = a.next;
          a.mid = a.a.map((x, i) => (x + b.a[i]) * 0.5);
          a.mid.splice(0, 6, ...a.edge.mid, ...unit(axes.map((i) => a.lit[i] + b.lit[i])));
        }
      }
      const count = c.filter((u) => u.mid).length;
      if (!count) {
        v.push(...c[0].a, ...c[1].a, ...c[2].a);
        continue;
      }
      const a = c.find((u) => u.mid && (count !== 2 || u.next.mid))!,
        b = a.next,
        d = a.prev;
      if (count === 1) v.push(...a.a, ...a.mid, ...d.a, ...a.mid, ...b.a, ...d.a);
      else if (count === 2)
        v.push(...a.a, ...a.mid, ...d.a, ...a.mid, ...b.mid, ...d.a, ...a.mid, ...b.a, ...b.mid);
      else {
        for (const u of c) v.push(...u.a, ...u.mid, ...u.prev.mid);
        v.push(...a.mid, ...b.mid, ...d.mid);
      }
    }
    return model.batches.map((b, k) => special.get(k) ?? batch(b, out[k])).filter((b) => b.vertexCount);
  };
}

function finish(mesh: GeoModel, batches: Batch[]) {
  // Lens seating can move a card outside its original zero-thickness box.
  let bounds = mesh.bounds;
  if (bounds && batches.some((b) => b.stockLens)) {
    const min = bounds.min.slice(),
      max = bounds.max.slice();
    let radius = bounds.radius ?? 0;
    for (const { vertices: v } of batches)
      for (let i = 0; i < v.length; i += 12) {
        for (const k of axes) {
          min[k] = Math.min(min[k], v[i + k]);
          max[k] = Math.max(max[k], v[i + k]);
        }
        radius = Math.max(radius, Math.hypot(v[i], v[i + 1], v[i + 2]));
      }
    bounds = { min, max, radius };
  }
  return { ...mesh, bounds, batches, shadowMesh: mesh, enhanceVersion: ENHANCE_VERSION };
}
// Armadillo feet and tracked running gear are not round tire candidates.
// Limit the WC exception to wheel stems so the clown car keeps its trim.
const preserveGeometry = (mesh: GeoModel) =>
  mesh.enhanceVersion || mesh.batches.some((b) => b.indices) || /^w[ocde]\d\d[lr]wl/i.test(mesh.name);
export function enhanceStockGeometry(mesh: GeoModel | null, opts = {}) {
  if (!mesh || preserveGeometry(mesh)) return mesh;
  return finish(mesh, wheel(mesh) ?? refine(mesh, opts)());
}

// Use bind-pose frames of one assembled car to register split panel normals,
// locate the wheel arches, and seat lamp sprites on the underlying body.
function assembly(models: Map<string, GeoModel>, entities: HdEntity[], opts: EnhanceOptions) {
  const centers = [],
    seams = new Map<string, Seam[]>(),
    pending = new Map(),
    result = new Map(),
    body = [];
  for (const [key, m] of models) {
    if (preserveGeometry(m)) {
      result.set(key, m);
      continue;
    }
    const rings = wheel(m);
    if (!rings) continue;
    result.set(key, finish(m, rings));
    const { min, max } = m.bounds;
    for (const e of entities)
      if (e.asset === key)
        centers.push([
          ...world(
            e.xform,
            axes.map((i) => (min[i] + max[i]) / 2),
          ),
          (max[1] - min[1]) / 2,
        ]);
  }
  for (const { asset, xform } of entities) {
    if (result.has(asset)) continue;
    for (const b of models.get(asset)?.batches ?? []) {
      if (isLamp(b)) continue;
      const p = [];
      for (let i = 0; i < b.vertices.length; i += 12) p.push(...world(xform, b.vertices.subarray(i, i + 3)));
      body.push(p);
    }
  }
  for (const [key, m] of models) {
    if (result.has(key)) continue;
    const xform = entities.find((e) => e.asset === key)?.xform;
    if (!xform) {
      result.set(key, enhanceStockGeometry(m, opts));
      continue;
    }
    const origin = xform.slice(9);
    const toLocal = (p: number[]) => local(xform, sub(p, origin));
    const axles = centers.map((p) => [...toLocal(p), p[3]]);
    let panels: number[][] = [];
    if (m.batches.some(isLamp)) {
      panels = body.map((v) => {
        const p = [];
        for (let i = 0; i < v.length; i += 3) p.push(...toLocal(v.slice(i, i + 3)));
        return p;
      });
    }
    pending.set(key, refine(m, { ...opts, xform, axles, seams, panels }));
  }
  for (const group of seams.values())
    for (const { m, u, n } of group) {
      if (!group.some((q) => q.m !== m && dot(q.n, n) > 0.85)) continue;
      const sum = [0, 0, 0];
      for (const q of group) if (dot(q.n, n) > 0.85) for (const i of axes) sum[i] += q.n[i];
      const normal = local(m, unit(sum));
      for (const p of u.fan) p.lit = normal;
    }
  for (const [key, emit] of pending) result.set(key, finish(models.get(key)!, emit()));
  return result;
}

// The guest supplies steering in the pose, but rolling in the material.
// Static caps need the equivalent local-X rotation about the offset hub.
export function wheelPose(pose: Float64Array | number[], model: GeoModel, spin?: number) {
  if (spin === undefined || !Number.isFinite(spin) || !model.bounds ||
      model.batches.some(b => b.tmtName || /\.tmt$/i.test(b.rawTexName ?? b.texName ?? ''))) return pose;
  const { min, max } = model.bounds;
  const y = (min[1] + max[1]) / 2, z = (min[2] + max[2]) / 2;
  const c = Math.cos(spin), s = Math.sin(spin), out = pose.slice();
  for (let i = 0; i < 3; i++) {
    const up = pose[3+i], forward = pose[6+i];
    out[3+i] = c * up + s * forward;
    out[6+i] = c * forward - s * up;
    out[9+i] += y * (up - out[3+i]) + z * (forward - out[6+i]);
  }
  return out;
}

// Cache by immutable decoded image identity (different palettes and damage
// frames may share a name). Use packed:true only with STOCK_WGSL enabled.
// For shadows submit model.shadowMesh instead of model in the depth pass.
export function createStockEnhancer(opts: EnhanceOptions = {}) {
  const tiles = new WeakMap(),
    parts = new WeakMap();
  function texture(img: MapTile | undefined) {
    if (!img?.rgba) return img;
    if (!tiles.has(img)) tiles.set(img, enhanceStockTexture(img.rgba, img.width, img.height, opts));
    return tiles.get(img);
  }
  function geometry(mesh: GeoModel) {
    if (!mesh) return mesh;
    if (!parts.has(mesh)) parts.set(mesh, enhanceStockGeometry(mesh, opts));
    return parts.get(mesh);
  }
  // Fences, barriers and roofs repeat a small texture. Other faces only stray
  // past its edge by rounding, and a few native wheels carry garbage.
  const repeats = new WeakMap<Float32Array, boolean>();
  function repeating({ vertices }: Batch) {
    let found = repeats.get(vertices);
    if (found === undefined) {
      let over = 0;
      for (let i = 6; i < vertices.length; i += 12)
        for (const v of [vertices[i], vertices[i + 1]]) over = Math.max(over, -v, v - 1);
      repeats.set(vertices, found = over > 0.5 && over < 1000);
    }
    return found;
  }
  // Attach the concrete tile to a material view, never the shared cap.
  function bindTexture(batch: Batch, image: MapTile | undefined) {
    if (isPicture(batch)) return batch;
    const tile = texture(image);
    if (!tile?.material) return batch;
    return { ...batch, embeddedTexture: opts.packed ? tile.atlas : tile,
      ...(opts.packed ? { metallic: repeating(batch) ? 3 : 2 } : {}) };
  }
  // models: Map<asset, decoded GEO>, images: Map<texName, decoded RGBA>,
  // entities: [{asset,xform}] with 3x4 column-major rigid transforms.
  function enhanceVehicle(models: Map<string, GeoModel>, images: Map<string, MapTile> | null, entities: HdEntity[]) {
    const result = assembly(models, entities, opts);
    if (!images) return result;
    for (const [key, m] of result) {
      if (m === models.get(key)) continue;
      m.batches = m.batches.map((b: Batch) => bindTexture(b, images.get(b.texName!)));
    }
    return result;
  }
  return { texture, geometry, enhanceVehicle, bindTexture };
}
// Insert before the ordinary WebGPU fs albedo sample. Material Z = 2 reserves the packed
// atlas path, and 3 the same atlas with its first tile repeated.
export const STOCK_WGSL = `
  let dx=dpdx(o.p);
  let dy=dpdy(o.p);
  let du=dpdx(o.uv);
  let dv=dpdy(o.uv);
  let geom=normalize(cross(dx,dy));
  if(o.surface.z>=2.){
    let tile=clamp(select(uv,fract(uv),o.surface.z==3.),vec2f(.004),vec2f(.996));
    let st=tile*vec2f(1.,2./3.);
    let aux=tile*vec2f(.25,1./6.)+vec2f(.125,.75);
    let rgba=sampleColor(st,o.glow.w);
    let props=sampleColor(aux,o.glow.w);
    let relief=sampleColor(aux+vec2f(.5,0.),o.glow.w);
    let kind=o.surface.x; if(u.glow.w>0. && rgba.a<.3 && kind!=7.){discard;}
    let c=rgba.rgb*select(vec3f(1.),o.tint.rgb,o.surface.w==2.);
    let view=normalize(u.eye.xyz-o.p);
    let sun=normalize(-u.lightZ.xyz);
    let baseN=normalize(o.n);
    let T=dy*du.y-dx*dv.y;
    let B=dx*dv.x-dy*du.x;
    let bump=((relief.x-.502)*T+(relief.y-.502)*B)*sign(du.y*dv.x-du.x*dv.y);
    let n0=normalize(baseN-bump*(.085/max(.00001,max(length(T),length(B)))));
    let n=select(-n0,n0,dot(n0,view)>0.);
    let nl=max(0.,dot(n,sun));
    let nv=clamp(dot(n,view),.001,1.);
    let nh=max(0.,dot(n,normalize(view+sun)));
    let facing=dot(geom,sun);
    let vis=visibility(o.lp,geom*sign(facing),abs(facing));
    let refl=reflect(-view,n);
    let fres=pow(1.-nv,4.);
    let rubber=kind==5.;
    let glass=select(relief.z*smoothstep(.035,.24,length(n.xz)),0.,rubber);
    let chrome=select(smoothstep(.31,.82,props.y),1.,kind==4.);
    let coat=select(max(props.z,.55*(1.-glass)*(1.-chrome)),0.,rubber);
    let metal=select(min(props.y,.64),chrome*.96,rubber);
    let rough=clamp(props.x,.12,.75);
    let earth=vec3f(.16,.075,.033)*(.45+.55*smoothstep(-.5,.0,refl.y));
    let horizon=smoothstep(-.035-rough*.1,.055+rough*.18,refl.y);
    let skyLight=mix(u.zenith.rgb,u.horizon.rgb,exp2(-7.*max(0.,refl.y)));
    let reflectedSky=mix(skyLight,min(sky(refl),vec3f(3.)),.09+.12*glass+.28*chrome);
    let env=mix(earth,reflectedSky,horizon);
    let flakes=noise((o.p.xz+o.p.y*vec2f(.73,.39))*335.);
    let albedo=pow(c,vec3f(1.93))*mix(1.,.65,glass)*mix(1.,.72,chrome)*mix(1.,1.12,coat);
    let diffuse=relief.w*albedo*(u.ambient.rgb*(.72+.28*n.y)+1.32*nl*vis*u.sun.rgb*(1.-metal));
    let glint=ggx(rough,nh,nl,nv)*(.025+.32*chrome+.05*glass)+.055*coat*ggx(.16,nh,nl,nv);
    let spec=u.sun.rgb*nl*vis*min(4.,glint)*mix(1.,.24,select(0.,1.-chrome,rubber));
    let weight=.005+coat*(.051+.21*fres)*(.94+.12*flakes)+glass*(.095+.25*fres)+chrome*.46;
    let lacquer=mix(vec3f(.023,.046,.084),vec3f(.019,.008,.003),1.-smoothstep(-.27,.04,refl.y));
    let edgeLight=exp2(-abs(refl.y-.095)*15.);
    var color=diffuse+spec+env*weight+coat*(lacquer*(.46+.5*fres)+vec3f(.064,.053,.042)*edgeLight);
    if(rubber){
      color=pow(c,vec3f(2.05))*(vec3f(.60,.57,.54)+.33*nl*vis*u.sun.rgb)+env*chrome*.20+spec*.47;
    }
    // Red lens and warm lamp masks are gated by the source light surface.
    if(kind==7.){
      let red=smoothstep(.12,.38,o.tint.r-o.tint.g);
      let radial=length(uv-vec2f(.5))*2.;
      let lamp=mix(vec3f(1.,.68,.34),vec3f(1.,.012,.003),red);
      let flutes=.9+.1*cos(uv.x*106.);
      let bulb=(.28+props.a*1.65+3.4*exp2(-radial*radial*8.))*flutes;
      let bezel=(1.-red)*smoothstep(.51,.65,radial);
      let lens=lamp*bulb*smoothstep(0.,.48,dot(baseN,view))+env*(.12+.38*fres)+spec*.45;
      color=mix(lens,env*.56+spec*.55+vec3f(.034),bezel);
    }
    let range=max(1.,u.horizon.w-u.zenith.w);
    let fog=max(0.,length(o.p-u.eye.xyz)-u.zenith.w)/range;
    return vec4f(mix(farRgb(),color,exp2(-fog*fog*4.2)),1.);
  }
`;
