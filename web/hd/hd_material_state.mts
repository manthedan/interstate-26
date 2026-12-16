import type { MatState, HdEntity, Camera, HdScene, MaterialTelemetry } from '../../types/hd';
type Root = HdScene["vehicleRoots"][number]
type Reader = {
  entity(id: number): {id: number, first: number, classId: number, xform: Float64Array, parentId: number, vehicleRootId: number} | null
  fs: RuntimeModule["FS"]
  read(address: number, size: number): number | false
  u(offset: number): number
  f(offset: number): number
  pointer(base: number, offset?: number): number
  stringAt(address: number, limit?: number): string
  protection(body: number): Record<string, {pct: number} | null> | null
  bucket(id: number): number
  heads(address: number, visit: (node: number, index: number) => void): void
}

import { parseZfs } from './i76_assets.mts';

const dot = (a: ArrayLike<number>,b: ArrayLike<number>,j = 0) => a[0]*b[j] + a[1]*b[j+1] + a[2]*b[j+2];
const xyz = (fn: (i: number) => number) => [fn(0), fn(1), fn(2)];
const clamp = (x: number) => Math.max(-1, Math.min(1,x));
const effect = /^x1_(cars1|fire[12]|flht1|smbk1|carx1|gasx1|bldx[12]|mine1|gren1|clst1|msl[bcg]1|whph1)\.geo$/;
const panel = /bdy([fmbt])\.geo$/;
const paintName = /^(\d)([a-z]{2})\d\w{4}\.tmt$/;
const decoder = new TextDecoder();
function field(bytes: Uint8Array, offset: number, length: number) {
  return decoder.decode(bytes.subarray(offset,offset+length)).split('\0')[0].toLowerCase();
}

// A class-1 entity's eight-character name is the actual configuration key.
// In Melee the game writes the chosen car and AI loadouts to the overlay
// before spawning vehscn and nvcl*. Mission cars can live in the archive.
function configurations(fs: RuntimeModule["FS"]) {
  // Build the index once at worker setup, outside the simulation tick.
  // MEMFS already owns the archive. Avoid copying tens of megabytes.
  let archive: ReturnType<typeof parseZfs> | undefined;
  if (fs?.lookupPath && fs.analyzePath?.('/assets').exists) {
    const zfs = fs.readdir('/assets').find(x => /\.zfs$/i.test(x));
    const contents = zfs && fs.lookupPath('/assets/'+zfs).node.contents;
    if (contents) archive = parseZfs(contents);
  }
  const cache = new Map();
  function file(dir: string, name: string) {
    try {
      const entry = fs.readdir(dir).find(x => x.toLowerCase() === name);
      return entry && fs.readFile(dir+'/'+entry);
    } catch { return null; }
  }
  function lookup(vcfName: string) {
    if (!fs) return {};
    if (cache.has(vcfName)) return cache.get(vcfName);
    let bytes;
    for (const dir of ['/overlay/addon','/overlay/ADDON','/overlay/NVCL','/overlay/nvcl',
      '/overlay','/assets/addon','/assets/ADDON','/assets']) {
      bytes = file(dir,vcfName);
      if (bytes) break;
    }
    bytes ||= archive?.getBytes(vcfName);
    const state: MatState = {};
    if (bytes && field(bytes,0,4) === 'bwd2' && field(bytes,20,4) === 'vcfc') {
      // Generated melee configurations exist only in the worker overlay.
      const vdf = field(bytes,44,13);
      if (/^[\w-]{1,8}\.vdf$/.test(vdf)) state.vdfName = vdf;
      const name = field(bytes,57,13);
      if (/^[\w-]{1,8}\.vtf$/.test(name)) {
        state.vtfName = name;
        // Distant or hidden panels can lack live bindings. Read the
        // authored paint slot until a registry observation supersedes it.
        const vtf = archive?.getBytes(name);
        if (vtf && field(vtf,20,4) === 'vtfc') {
          const paint = paintName.exec(field(vtf,57,13));
          if (paint) {
            state.scheme = Number(paint[1]);
            state.family = paint[2];
          }
        }
      }
    }
    cache.set(vcfName,state);
    return state;
  }
  return { lookup, reset: () => cache.clear() };
}

// The material registry uses the same bucket permutation as the mesh
// registry, but XORs the entity with a case-folded hash of the slot name.
function materialKey(id: number, slot: string) {
  let hash = 0;
  for (let i=0; i<slot.length; i++) hash = (hash << 1) ^ (slot.charCodeAt(i) & 0xdf);
  return id ^ hash;
}

