import type { Placement, Road, Terrain, RoadWorld, RoadZones, RoadRibbon, GeoModel, I76Archive } from '../../types/hd';
type Zone = { points: number[][], a?: number[], b?: number[], surface?: string, texName?: string | null, asset?: string }
// World-space ground geometry. Mesh positions are relative to xform to keep
// centimetre lift and UV detail at the far end of a 51 km map.
export const surfaceLift = 0.1;
const origin = (x: number, z: number) => [1, 0, 0, 0, 1, 0, 0, 0, 1, x, 0, z];
const base = (name: unknown) => String(name ?? '').toLowerCase().split(/[\\/]/).pop() ?? '';
const lot = /^\w{2}\d[_a]lot\d|^fs\w*_lot|^fs\w*lt_?\d|\blot\b/;
const junction = /^i[cgjlmtxy]\d+[_a][adw]\d+/;
const types = new Set(['asphalt', 'dirt', 'gravel', 'lot']);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function smooth(x: number) {
  x = Math.max(0, Math.min(1, x));
  return x * x * (3 - 2 * x);
}

export function classifySurfaceFromTexName(name: string | {texName: string, surfaceType?: string}, surfaceType?: string): string {
  if (typeof name === 'object' && name) return classifySurfaceFromTexName(name.texName, name.surfaceType);
  if (surfaceType && types.has(surfaceType)) return surfaceType;
  const key = base(name);
  if (lot.test(key)) return 'lot';
  if (/^[ri]\d+d|^i[cgjlmtxy]\d+[_a]d|dirt/.test(key)) return 'dirt';
  // Unpaved riverbeds have no lane paint either.
  if (/^[ri]\d+[gw]|^i[cgjlmtxy]\d+[_a][gw]|gravel|river/.test(key)) return 'gravel';
  return 'asphalt';
}

export function isDrivableSurface(entity: {asset?: string, geoName?: string, name?: string, drivableSurface?: string|null} | null) {
  const key = base(entity?.asset ?? entity?.geoName ?? entity?.name ?? entity);
  return !!entity?.drivableSurface || junction.test(key) || lot.test(key);
}

// Same Catmull-Rom parameter for centre and both native edges. Width-only
// missions use the normal to the centreline instead.
function curve(p: ArrayLike<number>, i: number, t: number, stride: number, axis: number, derivative = false) {
  const j = i * stride + axis, b = p[j], c = p[j + stride];
  const m = (c - (i ? p[j - stride] : b)) / 2;
  const n = ((p[j + 2 * stride] ?? c) - b) / 2;
  const q = 3 * (c - b) - 2 * m - n, r = m + n - 2 * (c - b);
  return derivative ? m + t * (2 * q + 3 * r * t) : b + t * (m + t * (q + t * r));
}

function edge(positions: ArrayLike<number> | undefined, widths: ArrayLike<number> | undefined, sign: number, count: number, i: number, t: number, x: number, z: number, nx: number, nz: number, half: number) {
  const stride = positions?.length! / count;
  if (stride === 3 || stride === 2) {
    const ex = curve(positions!, i, t, stride, 0), ez = curve(positions!, i, t, stride, stride - 1);
    if (Number.isFinite(ex + ez) && Math.hypot(ex - x, ez - z) > 0.001) return [ex, ez];
  }
  const w = typeof widths === 'number' ? widths : mix(widths?.[i]!, widths?.[i + 1]!, t);
  const offset = sign * (Number.isFinite(w) && w > 0 ? w : half);
  return [x + nx * offset, z + nz * offset];
}

