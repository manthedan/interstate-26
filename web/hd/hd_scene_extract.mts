type NodePose = { id: number, xform: Float64Array, first: number, parentId: number, rootId: number, vehicleRootId: number, isPlayerPart: boolean, classId: number, inherited: Float64Array | null, mesh: number, meta: {vehicle: boolean, projectile: boolean} | null }
import type { MatState, HdEntity, Camera, HdScene, SceneInterpolator } from '../../types/hd';
import type { GuestFunction, Instruction, Discovery } from '../../types/recomp';
type Vehicle = {
  id: number, body: number, roof: number, rounds: Map<number, number>, labels: Map<number, {name: string, maxAmmo: number}>,
  valid?: boolean, mounts?: number[], retry?: number, rack?: {owner: number, table: number}, definitions?: number
}
type Match = { from: Float64Array, matState?: MatState, a: number[], b: number[], local: number[][] | null, travel?: number }

import { createMaterialState } from './hd_material_state.mts';

const BUCKETS = 2029;
// VCF SPEC IDs, in the same order in Base and Nitro.
const specialNames = [null, 'RADAR JAMMER', 'NITROUS OXIDE', 'BLOWER', 'X-AUST BRAKE',
  'STRUCTO BUMPER', 'CURB FEELERS', 'MUD FLAPS', 'HEATED SEATS', 'CUP HOLDERS'];
const bucket = (id: number) => ((Math.imul(id, 1741) + 2731) >>> 0) % BUCKETS;
const worldEye = (eye: ArrayLike<number>) => Math.abs(eye[0]) + Math.abs(eye[2]) > 1;
const distance = (a: ArrayLike<number>, b: ArrayLike<number>, i = 0, j = 0) =>
  Math.hypot(a[i]-b[j], a[i+1]-b[j+1], a[i+2]-b[j+2]);

function orthonormal(b: ArrayLike<number>) {
  for (let i = 0; i < 9; i += 3) {
    for (let j = 0; j <= i; j += 3) {
      const dot = b[i]*b[j] + b[i+1]*b[j+1] + b[i+2]*b[j+2];
      if (!(Math.abs(dot - +(i === j)) <= 0.03)) return false;
    }
  }
  return true;
}

// Local axes are rows. Apply the parent's axes to each row and the origin.
function compose(p: Float64Array, x: Float64Array) {
  for (let j = 0; j <= 9; j += 3) {
    const a = x[j], b = x[j+1], c = x[j+2];
    for (let i = 0; i < 3; i++) {
      x[j+i] = a*p[i] + b*p[i+3] + c*p[i+6] + (j === 9 ? p[i+9] : 0);
    }
  }
}

// A camera's viewport is four words past its FOV. Bulk filtering here
// keeps the number of cross-WASM reads small even in a large PE image.
function scanCameras(words: Uint32Array, floats: Float32Array, n: number, lo: number, visit: (va: number) => void) {
  for (let i = 0; i < n; i++) {
    // Positive IEEE-754 words sort in the same order as their values.
    const bits = words[i];
    if (bits <= 0x3e800000 || bits >= 0x40600000) continue;
    if (i + 7 < n) {
      if (!words[i+4]) continue;
      const x = floats[i+5], y = floats[i+6], z = floats[i+7];
      if (Math.abs(x*x + y*y + z*z - 1) > 0.03) continue;
    }
    visit(lo + 4*i - 0x2c);
  }
}

// Every bucket is zero or aligned. Reject words surrounded by unrelated
// data, while allowing the beginning/end of the table or of a read block.
function scanHeads(words: Uint32Array, n: number, lo: number, visit: (slot: number, node: number) => unknown) {
  let first = 0;
  for (let i = 0; i <= n; i++) {
    if (i < n && !(words[i] & 3)) continue;
    if (i - first >= 512 || first === 0 || i === n) {
      for (let j = first; j < i; j++) {
        if (words[j] && visit(lo + j*4, words[j])) return;
      }
    }
    first = i + 1;
  }
}

