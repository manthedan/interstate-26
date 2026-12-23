import type { Camera, HdScene, RoadRibbon, Placement, RoadWorld, I76Archive, Terrain } from '../../types/hd';
import { chroma, measure } from './hd_mission_sky.mts';
import { createTireContactTracker } from './hd_tire_contacts.mts';

// All distances in meters. Highway samples come from the same subdivided
// Catmull-Rom curves as the rendered ribbon, including bends at junctions.
function corridors(roads: RoadRibbon[]) {
  const cells = new Map();
  const cell = (x: number) => Math.floor(x / 24);
  for (const { route, half } of roads) {
    for (let i = 1; i < route.length; i++) {
      const [x, z] = route[i - 1],
        [u, v] = route[i];
      const dx = u - x,
        dz = v - z,
        margin = half + 4;
      const segment = { route, x, z, dx, dz, half, length2: dx * dx + dz * dz || 1 };
      for (let a = cell(Math.min(x, u) - margin); a <= cell(Math.max(x, u) + margin); a++)
        for (let b = cell(Math.min(z, v) - margin); b <= cell(Math.max(z, v) + margin); b++) {
          const key = a + ',' + b;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(segment);
        }
    }
  }
  return (x: number, z: number, margin = 0, ignore: number[][] | null = null) => {
    const pad = Math.max(0, margin - 4);
    for (let i = cell(x - pad); i <= cell(x + pad); i++)
      for (let j = cell(z - pad); j <= cell(z + pad); j++) {
        const list = cells.get(i + ',' + j);
        if (!list) continue;
        for (const s of list) {
          if (s.route === ignore) continue;
          const a = x - s.x,
            b = z - s.z;
          const f = Math.min(1, Math.max(0, (a * s.dx + b * s.dz) / s.length2));
          if ((a - f * s.dx) ** 2 + (b - f * s.dz) ** 2 <= (s.half + margin) ** 2) return true;
        }
      }
    return false;
  };
}

// Older parseMission results lack objects. Read placements once at biome
// creation, following scene.c's ODEF labels and parent-relative SGEO frames.
function* records(bytes: Uint8Array | DataView | null, tag: string) {
  if (!bytes) return;
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i + 8 <= d.byteLength;) {
    const size = d.getUint32(i + 4, true);
    if (size < 8 || size > d.byteLength - i) return;
    if (nameAt(d, i, 4) === tag) yield new DataView(d.buffer, d.byteOffset + i + 8, size - 8);
    i += size;
  }
}

function nameAt(view: DataView, start: number, length = 8) {
  let name = '';
  for (let i = 0; i < length; i++) {
    const code = view.getUint8(start + i) & 127; // ODEF packs instance IDs in the high bits
    if (code) name += String.fromCharCode(code);
  }
  return name.toLowerCase();
}

function frame(view: DataView, start: number, parent?: ArrayLike<number>) {
  const t = Array.from({ length: 12 }, (_, i) => view.getFloat32(start + 4 * i, true));
  if (!parent) return t;
  return t.map((_, i) => {
    const k = i % 3, j = i - k;
    return t[j] * parent[k] + t[j+1] * parent[k+3] + t[j+2] * parent[k+6] + (j === 9 ? parent[k+9] : 0);
  });
}

export function biomeObjects(world: RoadWorld, archive: I76Archive) {
  const objects = (world?.objects ?? []).filter(o => o.xform || o.pos || o.position || o.x != null);
  if (objects.length) return objects;
  if (!world?.missionPath || !archive?.getBytes) return objects;
  for (const odef of records(archive.getBytes(world.missionPath), 'odef')) {
    for (const obj of records(odef, 'obj')) {
      if (obj.byteLength < 100) continue;
      const label = nameAt(obj, 0), base = frame(obj, 8);
      const classId = obj.getUint32(92, true);
      objects.push({ asset: label, xform: base, classId });
      if (classId === 1 || classId === 9) continue;
      for (const parts of records(archive.getBytes(label + '.sdf'), 'sgeo')) {
        if (parts.byteLength < 4) break;
        const parents = new Map();
        const count = Math.min(parts.getUint32(0, true), Math.floor((parts.byteLength - 4) / 120));
        for (let i = 0; i < count; i++) {
          const offset = 4 + 120 * i;
          const asset = nameAt(parts, offset), parent = nameAt(parts, offset + 56);
          const xform = frame(parts, offset + 8, parents.get(parent) ?? base);
          parents.set(asset, xform);
          if (asset && asset !== 'null') objects.push({ asset: asset + '.geo', xform });
        }
        break;
      }
    }
  }
  return objects;
}