function sampleRoute(road: Road) {
  const p = road.points, count = p.length / 3, route: number[][] = [];
  if (!Number.isInteger(count) || count < 2) return route;
  const half = (road.width || 12) / 2;
  for (let i = 0; i < count - 1; i++) {
    const k = i * 3, dx = p[k + 3] - p[k], dz = p[k + 5] - p[k + 2];
    const steps = Math.ceil(Math.hypot(dx, dz) / 2.55);
    if (!Number.isFinite(steps) || steps > 30000) return [];
    for (let j = route.length ? 1 : 0; j <= steps && steps > 0; j++) {
      const t = j / steps, x = curve(p, i, t, 3, 0), z = curve(p, i, t, 3, 2);
      const prev = route.at(-1), ds = prev ? Math.hypot(x - prev[0], z - prev[1]) : 0;
      if (prev && ds < 1e-5) continue;
      let u = curve(p, i, t, 3, 0, true), v = curve(p, i, t, 3, 2, true);
      if (!u && !v) { u = dx; v = dz; }
      const len = Math.hypot(u, v), nx = v / len, nz = -u / len;
      const [lx, lz] = edge(road.leftPos, road.leftWidth, -1, count, i, t, x, z, nx, nz, half);
      const [rx, rz] = edge(road.rightPos, road.rightWidth, 1, count, i, t, x, z, nx, nz, half);
      // Keep the biome's first five route fields. The last four horizontal
      // coordinates define the exact footprint used for wheel contacts.
      route.push([x, z, (prev?.[2] ?? 0) + ds, nx, nz, lx, lz, rx, rz, curve(p, i, t, 3, 1)]);
    }
  }
  return route;
}

function gridIndices(vertices: Float32Array, cols: number, rows: number) {
  const out = new Uint32Array(rows * cols * 6);
  let k = 0;
  function tri(a: number, b: number, c: number) {
    const i = a * 12, j = b * 12, l = c * 12;
    const area = (vertices[j+2]-vertices[i+2]) * (vertices[l]-vertices[i]) -
                 (vertices[j]-vertices[i]) * (vertices[l+2]-vertices[i+2]);
    if (Math.abs(area) < 1e-8) return;
    out[k++] = a;
    out[k++] = area > 0 ? b : c;
    out[k++] = area > 0 ? c : b;
  }
  for (let r = 0; r < rows; r++) for (let h = 0; h < cols; h++) {
    const a = r * (cols + 1) + h, b = a + cols + 1;
    tri(a, b, a + 1);
    tri(a + 1, b, b + 1);
  }
  return out.subarray(0, k);
}

// Renderer contract: asphalt uses kind 2 and metre UVs. Loose surfaces
// use kind 9 (stock texture * vertex tint), UVs in repeats, alpha = shoulder
// coverage. Never send loose surfaces through the fissure/paint shader.
export function buildRoadRibbon(road: Road, terrain: Terrain | null, route = sampleRoute(road), joins: boolean[] = []): RoadRibbon | null {
  if (route.length < 2) return null;
  const surface = classifySurfaceFromTexName(road), paved = surface === 'asphalt';
  let half = 0;
  for (const p of route)
    half = Math.max(half, Math.hypot(p[5]-p[0], p[6]-p[1]), Math.hypot(p[7]-p[0], p[8]-p[1]));
  const side = Math.max(2, Math.ceil(half / (paved ? 1.8 : 0.85))), cols = side * 2;
  const vertices = new Float32Array(route.length * (cols + 1) * 12);
  const [ox, oz] = route[0], length = route.at(-1)![2];
  let k = 0;
  for (const [x,z,d,,,lx,lz,rx,rz,y] of route) {
    const left = Math.hypot(lx-x,lz-z), right = Math.hypot(rx-x,rz-z);
    const fade = smooth(Math.min(joins[0] ? d : 6, joins[1] ? length-d : 6) / 6);
    for (let h = -side; h <= side; h++) {
      const f = Math.abs(h) / side, width = h < 0 ? left : right;
      const wx = mix(x, h < 0 ? lx : rx, f), wz = mix(z, h < 0 ? lz : rz, f);
      vertices[k++] = wx - ox;
      vertices[k++] = (terrain ? terrain.heightAt(wx, wz) : y) + surfaceLift;
      vertices[k++] = wz - oz;
      k += 3;
      vertices[k++] = paved ? h * half / side : 0.5 + h / cols;
      vertices[k++] = paved ? d : d / 8;
      if (paved) {
        vertices[k++] = 1;
        vertices[k++] = 1;
        vertices[k++] = 1;
        vertices[k++] = fade;
      } else {
        const rut = Math.abs((f - 0.5) * width) - 0.8;
        const shoulder = smooth((1 - f) * width / 1.25);
        const dust = (1.17 - 0.25 * Math.exp(-rut * rut * 7) + 0.19 * (1 - shoulder)) * mix(0.6, 1, fade);
        vertices[k++] = dust * (surface === 'dirt' ? 1.1 : 1);
        vertices[k++] = dust;
        vertices[k++] = dust * (surface === 'dirt' ? 0.86 : 1);
        vertices[k++] = shoulder;
      }
    }
  }
  // Differentiate the sampled grid instead of doing four additional height
  // probes per vertex. Use one-sided differences at the boundary.
  const stride = (cols + 1) * 12;
  for (let i = 0; i < vertices.length; i += 12) {
    const a = i % stride ? i-12 : i, b = i % stride === stride-12 ? i : i+12;
    const c = i < stride ? i : i-stride, e = i+stride >= vertices.length ? i : i+stride;
    const u = vertices[b]-vertices[a], v = vertices[b+1]-vertices[a+1], w = vertices[b+2]-vertices[a+2];
    const l = vertices[e]-vertices[c], m = vertices[e+1]-vertices[c+1], n = vertices[e+2]-vertices[c+2];
    const ny = n*u-l*w, sign = ny < 0 ? -1 : 1;
    vertices[i+3] = sign * (m*w-n*v);
    vertices[i+4] = Math.abs(ny) || 1;
    vertices[i+5] = sign * (l*v-m*u);
  }
  // A stronger material tag can override a stale painted texture binding.
  const texName = !paved && /^r\d+ay/i.test(base(road.texName)) ? 'r2dnr_37.map' : road.texName;
  return { vertices, indices: gridIndices(vertices, cols, route.length - 1), vertexCount: vertices.length / 12,
    surface, surfaceType: surface, kind: paved ? 2 : 9, laneMarkings: paved, texName,
    half, route, xform: origin(ox, oz) };
}