export function createMaterialState({ fs, read, u, f, pointer, stringAt, protection, bucket, heads }: Omit<Reader, "entity">) {
  const configs = configurations(fs);
  const votes = new Map(), metadata = new Map();
  let registry = 0, wheels = new Map(), sources = new Map(), owners = new Map();
  let previousTime: number | undefined, serial = 0, history = new Map();

  function reset() {
    registry = serial = 0;
    previousTime = undefined;
    votes.clear(); metadata.clear(); configs.reset();
    wheels.clear(); sources.clear(); owners.clear(); history.clear();
  }
  function discover(slot: number, node: number, start: number, end: number) {
    if (registry || !read(node,68) || !u(0) || !u(48)) return registry;
    const name = stringAt(20,16);
    if (!/\.(map|tmt)$/i.test(name)) return;
    const table = slot - 4*bucket(materialKey(u(0),name));
    if (table < start || table+2029*4 > end) return;
    if (votes.has(table) && votes.get(table) !== slot) registry = table;
    votes.set(table,slot);
    return registry;
  }

  // Each instance holds up to three already-strided offsets (+24h,
  // +28h, +2ch) into its descriptor (+30h). Preserve each virtual face:
  // e.g. a side hit can advance only the left and top slots of a panel.
  function bindings(parts: Map<number, HdEntity>) {
    const result = new Map();
    if (!registry) return result;
    let budget = 8192;
    heads(registry, (node: number,index: number) => {
      while (node && --budget > 0 && read(node,68)) {
        const id = u(0), desc = u(48), frame = u(36), rowOffset = u(40);
        const next = u(64), key = node;
        node = next;
        if (!parts.has(id) || !desc) continue;
        let meta = metadata.get(key);
        if (meta?.id !== id || meta.desc !== desc || meta.first !== u(20) || meta.second !== u(24)) {
          const slot = stringAt(20,16).toLowerCase(), first = u(20), second = u(24);
          if (bucket(materialKey(id,slot)) !== index || !read(desc,48)) continue;
          const name = stringAt(0,16).toLowerCase(), count = u(32), rows = u(28) === 2 ? u(36) : 1;
          const paint = paintName.exec(name);
          if (!(count && count <= 512 && rows && rows <= 128)) continue;
          meta = { id, desc, first, second, slot, count, rows, paint, fps:f(20) };
          if (metadata.size >= 8192) metadata.clear();
          metadata.set(key,meta);
        }
        if (frame >= meta.count || rowOffset % meta.count || rowOffset >= meta.rows*meta.count) continue;
        if (!meta.paint && !meta.slot.endsWith('.tmt')) continue;
        let group = result.get(id);
        if (!group) result.set(id,group = {});
        if (meta.paint) {
          group.family = meta.paint[2];
          group.scheme = Number(meta.paint[1]);
          (group.slots ??= {})[meta.slot] = { tmtFrame:frame, tmtRow:rowOffset/meta.count };
          group.damageTier = Math.max(group.damageTier ?? 0,frame);
        } else {
          group.tmtFrame = frame;
          group.tmtRow = rowOffset/meta.count;
          if (meta.fps > 0 && meta.fps <= 120) group.duration = 1000*meta.count/meta.fps;
        }
      }
    });
    return result;
  }

  function updateWheels(dt: number,cars: Map<number, { root: Root, state: MatState, body: number }>,aircraft: Map<number, Root>,parts: Map<number, HdEntity>,entity: Reader["entity"],telemetry: MaterialTelemetry) {
    const nextWheels = new Map();
    const { wheelContacts } = telemetry;
    let steering = 0, fronts = 0;
    for (const {root,state,body} of cars.values()) {
      if (!body || aircraft.has(root.id) || !read(body+0x3a8,24)) continue;
      const wrappers = Array.from({length:6},(_,i)=>u(i*4));
      for (const [slot,wrapper] of wrappers.entries()) {
        if (!wrapper) continue;
        const mount = entity(wrapper);
        // F1 hides the wheel mesh but retains both live transforms.
        const wheel = mount && entity(mount.first);
        if (wheel?.classId !== 62 || wheel.vehicleRootId !== root.id || wheel.parentId !== wrapper) continue;
        const component = pointer(wrapper,112);
        if (!component || !read(component,136)) continue;
        const radius = f(28), speed = f(32), grounded = !u(64), animation = u(132);
        if (!(radius > 0.05 && radius < 3 && Math.abs(speed) < 200)) continue;
        const x = wheel.xform, dir = xyz(i=>x[i+6]);
        const axle = slot < 2 ? 'front' : 'rear', side = slot%2 ? 'left' : 'right';
        if (root.isPlayer && axle === 'front') {
          steering += Math.atan2(dot(dir,root.xform),dot(dir,root.xform,6));
          fronts++;
        }
        // Entity origins are outside the rim. Guest bounds store the hub
        // offset at +0x84, including the mirrored left/right displacement.
        const offset = read(wheel.id+132,12) ? [f(0),f(4),f(8)] : [];
        const center = offset.length && offset.every(v=>Math.abs(v)<4)
          ? xyz(i=>x[9+i]+offset[0]*x[i]+offset[1]*x[i+3]+offset[2]*dir[i])
          : xyz(i=>mount!.xform[9+i]);
        const pos = xyz(i=>center[i]-radius*x[i+3]);
        let prev = wheels.get(wheel.id);
        const asset = parts.get(wheel.id)?.asset ?? prev?.asset;
        const delta = prev && xyz(i=>center[i]-prev.center[i]);
        if (prev && ((prev.asset && prev.asset !== asset) || prev.component !== component || prev.root !== root.id || prev.animation !== animation ||
            prev.radius !== radius || dt>1000 || Math.hypot(...delta)>Math.min(40,1+dt*0.16))) prev = null;
        const travel = prev && dt>0 ? dot(delta,dir) : 0;
        // The guest callback stops below 0.1 mph and selects blur rows
        // above 10 and 25 mph. +84h points at its twelve-frame clock.
        const locked = Math.abs(speed) <= 0.044704;
        const spin = (prev?.spin ?? 0) + (locked ? 0 : travel/radius);
        const generation = prev?.generation ?? ++serial;
        nextWheels.set(wheel.id,{ center, spin, asset, component, animation, radius, generation, root:root.id });
        const lateral = prev && dt>0 ? dot(delta,x)*1000/dt : 0;
        const slip = grounded ? Math.min(1,Math.hypot(lateral,locked && dt>0 ? travel*1000/dt : 0)/5) : 0;
        const speedMph = Math.abs(speed)/0.44704;
        wheelContacts.push({ rootId:root.id, entityId:wheel.id, isPlayer:root.isPlayer, side, axle,
          pos, dir, speedMph, slip, grounded, radius });
        const part = parts.get(wheel.id);
        if (!part) continue;
        const phase = animation && read(animation,16) && u(8) === 12 && u(12)<12 ? u(12) : null;
        const tmtFrame = phase ?? ((Math.floor(spin*6/Math.PI)%12)+12)%12;
        part.matState = { ...state, generation, wheelSpinRad:spin, tmtFrame,
          tmtRow:speedMph>25 ? 2 : speedMph>10 ? 1 : 0 };
      }
    }
    if (fronts) telemetry.steeringNorm = clamp(steering/fronts/(11.56*Math.PI/180));

    wheels = nextWheels;
  }

  function update(now: number, entities: HdEntity[], roots: Root[], entity: Reader["entity"], aircraft: Map<number, Root>, camera: Camera | undefined): MaterialTelemetry {
    if (now < previousTime!) {
      wheels.clear(); sources.clear(); owners.clear(); history.clear(); serial = 0;
    }
    const dt = now - previousTime!;
    previousTime = now;
    const cars = new Map(), parts = new Map();
    const telemetry: MaterialTelemetry = { wheelContacts:[] };
    const nextSources = new Map(), nextOwners = new Map();
    for (const root of aircraft?.size ? [...roots,...aircraft.values()] : roots) {
      if (!read(root.id,116)) continue;
      const body = u(112), name = stringAt(0,8).toLowerCase(), wrecked = !!(u(16)&512);
      const state: MatState = { rootId:root.id };
      if (/^[\w-]{1,8}$/.test(name)) {
        state.vcfName = name+'.vcf';
        Object.assign(state,configs.lookup(state.vcfName));
      }
      const armor = aircraft.has(root.id) ? null : protection(body);
      const prior = history.get(root.id);
      const same = prior?.body === body && prior.state.vcfName === state.vcfName;
      if (same && prior.state.family) {
        state.family = prior.state.family;
        state.scheme = prior.state.scheme;
      }
      const wreckTime = wrecked ? (same && prior.wrecked ? prior.wreckTime : now) : null;
      cars.set(root.id,{ root, state, armor, wrecked, body, wreckTime,
        panels:same ? prior.panels : new Map() });
      if (root.isPlayer) {
        const x = root.xform;
        telemetry.chassisHeadingDeg = (Math.atan2(x[6],x[8])*180/Math.PI+360)%360;
        telemetry.cockpitMirrorPose = { eye:camera!.mode === 0 ? camera!.eye : xyz(i=>x[9+i]+1.25*x[3+i]+0.25*x[6+i]),
          dir:xyz(i=>-x[6+i]), up:xyz(i=>x[3+i]), fovDeg:60 };
      }
    }
    for (const e of entities) if (e.vehicleRootId || effect.test(e.asset)) parts.set(e.id,e);
    const live = parts.size ? bindings(parts) : new Map();
    for (const [id,b] of live) {
      const car = cars.get(parts.get(id).vehicleRootId);
      if (car && b.family && panel.test(parts.get(id).asset)) {
        car.state.family = b.family;
        car.state.scheme = b.scheme;
      }
    }

    updateWheels(dt,cars,aircraft,parts,entity,telemetry);

    for (const e of entities) {
      const car = cars.get(e.vehicleRootId), binding = live.get(e.id);
      if (effect.test(e.asset)) {
        // Class 52 stores the source entity after its eight-byte effect
        // name and time. Secondary cards are recycled repeatedly by one
        // wreck. A looping TMT must never restart that event's fire budget.
        const component = e.classId === 52 ? pointer(e.id,112) : 0;
        const deadline = pointer(component,8);
        const owner = car ?? cars.get(pointer(component,12));
        const anchored = !!car?.wrecked && /^x1_(fire[12]|flht1|smbk1)\./.test(e.asset);
        const rootId = owner?.root.id ?? e.vehicleRootId;
        let prior = sources.get(e.id);
        if (prior?.asset !== e.asset || prior.root !== rootId || prior.component !== component ||
            prior.deadline !== deadline) prior = null;
        const start = prior?.start ?? now;
        const sourceAgeMs = now-start;
        const eventAge = owner?.wrecked ? now-owner.wreckTime : sourceAgeMs;
        const expired = !anchored && (sourceAgeMs >= Math.min(2000,binding?.duration ?? 1200) ||
          (e.asset === 'x1_cars1.geo' && eventAge >= 1200));
        const generation = prior?.generation ?? ++serial;
        nextSources.set(e.id,{ asset:e.asset, start, root:rootId, component, deadline, generation });
        e.matState = { rootId, generation, sourceAgeMs, expired, anchored, active:!expired,
          tmtRow:binding?.tmtRow, tmtFrame:binding?.tmtFrame };
      } else if (car && !e.matState) {
        const state = e.matState = { ...car.state };
        if (binding?.tmtFrame != null) {
          state.tmtFrame = binding.tmtFrame;
          state.tmtRow = binding.tmtRow;
        }
        const zone = panel.exec(e.asset)?.[1];
        if (zone) {
          const a = car.armor;
          if (a) state.armorPct = { front:a.front.pct, left:a.left.pct, right:a.right.pct, rear:a.rear.pct };
          const pct = a && ({ f:a.front.pct, m:Math.min(a.left.pct,a.right.pct), b:a.rear.pct, t:a.chassis.pct })[zone];
          const tier = pct == null ? undefined : Math.min(3,Math.floor((1-pct)*4));
          state.damageTier = binding?.damageTier ?? tier;
          state.slots = binding?.slots;
          if (state.damageTier != null) {
            state.tmtFrame = state.damageTier;
            state.tmtRow = 0;
          }
          car.panels.set(e.asset.slice(0,2)+zone,state);
          nextOwners.set(e.id,state);
        }
      } else if (e.classId === 53 && panel.test(e.asset)) {
        let state = owners.get(e.id);
        // The guest can also allocate a fresh fragment. Match only an
        // unambiguous nearby wreck with this body family and panel.
        if (!state && /^..c./.test(e.asset)) {
          const key = e.asset.slice(0,2)+e.asset[7];
          for (const candidate of cars.values()) {
            if (!candidate.wrecked || !candidate.panels.has(key)) continue;
            const m = candidate.root.xform, x = e.xform;
            if (Math.hypot(m[9]-x[9],m[10]-x[10],m[11]-x[11]) > 8) continue;
            if (state) { state = null; break; }
            state = candidate.panels.get(key);
          }
        }
        if (state) {
          e.matState = state;
          nextOwners.set(e.id,state);
        }
      }
    }
    history = cars;
    sources = nextSources; owners = nextOwners;
    return telemetry;
  }
  return { reset, discover, update };
}