// Conservative world-space bounds include even off-centre, tilted mesh parts.
// Index by cell so patch generation doesn't scan a whole town per shrub.
function sceneryMask(objects: Placement[], archive: I76Archive, zones: unknown) {
  const grid = new Map(), cell = (x: number) => Math.floor(x / 64);
  function add(x: number, z: number, w: number, h: number) {
    if (![x, z, w, h].every(Number.isFinite) || Math.abs(x) > 1e6 || Math.abs(z) > 1e6 ||
        w < 0 || h < 0 || w > 4096 || h > 4096) return;
    const box = { x, z, w, h };
    for (let i = cell(x-w); i <= cell(x+w); i++)
      for (let j = cell(z-h); j <= cell(z+h); j++) {
        const key = i + ',' + j;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(box);
      }
  }
  for (const obj of objects) {
    const name = (obj.asset ?? obj.geoName ?? obj.name ?? obj.label ?? '').toLowerCase();
    const t = obj.xform, pos = obj.pos ?? obj.position;
    const x = t?.[9] ?? pos?.[0] ?? obj.x, z = t?.[11] ?? pos?.[2] ?? obj.z;
    const lot = /_lot|forecourt/.test(name), junction = name.startsWith('i');
    const building = obj.isBuilding || /^(b|fs)|_bld|barn|diner|station|building/.test(name);
    const pad = lot || junction ? 9 : building ? 7 : 3;
    const bounds = obj.bounds ?? obj.model?.bounds ?? (name.endsWith('.geo') ? archive?.loadGeo?.(name)?.bounds : undefined);
    if (bounds?.min && bounds.max) {
      const extent = (k: number) => Math.max(Math.abs(bounds.min[k]), Math.abs(bounds.max[k]));
      const span = (k: number) => t ? Math.abs(t[k])*extent(0) + Math.abs(t[k+3])*extent(1) +
        Math.abs(t[k+6])*extent(2) : extent(k);
      add(x!, z!, span(0) + pad, span(2) + pad);
    } else {
      const radius = obj.radius ?? bounds?.radius ?? (lot ? 40 : junction ? 24 :
        building || obj.classId === 1 || name === 'spawn' ? 18 : 4);
      add(x!, z!, radius + pad, radius + pad);
    }
  }
  for (const zone of Array.isArray(zones) ? zones : []) {
    const { minX, maxX, minZ, maxZ, x, z, radius } = zone;
    if (minX != null) add((minX+maxX)/2, (minZ+maxZ)/2, (maxX-minX)/2, (maxZ-minZ)/2);
    else add(x!, z!, radius, radius);
  }
  return (x: number, z: number, margin = 0) => {
    if ((zones as {contains?: (x: number, z: number, margin: number) => boolean}).contains?.(x, z, margin)) return true;
    for (let i = cell(x-margin); i <= cell(x+margin); i++)
      for (let j = cell(z-margin); j <= cell(z+margin); j++) {
        const boxes = grid.get(i + ',' + j);
        if (!boxes) continue;
        for (const b of boxes)
          if (Math.abs(x-b.x) <= b.w+margin && Math.abs(z-b.z) <= b.h+margin) return true;
      }
    return false;
  };
}

function triangle(data: number[], color: number[], a: number[], b: number[], c: number[]) {
  const u = b.map((v, i) => v - a[i]),
    v = c.map((q, i) => q - a[i]);
  const n = u.map((_, i) => u[(i + 1) % 3] * v[(i + 2) % 3] - u[(i + 2) % 3] * v[(i + 1) % 3]);
  const length = Math.hypot(...n) || 1;
  for (const p of [a, b, c]) data.push(...p, n[0] / length, n[1] / length, n[2] / length, 0, 0, ...color, 1);
}

function strip(data: number[], color: number[], a: number[], b: number[], c: number[], d: number[]) {
  triangle(data, color, a, b, c);
  triangle(data, color, a, c, d);
}

// Rock foot, face and cap, then dry, bleached and shaded leaves.
const desertTones = [[0.54, 0.29, 0.18], [0.67, 0.38, 0.21], [0.71, 0.43, 0.27],
  [0.41, 0.43, 0.22], [0.66, 0.53, 0.28], [0.29, 0.27, 0.13]];
const forestTones = [[0.33, 0.32, 0.29], [0.42, 0.41, 0.37], [0.48, 0.47, 0.43],
  [0.24, 0.33, 0.17], [0.36, 0.42, 0.2], [0.16, 0.22, 0.12]];