export function buildRoadRibbons(world: RoadWorld, zones: RoadZones) {
  const paths = (world?.roads ?? []).map(road => ({ road, route: zones?.routes.get(road) ?? sampleRoute(road) }))
    .filter(p => p.route.length > 1);
  const ends = paths.filter(p => classifySurfaceFromTexName(p.road) === 'asphalt')
    .flatMap(p => [p.route[0], p.route.at(-1)!]);
  // A dirt track may end on the edge of a junction rather than at
  // another ribbon's centre. Include these contacts when zones are available.
  const meetsAsphalt = ([x,z]: number[]) => ends.some(q => Math.hypot(x-q[0], z-q[1]) < 1) ||
    zones?.candidates(x,z).some((zone: Zone) => zone.surface === 'asphalt' && contains(zone.points,x,z,0.25));
  return paths.map(({road, route}) => {
    const joins = classifySurfaceFromTexName(road) === 'asphalt' ? [] :
      [route[0], route.at(-1)!].map(meetsAsphalt);
    // The route length check above excludes the only null result.
    return (buildRoadRibbon(road, world.terrain, route, joins) as RoadRibbon);
  });
}

function transform(t: ArrayLike<number>, x: number, y: number, z: number) {
  return [t[0]*x + t[3]*y + t[6]*z + t[9], t[1]*x + t[4]*y + t[7]*z + t[10],
    t[2]*x + t[5]*y + t[8]*z + t[11]];
}

function tileSurface(entity: Placement, model: GeoModel, batch: GeoModel["batches"][number]) {
  const type = entity.surfaceType ?? model.surfaceType ?? entity.drivableSurface ?? batch.surfaceType;
  if (types.has(type!)) return type!;
  const asset = base(entity.asset ?? entity.geoName ?? entity.name ?? model.name);
  return lot.test(asset) ? 'lot' : classifySurfaceFromTexName(batch.texName || asset, batch.surfaceType);
}

