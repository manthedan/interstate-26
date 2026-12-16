import type { HdEntity, HdTelemetry, Camera, HdScene, Terrain, Light, TireEvent, VfxSystem } from '../../types/hd';
type Particle = { type: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, age: number, life: number, radius: number, seed: number, floor?: number }
type Effect = { name: string, retired?: boolean, start?: number, next: number, burst?: { x: number, y: number, z: number, start: number, remaining: number, detonated: boolean } }

// One bounded stream for both backends. Coordinates remain doubles until upload.
// tint = normalized age, radius, noise seed, type. Normal carries velocity.
export const FX = {
  dust: 0,
  exhaust: 1,
  trail: 2,
  diesel: 3,
  dirt: 4,
  fire: 5,
  core: 6,
  muzzle: 7,
  ring: 8,
  spark: 9,
  tracer: 10,
  jet: 11,
};
const blast = /^x1_(carx1|gasx1|bldx[12]|mine1|gren1|clst1|msl[bcg]1|whph1)$/;
const flameDuration = 1.05, plumeDuration = 2.5;
const plume = /^x1_(fire[12]|flht1|smbk1|cars1)$/;
const rocket = /^(mrocket|mmortar|mwpmortr|mcluster|mbalfire)$/;
const impact = /^x1_bul[cbg]1$/;
const muzzle = /_muz[fs]/;
const shot = /trac|_bul|bullet/;
const corners = [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1];
const random = Math.random;
const spread = (s: number) => (random() * 2 - 1) * s;