type Paint = (rgb: number[]) => number[];
// Desert boulders are the mission's own ground, sunlit toward the cap.
function groundTones(ground: ReturnType<typeof measure>, paint: Paint) {
  if (!ground) return desertTones;
  const lift = Math.max(1, 0.03 / Math.max(ground.mean, 0.001));
  const rock = [1, 1.5, 1.8].map((light) => ground.rgb.map((c) => Math.min(0.85, c * lift * light) ** (1 / 2.2)));
  return [...rock, ...desertTones.slice(3).map(paint)];
}

function prototypes(tones: number[][]) {
  const stone: number[] = [],
    leaves: number[] = [];
  function ring(y: number, r: number, shift: number) {
    return Array.from({ length: 6 }, (_, i) => {
      const angle = (i * Math.PI) / 3 + y * 0.13;
      return [
        Math.cos(angle) * r * (0.85 + 0.12 * Math.sin(i * 7)) + shift,
        y + 0.145 * Math.sin(i * 4),
        Math.sin(angle) * r * 0.76,
      ];
    });
  }
  const foot = ring(-0.48, 1, 0),
    ledge = ring(0.47, 0.91, 0.04),
    top = ring(0.68, 0.64, -0.1);
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6;
    strip(stone, tones[0], foot[i], ledge[i], ledge[j], foot[j]);
    strip(stone, tones[1], ledge[i], top[i], top[j], ledge[j]);
    triangle(stone, tones[2], top[i], [0, 0.8, 0], top[j]);
  }
  for (let i = 0; i < 15; i++) {
    const a = i * 2.4,
      x = Math.cos(a),
      z = Math.sin(a),
      f = i / 15;
    const color = i % 4 ? tones[3] : tones[4];
    const r = 0.92 - f * 0.7,
      w = 0.15 - 0.09 * f;
    const left = [x * r * 0.58 - z * w, 0.23 + 0.24 * f, z * r * 0.58 + x * w];
    const right = [x * r * 0.58 + z * w, 0.23 + 0.24 * f, z * r * 0.58 - x * w];
    const tip = [x * r, 0.27 + f * 0.84, z * r];
    triangle(leaves, color, left, [0, -0.15, 0], tip);
    if (i % 3 === 0) triangle(leaves, tones[5], right, [0, -0.17, 0], tip);
  }
  return [new Float32Array(stone), new Float32Array(leaves)];
}

function bar(data: number[], a: number[], b: number[], r: number, color: number[]) {
  const side = (p: number[], i: number) => {
    const s = i & 1 ? r : -r,
      t = i & 2 ? r : -r;
    return Math.abs(a[1] - b[1]) > Math.hypot(a[0] - b[0], a[2] - b[2])
      ? [p[0] + s, p[1], p[2] + t]
      : Math.abs(a[0] - b[0]) > Math.abs(a[2] - b[2])
        ? [p[0], p[1] + s, p[2] + t]
        : [p[0] + t, p[1] + s, p[2]];
  };
  for (const i of [0, 3])
    for (const j of [1, 2]) strip(data, color, side(a, i), side(b, i), side(b, j), side(a, j));
}

// A one-metre conifer, scaled per instance. Each whorl of flat boughs hangs
// from the trunk, with its reach taken from the crown's outline.
function conifer(reach: number[], foot: number, droop: number) {
  const data: number[] = [], step = (0.94 - foot) / reach.length;
  bar(data, [0, -0.06, 0], [0, 0.93, 0], 0.011, [0.25, 0.18, 0.13]);
  reach.forEach((r, j) => {
    const y = foot + j * step;
    for (let i = 0; i < 7; i++) {
      const a = (i * tau) / 7 + j * 1.9, c = Math.cos(a), s = Math.sin(a);
      const out = r * (0.84 + 0.16 * Math.sin(i * 5 + j * 3)), w = out * 0.42;
      const tone = 0.8 + 0.2 * Math.sin(i * 3 + j);
      const tip = [c * out, y - droop * out, s * out], root = [0, y + step * 1.5, 0];
      const mid = (side: number) => [c * out * 0.66 - side * s * w, y - droop * out * 0.8, s * out * 0.66 + side * c * w];
      triangle(data, [0.2 * tone, 0.31 * tone, 0.19 * tone], root, mid(1), tip);
      triangle(data, [0.15 * tone, 0.24 * tone, 0.16 * tone], root, tip, mid(-1));
    }
  });
  triangle(data, [0.2, 0.31, 0.19], [0, 1, 0], [0.03, 0.88, 0], [-0.03, 0.88, 0]);
  return new Float32Array(data);
}

