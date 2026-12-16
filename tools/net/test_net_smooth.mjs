import assert from 'node:assert/strict';
import { createNetSceneSmoother } from '../../web/hd/hd_net_smooth.mts';
import { createSceneInterpolator } from '../../web/hd/hd_scene_extract.mts';

const wheels = [[-1,-2],[1,-2],[-1,2],[1,2]];
function transform(x,angle = 0,z = 0) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return new Float64Array([c,0,s, 0,1,0, -s,0,c, x,0,z]);
}
function scene(time,x,angle) {
  const chassis = transform(x,angle);
  const entities = [
    { id: 1, classId: 1, isPlayerPart: true, xform: transform(time/30) },
    { id: 2, classId: 1, xform: chassis },
    { id: 3, classId: 1, xform: transform(time/40) },
    { id: 4, parentId: 3, classId: 1, xform: transform(time/40+1) },
  ];
  for (const [dx,dz] of wheels) {
    entities.unshift({ id: 10+entities.length, parentId: 2,
      xform: transform(x+dx*chassis[0]+dz*chassis[6], angle, dx*chassis[2]+dz*chassis[8]) });
  }
  return { entities, camera: { subjectEntity: 3, mode: 1, eye: [1,2,3],
    right: [1,0,0], up: [0,1,0], forward: [0,0,1] }, active3d: true, missionPath: 'test' };
}

let current;
const identity = { push(s) { current = s; return 42; }, sample() { return current; } };
const net = createNetSceneSmoother(identity);
const input = scene(0,1,0);
assert.equal(net.push(input,0),42);
assert.equal(net.sample(5),input);
assert.equal(net.getStats().active,false);

const parts = [
  ['bdym',0,0], ['bdyf',0,1.5], ['bdyb',0,-1.5], ['bdyt',0,.25],
  ['lwl1',-1,-2], ['rwl1',1,-2], ['lwl2',-1,2], ['rwl2',1,2],
];

function meshlessScene(time,x,angle) {
  const frame = scene(time,x,angle);
  const root = transform(x,angle);
  frame.vehicleRoots = [
    { id: 2, xform: root, isPlayer: false },
    { id: 3, xform: transform(time/30), isPlayer: true },
  ];
  frame.entities = parts.map(([name,dx,dz],i) => ({
    id: 20+i, asset: name+'.geo', classId: i < 4 ? 67 : 62, vehicleRootId: 2,
    parentId: i ? 19+i : 2,
    xform: transform(x+dx*root[0]+dz*root[6],angle+i*.1,dx*root[2]+dz*root[8]),
  }));
  frame.entities.push({ id: 30, vehicleRootId: 3, classId: 67, isPlayerPart: true,
    xform: transform(time/30) });
  return frame;
}

