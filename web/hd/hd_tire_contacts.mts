type ContactScene = Partial<Pick<HdScene, "missionGen" | "entities" | "telemetry" | "vehicleRoots">>
type Contact = Partial<EntityContact> & Partial<Omit<import('../../types/hd').WheelContact, 'axle'>> & {
  airborne?: boolean, contactPos?: number[], position?: number[], terrainY?: number, vehicleId?: number,
  isPlayerPart?: boolean, wheelId?: number, index?: number, wheelspin?: boolean, brake?: number,
  lateralSlip?: number, slipRatio?: number, locked?: boolean, handbrake?: boolean, width?: number
}
import type { Terrain, HdScene, EntityContact } from '../../types/hd';
type Point = { x: number, y: number, z: number, distance: number }
// Positions and velocities stay in world metres until upload. Each class-62
// wheel owns its history, including when its chassis has no renderable mesh.
function entityContacts(scene: ContactScene, roots: Map<number, HdScene["vehicleRoots"][number]>): EntityContact[] {
  const contacts = [];
  for (const e of scene.entities ?? []) {
    if (e.classId !== 62 || !e.xform) continue;
    const root = roots.get(e.vehicleRootId ?? e.parentId!);
    if (!root && !e.isPlayerPart) continue;
    contacts.push({
      id: e.id, vehicleRootId: root?.id, isPlayer: root?.isPlayer ?? e.isPlayerPart!,
      center: e.xform.slice(9), axle: e.xform.slice(0, 3), radius: e.radius,
      grounded: e.grounded,
    });
  }
  return contacts;
}

const rubber = [0.004, 0.003, 0.002, 0.68];
const rut = [0.54, 0.34, 0.17, 0.39];

// Renderer kind 11: position, normal, tread UV, linear RGBA. One independent
// six-vertex quad per segment. Rebase old marks as well as newly laid ones.
function upload(vertices: Float32Array, offset: number, segment: {a: Point, b: Point, color: number[], wx: number, wz: number}, ox: number, oz: number, fade: number) {
  const { a, b, color, wx, wz } = segment;
  for (const j of [0, 1, 2, 2, 1, 3]) {
    const p = j < 2 ? a : b, side = j & 1 ? -1 : 1;
    vertices[offset++] = p.x + side * wx - ox;
    vertices[offset++] = p.y;
    vertices[offset++] = p.z + side * wz - oz;
    vertices[offset++] = 0;
    vertices[offset++] = 1;
    vertices[offset++] = 0;
    vertices[offset++] = j & 1;
    vertices[offset++] = p.distance;
    vertices[offset++] = color[0];
    vertices[offset++] = color[1];
    vertices[offset++] = color[2];
    vertices[offset++] = color[3] * fade;
  }
}