// A single subdivision count per tile ensures shared edges have identical
// samples even when adjacent triangles have different UVs or face normals.
function tileGeometry(entity: Placement, model: GeoModel) {
  const t = entity.xform, triangles = [];
  let longest = 0;
  for (const batch of model.batches) {
    const v = batch.vertices, idx = batch.indices;
    for (let i = 0; i + 2 < (idx?.length ?? v.length / 12); i += 3) {
      const corners = [i, i+1, i+2].map(index => {
        const k = (idx?.[index] ?? index) * 12;
        return [...transform(t!, v[k], v[k+1], v[k+2]), ...v.subarray(k+3, k+12)];
      });
      const [a,b,c] = corners;
      if (Math.abs((b[0]-a[0])*(c[2]-a[2]) - (c[0]-a[0])*(b[2]-a[2])) < 1e-6) continue;
      for (let j = 0; j < 3; j++) {
        const p = corners[j], q = corners[(j+1)%3];
        longest = Math.max(longest, Math.hypot(p[0]-q[0], p[2]-q[2]));
      }
      triangles.push({ batch, corners });
    }
  }
  return { triangles, steps: Math.ceil(longest / 2.5) };
}

// Bake rotation and elevation once per placed instance. Keep GEO UV seams,
// original normals and material/texture bindings. Never mutate archive meshes.
export function buildDrivableMesh(entity: {asset?: string, xform: ArrayLike<number>}, model: GeoModel, terrain: Terrain | null) {
  if (!model || !(isDrivableSurface(entity) || isDrivableSurface(model))) return null;
  const {triangles, steps: n} = tileGeometry(entity, model);
  // Reject corrupt GEO dimensions before allocating the quadratic grid.
  if (!n || n*n*triangles.length > 2_000_000) return null;
  const t = entity.xform, groups = new Map(), batches = [];
  for (const {batch, corners} of triangles) {
    if (!groups.has(batch)) groups.set(batch, []);
    groups.get(batch).push(corners);
  }
  for (const [batch, faces] of groups) {
    const surface = tileSurface(entity, model, batch);
    const vertexCount = faces.length * (n+1) * (n+2) / 2;
    const vertices = new Float32Array(vertexCount * 12), indices = new Uint32Array(faces.length * n*n * 3);
    let k = 0, l = 0;
    for (const [a,b,c] of faces) {
      for (let i = 0; i <= n; i++) for (let j = 0; j <= n-i; j++) {
        const index = k / 12;
        for (let h = 0; h < 12; h++) {
          const val = (a[h]*(n-i-j) + b[h]*i + c[h]*j) / n;
          vertices[k+h] = h === 0 ? val-t[9] : h === 2 ? val-t[11] : val;
        }
        if (terrain) vertices[k+1] = Math.max(vertices[k+1],
          terrain.heightAt(vertices[k]+t[9], vertices[k+2]+t[11]) + surfaceLift);
        const x = vertices[k+3], y = vertices[k+4], z = vertices[k+5];
        for (let h = 0; h < 3; h++) vertices[k+3+h] = t[h]*x + t[h+3]*y + t[h+6]*z;
        k += 12;
        if (j === n-i) continue;
        const next = index + n-i+1;
        indices[l++] = index;
        indices[l++] = next;
        indices[l++] = index+1;
        if (j < n-i-1) {
          indices[l++] = index+1;
          indices[l++] = next;
          indices[l++] = next+1;
        }
      }
    }
    batches.push({ ...batch, vertices, indices, vertexCount, surface, surfaceType: surface,
      kind: 9, half: 0, laneMarkings: false });
  }
  return { asset: entity.asset ?? model.name, xform: origin(t[9], t[11]), batches };
}

// Current loadMission exposes RSEG but not scenery. Read intact WORLD parts
// of the mission's static building/intersection descriptors for pre-scatter
// queries. Live callers can supply world.entities instead.
function* chunks(bytes: Uint8Array | null, start: number, end = bytes?.length ?? 0): Generator<[string, DataView, number, number]> {
  if (!bytes) return;
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let p = start; p + 8 <= end;) {
    const size = d.getUint32(p+4, true);
    if (size < 8 || p + size > end) return;
    yield [field(d, p, 4), d, p+8, p+size];
    p += size;
  }
}
function field(d: DataView, p: number, count: number) {
  let s = '';
  for (let i = 0; i < count; i++) {
    const c = d.getUint8(p+i) & 127;
    if (!c) break;
    s += String.fromCharCode(c);
  }
  return s.toLowerCase();
}
const pose = (d: DataView, p: number) => Array.from({length: 12}, (_, i) => d.getFloat32(p+i*4, true));