// One merged batch for the thin, long-distance silhouettes.
function utilities(terrain: Terrain, roads: RoadRibbon[], blocked: (x: number, z: number, margin: number) => boolean, onRoad: ReturnType<typeof corridors>) {
  const data: number[] = [],
    wood = [0.34, 0.21, 0.125],
    cable = [0.105, 0.09, 0.075];
  let props = 0;
  const beam = bar.bind(null, data);
  const lights: number[] = [];
  for (const { route, half } of roads) {
    let warning = -1;
    let next = 7,
      previous;
    for (const [x, z, d, rx, rz] of route) {
      // Mark the approach, leaving both crossing ribbons clear.
      if (d > warning && onRoad(x, z, 14, route)) {
        const bx = x - rx * (half + 2.8),
          bz = z - rz * (half + 2.8);
        if (!blocked(bx, bz, 0.6)) {
          const y = terrain.heightAt(bx, bz);
          beam([bx, y - 0.25, bz], [bx, y + 0.95, bz], 0.37, [0.51, 0.16, 0.07]);
          for (const h of [0.25, 0.72, 0.95])
            beam([bx, y + h, bz], [bx, y + h + 0.08, bz], 0.4, [0.23, 0.21, 0.2]);
          beam([bx, y + 1, bz], [bx, y + 1.1, bz], 0.29, cable);
          bar(lights, [bx, y + 1.06, bz], [bx, y + 1.48, bz], 0.19, [1, 0.39, 0.055]);
          warning = d + 55;
          props++;
        }
      }
      if (d < next) continue;
      next += 75;
      // Keep tall supports beyond chase-camera reach, including on bends.
      const offset = half + 13,
        px = x + rx * offset,
        pz = z + rz * offset;
      const y = terrain.heightAt(px, pz);
      const point = (w: number, h: number) => [px + rx * w, y + h, pz + rz * w];
      const mx = x - rx * (half + 1.6),
        mz = z - rz * (half + 1.6),
        my = terrain.heightAt(mx, mz);
      if (!blocked(mx, mz, 0.4)) {
        beam([mx, my - 0.25, mz], [mx, my + 1, mz], 0.083, wood);
        beam([mx, my + 1, mz], [mx, my + 1.28, mz], 0.09, [0.88, 0.79, 0.58]);
        props++;
      }
      if (blocked(px, pz, 10)) {
        previous = null;
        continue;
      }
      // Break the span if a crossing road or authored site lies between posts.
      if (previous) {
        const start = previous(0, 0);
        for (let j = 1; j < 24; j++) {
          const f = j / 24;
          if (blocked(start[0] + f * (px - start[0]), start[2] + f * (pz - start[2]), 4)) {
            previous = null;
            break;
          }
        }
      }
      props++;
      beam(point(0, -0.5), point(0, 9), 0.155, wood);
      beam(point(-2, 8.35), point(2, 8.35), 0.104, wood);
      for (const w of [-1.7, 0, 1.7]) {
        const end = point(w, w ? 8.74 : 9.32);
        beam(point(w, w ? 8.35 : 9), end, 0.087, [0.47, 0.56, 0.51]);
        if (!previous) continue;
        const start = previous(w, w ? 8.74 : 9.32);
        let a = start;
        for (let j = 1; j <= 12; j++) {
          const f = j / 12,
            b = end.map((v, k) => start[k] + f * (v - start[k]));
          b[1] += 8 * (Math.cosh(f - 0.5) - Math.cosh(0.5));
          beam(a, b, 0.026, cable);
          a = b;
        }
      }
      previous = point;
    }
  }
  return {
    vertices: new Float32Array(data),
    props,
    lights: { vertices: new Float32Array(lights), emissive: [5, 0.55, 0.015] },
  };
}

const tau = Math.PI * 2;
function tumbleweed() {
  const data: number[] = [];
  // Irregular hoops in successively tilted planes with forked, dry stems.
  for (let i = 0; i < 11; i++) {
    const a = i * 2.4,
      tilt = i * 1.72;
    function point(j: number, r: number) {
      const b = (j * tau) / 9 + i;
      const x = Math.cos(b) * r,
        z = Math.sin(b) * r * Math.sin(tilt);
      return [
        x * Math.cos(a) - z * Math.sin(a),
        Math.sin(b) * r * Math.cos(tilt),
        z * Math.cos(a) + x * Math.sin(a),
      ];
    }
    const color = i % 3 ? [0.67, 0.43, 0.2] : [0.97, 0.73, 0.39];
    const knot = (j: number) => point(j, 0.71 + 0.19 * Math.sin((j * tau) / 3 + i));
    for (let j = 0; j < 9; j++) {
      const p = knot(j);
      bar(data, p, knot(j + 1), 0.026, color);
      if (j % 2) {
        bar(data, p, point(j + 0.55, 1.04), 0.018, color);
        bar(data, p, point(j - 2, 0.24), 0.024, [0.48, 0.27, 0.12]);
      }
    }
  }
  return data;
}