export function createSceneExtractor(mod: RuntimeModule) {
  // Keep the scan (also used for bucket heads) separate from nested reads.
  const block = 65536;
  const ptr = mod._malloc(block + 512);
  if (!ptr) throw new Error('GuestMem scratch allocation failed');
  let words: Uint32Array, floats: Float32Array, data: DataView;
  const read = (va: number, n: number) => va > 0 && va + n <= 2**32 && mod._playable_guest_read(va, n, ptr + block);
  const u = (i: number) => data.getUint32(i, true);
  const f = (i: number) => data.getFloat32(i, true);
  const d = (i: number) => data.getFloat64(i, true);
  let cameraVa = 0, registryVa = 0, mission = '';
  const alternatives: number[] = [];
  const materials = createMaterialState({ fs:mod.FS, read, u, f, pointer, stringAt, protection, bucket,
    heads(va,visit) {
      if (mod._playable_guest_read(va, BUCKETS*4, ptr))
        for (let i=0; i<BUCKETS; i++) if (words[i]) visit(words[i],i);
    },
  });

  // M presents a single DirectDraw frame, then waits for input. Both
  // executables keep the atlas bitmap immediately before its ZMAP filename
  // in writable globals. The name survives dismissal, the surface does not.
  const mapSurfaces = new Set<number>();
  function findMaps(lo: number, size: number) {
    for (let i = 0; i < size >>> 2; i++) {
      if ((words[i] | 0x20202020) !== 0x70616d7a) continue; // zmap
      const name = lo + i * 4;
      if (read(name, 16) && /^zmap[\w-]*\.map$/i.test(stringAt(0, 16))) {
        mapSurfaces.add(name - 64);
      }
    }
  }

  function mapVisible() {
    for (const va of mapSurfaces) {
      if (!read(va, 64) || !u(0)) continue;
      const width = u(8), height = u(12) & 0xffff;
      if (width >= 320 && height >= 200 && u(28) === u(0) + 8 &&
          u(44) === width - 1 && u(48) === height - 1) return true;
    }
    return false;
  }

  function cameraAt(v: number) {
    if (!read(v - 8, 0x1e4)) return null;
    // Scratch starts eight bytes before v to include the mode word.
    const mode = u(0), farClip = f(0x18), fovTanHalf = f(0x34);
    if (mode >= 16 || !(fovTanHalf > 0.25 && fovTanHalf < 3.5)) return null;
    const b = [];
    for (let i = 0; i < 9; i++) b.push(f(0x48 + i*4));
    if (!orthonormal(b)) return null;
    const eye = [d(0x168), d(0x170), d(0x178)];
    const subject = u(0x1e0), viewport = u(0x44);
    if (!eye.every(Number.isFinite) || !viewport || !read(viewport + 0x1c, 16) ||
        u(0) || u(4) || u(8) < 319 || u(12) < 199 || u(8) > 65535 || u(12) > 65535) return null;
    let subjectEntity = read(subject, 4) ? u(0) : 0;
    if (subjectEntity && !read(subjectEntity, 0x70)) subjectEntity = 0;
    return { usable: true, mode, farClip, fovTanHalf, eye, subjectEntity,
      right: [b[0],b[3],b[6]], up: [b[1],b[4],b[7]], forward: [b[2],b[5],b[8]] };
  }

  function assetName() {
    let name = '';
    for (let i = 0x14; i < 0x24; i++) {
      const ch = data.getUint8(i);
      if (!ch) break;
      if (ch < 32 || ch > 126) return '';
      name += String.fromCharCode(ch);
    }
    name = name.toLowerCase();
    return name.endsWith('.geo') ? name : '';
  }

  // Live globals reside in writable PE sections. Headerless GuestMem
  // providers use the entire image after the header page.
  function ranges(base: number, end: number) {
    const result = [];
    if (read(base, 64) && data.getUint16(0, true) === 0x5a4d) {
      const pe = base + u(60);
      if (pe + 24 <= end && read(pe, 24) && u(0) === 0x4550) {
        const count = data.getUint16(6, true);
        let section = pe + 24 + data.getUint16(20, true);
        for (let i = 0; i < count && section + 40 <= end; i++, section += 40) {
          if (!read(section, 40) || !(u(36) & 0x80000000)) continue;
          const lo = base + u(12), hi = Math.min(end, lo + Math.max(u(8), u(16)));
          if (lo >= base + 4096 && hi > lo) result.push([lo, hi]);
        }
      }
    }
    return result.length ? result : [[base + 4096, end]];
  }

  const cameraScore = (cam: Camera | null) => cam
    ? (cam.mode < 16 ? 4 : 0) + (cam.subjectEntity ? 2 : 0) + (worldEye(cam.eye) ? 1 : 0)
    : -1;

  function discover() {
    mod._playable_guest_info(ptr);
    const start = words[0] + 4096, end = words[0] + words[1];
    const sections = ranges(words[0], end);
    const votes = new Set();
    let best = -1;
    let ready = !!cameraVa;
    function considerCamera(v: number) {
      if (v < start || v + 0x1dc > end) return;
      const cam = cameraAt(v);
      if (!cam) return;
      alternatives.push(v);
      const score = cameraScore(cam);
      if (score > best) {
        best = score;
        ready = cam.mode < 16 && worldEye(cam.eye);
        cameraVa = v;
      }
    }
    // Each valid head predicts the table origin from its key. Two independent
    // hits distinguish a table from stray pointers to individual records.
    function considerHead(slot: number, node: number) {
      if (!read(node, 60) || !u(0) || !u(4) || !assetName()) return;
      const index = bucket(u(0));
      const va = slot - 4*index;
      if (va < start || va + BUCKETS*4 > end) return;
      const next = u(0x38);
      if (votes.has(va) || (next && next !== node && read(next, 60) &&
          u(0) && u(4) && bucket(u(0)) === index && assetName())) registryVa = va;
      votes.add(va);
      return registryVa;
    }
    if (!cameraVa) {
      alternatives.length = 0;
      for (const [min, max] of sections) {
        for (let lo = min; lo < max && best < 7; lo += block) {
          const size = Math.min(block, max - lo);
          if (mod._playable_guest_read(lo, size, ptr)) {
            scanCameras(words, floats, size >>> 2, lo, considerCamera);
          }
        }
      }
    }
    // During loading the camera can exist for many ticks before it points
    // into the level. Defer registry discovery until the first world view.
    if (ready && !registryVa) {
      let foundMaterials = false;
      if (flameHead === undefined) flameHead = findFlameHead(sections);
      for (const [min, max] of sections) {
        for (let lo = min; lo < max; lo += block) {
          const size = Math.min(block, max - lo);
          if (!mod._playable_guest_read(lo, size, ptr)) continue;
          findMaps(lo, size);
          if (!foundMaterials) scanHeads(words, size >>> 2, lo, (slot,node) =>
            foundMaterials = !!materials.discover(slot,node,start,end));
          if (!registryVa) scanHeads(words, size >>> 2, lo, considerHead);
        }
      }
    }
  }

  // Reuse parsed mesh metadata only while all 16 filename bytes match.
  const names = new Map();
  function metadata(node: number) {
    const a = u(20), b = u(24), c = u(28), d = u(32);
    const prev = names.get(node);
    if (prev && prev.a === a && prev.b === b && prev.c === c && prev.d === d) return prev;
    const asset = assetName(), isCockpit = /^[a-z0-9]{2}51/.test(asset);
    const hidden = !asset || asset === 'needle.geo' || (isCockpit &&
      /^(radr|sys|wep|spc|cmp|ger|miri|gun[lr]|g[lr]pf|rtc1)/.test(asset.slice(4)));
    const muzzle = /_muz[fs]/.test(asset);
    const projectile = muzzle || /trac|_bul|bullet|rocket|missile|projectile|shell/.test(asset);
    const vehicle = /bdy|vehicle|truck|car/.test(asset);
    const result = {a,b,c,d,asset,isCockpit,hidden,projectile,vehicle,generation:0};
    if (names.size >= 16384) names.clear();
    names.set(node, result);
    return result;
  }

  // Class 51 rounds stay in the registry after impact (zero velocity) or
  // expiry. The component stores remaining/initial life, shooter, local
  // velocity and distance travelled. The mesh backlink is NOT the shooter.
  function projectileFlight(id: number, ground = false) {
    const component = pointer(id, 0x70);
    if (!component || !read(component, 0x44)) return null;
    const life = f(4), age = f(8) - life, owner = u(12), travel = f(0x40);
    const velocity = [f(0x14), f(0x18), f(0x1c)];
    if (!(life > 0 && age >= 0 && owner && travel >= 0 && (ground || velocity[2] > 0)) ||
        ![age, travel, ...velocity].every(Number.isFinite)) return null;
    return ground ? { age, owner, travel, ground: true } : { age, owner, travel, velocity };
  }

  let frameCapacity = 256, generation = 0;
  function collect(camera: Camera) {
    const arena = new Float64Array(12 * frameCapacity);
    let used = 0;
    const entities = [], nodes = [], cache = new Map();
    generation++;
    let visits = 0;
    const vehicles = new Map(), aircraft = new Map();
    function entity(id: number, depth = 0): NodePose | null {
      const existing = cache.get(id);
      if (existing !== undefined) return existing;
      if (depth >= 64 || !read(id, 0x70) || data.getUint16(8,true)) return null;
      cache.set(id, null);
      const xform = used < arena.length ? arena.subarray(used, used+12) : new Float64Array(12);
      used += 12;
      for (let i = 0; i < 9; i++) xform[i] = f(0x18 + 4*i);
      for (let i = 0; i < 3; i++) xform[9+i] = d(0x40 + 8*i);
      const mesh = u(0x5c), first = u(0x64), parentId = u(0x68), classId = u(0x6c);
      const parent = parentId ? entity(parentId, depth + 1) : null;
      if (parentId && !parent) return null;
      const isPlayerPart = id === camera.subjectEntity || !!parent?.isPlayerPart;
      // The backlink also threads siblings. Only the first child edge
      // enters a new coordinate space (live_scene.c: transform_parents).
      const inherited = parent && (parent.first === id ? parent.xform : parent.inherited);
      if (inherited) compose(inherited, xform);
      for (let i = 0; i < 12; i++) if (!Number.isFinite(xform[i])) return null;
      const rootId = parent ? parent.rootId : id;
      const vehicleRootId = classId === 1 || classId === 9 ? id : parent?.vehicleRootId ?? 0;
      const e = { meta: null, rootId, vehicleRootId, inherited, id, parentId, classId, isPlayerPart, xform, mesh, first };
      cache.set(id, e);
      return e;
    }
    if (mod._playable_guest_read(registryVa, BUCKETS*4, ptr)) {
      for (let i = 0; i < BUCKETS; i++) {
        let node = words[i];
        while (node && visits++ < 16384 && read(node, 60)) {
          const id = u(0), mesh = u(4), meta = metadata(node);
          if (meta.generation === generation) break;
          meta.generation = generation;
          const { asset, isCockpit, hidden } = meta;
          node = u(0x38);
          if (!mesh || !asset || bucket(id) !== i) continue;
          const e = entity(id);
          if (!e || e.mesh !== mesh || e.meta) continue;
          e.meta = meta;
          const { classId, parentId, vehicleRootId, isPlayerPart, xform } = e;
          if (hidden) continue;
          // Publish only chassis with renderable descendants, including meshless roots.
          if (vehicleRootId) {
            const root = cache.get(vehicleRootId);
            // Helicopters share vehicle materials but have no car dashboard.
            // Keep them out of the replay v1 ground vehicle list.
            const group = root.classId === 9 ? aircraft : vehicles;
            if (!group.has(root.id))
              group.set(root.id, { id: root.id, xform: root.xform, isPlayer: root.isPlayerPart });
          }
          nodes.push(e);
          const part: HdEntity = { id, asset, classId, parentId, vehicleRootId, isPlayerPart, isCockpit, xform };
          if (classId === 51) {
            // Dropped objects can roll backwards or stop while still live.
            const ground = /^(moilspil|mfirespl|mcaltrop|mlndmine|mblox)\.geo$/.test(asset);
            if (ground || /^(mmgun|mmcannon|mrocket|mmortar|mwpmortr|mcluster|mbalfire)\.geo$/.test(asset)) {
              // Both guests recycle triggered mines with positive life.
              // Active drops hang from a meshless list head. The free list
              // instead chains the pooled meshes directly to one another.
              const root = cache.get(e.rootId);
              const pooled = ground && root.classId === 51 && root.mesh && root !== e;
              part.flight = pooled ? null : projectileFlight(id, ground);
            }
          }
          entities.push(part);
        }
      }
    }
    frameCapacity = Math.max(128, used/12 + 32);
    const subject = camera.subjectEntity ? entity(camera.subjectEntity) : null;
    const player = vehicles.get(subject?.vehicleRootId);
    if (player) player.isPlayer = true;
    return { entities, vehicleRoots: [...vehicles.values()], subject, cache, nodes, entity, aircraft };
  }

  // Both releases use the same component ABI (docs/specs/re/hud-state.md).
  // Never follow a missing wrapper, even if the low pages happen to be mapped.
  function pointer(base: number, offset = 0) {
    return base && !(base & 3) && read(base + offset, 4) ? u(0) : 0;
  }
  function stringAt(offset: number, limit: number) {
    let result = '';
    for (let i = 0; i < limit; i++) {
      const ch = data.getUint8(offset+i);
      if (!ch) break;
      if (ch < 32 || ch > 126) return '';
      result += String.fromCharCode(ch);
    }
    return result.trim();
  }
  function health(cur: number, max: number) {
    return max && max <= 1000000 && cur <= max ? { cur, max, pct: cur/max } : null;
  }
  function protection(body: number, compact?: false): Record<string, ReturnType<typeof health>> | null;
  function protection(body: number, compact: true): {armorPct: number, chassisPct: number} | null;
  function protection(body: number, compact = false) {
    if (!body || !read(body+0x138, 0x40)) return null;
    if (compact) {
      let armor = 0, chassis = 0, armorMax = 0, chassisMax = 0;
      for (let j = 0; j < 16; j += 4) {
        const a = u(j), c = u(j+16), am = u(j+32), cm = u(j+48);
        if (a > am || c > cm || am > 1000000 || cm > 1000000) return null;
        armor += a;
        armorMax += am;
        chassis += c;
        chassisMax += cm;
      }
      return armorMax && chassisMax ? { armorPct: armor/armorMax, chassisPct: chassis/chassisMax } : null;
    }
    const armor: Record<string, ReturnType<typeof health>> = {};
    let cur = 0, max = 0;
    for (const [i, name] of ['front','left','right','rear'].entries()) {
      const j = i*4;
      armor[name] = health(u(j), u(j+32));
      const facet = health(u(j+16), u(j+48));
      if (!armor[name] || !facet) return null;
      cur += facet.cur;
      max += facet.max;
    }
    armor.chassis = health(cur, max);
    return armor;
  }

  // The rack and its 76-byte records move between builds. Locate one mount
  // reference in writable memory and require a round trip through the rack's
  // owner, slot, and handle. Re-scan only if a cached rack is lost.
  function findWord<T>(value: number, check: (address: number) => T, sections?: number[][]) {
    if (!sections) {
      mod._playable_guest_info(ptr);
      sections = ranges(words[0], words[0]+words[1]);
    }
    for (const [start,end] of sections) {
      for (let lo = start; lo < end; lo += block) {
        const size = Math.min(block, end-lo);
        if (!mod._playable_guest_read(lo, size, ptr)) continue;
        for (let i = words.indexOf(value); i >= 0 && i < size/4; i = words.indexOf(value, i+1)) {
          const match = check(lo+i*4);
          if (match) return match;
        }
      }
    }
  }
  // Flame weapons bypass the class-51 projectile registry. Both games keep
  // a circular list of streams immediately after a 20-entry successor table.
  // The head rotates on allocation. Read it afresh, including for NPC shots.
  let flameHead: number | undefined;
  function findFlameHead(sections: number[][]) {
    return findWord(19, (addr: number) => {
      if (!read(addr-72,80)) return;
      for (let i = 0; i < 20; i++) if (u(i*4) !== (i+1)%20) return;
      return addr+8;
    }, sections) || 0;
  }
  function flameStreams() {
    const streams = [];
    const head = pointer(flameHead!);
    let record = head;
    for (let i = 0; record && i < 16; i++) {
      if (!read(record, 0x28)) break;
      const next = u(0), owner = u(8), count = u(20), start = u(24), end = u(28);
      if (u(4) && owner && u(36) < 3 && start < 20 && end < 20 &&
          count >= 2 && count <= 19 && (start+count-1)%20 === end) {
        // Each cross section is three world-space XYZ vertices. Only sample
        // the live arc, since unused slots retain old geometry after release.
        const points = [];
        for (let j = 0; j < count; j++) {
          if (!read(record+0x8c+36*((start+j)%20), 12)) break;
          const p = [f(0), f(4), f(8)];
          if (!p.every(Number.isFinite) || (j && distance(points[j-1],p) > 6)) break;
          points.push(p);
        }
        if (points.length >= 2) streams.push({ id: record, owner, points });
      }
      if (next === head) break;
      record = next;
    }
    return streams;
  }

  function findRack(id: number, mounts: number[]) {
    for (const mount of mounts) {
      if (!mount) continue;
      const rack = findWord(mount, (address: number) => {
        if (!read(address-8, 52)) return;
        const handle = u(0), owner = u(24), slot = u(28);
        if (handle >= 1024 || slot >= 7 || pointer(owner) !== id ||
            pointer(owner, 0xa8+slot*88) !== handle) return;
        return { owner, table: address-handle*76 };
      });
      if (rack) return rack;
    }
  }
  // A vehicle special can grant 10% more rounds than the GDF's nominal capacity.
  function fitsMagazine(capacity: number, ammo: number) {
    return capacity <= 100000 && ammo <= Math.floor(capacity * 11 / 10);
  }
  function armament(state: Vehicle, mounts: number[]) {
    const { owner, table } = state.rack!;
    if (!read(owner, 84) || u(0) !== state.id) return;
    const count = u(80), active = u(4);
    if (!count || count > 7) return;
    // The seven flags following the link list include the selected slot.
    // Read them before the scratch buffer is reused for individual mounts.
    const linkedSlots = [];
    for (let i = 0; i < count; i++) if (u(40 + i*4) === 1) linkedSlots.push(i);
    const weapons = [];
    let primaryWeapon, dropSlot;
    for (let slot = 0; slot < count; slot++) {
      const handle = pointer(owner, 0xa8+slot*88);
      if (handle >= 1024 || !read(table+handle*76, 44) || u(16) !== owner ||
          u(20) !== slot || !mounts.includes(u(0)) || !u(0)) continue;
      const mount = u(0), ammo = u(24), damage = u(8), durability = u(12), type = u(40);
      if (ammo > 100000 || type > 1024) continue;
      // GDF runtime records contain the display name, damage, durability
      // and magazine capacity. Match the loaded definition, not a loadout list.
      if (state.definitions === undefined) {
        state.definitions = durability && findWord(durability, (addr: number) => {
          if (!read(addr-100, 128) || u(96) !== damage || !fitsMagazine(u(124), ammo) || !stringAt(0,16)) return;
          // Caltrops and mines share damage and durability. Require
          // the inferred table to start at its first populated record.
          const start = addr-100-type*216;
          if (!read(start,16) || !stringAt(0,16)) return;
          if (read(start-216,16) && stringAt(0,16)) return;
          return start;
        }) || 0;
      }
      let { name, maxAmmo } = state.labels.get(type) ?? {};
      if (!name && state.definitions && read(state.definitions+216*type,128) &&
          u(96) === damage && u(100) === durability && fitsMagazine(u(124), ammo)) {
        name = stringAt(0,16).toUpperCase().replace(/^(\d+)CAL /, '$1 CAL ');
        maxAmmo = Math.max(ammo, u(124));
        if (name) state.labels.set(type, { name, maxAmmo });
      }
      const key = read(mount,8) && stringAt(0,8);
      if (!name) name = key as string;
      if (ammo && key && /^(goilslck|gfirdrop|gcaltrop|glandmin|gceracer|gblox)$/i.test(key))
        dropSlot ??= slot;
      if (!name) continue;

      const selected = slot === active;
      const firing = state.rounds.get(mount)! > ammo;
      state.rounds.set(mount, ammo);
      if (!slot) primaryWeapon = { name, ammo, maxAmmo, active: selected, firing };
      else weapons.push({ slot, name, ammo, maxAmmo, selected, firing });
    }
    return { primaryWeapon, weapons, dropSlot, linkedSlots };
  }

  let vehicle: Vehicle | null | undefined;
  function dashboard(id: number, roots: HdScene["vehicleRoots"], pos: ArrayLike<number>) {
    const body = pointer(id, 0x70), armor = protection(body);
    if (!armor || !read(body+0xe4, 0xbc)) return;
    const throttle = f(0), gear = 'PRND21'[u(32)], roof = u(0xa4);
    if (!gear || !(Math.abs(throttle) <= 1.01) || !read(body+0x3a8, 144)) return;
    const tires = [u(4), u(0), u(20), u(16)], engine = u(28), radar = u(140);
    const mounts = Array.from({length:7}, (_,i) => u(40+i*4));
    // Three special wrappers follow the seven mount pointers. They are
    // independent of the rack, including on vehicles without weapons.
    const specialMounts = [u(68), u(72), u(76)];
    const specials = [];
    for (const [slot, mount] of specialMounts.entries()) {
      if (!mount) continue;
      const component = pointer(mount, 0x70);
      if (!component || !read(component,20)) continue;
      const name = specialNames[u(0)], ammo = u(4);
      if (!name || ammo > 100 || !health(u(8),u(12))) continue;
      specials.push({ slot, name, ammo, active: u(16) === 1, broken: !u(8) });
    }
    if (vehicle?.body !== body || vehicle.id !== id) {
      vehicle = { body, id, roof: 0, rounds: new Map(), labels: new Map() };
    }
    // Destroying another car compacts both the owner and handle arrays
    // without moving our mounts. Revalidate and recover on that same tick.
    const flags = pointer(id,16), wrecked = !!(flags & 0x200);
    let loadout = vehicle.rack && armament(vehicle, mounts);
    if (!wrecked && !loadout?.primaryWeapon && !loadout?.weapons.length &&
        (vehicle.valid || !vehicle.mounts || mounts.some((m,i) => m !== vehicle!.mounts![i]) ||
         generation >= vehicle.retry!)) {
      vehicle.mounts = mounts;
      vehicle.retry = generation + 60;
      vehicle.rack = findRack(id, mounts);
      loadout = vehicle.rack && armament(vehicle, mounts);
    }
    vehicle.valid = !!(loadout?.primaryWeapon || loadout?.weapons.length);
    // The roof has a separate live pool and no HUD denominator. Use the
    // highest observed reading for this vehicle, including after repairs.
    if (roof <= 1000000) vehicle.roof = Math.max(roof, vehicle.roof);
    armor.top = health(roof, vehicle.roof);
    const wheels = tires.map((wrapper,i) => {
      const component = pointer(wrapper,0x70);
      const value = component && read(component+4,8) && health(u(0),u(4));
      const name = ['FL','FR','RL','RR'][i];
      return value ? { name, ...value, intact: value.cur > 0 } : { name };
    });
    const motor = pointer(engine,0x70);
    const rpm = motor && read(motor+28,4) && f(0) >= 0 && f(0) <= 20000 ? f(0) : undefined;
    const lock = pointer(pointer(pointer(radar,0x70),0x54));
    const team = (flags >>> 16) & 7;
    const radarBlips = [], enemies = [], wrecks = [];
    let target = null;
    for (const root of roots) {
      if (root.isPlayer || !read(root.id,0x74) || data.getUint16(8,true)) continue;
      if (u(16) & 0x200) {
        wrecks.push(root.id);
        continue;
      }
      const dx = root.xform[9]-pos[0], dz = root.xform[11]-pos[2];
      const other = (u(16) >>> 16) & 7, locked = lock === root.id;
      const kind = !team ? 'enemy' : !other ? 'neutral' : team === other ? 'ally' : 'enemy';
      radarBlips.push({ dx, dz, kind, locked });
      if (!locked && (dx*dx + dz*dz > 500*500 || enemies.length >= 16)) continue;
      const name = locked && stringAt(0,8);
      const zones = protection(u(0x70), true);
      const x = root.xform[9], y = root.xform[10], z = root.xform[11];
      if (zones && dx*dx + dz*dz <= 500*500) {
        if (enemies.length === 16) enemies.pop(); // reserve the lock
        enemies.push({ id: root.id, x, y, z, ...zones, kind, locked });
      }
      if (locked) {
        target = { id: lock, name, kind, distanceM: distance(pos,root.xform,0,9),
          bearingDeg: (Math.atan2(dx,dz)*180/Math.PI+360)%360,
          worldPos: [x,y,z], radius: 2.6, ...zones };
      }
    }
    // Keep optional equipment alongside the scene. The replay format
    // serializes the original telemetry record verbatim.
    const { dropSlot, linkedSlots, ...rack } = loadout ?? {};
    return { equipment: { specials, dropSlot, linkedSlots },
      telemetry: { armor, wheels, gear, rpm, throttle, target, radarBlips, enemies, wrecks, wrecked, ...rack } };
  }

  let last: {time: number, pos: ArrayLike<number>, speed: number, id: number} | null = null;
  let lastDiscoverFailMs = -Infinity;
  function extract(nowMs: number, missionPath = '', activeSmack = '', missionGen = 0): HdScene {
    // Loading a movie or level may grow WASM memory and detach old views.
    if (words?.buffer !== mod.HEAPU8.buffer) {
      words = new Uint32Array(mod.HEAPU8.buffer, ptr, block / 4);
      floats = new Float32Array(words.buffer, ptr, words.length);
      data = new DataView(words.buffer, ptr + block, 512);
    }
    const missionKey = missionPath ? `${missionGen}:${missionPath}` : '';
    if (mission !== missionKey) {
      mission = missionKey;
      vehicle = null;
      flameHead = undefined;
      names.clear();
      materials.reset();
      mapSurfaces.clear();
      cameraVa = registryVa = 0;
      alternatives.length = 0;
      last = null;
      lastDiscoverFailMs = -Infinity;
    }
    let camera = null, entities: HdEntity[] = [], vehicleRoots = [], subject, cache, nodes, entity, aircraft;
    if (missionPath && !activeSmack) {
      const cached = !!cameraVa;
      if (cached || nowMs - lastDiscoverFailMs >= 250 || nowMs < lastDiscoverFailMs) {
        for (let attempt = 0; attempt < (cached ? 2 : 1); attempt++) {
          if (!cameraVa) discover();
          camera = cameraVa ? cameraAt(cameraVa) : null;
          let score = cameraScore(camera);
          if (score < 7 && alternatives.length) {
            for (const va of alternatives) {
              const candidate = cameraAt(va);
              const cScore = cameraScore(candidate);
              if (cScore > score) {
                camera = candidate;
                cameraVa = va;
                score = cScore;
                if (score === 7) break;
              }
            }
          }
          if (camera && !worldEye(camera.eye)) {
            if (!registryVa || attempt) break;
            cameraVa = registryVa = 0;
            continue;
          }
          if (camera && !registryVa) discover();
          if (camera && registryVa) {
            ({ entities, vehicleRoots, subject, cache, nodes, entity, aircraft } = collect(camera));
            if (entities.length) break;
          }
          cameraVa = registryVa = 0;
        }
        if (!camera || camera.mode >= 16 || !worldEye(camera.eye) || !entities.length) {
          lastDiscoverFailMs = nowMs;
        } else {
          lastDiscoverFailMs = -Infinity;
        }
      }
    }
    const active3d = Boolean(!activeSmack && missionPath && camera?.usable &&
      camera.mode < 16 && entities.length >= 4 && worldEye(camera.eye));
    const playerPos = subject ? Array.from(subject.xform.subarray(9)) : camera?.eye ?? null;
    const forward = camera?.forward;
    const headingDeg = forward ? (Math.atan2(forward[0], forward[2])*180/Math.PI + 360) % 360 : 0;
    let speedMph = 0;
    const radarContacts = [];
    if (active3d && camera && nodes && cache && playerPos) {
      const dt = last ? nowMs - last.time : 0;
      if (last && dt > 0 && dt <= 1000 && last.id === camera.subjectEntity) {
        const meters = distance(last.pos, playerPos);
        const speed = meters * 2236.94 / dt;
        if (meters < 40 && speed < 350) {
          speedMph = last.speed + (speed - last.speed) * (1 - Math.exp(-dt/160));
        }
      }
      // Vehicle roots can be meshless. Report one contact per chain.
      const roots = new Set();
      for (const e of nodes) {
        if (e.isPlayerPart || radarContacts.length >= 48) continue;
        const root = cache.get(e.rootId);
        if (roots.has(root.id)) continue;
        roots.add(root.id);
        const dx = root.xform[9] - playerPos[0], dz = root.xform[11] - playerPos[2];
        if (dx*dx + dz*dz > 500*500) continue;
        const vehicle = root.classId === 1 || e.meta!.vehicle;
        const kind = vehicle ? 'vehicle' : e.meta!.projectile ? 'projectile' : 'structure';
        radarContacts.push({ dx, dz, kind });
      }
      last = { time: nowMs, pos: playerPos, speed: speedMph, id: camera.subjectEntity };
    } else last = null;
    const dash = active3d && subject?.classId === 1 ? dashboard(subject.id,vehicleRoots,playerPos!) : null;
    const extra = dash?.telemetry;
    // Nearby impacts and persistent muzzle cards say nothing about who fired.
    const firing = !!(extra?.primaryWeapon?.firing || extra?.weapons?.some(w => w.firing));
    const telemetry = { playerPos, speedMph, headingDeg, firing, radarContacts, ...extra };
    // Replay v1 hashes the enumerable telemetry and root records verbatim.
    // Carry presentation data alongside equipment across structured clone.
    const materialTelemetry = materials.update(nowMs, entities, vehicleRoots, entity!, aircraft!, camera!);
    for (const [key,value] of Object.entries(materialTelemetry))
      Object.defineProperty(telemetry,key,{ value, configurable:true });
    return { timestampMs: nowMs, active3d, mapOpen: active3d && mapVisible(), missionPath, missionGen, activeSmack, camera, entities, vehicleRoots,
      equipment: dash?.equipment,
      flames: active3d ? flameStreams() : [],
      telemetry, materialTelemetry };
  }
  return { extract };
}