function* placements(world: RoadWorld, archive: I76Archive | undefined): Generator<Placement> {
  if (world.entities || world.objects?.some(o => o.xform)) {
    for (const o of world.entities ?? world.objects!) yield o.asset ? o : {...o, asset: o.geoName ?? o.name};
    return;
  }
  const tags = new Map(world.objects?.map(o => [o.geoName, o]));
  const tagged = new Set(world.objects?.filter(o => o.drivableSurface).map(o => o.sdfName));
  const mission = world.missionPath && archive?.getBytes?.(world.missionPath);
  if (!mission) return;
  for (const [tag,, start, end] of chunks(mission, 8)) {
    if (tag !== 'odef') continue;
    for (const [id, d, p, limit] of chunks(mission, start, end)) {
      if (id !== 'obj' || p+56 > limit) continue;
      const name = field(d, p, 8);
      if (!/^(b|i[cgjlmtxy])/.test(name) && !tagged.has(name+'.sdf')) continue;
      const parent = pose(d, p+8);
      for (const [kind, s, q, last] of chunks(archive!.getBytes(name+'.sdf'), 8)) {
        if (kind !== 'sgeo' || q+4 > last) continue;
        const count = s.getUint32(q, true);
        // First detail level, 120-byte SGEO records.
        for (let i = 0, r = q+4; i < count && r+120 <= last; i++, r+=120) {
          if (field(s, r+56, 8) !== 'world') continue;
          const asset = field(s, r, 8) + '.geo', local = pose(s, r+8);
          const xform = [];
          for (let j = 0; j < 12; j+=3) for (let h = 0; h < 3; h++)
            xform.push(parent[h]*local[j] + parent[h+3]*local[j+1] + parent[h+6]*local[j+2] +
              (j === 9 ? parent[9+h] : 0));
          if (xform.every(Number.isFinite)) yield { ...tags.get(asset), asset, xform, isBuilding: name.startsWith('b') };
        }
      }
    }
  }
}

function pad(bounds: GeoModel["bounds"], t: ArrayLike<number>) {
  const {min, max} = bounds;
  return [[min[0]-1,min[2]-1], [max[0]+1,min[2]-1], [max[0]+1,max[2]+1], [min[0]-1,max[2]+1]]
    .map(([x,z]: number[]) => {
      const [wx,,wz] = transform(t,x,0,z);
      return [wx,wz];
    });
}

// Convex footprint test with optional clearance for the prop's own radius.
function contains(points: number[][], x: number, z: number, margin: number) {
  let positive = false, negative = false;
  for (let i = 0, j = points.length-1; i < points.length; j = i++) {
    const a = points[j], b = points[i], u = b[0]-a[0], v = b[1]-a[1];
    const cross = (x-a[0])*v - (z-a[1])*u;
    const eps = margin ? margin * Math.hypot(u,v) : 1e-7;
    if (cross > eps) positive = true;
    if (cross < -eps) negative = true;
    if (positive && negative) return false;
  }
  return true;
}

