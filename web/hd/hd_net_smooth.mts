import type { HdEntity, HdScene, SceneInterpolator } from '../../types/hd';
type Pose = { time: number, arrival: number, p: number[], q: number[], v: number[], velocity?: number[], omega?: number, axis?: number[], extrap?: number }
type Track = { raw: Float64Array, vehicle: boolean, enabled: boolean, history: Pose[], delay: number, interval: number, jitter: number, offset: number[], corrected: number, lastSeen?: number, velocity?: number[] }

import type { NetSceneSmoother, SmoothingOptions } from '../../types/net';
// World transforms use the extractor's three row axes followed by the origin.
// All rates here are per millisecond, in the same clock as push/sample.
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const sub = (a: number[],b: number[]) => a.map((v,i) => v-b[i]);
const norm = (a: number[]) => Math.hypot(...a);
const scale = (a: number[],s: number) => a.map(v => v*s);
const dot = (a: number[] | Float64Array,b: number[]) => (a as number[]).reduce((s,v,i) => s+v*b[i], 0);
const cross = (a: number[] | Float64Array,b: number[] | Float64Array) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const origin = (x: Float64Array) => [x[9],x[10],x[11]];

function rotation(m: Float64Array) {
  const trace = m[0]+m[4]+m[8];
  const q = [];
  if (trace > 0) return unit([m[7]-m[5], m[2]-m[6], m[3]-m[1], 1+trace]);
  const i = m[0] > m[4] ? (m[0] > m[8] ? 0 : 2) : (m[4] > m[8] ? 1 : 2);
  const j = (i+1)%3, k = (i+2)%3;
  q[i] = 1+2*m[4*i]-trace;
  q[j] = m[3*i+j]+m[3*j+i];
  q[k] = m[3*i+k]+m[3*k+i];
  q[3] = m[3*k+j]-m[3*j+k];
  return unit(q);
}

function unit(q: number[]) {
  const n = norm(q);
  return n ? scale(q,1/n) : [0,0,0,1];
}

// A great circle and its tangent also give the last angular velocity
// without a second conversion to Euler angles or a wrap at +/- pi.
function arc(a: number[],b: number[],dt: number) {
  const d = dot(a,b);
  const angle = Math.acos(Math.min(1, Math.abs(d)));
  const tangent = sub(scale(b, d < 0 ? -1 : 1), scale(a, Math.abs(d)));
  return { axis: angle < 1e-8 ? [0,0,0,0] : scale(tangent, 1/Math.sin(angle)),
    omega: 2*angle/dt };
}

function slerp(a: Pose,b: Pose,elapsed: number) {
  const theta = b.omega! * (b.arrival-a.arrival) * elapsed / (2*(b.time-a.time));
  return a.q.map((v,i) => v*Math.cos(theta) + b.axis![i]*Math.sin(theta));
}

function matrix(p: number[],[x,y,z,w]: number[]) {
  return new Float64Array([
    1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w),
    2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w),
    2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y), ...p,
  ]);
}

// The extractor already composed children into world space. Invert the
// actual raw basis (it may have float drift), then apply the rendered one.
function attachment(raw: Float64Array, shown: Float64Array, child: Float64Array) {
  const a = raw.slice(0,3), b = raw.slice(3,6), c = raw.slice(6,9);
  const u = cross(b,c), v = cross(c,a), w = cross(a,b), det = dot(a,u);
  const out = new Float64Array(12);
  for (let j = 0; j < 12; j += 3) {
    const row = j === 9 ? sub(origin(child),origin(raw)) : child.slice(j,j+3);
    const x = dot(row,u)/det, y = dot(row,v)/det, z = dot(row,w)/det;
    for (let i = 0; i < 3; ++i) {
      out[j+i] = (j === 9 ? shown[9+i] : 0) + (Math.abs(det) < 1e-10 ? row[i] :
        x*shown[i]+y*shown[i+3]+z*shown[i+6]);
    }
  }
  return out;
}

function hermite(a: Pose,b: Pose,t: number,dt: number) {
  const u = 1-t;
  return a.p.map((x,i) => x + t*t*(3-2*t)*(b.p[i]-x) +
    t*u*dt*(u*a.v[i]-t*b.v[i]));
}

function predict(track: Track,wall: number,limit: number) {
  const time = wall-track.delay, history = track.history;
  const first = history[0];
  if (time <= first.time || history.length === 1) return first;
  for (let i = 1; i < history.length; ++i) {
    const a = history[i-1], b = history[i];
    if (time <= b.time) {
      const dt = b.time-a.time, elapsed = time-a.time;
      return { p: hermite(a,b,elapsed/dt,dt), q: slerp(a,b,elapsed) };
    }
  }
  const a = history.at(-2)!, b = history.at(-1)!;
  const extrap = Math.min(limit,time-b.time);
  // Integrate an exponentially braking velocity after 80 ms.
  const travel = extrap <= 80 ? extrap : 80 - 35*Math.expm1((80-extrap)/35);
  // A stopped car produces no further change packets. Let stale prediction
  // settle back to the last confirmed position instead of parking ahead.
  const lead = travel*Math.exp(-Math.max(0,time-b.time-limit)/110);
  return { p: b.p.map((x,i) => x + b.v[i]*lead),
    q: slerp(a,b,b.time-a.time+lead), extrap };
}