// surfaceQuery(x,z) returns a material name or {surface}. onRoad is the
// optional proximity fallback and must exclude scenery clearance padding.
export function createTireContactTracker({
  maxSegments = 768, lifetime = 14, slipThreshold = 0.22, lift = 0.11,
  terrain, surfaceQuery, onRoad,
}: {maxSegments?: number, lifetime?: number, slipThreshold?: number, lift?: number, terrain?: Terrain, surfaceQuery?: (x:number,z:number) => string | {surface:string}, onRoad?: (x:number,z:number) => boolean} = {}) {
  if (!Number.isInteger(maxSegments) || maxSegments < 1) throw new RangeError('invalid tire segment capacity');
  const ring = new Array(maxSegments);
  const vertices = new Float32Array(maxSegments * 72);
  let wheels = new Map(), head = 0, count = 0, time = 0, generation: number | undefined;

  function reset() {
    wheels.clear();
    ring.fill(undefined);
    head = count = time = 0;
    generation = undefined;
  }

  function update(scene: ContactScene, dtSec: number, opts: { ox?: number, oz?: number, terrain?: Terrain | null, surfaceQuery?: ReturnType<typeof import("./hd_road_surface.mts").createRoadSurfaceQuery>, onRoad?: (x: number, z: number) => boolean, blocked?: (x: number, z: number) => boolean } = {}) {
    if (generation !== scene.missionGen) reset();
    generation = scene.missionGen;
    const dt = Number.isFinite(dtSec) ? Math.max(0, dtSec) : 0;
    time += dt;
    const ground = opts.terrain ?? terrain;
    const surfaceSource = opts.surfaceQuery ?? surfaceQuery;
    const query = typeof surfaceSource === 'function' ? surfaceSource : surfaceSource?.sampleSurfaceAt;
    const road = opts.onRoad ?? opts.blocked ?? onRoad;
    const telemetry: Partial<HdScene["telemetry"]> = scene.telemetry ?? {};
    const roots = new Map((scene.vehicleRoots ?? []).map(r => [r.id, r]));
    const contacts: Contact[] = telemetry.wheelContacts ?? entityContacts(scene, roots);
    const next = new Map(), dustEvents = [];

    for (const [index, wheel] of contacts.entries()) {
      if (wheel.grounded === false || wheel.airborne) continue;
      // Batch A supplies a ground contact (pos) and a front/rear axle
      // label. Class-62 fallback supplies the wheel centre and axle vector.
      const position = wheel.pos ?? wheel.contactPos ?? wheel.center ?? wheel.position;
      if (!position) continue;
      const [x, cy, z] = position as number[];
      const floor = ground?.heightAt(x, z) ?? wheel.terrainY ??
        (wheel.grounded ? cy - (wheel.center ? wheel.radius ?? 0 : 0) : undefined);
      if (![x, cy, z, floor].every(Number.isFinite)) continue;
      // The old scene ABI supplies centres only. Allow a small suspension
      // tolerance but do not project a jumping wheel onto the road below.
      if (cy > floor! + (wheel.radius ?? 0.43) + 0.16) continue;
      const vehicle = wheel.vehicleRootId ?? wheel.vehicleId ?? wheel.rootId;
      const root = roots.get(vehicle!);
      const isPlayer = !!(wheel.isPlayer ?? root?.isPlayer ?? wheel.isPlayerPart);
      const controls: Partial<HdScene["telemetry"]> = isPlayer ? telemetry : {};
      if (controls.airborne || controls.grounded === false) continue;
      const key = vehicle + ':' + (wheel.entityId ?? wheel.wheelId ?? wheel.id ?? wheel.index ?? index);
      const result = query?.(x, z);
      const surface = (typeof result === 'string' ? result : result?.surface) ??
        (road?.(x, z) ? 'asphalt' : 'offroad');
      const hard = surface === 'asphalt' || surface === 'lot';
      const prev = wheels.get(key);
      const p = { x, y: floor! + lift, z, distance: 0 };
      const state: {p: Point, anchor: Point, hard: boolean, time: number, lastDust: number, speed?: number} = { p, anchor: p, hard, time, lastDust: -Infinity };
      next.set(key, state);
      if (!prev || dt > 0.5) continue;
      const dx = x - prev.p.x, dz = z - prev.p.z;
      const travel = Math.hypot(dx, dz), elapsed = time - prev.time;
      if (travel > 15 || elapsed <= 0) continue;
      const rimSpeed = wheel.speedMph! * 0.44704;
      const spinning = wheel.wheelspin || controls.wheelspin ||
        (travel > 0.001 && rimSpeed > 3 && rimSpeed > 1.3 * travel / elapsed + 2);
      if (travel < 0.001 && !spinning) {
        // Repeated presentations of the same guest tick are common.
        if (elapsed < 0.2) next.set(key, prev);
        continue;
      }
      p.distance = prev.p.distance + travel;
      const speed = travel / elapsed;
      state.speed = speed;
      const axle = typeof wheel.axle === 'string' ? root?.xform : wheel.axle ?? root?.xform;
      const across = wheel.dir ? dx * wheel.dir[2] - dz * wheel.dir[0] :
        axle ? dx * axle[0] + dz * axle[2] : 0;
      const lateral = Math.abs(across) / (travel || 1);
      const brake = wheel.brake ?? controls.brake ?? 0;
      const slip = Math.max(Math.abs(wheel.slip ?? 0), Math.abs(wheel.lateralSlip ?? 0),
        Math.abs(wheel.slipRatio ?? 0), lateral);
      // Older telemetry has throttle but no brake pedal. Require both a
      // large acceleration and a measurable change in speed to infer slip.
      const acceleration = (speed - (prev.speed ?? speed)) / elapsed;
      const hardStop = wheel.slip == null && wheel.brake == null && controls.brake == null &&
        acceleration < -7 && prev.speed - speed > 0.3;
      const launch = !Number.isFinite(rimSpeed) && controls.throttle! > 0.9 && speed < 12 && acceleration > 5 &&
        speed - prev.speed > 0.25;
      const skid = slip > slipThreshold || brake >= 0.7 || wheel.locked || spinning ||
        wheel.handbrake || controls.handbrake || controls.hardBraking ||
        hardStop || launch;
      if ((!spinning && speed < 0.35) || (hard && !skid)) continue;

      state.lastDust = prev.lastDust;
      if (time - prev.lastDust >= 0.055) {
        const intensity = Math.min(1, speed / 22 + (skid ? 0.35 : 0));
        const drift = -3 * intensity / (travel || 1);
        dustEvents.push({
          pos: [x, p.y, z], vel: [dx * drift, 0.8 + intensity, dz * drift],
          surface, intensity, isSkidSmoke: hard, isPlayer,
        });
        state.lastDust = time;
      }
      if (prev.hard !== hard) continue;
      const a = prev.anchor, u = x - a.x, v = z - a.z;
      const length = Math.hypot(u, v);
      if (length < 0.18) {
        state.anchor = a;
        continue;
      }
      // The perpendicular of the measured path also works for locked wheels
      // sliding broadside, where the axle may be parallel to travel.
      const scale = (wheel.width ?? 0.24) * 0.5 / length;
      ring[head] = { a, b: p, wx: v * scale, wz: -u * scale, color: hard ? rubber : rut, time };
      head = (head + 1) % maxSegments;
      count = Math.min(count + 1, maxSegments);
    }
    wheels = next;
    let n = 0;
    for (; n < count; n++) {
      const segment = ring[(head + maxSegments - 1 - n) % maxSegments];
      const remaining = lifetime - (time - segment.time);
      if (remaining <= 0) break;
      upload(vertices, n * 72, segment, opts.ox ?? 0, opts.oz ?? 0, Math.min(1, remaining / 3));
    }
    count = n;
    return { ribbonVertices: vertices.subarray(0, n * 72), segmentCount: n, dustEvents };
  }
  return { vertices, update, reset };
}