function hawk() {
  const data: number[] = [],
    dark = [0.103, 0.061, 0.048],
    chest = [0.31, 0.16, 0.09];
  bar(data, [0, 0, -0.38], [0, 0, 0.53], 0.11, chest);
  strip(data, dark, [-0.09, 0, -0.22], [0.09, 0, -0.22], [0.34, 0.06, -0.8], [-0.34, 0.06, -0.8]);
  for (const s of [-1, 1]) {
    const elbow = [s, 0.28, 0.36],
      wrist = [s, 0.22, -0.17];
    strip(data, chest, [0, 0, 0.32], elbow, wrist, [0, 0, -0.27]);
    strip(data, dark, elbow, [1.68 * s, 0.22, 0.04], [1.63 * s, 0.19, -0.26], wrist);
    for (let j = 0; j < 5; j++)
      triangle(data, dark, elbow, [s * (1.96 - j * 0.08), 0.14, 0.04 - j * 0.14], wrist);
  }
  return data;
}

function machinery() {
  const tower: number[] = [],
    fan: number[] = [],
    frame: number[] = [],
    beam: number[] = [],
    rod: number[] = [];
  const iron = [0.21, 0.18, 0.17],
    rust = [0.74, 0.21, 0.08],
    zinc = [0.62, 0.65, 0.61];
  for (const s of [-1, 1]) {
    for (const t of [-1, 1]) {
      const leg = (y: number) => [s * (1.95 - 0.12 * y), y, t * (1.95 - 0.12 * y)];
      bar(tower, leg(-0.65), leg(14), 0.115, iron);
      for (let y = 0; y < 12; y += 3) {
        const [x, h, z] = leg(y + 3);
        bar(tower, leg(y), [-x, h, z], 0.063, iron);
        bar(tower, leg(y), [x, h, -z], 0.063, iron);
        bar(tower, [x, h, z], [-x, h, z], 0.068, iron);
      }
      bar(frame, [s * 3, -0.7, t * 1.2], [0, 7, t * 0.55], 0.23, iron);
      bar(frame, [s * 3, -0.7, t * 1.2], [s * 3, 0.6, t * 1.2], 0.39, iron);
    }
    bar(frame, [-5, 0.4, s], [6, 0.4, s], 0.3, iron);
    bar(frame, [-1.7, 3.4, s], [1.7, 3.4, s], 0.16, rust);
    bar(frame, [3.5, 0.6, s], [3.5, 2.8, s], 0.27, iron);
    bar(frame, [2.3, 2.7, s], [4.7, 2.7, s], 0.45, rust);
  }
  bar(tower, [0, 14, -0.95], [0, 14, 5], 0.18, iron);
  strip(tower, rust, [0, 14.5, 3], [0, 15.5, 6], [0, 12.8, 6], [0, 13.6, 3]);
  bar(fan, [0, 0, -0.3], [0, 0, 0.32], 0.48, rust);
  for (let i = 0; i < 16; i++) {
    const polar = (f: number, r: number, z = 0) => [
      r * Math.cos(((i + f) * tau) / 16),
      r * Math.sin(((i + f) * tau) / 16),
      z,
    ];
    bar(fan, [0, 0, 0], polar(0, 3.7), 0.055, iron);
    bar(fan, polar(0, 3.65), polar(1, 3.65), 0.05, iron);
    strip(fan, zinc, polar(-0.26, 1.5), polar(0.21, 1.5, 0.2), polar(0.39, 4.25, 0.36), polar(-0.32, 4.25));
    strip(
      fan,
      rust,
      polar(-0.32, 4.25),
      polar(0.39, 4.25, 0.36),
      polar(0.39, 4.55, 0.36),
      polar(-0.32, 4.55),
    );
  }
  bar(beam, [-5, 0, 0], [4.5, 0, 0], 0.41, iron);
  bar(beam, [-5, 0.38, 0], [4.5, 0.38, 0], 0.12, rust);
  bar(rod, [0, -7.4, 0], [0, 0, 0], 0.094, iron);
  bar(frame, [-5.5, -0.55, 0], [-5.5, 1.1, 0], 0.36, iron);
  bar(beam, [-5, -1.9, 0], [-5.4, 0.4, 0], 0.63, rust);
  bar(beam, [-5.4, 0.4, 0], [-4.8, 1.2, 0], 0.59, rust);
  return { tower, fan, frame, beam, rod };
}