function changed(x: Float64Array,old: Float64Array) {
  let delta = 0;
  for (let i = 0; i < 9; ++i) delta += (x[i]-old[i])**2;
  return delta > 1e-8 || (x[9]-old[9])**2+(x[10]-old[10])**2+(x[11]-old[11])**2 > 1e-8;
}

function offsetAt(track: Track,time: number) {
  return scale(track.offset, Math.exp(-Math.max(0,time-track.corrected)/110));
}

export function createNetSceneSmoother(baseInterpolator: SceneInterpolator, options: SmoothingOptions = {}): NetSceneSmoother {
  const limit = clamp(options.maxExtrapolationMs ?? 150,0,150);
  const tracks = new Map<number, Track>(), owners = new Map();
  let active = !!options.multiplayer, rttMs = options.rttMs ?? 0;
  let last: number | undefined, mission: string | undefined, vehicleRootCount: number, peakRemoteVehicles: number, snaps: number, totalSnap: number, maxSnap: number, extrap: number, samples: number;

  function clear() {
    tracks.clear();
    owners.clear();
    last = mission = undefined;
    vehicleRootCount = peakRemoteVehicles = snaps = totalSnap = maxSnap = extrap = samples = 0;
  }
  clear();

  function start(x: Float64Array,time: number,vehicle: boolean): Track {
    return { raw: x.slice(), vehicle, enabled: vehicle,
      history: [{ time, arrival: time, p: origin(x), q: rotation(x), v: [0,0,0] }],
      delay: 0, interval: 0, jitter: 0, offset: [0,0,0], corrected: time };
  }

  function update(e: Pick<HdEntity,"id" | "xform">,time: number,vehicle: boolean) {
    let track = tracks.get(e.id);
    const x = e.xform;
    if (!track || track.vehicle !== vehicle) return start(x,time,vehicle);
    if (!changed(x,track.raw)) return track;
    // After a long stationary period start a new segment at the parked
    // pose. Idle time says nothing about cadence or current velocity.
    if (time-track.history.at(-1)!.arrival > 600) {
      track = start(track.raw,time-clamp(track.interval || 100,33,200),vehicle);
    }
    const h = track.history, a = h.at(-1)!, dt = time-a.arrival;
    const p = origin(x), q = rotation(x), delta = sub(p,a.p);
    if (dt <= 0 || norm(delta) > 18) {
      const fresh = start(x,time,vehicle);
      fresh.enabled = track.enabled;
      return fresh;
    }
    const before = predict(track,time,limit).p;
    track.raw = x.slice();

    if (track.interval) {
      track.jitter += .15*(Math.abs(dt-track.interval)-track.jitter);
      track.interval += .15*(dt-track.interval);
    } else track.interval = dt;
    if (!track.vehicle) track.enabled = track.interval >= 32 && track.interval <= 201;
    track.delay = clamp(track.interval + .5*track.jitter + .1*rttMs, 33, 180);
    // Separate packet time from playout time. Two packets arriving one
    // frame apart should not accelerate a car to several times its speed.
    const play = Math.min(time+80, Math.max(time,a.time+.75*track.interval));
    const span = play-a.time;
    const velocity = scale(delta,1/dt);
    const observed = scale(velocity,dt/span);
    let v = observed;
    if (track.enabled && h.length > 1) {
      // A large innovation is a positional correction, not acceleration.
      // Translate the buffered curve by the residual, then let the visual
      // offset below absorb it. This also avoids extrapolating a correction.
      const expected = scale(track.velocity!,Math.min(span,350));
      const residual = sub(delta,expected);
      if (norm(residual) > 1.5) {
        for (const pose of h) pose.p = pose.p.map((x,i) => x+residual[i]);
        v = scale(expected,1/span);
      }
    }
    track.velocity = h.length === 1 ? observed :
      track.velocity!.map((x,i) => x+.2*(observed[i]-x));
    if (h.length === 1) a.v = v;
    h.push({ time: play, arrival: time, p, q, velocity, v, ...arc(a.q,q,dt) });
    if (h.length > 10) h.shift();
    if (!track.enabled) return track;

    // Compare both timelines at the *same* arrival instant. Normal motion
    // between renders is never folded into the visual error.
    const correction = sub(before,predict(track,time,limit).p);
    const error = norm(correction);
    if (error > 18) return { ...start(x,time,vehicle), enabled: true };
    if (error >= .05) {
      track.offset = offsetAt(track,time).map((x,i) => x+correction[i]);
      track.corrected = time;
      if (track.vehicle) {
        ++snaps;
        totalSnap += error;
        maxSnap = Math.max(maxSnap,error);
      }
    }
    return track;
  }

  function push(scene: HdScene,wallMs: number) {
    const result = baseInterpolator.push(scene,wallMs);
    if (!active) return result;
    if (scene.active3d === false || scene.missionPath !== mission || wallMs < last!) clear();
    if (scene.active3d === false) return result;
    last = wallMs;
    mission = scene.missionPath;
    owners.clear();
    const byId = new Map(scene.entities.map(e => [e.id,e]));
    const roots = new Map((scene.vehicleRoots ?? scene.entities.filter(e => e.classId === 1))
      .map(root => [root.id, root]));
    vehicleRootCount = roots.size;
    const subject = scene.camera?.subjectEntity;
    const local = new Set([subject]);
    const membership = new Map();
    // Resolve ownership before updating tracks: the camera can target a part
    // that occurs later in the registry than the rest of its vehicle.
    for (const e of scene.entities) {
      let part: HdEntity | undefined = e, id = 0, player = false;
      for (let depth = 0; part && depth < 64; ++depth) {
        if (part.isPlayerPart || part.id === subject || (subject && part.parentId === subject)) {
          player = true;
        }
        id ||= part.vehicleRootId || (roots.has(part.id) ? part.id : 0);
        if (part.vehicleRootId || !part.parentId) break;
        if (roots.has(part.parentId)) id ||= part.parentId;
        part = byId.get(part.parentId);
      }
      if (player) local.add(id || e.id);
      membership.set(e.id,id);
    }
    const seen = new Set();
    let liveRemote = 0;
    for (const root of roots.values()) {
      if (root.isPlayer || local.has(root.id)) continue;
      seen.add(root.id);
      const t = update(root,wallMs,true);
      t.lastSeen = wallMs;
      tracks.set(root.id, t);
      ++liveRemote;
    }
    if (liveRemote > peakRemoteVehicles) peakRemoteVehicles = liveRemote;
    for (const e of scene.entities) {
      const id = membership.get(e.id);
      if (id) {
        if (!seen.has(id)) continue;
        owners.set(e.id, { track: tracks.get(id), raw: roots.get(id)!.xform,
          child: id === e.id ? null : e.xform });
      } else if (!local.has(e.id)) {
        // Preserve cadence-based interpolation for independent objects.
        const track = update(e,wallMs,false);
        track.lastSeen = wallMs;
        seen.add(e.id);
        tracks.set(e.id,track);
        if (track.enabled) owners.set(e.id, { track });
      }
    }
    for (const [id, track] of tracks) {
      if (!seen.has(id) && (!track.vehicle || wallMs - (track.lastSeen ?? -Infinity) > 350)) {
        tracks.delete(id);
      }
    }
    return result;
  }

  function sample(wallMs: number) {
    const scene = baseInterpolator.sample(wallMs);
    if (!active || !scene || !owners.size) return scene;
    const poses = new Map();
    const entities = scene.entities.map(e => {
      const owner = owners.get(e.id);
      if (!owner) return e;
      const { track, raw, child } = owner;
      let shown = poses.get(track);
      if (!shown) {
        const pose = predict(track,wallMs,limit);
        const offset = offsetAt(track,wallMs);
        shown = matrix(pose.p.map((x,i) => x+offset[i]),pose.q);
        poses.set(track,shown);
        if (track.vehicle) {
          extrap += pose.extrap ?? 0;
          ++samples;
        }
      }
      return { ...e, xform: child ? attachment(raw,shown,child) : shown };
    });
    return { ...scene, entities };
  }

  function getStats() {
    let remoteVehicles = 0, interval = 0, count = 0;
    for (const track of tracks.values()) {
      if (track.vehicle && track.lastSeen === last) ++remoteVehicles;
      if (track.vehicle && track.interval) { interval += track.interval; ++count; }
    }
    return { active, rttMs, remoteVehicles, peakRemoteVehicles, vehicleSamples: samples,
      vehicleRootCount, avgIntervalMs: interval/(count || 1),
      avgSnapMeters: totalSnap/(snaps || 1), maxSnapMeters: maxSnap,
      avgExtrapMs: extrap/(samples || 1) };
  }

  function setMultiplayer(value: boolean,rtt = rttMs) {
    if (active !== !!value) clear();
    active = !!value;
    rttMs = Math.max(0,rtt);
  }

  return { push, sample, setMultiplayer, getStats,
    reset() { clear(); baseInterpolator.reset?.(); } };
}