// Pick the largest quaternion component near half turns, where the trace
// formula alone would divide by a nearly zero scalar component.
function quaternion(m: ArrayLike<number>) {
  const trace = m[0] + m[4] + m[8];
  const q = [0, 0, 0, 0];
  if (trace > 0) {
    q[0] = m[7] - m[5];
    q[1] = m[2] - m[6];
    q[2] = m[3] - m[1];
    q[3] = 1 + trace;
  } else {
    const i = m[0] > m[4] ? (m[0] > m[8] ? 0 : 2) : (m[4] > m[8] ? 1 : 2);
    const j = (i+1)%3, k = (i+2)%3;
    q[i] = 1 + 2*m[4*i] - trace;
    q[j] = m[3*i+j] + m[3*j+i];
    q[k] = m[3*i+k] + m[3*k+i];
    q[3] = m[3*k+j] - m[3*j+k];
  }
  const norm = Math.hypot(...q);
  return q.map(x => x/norm);
}

function slerp(a: number[], b: number[], t: number, out: number[] | Float64Array) {
  const dot = a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3];
  let l = 1-t, r = t;
  if (Math.abs(dot) < 0.9995) {
    const angle = Math.acos(Math.abs(dot)), sin = Math.sin(angle);
    l = Math.sin(l*angle)/sin;
    r = Math.sin(r*angle)/sin;
  }
  if (dot < 0) r = -r;
  const x = l*a[0]+r*b[0], y = l*a[1]+r*b[1], z = l*a[2]+r*b[2], w = l*a[3]+r*b[3];
  const s = 2/(x*x+y*y+z*z+w*w);
  out[0] = 1-s*(y*y+z*z);
  out[1] = s*(x*y-z*w);
  out[2] = s*(x*z+y*w);
  out[3] = s*(x*y+z*w);
  out[4] = 1-s*(x*x+z*z);
  out[5] = s*(y*z-x*w);
  out[6] = s*(x*z-y*w);
  out[7] = s*(y*z+x*w);
  out[8] = 1-s*(x*x+y*y);
}