// Two angle pairs in spin rotate around local Z (roll) then world Y (heading).
function moving(vertices: number[], capacity: number): {vertices: Float32Array, instances: Float32Array, count: number, airborne?: boolean} {
  return { vertices: new Float32Array(vertices), instances: new Float32Array(capacity * 8), count: 0 };
}
function place(batch: ReturnType<typeof moving>, x: number, y: number, z: number, r: number, c: number, s: number, roll = 0) {
  const a = batch.instances, i = batch.count++ * 8;
  a[i] = x;
  a[i + 1] = y;
  a[i + 2] = z;
  a[i + 3] = r;
  a[i + 4] = c;
  a[i + 5] = s;
  a[i + 6] = Math.cos(roll);
  a[i + 7] = Math.sin(roll);
}

function life(terrain: Terrain, roads: RoadRibbon[], blocked: (x: number, z: number, margin: number) => boolean, excluded: (x: number, z: number, margin: number) => boolean, forest: boolean) {
  const sites: {x: number, y: number, z: number, angle: number, mill: boolean}[] = [];
  // Windmills, pumpjacks and tumbleweeds belong to the desert.
  for (const { route, half } of forest ? [] : roads) {
    let next = 98;
    for (const [x, z, d, rx, rz] of route) {
      if (d < next) continue;
      next = d + 215;
      for (const side of [-1, 1]) {
        for (let i = 0; i < 8; i++) {
          const offset =
            side * (half + 54 + ((i * 67 + Math.floor(d / 180) * 37 + (side > 0 ? 19 : 0)) % 190));
          const a = x + rx * offset,
            b = z + rz * offset;
          if (terrain.zone) {
            const col = Math.floor(a / terrain.patchSize),
              row = Math.floor(b / terrain.patchSize);
            if (
              col < 0 ||
              col >= terrain.gridDim ||
              (terrain.zone[row * terrain.gridDim + col] ?? 255) === 255
            )
              continue;
          }
          if (blocked(a, b, 52) || sites.some((p) => Math.hypot(a - p.x, b - p.z) < 96)) continue;
          const y = terrain.heightAt(a, b);
          let flat = true;
          for (let j = 0; j < 12; j++)
            if (
              Math.abs(
                terrain.heightAt(a + 7 * Math.cos((j * tau) / 12), b + 7 * Math.sin((j * tau) / 12)) - y,
              ) > 0.55
            )
              flat = false;
          if (!flat) continue;
          sites.push({ x: a, y, z: b, angle: Math.atan2(rz, rx) + side * 0.43, mill: side < 0 });
          break;
        }
      }
    }
  }
  const weeds = moving(tumbleweed(), 16),
    birds = moving(hawk(), 11);
  birds.airborne = true;
  const parts = Object.fromEntries(Object.entries(machinery()).map(([k, v]) => [k, moving(v, sites.length)]));
  const batches = [weeds, birds, ...Object.values(parts)];
  const seeds: {x: number, z: number, start: number, roll?: number}[] = [],
    thermals: {x: number, z: number}[] = [];
  return {
    batches,
    sites,
    weeds,
    birds,
    parts,
    step(camera: Camera, time: number, ox: number, oz: number) {
      for (const b of batches) b.count = 0;
      const { eye, forward } = camera;
      const yaw = Math.atan2(forward[0], forward[2]);
      function spawn(angle: number, distance: number) {
        return {
          x: eye[0] + Math.sin(yaw + angle) * distance,
          z: eye[2] + Math.cos(yaw + angle) * distance,
          start: time,
        };
      }
      const range = (p: {x: number, z: number}) => Math.hypot(p.x - eye[0], p.z - eye[2]);
      const wind = 0.31,
        c = Math.cos(wind),
        s = Math.sin(wind);
      for (let i = 0; i < 16 && !forest; i++) {
        let seed = seeds[i];
        const speed = 2.9 + 1.6 * Math.sin(i * 4.7);
        const r = 0.54 + 0.22 * Math.cos(i * 3.6);
        if (seed) {
          const dist = (time - seed.start) * speed;
          seed.x += c * dist;
          seed.z += s * dist;
          seed.start = time;
          seed.roll! -= dist / r;
        }
        if (
          !seed ||
          range(seed) > 180 ||
          range(seed) < 15 ||
          (seed.x - eye[0]) * forward[0] + (seed.z - eye[2]) * forward[2] < -8
        ) {
          const angle = i % 5 === 0 ? -0.12 : Math.sin(i * 4.1) * 1.42;
          seed = seeds[i] = spawn(angle, seed ? 140 + i * 2 : 21 + i * 9);
          seed.roll = i;
        }
        if (excluded(seed.x, seed.z, r)) continue;
        const hop = 0.1 + r * 0.32 * Math.abs(Math.sin(seed.roll! * 0.64)) ** 3;
        place(
          weeds,
          seed.x - ox,
          terrain.heightAt(seed.x, seed.z) + r + hop,
          seed.z - oz,
          r,
          c,
          s,
          seed.roll,
        );
      }
      for (let i = 0; i < 11; i++) {
        let center = thermals[i];
        if (!center || range(center) > 320 || range(center) < 67)
          center = thermals[i] = spawn(Math.sin(i * 2.4) * 1.2, 106 + ((i * 41) % 104));
        const a = i * 2.12 + time * (0.14 + 0.025 * (i % 4)),
          rad = 30 + i * 1.7;
        const x = center.x + rad * Math.cos(a),
          z = center.z + rad * Math.sin(a);
        const y = terrain.heightAt(x, z) + 38 + i * 5 + 2.5 * Math.sin(a * 2);
        place(birds, x - ox, y, z - oz, 1.18, Math.cos(a), Math.sin(a), 0.48 + 0.19 * Math.sin(a * 3));
      }
      let count = weeds.count + birds.count;
      for (const site of sites) {
        if (range(site) > 980) continue;
        const x = site.x - ox,
          z = site.z - oz,
          y = site.y,
          c = Math.cos(site.angle),
          s = Math.sin(site.angle);
        const phase = site.x * 0.17;
        if (site.mill) {
          place(parts.tower, x, y, z, 1, c, s);
          place(parts.fan, x + 0.95 * s, y + 14, z - 0.95 * c, 1, c, s, time * 1.42 + phase);
        } else {
          place(parts.frame, x, y, z, 1, c, s);
          const nod = 0.32 * Math.sin(time * 1.18 + phase);
          place(parts.beam, x, y + 7, z, 1, c, s, nod);
          place(parts.rod, x - 5.5 * c, y + 6 - 5.5 * Math.sin(nod), z - 5.5 * s, 1, c, s);
        }
        count++;
      }
      return count;
    },
  };
}