function stream(hz,meshless = false) {
  const smooth = createNetSceneSmoother(createSceneInterpolator());
  const local = createSceneInterpolator();
  smooth.setMultiplayer(true,90);
  let seed = 42;
  const random = () => (seed = (Math.imul(1664525,seed)+1013904223) >>> 0)/2**32;
  const packets = [];
  for (let i = 1; i <= 200; ++i) {
    const t = i*1000/hz;
    if ([3,9,16].includes(i%20)) continue; // 30 dropped packets
    packets.push({ arrival: t+40+60*random(), x: .018*t+(i >= 88 ? 2.5 : 0), angle: .0006*t });
  }
  let raw = 0, angle = 0, rendered = 0, maxRaw = 0, maxShown = 0, maxWheel = 0, maxOrientation = 0;
  const end = Math.ceil(packets.at(-1).arrival*60/1000)+30;
  for (let frame = 0; frame <= end; ++frame) {
    const time = frame*1000/60, prev = raw;
    while (packets.length && packets[0].arrival <= time) {
      ({x:raw,angle} = packets.shift());
    }
    const respawn = frame === end;
    if (respawn) raw += 50;
    const s = meshless ? meshlessScene(time,raw,angle) : scene(time,raw,angle);
    smooth.push(s,time);
    local.push(s,time);
    const sample = smooth.sample(time+5), base = local.sample(time+5);
    assert.deepEqual(sample.camera,base.camera);
    for (const i of meshless ? [8] : [4,6,7]) assert.deepEqual(sample.entities[i],base.entities[i]);
    const body = sample.entities[meshless ? 0 : 5].xform;
    if (meshless) {
      assert.equal(smooth.getStats().remoteVehicles,1);
      assert.equal(smooth.getStats().vehicleRootCount,2);
    }
    // Express each part in the middle panel's frame, including its own yaw.
    for (let i = 0; i < (meshless ? parts.length : 4); ++i) {
      const [dx,dz] = meshless ? parts[i].slice(1) : wheels[3-i];
      const part = sample.entities[i].xform;
      const localPose = transform(dx,meshless ? i*.1 : 0,dz);
      const error = [];
      for (let j = 0; j < 3; ++j) {
        error.push(part[9+j]-body[9+j]-dx*body[j]-dz*body[j+6]);
        for (let k = 0; k < 9; k += 3) {
          const expected = localPose[k]*body[j]+localPose[k+1]*body[j+3]+localPose[k+2]*body[j+6];
          maxOrientation = Math.max(maxOrientation, Math.abs(part[k+j]-expected));
        }
      }
      maxWheel = Math.max(maxWheel,Math.hypot(...error));
    }
    if (respawn) assert.equal(body[9],raw);
    else {
      maxRaw = Math.max(maxRaw,Math.abs(raw-prev));
      maxShown = Math.max(maxShown,Math.abs(body[9]-rendered));
      rendered = body[9];
    }
    if (frame === end-1) {
      const stats = smooth.getStats();
      assert.equal(stats.remoteVehicles,1);
      assert.ok(stats.avgIntervalMs > 40 && stats.avgIntervalMs < 200);
      assert.ok(stats.maxSnapMeters > .05 && stats.avgExtrapMs > 0);
    }
  }
  console.log({ hz, meshless, maxRaw, maxShown, reduction: 1-maxShown/maxRaw, maxWheel, maxOrientation });
  if (meshless) assert.ok(maxWheel < 1e-12 && maxOrientation < 1e-12 && maxShown < .2*maxRaw);
  assert.ok(maxWheel < 1e-5 && maxShown < .25*maxRaw);
  smooth.reset();
  assert.equal(smooth.getStats().remoteVehicles,0);
}
stream(10);
stream(15);
stream(10,true);

// Known 100 ms cadence, 1 m per packet. A correction at 300 ms is
// continuous at arrival and its remaining error falls to 1/e in 110 ms.
net.setMultiplayer(true,0);
const push = (time,x,angle = 0) => net.push(scene(time,x,angle),time);
const bodyAt = time => net.sample(time).entities[5].xform;
const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-8, `${a} != ${b}`);
push(0,0);
push(100,1);
push(150,1.00001);
push(200,2);
close(net.getStats().avgIntervalMs,100);
push(300,5.5);
close(bodyAt(300)[9],2);
close(net.getStats().maxSnapMeters,2.5);
close(bodyAt(410)[9],5.6-2.5/Math.E);
assert.ok(bodyAt(550)[9] < 5.5+1.5);
close(bodyAt(3000)[9],5.5);

// A basis-only packet across +/- pi follows the shortest arc. A non-car
// at packet cadence gets the same interpolation, even with a static peer.
net.reset();
function dynamic(time,x,angle) {
  net.push({ entities: [
    { id: 5, classId: 7, xform: transform(x) },
    { id: 6, classId: 1, xform: transform(0,angle) },
    { id: 7, classId: 0, xform: transform(3) },
  ] },time);
}
dynamic(0,0,Math.PI-.2);
dynamic(100,2,-Math.PI+.2);
const mid = net.sample(150);
close(mid.entities[0].xform[9],1);
close(mid.entities[1].xform[0],-1);
close(mid.entities[1].xform[2],0);
assert.equal(mid.entities[2],current.entities[2]);
net.setMultiplayer(false,0);
assert.equal(net.sample(160),current);
assert.equal(net.getStats().remoteVehicles,0);