const cameraRotation = (c: Camera) => quaternion([...c.right, ...c.up, ...c.forward]);

// Interpolate a cockpit attachment in the eye's coordinate system. World
// position lerp cuts through the cabin on sharp turns while the eye rotates.
function eyeOffset(camera: Camera, m: ArrayLike<number>) {
  const x = m[9]-camera.eye[0], y = m[10]-camera.eye[1], z = m[11]-camera.eye[2];
  const dot = (axis: ArrayLike<number>) => x*axis[0] + y*axis[1] + z*axis[2];
  return [dot(camera.right), dot(camera.up), dot(camera.forward)];
}

export function createSceneInterpolator(): SceneInterpolator {
  let current: HdScene | null = null, previous: HdScene | null = null, wall = 0, dt = 0;
  let matches: (Match | null)[] | null, view: number[][] | null;

  function push(frame: HdScene, wallMs: number) {
    if (frame.materialTelemetry)
      frame = { ...frame, telemetry:{ ...frame.telemetry, ...frame.materialTelemetry } };
    previous = current;
    current = frame;
    const gap = Math.min(120, Math.max(16, wallMs - wall));
    wall = wallMs;
    if (!previous || previous.missionPath !== frame.missionPath || previous.missionGen !== frame.missionGen ||
        frame.timestampMs < previous.timestampMs || previous.active3d !== frame.active3d || frame.active3d === false) {
      previous = null;
      dt = 0;
      return;
    }
    // Render the newest pair over the upcoming guest tick. A live rate
    // change takes effect immediately, independent of the last arrival gap.
    dt = frame.simPeriodMs || (dt ? dt + (gap-dt)*0.2 : gap);
    const a = previous.camera, b = frame.camera;
    view = a && b && a.mode === b.mode && distance(a.eye, b.eye) <= 40
      ? [cameraRotation(a), cameraRotation(b)] : null;
    // Do the ID join and matrix conversions once per simulation tick.
    const byId = new Map(previous.entities.map(e => [e.id, e]));
    matches = frame.entities.map(e => {
      const prior = byId.get(e.id);
      // A camera cut must not pull a new cockpit toward the old exterior
      // pose, even if the guest recycled a panel's entity ID.
      if (prior?.asset !== e.asset || prior?.matState?.generation !== e.matState?.generation ||
          prior?.matState?.rootId !== e.matState?.rootId || (e.isPlayerPart && !view)) return null;
      // A recycled round can respawn within the usual interpolation radius.
      if (e.flight && (!prior.flight || prior.flight.owner !== e.flight.owner ||
          prior.flight.age > e.flight.age || prior.flight.travel > e.flight.travel)) return null;
      const from = prior?.xform;
      if (!from || distance(from, e.xform, 9, 9) >= 40) return null;
      const local = e.isPlayerPart && e.isCockpit && b!.mode === 0
        ? [eyeOffset(a!, from), eyeOffset(b!, e.xform)] : null;
      return { from, matState:prior.matState, a: quaternion(from), b: quaternion(e.xform), local, travel: prior.flight?.travel };
    });
  }

  function sample(wallMs: number) {
    if (!previous || !current) return current;
    // Hold the newest pose when the next tick is late, never extrapolate.
    const t = Math.max(0, Math.min(1, (wallMs-wall)/dt));
    if (t >= 1) return current;
    let camera = current.camera;
    if (view) {
      const m: number[] = [];
      slerp(view[0], view[1], t, m);
      const eye = previous.camera!.eye.map((x,i) => x + t*(camera!.eye[i]-x));
      camera = { ...camera!, eye, right: m.slice(0,3), up: m.slice(3,6), forward: m.slice(6) };
    }
    const entities = current.entities.map((e,i) => {
      const match = matches![i];
      if (!match) return e;
      const { from, a, b } = match;
      const xform = new Float64Array(12);
      slerp(a, b, t, xform);
      if (match.local) {
        const [start, end] = match.local;
        const x = start[0]+t*(end[0]-start[0]), y = start[1]+t*(end[1]-start[1]);
        const z = start[2]+t*(end[2]-start[2]);
        for (let j = 0; j < 3; j++)
          xform[j+9] = camera!.eye[j]+camera!.right[j]*x+camera!.up[j]*y+camera!.forward[j]*z;
      } else {
        for (let j = 9; j < 12; j++) xform[j] = from[j] + t*(e.xform[j]-from[j]);
      }
      if (e.flight) {
        return { ...e, xform, flight: { ...e.flight, travel: match.travel! + t * (e.flight.travel - match.travel!) } };
      }
      if (match.matState && e.matState) {
        const a = match.matState.wheelSpinRad, b = e.matState.wheelSpinRad;
        const matState = Number.isFinite(a) && Number.isFinite(b)
          ? { ...match.matState, wheelSpinRad:a!+t*(b!-a!) } : match.matState;
        return { ...e, xform, matState };
      }
      return { ...e, xform };
    });
    let telemetry = current.telemetry;
    const p0 = previous.telemetry?.playerPos, p1 = telemetry?.playerPos;
    if (p0 && p1 && distance(p0, p1) < 40) {
      telemetry = {
        ...telemetry,
        playerPos: [
          p0[0] + t * (p1[0] - p0[0]),
          p0[1] + t * (p1[1] - p0[1]),
          p0[2] + t * (p1[2] - p0[2]),
        ],
      };
    }
    // Keep the sight and impact origins on the same tick as the rendered mesh.
    if (telemetry?.enemies?.length) {
      const prior = new Map(previous.telemetry?.enemies?.map(e => [e.id,e]));
      let target = telemetry.target;
      const enemies = telemetry.enemies.map(e => {
        const p = prior.get(e.id);
        if (!p || Math.hypot(e.x-p.x,e.y-p.y,e.z-p.z) >= 40) return e;
        const x = p.x+t*(e.x-p.x), y = p.y+t*(e.y-p.y), z = p.z+t*(e.z-p.z);
        if (target?.id === e.id) target = { ...target, worldPos: [x,y,z] };
        return { ...e, x, y, z };
      });
      telemetry = { ...telemetry, enemies, target };
    }
    return telemetry !== current.telemetry
      ? { ...current, camera, entities, telemetry }
      : { ...current, camera, entities };
  }
  return { push, sample, reset() { current = previous = null; wall = dt = 0; matches = view = null; } };
}