export function createBiome(terrain: Terrain, roads: RoadRibbon[], options: {world?: RoadWorld, archive?: I76Archive, exclusionZones?: unknown} = {}) {
  const world = (options.world ?? options) as RoadWorld & {exclusionZones?: unknown};
  const objects = biomeObjects(world, options.archive!);
  const excluded = sceneryMask(objects, options.archive!, options.exclusionZones ?? world.exclusionZones ?? []);
  const onRoad = corridors(roads), forest = !!world.forest;
  // Plants fade to gray with the land: one mission is black and white.
  const ground = measure([world.terrainTexRgba]), color = ground ? chroma(ground.rgb) : 1;
  const paint: Paint = (rgb) => rgb.map((c) => c * color + rgb[1] * (1 - color));
  const shapes = prototypes(forest ? forestTones : groundTones(ground, paint));
  // The original art is a narrow spruce and a broader, high-crowned pine.
  const trees = forest ? [
    conifer([0.2, 0.185, 0.165, 0.14, 0.115, 0.085, 0.05], 0.1, 0.35),
    conifer([0.13, 0.2, 0.23, 0.21, 0.165, 0.1], 0.24, 0.12),
  ] : [];
  const blocked = (x: number, z: number, margin = 0) => onRoad(x, z, margin) || excluded(x, z, margin);
  return {
    onRoad, blocked,
    life: life(terrain, roads, blocked, excluded, forest),
    // Use the rendered highway ribbons. Legacy texture names alone also
    // classify visibly paved mission highways as dirt.
    roadside: utilities(terrain, roads, blocked, onRoad),
    patch(cx: number, cz: number) {
      const size = terrain.patchSize,
        x0 = cx * size,
        z0 = cz * size;
      let seed = Math.imul(cx + 17, 73856093) ^ Math.imul(cz + 31, 19349663);
      function random() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      }
      const groups: number[][] = [[], []],
        accents = [];
      for (let i = 0; i < (size * size) / 118; i++) {
        const x = x0 + random() * size,
          z = z0 + random() * size;
        const y = terrain.heightAt(x, z);
        const slope = Math.hypot(terrain.heightAt(x + 2, z) - y, terrain.heightAt(x, z + 2) - y) / 2;
        const plant = slope < 0.48 && random() < 0.72;
        const r = plant ? 0.28 + random() * 0.84 : 0.19 + random() ** 3 * (slope > 0.32 ? 2.7 : 1.34);
        if (blocked(x, z, r + 0.8)) continue;
        const a = random() * Math.PI * 2;
        groups[+plant].push(
          x - x0,
          y,
          z - z0,
          r,
          Math.cos(a),
          Math.sin(a),
          0.5 + random(),
          0.74 + random() * 0.46,
        );
      }
      const stands: number[][] = trees.map(() => []);
      for (let i = 0; forest && i < (size * size) / 1700; i++) {
        const x = random() * size, z = random() * size, height = 7 + random() * 6.5, a = random() * tau;
        if (blocked(x + x0, z + z0, 8)) continue;
        stands[+(random() < 0.4)].push(x, terrain.heightAt(x + x0, z + z0), z, height,
          Math.cos(a), Math.sin(a), 1, 0.8 + random() * 0.4);
      }
      // Bake sparse Joshua trees and stacked, undercut cap rocks into one patch.
      for (let i = 0; !forest && i < (size * size) / 4800; i++) {
        const x = random() * size,
          z = random() * size,
          y = terrain.heightAt(x + x0, z + z0);
        if (blocked(x + x0, z + z0, 4)) continue;
        const slope = Math.abs(terrain.heightAt(x + x0 + 4, z + z0) - y);
        if (slope > 1.2 && slope < 4) {
          const scale = 1 + random();
          for (let j = 0; j < 5; j++) {
            const width = scale * [1.64, 1.24, 0.95, 0.78, 1.29][j];
            for (let k = 0; k < shapes[0].length; k += 12) {
              const v = shapes[0];
              accents.push(
                x + v[k] * width,
                y + (j * 1.04 + v[k + 1]) * scale,
                z + v[k + 2] * width,
                ...v.subarray(k + 3, k + 12),
              );
            }
          }
        } else if (slope < 0.7) {
          const bark = paint([0.29, 0.19, 0.12]),
            fork = [x + 0.27, y + 1.85, z];
          bar(accents, [x, y - 0.5, z], fork, 0.26, bark);
          for (let j = 0; j < 5; j++) {
            const a = j * 2.4 + i,
              r = 0.4 + random() * 1.4;
            const elbow = [x + r * Math.sin(a), y + 2 + random(), z + r * Math.cos(a)];
            const tip = [elbow[0] + 0.18, y + 3 + random() * 1.6, elbow[2]];
            bar(accents, fork, elbow, 0.14, bark);
            bar(accents, elbow, tip, 0.13, bark);
            for (let l = 0; l < 14; l++) {
              const b = l * 2.4,
                h = l / 10 - 0.5;
              const [u, v, w] = tip;
              triangle(
                accents,
                paint(l % 3 ? [0.34, 0.37, 0.15] : [0.52, 0.44, 0.18]),
                [u - 0.19 * Math.sin(b), v - 0.32, w + 0.19 * Math.cos(b)],
                [u + 0.19 * Math.sin(b), v, w - 0.19 * Math.cos(b)],
                [u + 0.76 * Math.cos(b), v + h, w + 0.76 * Math.sin(b)],
              );
            }
          }
        }
      }
      const batches: {vertices: Float32Array, instances?: Float32Array, far?: boolean, xform: number[]}[] = [...groups, ...stands].map((data, i) => ({
        vertices: [...shapes, ...trees][i],
        instances: new Float32Array(data),
        far: i >= groups.length,
        xform: [1, 0, 0, 0, 1, 0, 0, 0, 1, x0, 0, z0],
      }));
      if (accents.length) batches.push({ vertices: new Float32Array(accents), xform: batches[0].xform });
      return batches;
    },
  };
}

// Keep the renderer's persistent mesh and float-count step API. New callers
// can use update(scene, dtSec, {terrain, onRoad, surfaceQuery, ox, oz}) directly.
export function skidmarks(options?: Parameters<typeof createTireContactTracker>[0]) {
  const tracker = createTireContactTracker(options);
  return {
    ...tracker,
    dustEvents: ([] as ReturnType<typeof tracker.update>['dustEvents']),
    clear() {
      tracker.reset();
      this.dustEvents = [];
    },
    step(scene: HdScene | HdScene["telemetry"], terrain: Terrain, onRoad: ReturnType<typeof corridors> | null, ox: number, oz: number, surfaceQuery: ReturnType<typeof import("./hd_road_surface.mts").createRoadSurfaceQuery>, dtSec = 1 / 60) {
      const result = tracker.update(('telemetry' in scene || 'entities' in scene) ? scene as HdScene : { telemetry: scene }, dtSec,
        { terrain, onRoad: onRoad!, ox, oz, surfaceQuery });
      this.dustEvents = result.dustEvents;
      return result.ribbonVertices.length;
    },
  };
}