// Build once per mission. Pass the result to buildRoadRibbons(world, zones)
// and createRoadSurfaceQuery(world, {zones}) to share the exact sampled path.
export function buildDrivableExclusionZones(world: RoadWorld, archive: I76Archive | undefined = world.archive, ribbons?: RoadRibbon[]) {
  const corridors: Zone[] = [], junctions: Zone[] = [], lots: Zone[] = [], pads: Zone[] = [], tiles = [];
  const cells = new Map(), routes = new Map<Road | RoadRibbon, number[][]>();
  const cell = (x: number) => Math.floor(x / 32);
  function add(group: Zone[], zone: Zone) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const [x,z] of zone.points) {
      x0 = Math.min(x0,x); x1 = Math.max(x1,x);
      z0 = Math.min(z0,z); z1 = Math.max(z1,z);
    }
    // Bad placement data must never produce unbounded cell loops.
    if (!(Math.max(Math.abs(x0),Math.abs(x1),Math.abs(z0),Math.abs(z1)) < 1e6) ||
        (cell(x1)-cell(x0)+1)*(cell(z1)-cell(z0)+1) > 65536) return;
    group.push(zone);
    for (let i = cell(x0); i <= cell(x1); i++) for (let j = cell(z0); j <= cell(z1); j++) {
      const key = i * 65536 + j;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(zone);
    }
  }
  for (const road of ribbons ?? world.roads ?? []) {
    const route = road.route ?? sampleRoute(road as Road), surface = classifySurfaceFromTexName(road);
    routes.set(road, route);
    for (let i = 1; i < route.length; i++) {
      const a = route[i-1], b = route[i];
      add(corridors, { a, b, surface, texName: road.texName,
        points: [[a[5],a[6]], [b[5],b[6]], [b[7],b[8]], [a[7],a[8]]] });
    }
  }
  for (const entity of placements(world, archive)) {
    const {asset, xform} = entity;
    if (!xform || xform.length !== 12 || !(xform as number[]).every(Number.isFinite)) continue;
    const model = entity.model ?? archive?.loadGeo?.(asset!, world.paletteRgb);
    if (!model) continue;
    if (isDrivableSurface(entity) || isDrivableSurface(model)) {
      tiles.push({entity, model});
      for (const {batch, corners} of tileGeometry(entity, model).triangles) {
        const surface = tileSurface(entity, model, batch);
        add(surface === 'lot' ? lots : junctions, {asset, surface, texName: batch.texName,
          points: corners.map(([x,,z]) => [x,z]) });
      }
    } else if (model.bounds && (entity.isBuilding || /_bld|^b[a-z]\d_/i.test(asset!))) {
      add(pads, {asset, points: pad(model.bounds, xform)});
    }
  }
  function candidates(x: number,z: number) { return cells.get(cell(x)*65536 + cell(z)) ?? []; }
  function blocked(x: number, z: number, margin = 0) {
    if (!Number.isFinite(x+z+margin) || Math.abs(x)+Math.abs(z)+margin > 2e6) return false;
    for (let i = cell(x-margin); i <= cell(x+margin); i++)
      for (let j = cell(z-margin); j <= cell(z+margin); j++)
        for (const zone of cells.get(i*65536+j) ?? [])
          if (contains(zone.points, x, z, margin)) return true;
    return false;
  }
  return { corridors, junctions, lots, pads, tiles, routes, contains: blocked, candidates };
}

// Supply {archive} for mission placements or reuse {zones} from scenery.
// Pads exclude props only. For tiles there is no centreline (distance 0).
export function createRoadSurfaceQuery(world: RoadWorld, opts: {ribbons?: RoadRibbon[], zones?: RoadZones, archive?: I76Archive} = {}) {
  const zones = opts.zones ?? buildDrivableExclusionZones(world, opts.archive, opts.ribbons);
  function sampleSurfaceAt(x: number, z: number) {
    let hit, distToCenter = Infinity;
    for (const zone of zones.candidates(x,z)) {
      const {a,b,surface} = zone;
      if (!surface || !contains(zone.points,x,z,0)) continue;
      if (!a) {
        hit = zone;
        distToCenter = 0;
        if (surface === 'lot') break;
        continue;
      }
      const dx = b[0]-a[0], dz = b[1]-a[1];
      const t = Math.max(0, Math.min(1, ((x-a[0])*dx + (z-a[1])*dz) / (dx*dx + dz*dz)));
      const d = Math.hypot(x-a[0]-dx*t, z-a[1]-dz*t);
      if (d < distToCenter) { hit = zone; distToCenter = d; }
    }
    return { surface: hit?.surface ?? 'offroad', distToCenter, texName: hit?.texName ?? null };
  }
  return { sampleSurfaceAt, zones };
}