export function createVfx(): VfxSystem {
  const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const capacity = 1536;
  const vertices = new Float32Array(capacity * 72);
  const tracers: Particle[] = [];
  const pool: Particle[] = [],
    sources = new Map(),
    vehicles = new Map(),
    wrecks = new Map(),
    bursts = new Set<NonNullable<Effect["burst"]>>(),
    explosions: VfxSystem["explosions"] = [];
  const cards = new Set<HdEntity>();
  const contacts = new Map();
  let hasTireEvents = false;
  let mission: string | undefined, generation: number | undefined, combat: { hit?: {id: number, delta: number, locked: boolean}, destroyed?: number } = {};
  let cursor = 0,
    time = 0,
    credit = 0,
    light: Light | null | undefined,
    kick = 0,
    shake = 0,
    widen = 0;

  function emit(type: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, radius: number, floor = 0) {
    const p = (pool[cursor] ??= {} as Particle);
    cursor = (cursor + 1) % capacity;
    Object.assign(p, { type, x, y, z, vx, vy, vz, life, radius, floor, age: 0, seed: random() * 90 });
  }
  function sparks(x: number, y: number, z: number, n: number, floor: number) {
    for (let i = 0; i < n; i++) {
      const a = random() * 6.283,
        v = 4 + random() * 16;
      emit(
        FX.spark,
        x,
        y,
        z,
        Math.cos(a) * v,
        spread(9) + 5,
        Math.sin(a) * v,
        0.55 + random() * 0.75,
        0.044,
        floor,
      );
    }
  }
  function explode(x: number, y: number, z: number, floor: number, eye: ArrayLike<number>) {
    explosions.push({ x, y: y + 1, z, age: 0 });
    const distance = Math.hypot(x - eye[0], y - eye[1], z - eye[2]);
    shake = Math.max(shake, 1 - distance / 80);
    emit(FX.ring, x, floor + 0.28, z, 0, 0, 0, 0.68, 13);
    for (let i = 0; i < 14; i++) {
      const a = i * 2.4,
        v = 1 + random() * 4;
      emit(
        FX.fire,
        x + Math.cos(a) * 0.6,
        y + random() * 1.5,
        z + Math.sin(a) * 0.6,
        Math.cos(a) * v,
        1 + random() * 6,
        Math.sin(a) * v,
        1.4 + random() * 0.8,
        1.5 + random() * 1.7,
      );
    }
    emit(FX.core, x, y + 0.65, z, 0, 1, 0, 0.32, 2.6);
    sparks(x, y, z, 20, floor);
  }
  // Nearby cards arrive in waves and then drift apart. Bind once at first
  // sight, sharing one detonation and a finite plume budget across the wave.
  function blastCard(source: Effect, e: HdEntity, x: number, y: number, z: number, terrain: Terrain | null | undefined, camera: Camera) {
    if (source.retired) return;
    const state = e.matState;
    const age = Number.isFinite(state?.sourceAgeMs) ? state!.sourceAgeMs! / 1000 : 0;
    source.start = Math.min(source.start ?? time, time - age);
    if (state?.expired || time - source.start >= plumeDuration) {
      source.retired = true;
      return;
    }
    const detonation = blast.test(source.name);
    if (!source.burst) {
      // Coalesce duplicate flashes only at the same origin. Separate nearby
      // explosions can each have a wider wave of delayed smoke cards.
      const radius = detonation ? 1 : 10;
      const windowSec = detonation ? 0.1 : 1.25;
      for (const b of bursts) {
        if (Math.abs(b.start - source.start) <= windowSec && Math.hypot(x - b.x, y - b.y, z - b.z) < radius) {
          source.burst = b;
          break;
        }
      }
      if (!source.burst) {
        source.burst = { x, y, z, start: source.start, remaining: 72, detonated: false };
        bursts.add(source.burst);
      }
    }
    const b = source.burst;
    const elapsed = time - Math.min(source.start, b.start);
    if (detonation) {
      if (!b.detonated && elapsed < flameDuration) {
        explode(x, y, z, terrain?.heightAt(x, z) ?? y, camera.eye);
        b.detonated = true;
      }
      source.retired = true;
      return;
    }
    if (elapsed >= plumeDuration || !b.remaining) {
      source.retired = true;
      return;
    }
    if (time < source.next) return;
    const hot = elapsed < flameDuration && source.name !== 'x1_smbk1';
    if (hot) {
      emit(FX.fire, x + spread(0.45), y, z + spread(0.45), spread(0.7),
        1 + random(), spread(0.7), 0.65, 1.15);
      b.remaining--;
    }
    if (b.remaining) {
      // A fire column needs rising soot. Drifting car cards already carry
      // the motion of the blast, so give those a smaller, slower puff.
      const drift = source.name === 'x1_cars1';
      emit(FX.diesel, x, y + (drift ? 0 : 1.2), z, 0.45 + spread(0.3),
        (drift ? 1.2 : 3.6) + random(), spread(0.35),
        Math.min(drift ? 1.1 : 2, plumeDuration - elapsed), (drift ? 1.6 : 2.8) - 0.35 * elapsed);
      b.remaining--;
    }
    source.next = time + 0.2 + elapsed * 0.12;
  }
  function smolder(x: number, y: number, z: number) {
    emit(FX.diesel, x, y + 0.25, z, 0.32 + spread(0.2), 0.9 + random() * 0.45,
      spread(0.25), 2.2, 1.05);
    emit(FX.fire, x + spread(0.22), y, z + spread(0.22), spread(0.25),
      0.6 + random() * 0.45, spread(0.25), 0.52, 0.54);
  }
  function wreckEffects(roots: HdScene["vehicleRoots"], t: HdTelemetry, terrain: Terrain | null | undefined) {
    for (const track of wrecks.values()) track.seen = false;
    for (const root of roots ?? []) {
      if (!(root.wrecked ?? (root.isPlayer ? t?.wrecked : t?.wrecks?.includes(root.id)))) continue;
      const m = root.xform;
      const x = m[9], y = m[10], z = m[11];
      const ground = terrain?.heightAt(x, z);
      const floor = Number.isFinite(ground) ? ground : y;
      if (root.grounded === false || Math.abs(y - floor!) > 1.6) continue;
      const track = wrecks.get(root.id) ?? { next: time };
      track.seen = true;
      wrecks.set(root.id, track);
      if (time < track.next) continue;
      smolder(x + m[6] * 0.95, Math.max(floor!, y) + 0.35, z + m[8] * 0.95);
      track.next = time + 0.18;
    }
    for (const [id, track] of wrecks) if (!track.seen) wrecks.delete(id);
  }
  function flash(x: number, y: number, z: number, dx: number, dy: number, dz: number, camera: Camera) {
    const cockpit = camera?.mode === 0;
    const eye = camera?.eye;
    const fwd = camera?.forward;
    let camDist = Infinity, inFace = false;
    if (eye) {
      const rx = x - eye[0], ry = y - eye[1], rz = z - eye[2];
      camDist = Math.hypot(rx, ry, rz);
      const align = fwd && camDist > 0.001
        ? (rx * fwd[0] + ry * fwd[1] + rz * fwd[2]) / camDist
        : 0;
      inFace = camDist < (cockpit ? 2.5 : 1.7) || (cockpit && camDist < 3.4 && align > 0.86);
    }
    if (!inFace) {
      emit(FX.muzzle, x, y, z, dx, dy, dz, cockpit ? 0.065 : 0.085, cockpit ? 0.13 : 0.42);
      if (!cockpit) emit(FX.exhaust, x, y, z, dx, 1, dz, 0.55, 0.48);
    }
  }
  function dust(x: number, y: number, z: number, dx: number, dz: number, exhaust = false) {
    const across = random() > 0.5 ? 0.8 : -0.8;
    emit(
      exhaust ? FX.exhaust : FX.dust,
      x - 2 * dx + dz * across,
      y + 0.15,
      z - 2 * dz - dx * across,
      spread(1.5) - dx,
      random() * 1.2,
      spread(1.5) - dz,
      exhaust ? 1.1 : 1.65,
      exhaust ? 0.81 : 1.72,
    );
  }
  function tirePuff({ pos, vel, surface, intensity, isSkidSmoke }: TireEvent) {
    const strength = Math.min(1, intensity ?? 1);
    if (!(strength > 0)) return;
    const hard = surface === 'asphalt' || surface === 'lot';
    if (hard && !isSkidSmoke) return;
    // The trail shader gives neutral gray smoke without exhaust's orange glow.
    emit(isSkidSmoke ? FX.trail : FX.dust, pos[0], pos[1], pos[2],
      vel[0], vel[1], vel[2], isSkidSmoke ? 1.2 : 1.65,
      (isSkidSmoke ? 1.1 : 1.72) * (0.35 + 0.65 * strength));
  }
  function vehicle(id: number, t: ArrayLike<number>, now: number) {
    if (hasTireEvents) return;
    const track = vehicles.get(id);
    if (!track) {
      vehicles.set(id, { x: t[9], z: t[11], time: now, last: now });
      return;
    }
    const dx = t[9] - track.x,
      dz = t[11] - track.z,
      d = Math.hypot(dx, dz),
      elapsed = now - track.time;
    if (
      elapsed > 0 &&
      elapsed < 250 &&
      d < 40 &&
      d / elapsed > (6 * 0.44704) / 1000 &&
      now - track.last >= 50
    ) {
      dust(t[9], t[10], t[11], dx / d, dz / d);
      track.last = now;
    }
    track.x = t[9];
    track.z = t[11];
    track.time = now;
  }
  function advance(dt: number) {
    time += dt;
    for (const b of bursts) if (time - b.start >= plumeDuration) bursts.delete(b);
    kick *= Math.exp(-24 * dt);
    shake *= Math.exp(-6 * dt);
    if (light && time >= light.until) light = null;
    for (let i = explosions.length - 1; i >= 0; i--)
      if ((explosions[i].age += dt) >= 1) explosions.splice(i, 1);
    for (const p of pool) {
      if (p.age >= p.life || (p.age += dt) >= p.life) continue;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.type === FX.spark) {
        p.vy -= 18 * dt;
        if (p.y < p.floor! && p.vy < 0) {
          p.y = p.floor!;
          p.vy *= -0.47;
          p.vx *= 0.63;
          p.vz *= 0.63;
        }
      } else if (p.type === FX.fire || p.type === FX.dirt) {
        const drag = Math.exp(-3 * dt);
        p.vx *= drag;
        p.vz *= drag;
        if (p.type === FX.dirt) p.vy *= drag;
      }
    }
  }
  function damageEffects(t: HdTelemetry, roots: HdScene["vehicleRoots"], terrain: Terrain | null | undefined) {
    // Both the HUD and particle stream consume this one health comparison.
    // A vanished lock by itself is not a death (cycling, range, occlusion).
    combat = {};
    for (const track of contacts.values()) track.seen = false;
    for (const e of t?.enemies ?? []) {
      const { id, x, y, z, armorPct, chassisPct, locked } = e;
      if (!Number.isFinite(armorPct)) continue;
      const old = contacts.get(id);
      const delta = Math.max(old?.armorPct - armorPct!, (old?.chassisPct ?? 1) - (chassisPct ?? 1));
      if (e.kind === 'enemy' && delta > 0) {
        if (!combat.hit || locked || (!combat.hit.locked && delta > combat.hit.delta))
          combat.hit = { id, delta, locked };
        if (delta > 0.002) {
          sparks(x, y + 1.1, z, 14, terrain?.heightAt(x, z) ?? y);
          emit(FX.core, x, y + 1.1, z, 0, 0.6, 0, 0.14, 1.55);
        }
      }
      let next = old?.next ?? time;
      if (armorPct! < 0.65 && time >= next) {
        const hot = armorPct! < 0.3;
        const m = roots?.find(r => r.id === id)?.xform;
        const hx = x + (m?.[6] ?? 0) * 1.35, hz = z + (m?.[8] ?? 0) * 1.35;
        emit(hot ? FX.diesel : FX.trail, hx, y + 1.2, hz, 0.7 + spread(0.4),
          2.5 + random(), spread(0.6), hot ? 3.5 : 2.1, hot ? 2.7 : 1.7);
        if (hot) emit(FX.fire, hx + spread(0.45), y + 1, hz + spread(0.45),
          spread(0.6), 2 + random() * 2, spread(0.6), 0.75, 1.15 + spread(0.3));
        next = time + (hot ? 0.055 : 0.13);
      }
      contacts.set(id, { armorPct, chassisPct, locked: locked && e.kind === 'enemy', next, seen: true });
    }
    for (const [id, track] of contacts) {
      if (track.seen) continue;
      if (track.locked && t?.wrecks?.includes(id)) combat.destroyed = id;
      contacts.delete(id);
    }
  }
  // Rebuild the luminous jet from this sample only. Smoke and sparks may
  // drift away, but a held frame must never advance a jet past its endpoint.
  function flameJet({ id, owner, points }: HdScene["flames"][number], camera: Camera) {
    const local = owner === camera.subjectEntity;
    const cockpit = local && camera.mode === 0;
    let glow;
    for (let i = 1; i < points.length; i++) {
      const [x,y,z] = points[i-1], [a,b,c] = points[i];
      const steps = Math.min(10, Math.ceil(Math.hypot(a-x,b-y,c-z)/0.26));
      for (let j = 0; j < steps; j++) {
        const t = j/steps, along = i-1+t;
        const px = x+(a-x)*t, py = y+(b-y)*t, pz = z+(c-z)*t;
        const depth = (px-camera.eye[0])*camera.forward[0] + (py-camera.eye[1])*camera.forward[1] +
          (pz-camera.eye[2])*camera.forward[2];
        if (depth < (cockpit ? 2.4 : 0.9)) continue;
        const radius = Math.min(0.34+0.046*along, depth*(cockpit ? 0.065 : 0.3));
        const seed = along*2.3-time*22;
        tracers.push({ type: FX.jet, x: px, y: py+Math.sin(seed)*radius*0.09, z: pz,
          vx: 0, vy: 0, vz: 0, age: along/20, life: 1, radius, seed });
        if (!glow && (!cockpit || depth > 4)) glow = { x: px, y: py, z: pz, until: time+0.06 };
      }
    }
    if (!glow) return;
    if (local || !light) light = glow;
    const source = sources.get(id) ?? { next: time };
    source.seen = true;
    sources.set(id, source);
    if (time >= source.next && points.length >= 5) {
      const [x,y,z] = points[Math.floor((0.55+0.45*random())*points.length)];
      emit(FX.trail, x, y, z, spread(0.5), 1.8, spread(0.5), 0.85, 0.85);
      emit(FX.spark, x, y, z, spread(3), 2+random()*3, spread(3), 0.34, 0.025);
      source.next = time+0.045;
    }
  }
  function step(scene: HdScene, dt: number, terrain: Terrain | null | undefined, { tireEvents }: {tireEvents?: TireEvent[]} = {}) {
    if (mission !== scene.missionPath || generation !== scene.missionGen) {
      clear();
      mission = scene.missionPath;
      generation = scene.missionGen;
    }
    advance(dt);
    cards.clear();
    const { telemetry: t, camera, entities, vehicleRoots } = scene;
    damageEffects(t, vehicleRoots, terrain);
    if (combat.destroyed || combat.hit?.locked)
      kick = Math.max(kick, combat.destroyed ? 0.5 : 0.25);
    wreckEffects(vehicleRoots, t, terrain);
    hasTireEvents = Array.isArray(tireEvents);
    const playerRoot = vehicleRoots?.find((r) => r.isPlayer)?.xform || null;
    const angle = ((t?.headingDeg || 0) * Math.PI) / 180;
    const flat = playerRoot && Math.hypot(playerRoot[6], playerRoot[8]);
    const dx = flat ? playerRoot[6] / flat : Math.sin(angle);
    const dz = flat ? playerRoot[8] / flat : Math.cos(angle);
    tracers.length = 0;
    const player = t?.playerPos;
    for (const e of entities) {
      const name = e.asset.toLowerCase().replace(/\.geo$/, '');
      if (e.flight === null) continue;
      const projectile = rocket.test(name);
      if (e.flight?.ground && name !== 'mfirespl') continue;
      if (e.flight && !e.flight.ground && !projectile) {
        cards.add(e);
        const flight = e.flight;
        const { owner, age, travel, velocity: [a, b, c] } = flight as typeof flight & {velocity: number[]};
        const m = e.xform;
        const vx = a*m[0] + b*m[3] + c*m[6];
        const vy = a*m[1] + b*m[4] + c*m[7];
        const vz = a*m[2] + b*m[5] + c*m[8];
        const speed = Math.hypot(vx, vy, vz);
        if (!speed) continue;
        // The shader stretches backwards from the live round. Never integrate
        // a second projectile or let its tail extend behind the muzzle.
        const scale = Math.min(1, travel / (0.017 * speed));
        tracers.push({ type: FX.tracer, x: m[9], y: m[10], z: m[11],
          vx: vx*scale, vy: vy*scale, vz: vz*scale, age: 0, life: 1, radius: 0.078, seed: 0 });
        const old = sources.get(e.id);
        const fresh = !old || old.owner !== owner || old.age > age || old.travel > travel;
        sources.set(e.id, { owner, age, travel, seen: true });
        const local = owner === camera?.subjectEntity;
        if (fresh && age < 0.1 && (!local || t?.firing)) {
          const d = travel / speed;
          const x = m[9] - vx*d, y = m[10] - vy*d, z = m[11] - vz*d;
          flash(x, y, z, vx/speed, vy/speed, vz/speed, camera!);
          if (local) {
            kick = 1;
            light = { x, y, z, until: time + 0.085 };
          }
        }
        continue;
      }
      const transient = blast.test(name) || plume.test(name);
      if (!projectile && !transient && name !== 'mfirespl' && !muzzle.test(name) && !shot.test(name))
        continue;
      // Keep the actual projectile mesh while replacing legacy effect cards.
      if (!projectile && !e.flight?.ground) cards.add(e);
      const m = e.xform,
        x = m[9],
        y = m[10],
        z = m[11];
      const old = sources.get(e.id);
      const fresh = !old || old.name !== name || old.age > e.flight?.age!;
      const source = fresh ? { name, x, y, z, next: time } : old;
      source.age = e.flight?.age!;
      source.seen = true;
      sources.set(e.id, source);
      if (name === 'mbalfire') {
        // Keep the luminous head on the guest path, including between
        // camera changes. A moving fireball is not a burning wreck.
        if (time >= source.next) {
          emit(FX.core, x, y, z, 0, 0, 0, 0.09, 0.7);
          emit(FX.fire, x, y, z, spread(0.5), 1, spread(0.5), 0.32, 0.85);
          source.next = time + 0.025;
        }
      } else if (projectile) {
        const vx = x - source.x,
          vy = y - source.y,
          vz = z - source.z;
        const d = Math.hypot(vx, vy, vz);
        const count = Math.min(24, Math.max(1, Math.ceil(d / 0.44)));
        const tail = d > 0.001 ? 0.55 / d : 0;
        if (d > 0.12 || time >= source.next) {
          for (let i = 0; i < (d > 50 ? 1 : count); i++) {
            const f = i / count + tail,
              a = time * 19 - i * 0.46;
            emit(
              FX.trail,
              x - vx * f,
              y - vy * f,
              z - vz * f,
              Math.cos(a) * 0.69,
              0.67 + Math.sin(a) * 0.62,
              spread(0.4),
              1.8,
              1.08,
            );
          }
          emit(
            FX.core,
            x - (tail ? vx * tail : m[6] * 0.55),
            y - (tail ? vy * tail : m[7] * 0.55),
            z - (tail ? vz * tail : m[8] * 0.55),
            0,
            0,
            0,
            0.105,
            0.54,
          );
          source.next = time + 0.033;
        }
      } else if (transient) {
        blastCard(source, e, x, y, z, terrain, camera!);
        // Keep the retired ID until disappearance, but release its event.
        if (source.retired) source.burst = null;
      } else if (name === 'mfirespl') {
        // A live ground spill follows the guest drop lifetime.
        if (time >= source.next) {
          smolder(x, y + 0.2, z);
          source.next = time + 0.1;
        }
      } else if (impact.test(name)) {
        if (fresh) {
          const floor = terrain?.heightAt(x, z) ?? y;
          if (name === 'x1_bulg1') {
            for (let i = 0; i < 10; i++)
              emit(FX.dirt, x, y, z, spread(4), random() * 8, spread(4), 1.25, 1.1);
          } else sparks(x, y, z, 12, floor);
        }
      }
      source.x = x;
      source.y = y;
      source.z = z;
    }
    for (const stream of scene.flames ?? []) flameJet(stream, camera!);
    // Registry cards can persist long after playback. Rearm only after disappearance.
    for (const [id, s] of sources) {
      if (!s.seen) sources.delete(id);
      s.seen = false;
    }
    if (hasTireEvents) {
      for (const event of tireEvents ?? []) tirePuff(event);
    } else if (player && t.speedMph > 6) {
      credit += dt * (t.speedMph > 50 ? 42 : 26);
      while (credit >= 1) {
        credit--;
        dust(...player as [number, number, number], dx, dz, random() < 0.22);
      }
    }
    const speed = Math.min(1, Math.max(0, ((t?.speedMph || 0) - 50) / 80));
    widen += (speed * speed * (3 - 2 * speed) - widen) * (1 - Math.exp(-5 * dt));
    return light;
  }
  function view(camera: Camera, split: boolean) {
    if (motion?.matches) {
      shake = kick = widen = 0;
      return camera;
    }
    if (split) return camera;
    if (!kick && !shake && !widen) return camera;
    const pitch = 0.003 * kick + 0.009 * shake * Math.cos(time * 63);
    const c = Math.cos(pitch),
      s = Math.sin(pitch);
    const { forward, up, right, eye } = camera;
    return {
      ...camera,
      fovTanHalf: (camera.fovTanHalf || 1) * (1 + 0.12 * widen),
      eye: eye.map((v, i) => v + right[i] * 0.047 * shake * Math.sin(time * 87) - forward[i] * 0.036 * kick),
      forward: forward.map((v, i) => c * v + s * up[i]),
      up: up.map((v, i) => c * v - s * forward[i]),
    };
  }
  function upload(ox: number, oz: number) {
    let n = 0;
    for (let i = -tracers.length; i < pool.length && n < vertices.length; i++) {
      const p = i < 0 ? tracers[-i-1] : pool[(cursor + i) % pool.length];
      if (p.age >= p.life) continue;
      for (let j = 0; j < 12; j += 2) {
        vertices[n++] = p.x - ox;
        vertices[n++] = p.y;
        vertices[n++] = p.z - oz;
        vertices[n++] = p.vx;
        vertices[n++] = p.vy;
        vertices[n++] = p.vz;
        vertices[n++] = corners[j];
        vertices[n++] = corners[j + 1];
        vertices[n++] = p.age / p.life;
        vertices[n++] = p.radius;
        vertices[n++] = p.seed;
        vertices[n++] = p.type;
      }
    }
    return n;
  }
  function clear() {
    pool.length = explosions.length = tracers.length = 0;
    light = null;
    contacts.clear();
    combat = {};
    sources.clear();
    vehicles.clear();
    wrecks.clear();
    bursts.clear();
    hasTireEvents = false;
    cards.clear();
    cursor = time = credit = kick = shake = widen = 0;
  }
  function update(scene: HdScene, dt: number, opts: {terrain?: Terrain, tireEvents?: TireEvent[]} = {}) {
    return step(scene, dt, opts.terrain, opts);
  }
  return { vertices, cards, explosions, vehicle, step, update, view, upload, clear, get combat() { return combat; } };
}