// The software and hardware paths share profiling markers. Only the software
// path flushes spans with camera->viewport between the last two cockpit passes.
// Match the call graph and argument shapes, never addresses or instruction bytes.
function rasterFunctions(pe: Discovery, decode: typeof import("../recomp/x86_decode.mts").decodeX86) {
  const bodies = new Map(pe.functions.map(fn => [fn.pc, fn]));
  const cache = new Map<GuestFunction, Instruction[]>();
  function instructions(fn: GuestFunction): Instruction[] {
    if (cache.has(fn)) return cache.get(fn)!;
    const out = [];
    for (const [lo, hi] of fn.ranges) {
      const section = pe.sections.find(s => lo >= s.va && hi <= s.va + s.data.length);
      if (!section) return [];
      for (let va = lo; va < hi;) {
        const ins = decode(section.data, va - section.va, va);
        out.push(ins);
        va += ins.size;
      }
    }
    cache.set(fn, out);
    return out;
  }
  const direct = (i: Instruction) => i?.mnemonic === 'call' && i.operands[0].kind === 'rel';
  const target = (i: Instruction) => {
    const operand = i.operands[0];
    if (operand.kind !== 'rel') throw new Error('Expected direct call');
    return operand.target;
  };
  const displacement = (i?: Instruction) => {
    const operand = i?.operands[1];
    return operand?.kind === 'mem' ? operand.disp : undefined;
  };
  const immediate = (i: Instruction) => {
    const operand = i.operands[0];
    return operand?.kind === 'imm' ? operand.value : undefined;
  };
  const cleanup = (i: Instruction, n: number) => i?.mnemonic === 'add' &&
    i.operands[0].kind === 'reg' && i.operands[0].r === 4 &&
    i.operands[1].kind === 'imm' && i.operands[1].value === n;
  const viewport = (i: Instruction) => i?.mnemonic === 'mov' && displacement(i) === 0x3c;
  const candidates = [];
  const walkers = [];
  for (const fn of pe.functions) {
    const size = fn.ranges.reduce((n, [lo, hi]) => n + hi - lo, 0);
    if (size < 300 || size > 1600) continue;
    let code;
    try { code = instructions(fn); } catch { continue; }
    walkers.push(code);
    const markers = code.filter((i, j) => direct(i) && code[j-1]?.mnemonic === 'push' &&
      code[j-1].operands[0].kind === 'imm' && cleanup(code[j+1], 4));
    for (const first of markers) {
      const group = markers.filter(i => target(i) === target(first));
      if (first !== group[0] || group.length !== 10) continue;
      const labels = group.map(i => immediate(code[code.indexOf(i)-1])!);
      if (!labels.every((v: number, j) => v === labels[0] - j*8)) continue;
      const before = (j: number) => code[code.indexOf(group[j])-3];
      const span = code.indexOf(before(7));
      if (!direct(before(7)) || !viewport(code[span-2]) || code[span-1].mnemonic !== 'push') continue;
      const [terrain, road, sort, cockpit] = [1,2,5,8].map(before);
      if (![terrain, road, sort, cockpit].every(direct)) continue;
      const land = instructions(bodies.get(target(terrain))!);
      // Terrain visibility predicate followed by the empty-land fallback
      // (clear the viewport and establish depth bounds for object sorting).
      const visible = land.filter((i, j) => direct(i) && cleanup(land[j+1], 4) &&
        land[j+2]?.mnemonic === 'test' && land[j+3]?.mnemonic === 'jcc' &&
        land.slice(j+4,j+10).some(viewport));
      const sorted = instructions(bodies.get(target(sort))!);
      // The sorter chooses between two five-argument polygon emitters.
      const emit = sorted.filter((i, j) => direct(i) && sorted[j-1]?.mnemonic === 'push' &&
        sorted[j-2]?.mnemonic === 'push' && cleanup(sorted[j+2], 20));
      if (visible.length !== 1 || emit.length !== 2) continue;
      // The road pass also loads parking lots and forecourts into the registry
      // on first sight. Without it they never reach the HD scene, so it stays.
      const selected = [visible[0], emit[1], cockpit].map(i => bodies.get(target(i)));
      if (new Set(selected).size === 3 && selected.every(value => !!value)) candidates.push(selected);
    }
  }
  if (candidates.length !== 1) return null;
  const selected = candidates[0];
  // Mesh walkers build temporary screen vertices before following the first
  // child (+0x64). Leave traversal and animation intact, bypass only the
  // shared polygon builder that reads the mesh (+0x5c).
  const builders = new Map();
  for (const code of walkers) {
    if (!code.some(i => direct(i) && target(i) === selected[1]!.pc)) continue;
    for (const [j, ins] of code.entries()) {
      if (!direct(ins) || !cleanup(code[j+1], 12) || displacement(code[j+2]) !== 0x64) continue;
      const builder = bodies.get(target(ins));
      if (builder?.entries.length === 1 && instructions(builder).slice(0, 6).some(i => displacement(i) === 0x5c))
        builders.set(builder, (builders.get(builder) || 0) + 1);
    }
  }
  if (builders.size === 1) {
    const [[builder, count]] = builders;
    if (count >= 4) selected.push(builder);
  }
  for (const fn of selected) {
    const returns = instructions(fn).filter(i => i.mnemonic === 'ret');
    if (fn.entries.length !== 1 || !returns.length || returns.some(i => immediate(i))) return null;
  }
  return selected;
}

// Split at existing function boundaries so the compiler routes cross-module
// calls through normal dispatch. Both modules are local to the BYO cache.
export function compileHdGuest(bytes: Uint8Array, pe: Discovery, compile: typeof import('../recomp/recomp_x86_wasm.mts').compilePe32ToWasm, decode: typeof import('../recomp/x86_decode.mts').decodeX86) {
  let functions;
  try { functions = rasterFunctions(pe, decode); } catch { functions = null; }
  if (!functions) return compile(bytes, pe);
  const raster = compile(bytes, { ...pe, functions });
  if (raster.stats.skippedFunctions) return compile(bytes, pe);
  const main = compile(bytes, { ...pe, functions: pe.functions.filter(f => !functions.includes(f)) });
  main.stats.rasterWasm = raster.wasmBytes;
  main.stats.compiledFunctions += functions.length;
  return main;
}

export async function linkHdRaster(mod: RuntimeModule, env: WebAssembly.ModuleImports, bytes: Uint8Array) {
  const { instance } = await WebAssembly.instantiate(bytes, { env });
  const slot = mod.wasmTable.grow(2);
  mod.wasmTable.set(slot, instance.exports.has_target);
  mod.wasmTable.set(slot + 1, instance.exports.call_pc);
  mod._playable_register_raster(slot, slot + 1);
}
