// Silent original picture track. All times are absolute media seconds.
import { buildSampleGlb, parseGlb } from './hd_pack_loader.mjs';

export const CUTSCENE_CATALOG = Object.freeze({
  credf01: { durationSec: 60, title: "Interstate '76" },
  introf01: { durationSec: 246, title: 'Midnight ambush' },
  int01f01: { durationSec: 60, title: 'Last exit' },
  fallback: { durationSec: 60, title: 'Mirage County' },
});
const { sin, cos, PI, hypot } = Math;
const X = 512;
const clamp = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x));

export function createCutsceneWorld() {
  // Flat shoulders through town. Isolated caprock shelves beyond the alluvial fans.
  function heightAt(x, z) {
    const d = Math.abs(x - X);
    if (d < 35) return 0;
    const a = x < X ? 0 : 61;
    const ridge = sin(z * 0.041 + a) + 0.39 * sin(z * 0.095) + 0.16 * sin(x * 0.19 + z * 0.28);
    const shelf = 1 - Math.abs(d - 126 - 25 * sin(0.027 * z)) / 59 + ridge * 0.64;
    return (
      smooth((d - 35) / 70) *
      (5 +
        4 * sin(0.076 * z + 0.054 * x) +
        16 * clamp(shelf + 0.38) +
        smooth(shelf * 4) * (42 + 8 * sin(z * 0.061)) +
        24 * smooth((shelf - 1) * 5) +
        smooth((d - 180) / 160) * (54 + 35 * sin(0.022 * z + x * 0.014)))
    );
  }
  return {
    terrain: { zone: new Uint8Array(64), gridDim: 8, patchSize: 128, patchDim: 16, sampleStep: 8, heightAt },
    roads: [
      {
        width: 13,
        points: [
          450,
          0,
          0,
          490,
          0,
          80,
          X,
          0,
          140,
          X,
          0,
          210,
          X,
          0,
          800,
          X,
          0,
          880,
          548,
          0,
          934,
          530,
          0,
          1024,
        ],
      },
      { width: 8, points: [290, 0, 625, 430, 0, 592, X, 0, 592, 600, 0, 592, 740, 0, 545] },
    ],
  };
}

// An original standalone mesh for playback with no game archive.
export function createCutsceneRocket() {
  const shell = [],
    fins = [],
    jet = [];
  const ring = (i, r, z) => [cos((i * PI) / 6) * r, sin((i * PI) / 6) * r, z];
  for (let i = 0; i < 12; i++) {
    const a = ring(i, 0.095, -0.52),
      b = ring(i + 1, 0.095, -0.52),
      c = ring(i, 0.095, 0.29),
      d = ring(i + 1, 0.095, 0.29);
    shell.push(...a, ...b, ...c, ...c, ...b, ...d);
    fins.push(...c, ...d, 0, 0, 0.58);
    if (i % 3 === 0) fins.push(...a, ...ring(i, 0.25, -0.58), ...ring(i, 0.09, -0.15));
    jet.push(...b, ...a, 0, 0, -1.04);
  }
  const file = buildSampleGlb({
    materials: [
      [0.88, 0.81, 0.62],
      [0.83, 0.055, 0.01],
      [1, 0.38, 0.02],
    ].map((rgb, i) => ({
      doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor: 0.33 },
      emissiveFactor: i === 2 ? [1, 0.42, 0.08] : rgb.map((x) => x * 0.16),
    })),
    primitives: [shell, fins, jet].map((positions, material) => ({ positions, material })),
  });
  return { relPath: 'remaster/models/mrocket.glb', file };
}

// Use renderer.setAssets(null, createCutscenePack(sculptedPack)) for live playback.
// Keep the picture cars independent of gameplay materials and user movie overrides.
export function createCutscenePack(pack) {
  const models = new Map([['mrocket', parseGlb(createCutsceneRocket().file, { name: 'mrocket' })]]);
  for (const car of ['go11', 'fy11'])
    for (const part of 'fmbt') {
      const key = car + 'bdy' + part,
        model = pack.getModelOverride(key);
      if (!model) continue;
      const batches = model.batches.map((batch) => {
        const enamel = car === 'fy11' ? batch.embeddedTexture : batch.metallic === 0.27;
        if (batch.materialClass !== 'paint' || !enamel) return batch;
        const vertices = batch.vertices.slice();
        for (let i = 8; i < vertices.length; i += 12) vertices.set([0.055, 0.062, 0.081], i);
        return {
          ...batch,
          vertices,
          embeddedTexture: null,
          roughness: 0.78,
          metallic: 0.16,
          materialClass: 'matte',
        };
      });
      models.set(key, { ...model, batches });
    }
  return {
    ...pack,
    getModelOverride(name) {
      return models.get(name.replace(/\.geo$/i, '').toLowerCase()) ?? pack.getModelOverride(name);
    },
  };
}

const fleet = {
  pp11: [
    0.656,
    1.5803,
    1.364,
    -1.294,
    [
      [-0.01167, 1.51412],
      [0, 0],
      [0.03762, -1.56064],
      [0.51446, -0.33777],
    ],
  ],
  al11: [
    0.747,
    1.506,
    1.153,
    -1.146,
    [
      [-0.07939, 1.09773],
      [0, 0],
      [0.02339, -1.19267],
      [0.40228, -0.06178],
    ],
  ],
  go11: [
    0.916,
    1.346,
    1.03,
    -0.673,
    [
      [-0.06105, 1.04461],
      [0, 0],
      [-0.00987, -0.7756],
      [0.55471, 0],
    ],
  ],
  fy11: [
    0.751,
    1.511,
    1.239,
    -1.137,
    [
      [-0.104, 1.269125],
      [0, 0],
      [0.022, -1.29933],
      [0.395, -0.04152],
    ],
  ],
};
// Stable numeric SceneFrame keys even if a seek changes the order of the cast.
function entityId(label) {
  let key = 2166136261;
  for (const c of label) key = Math.imul(key ^ c.charCodeAt(0), 16777619);
  return key >>> 0;
}
function pose(x, y, z, pitch = 0, yaw = 0) {
  const c = cos(pitch),
    s = sin(pitch),
    a = cos(yaw),
    b = sin(yaw);
  return [a, 0, -b, b * s, c, a * s, b * c, -s, a * c, X + x, y, z];
}
function look(x, y, z, tx, ty, tz, fovTanHalf, mode = 1) {
  const angle = Math.atan2(x - tx, z - tz),
    pitch = Math.atan2(y - ty, hypot(x - tx, z - tz));
  const a = sin(angle),
    b = cos(angle),
    c = sin(pitch),
    d = cos(pitch);
  return {
    eye: [X + x, y, z],
    forward: [-a * d, -c, -b * d],
    right: [-b, 0, a],
    up: [-a * c, d, -b * c],
    mode,
    fovTanHalf,
  };
}
function car(add, id, name, x, z, distance, lift = 0, pitch = 0) {
  const [base, track, front, rear, parts] = fleet[name],
    pp = name === 'pp11',
    al = name === 'al11';
  // Pivot the entire articulated vehicle about its mass centre, then spin each hub.
  function part(key, asset, dx, y, dz, spin = 0) {
    const h = y - 0.8;
    add(
      id + key,
      asset,
      pose(
        x + dx,
        0.88 + lift + h * cos(pitch) - dz * sin(pitch),
        z + h * sin(pitch) + dz * cos(pitch),
        pitch + spin,
      ),
      { isPlayerPart: pp, parentId: key === 'm' ? 0 : id + 'm', classId: key.startsWith('wheel') ? 62 : 0 },
    );
  }
  parts.forEach(([y, dz], i) => part('fmbt'[i], name + 'bdy' + 'fmbt'[i], 0, base + y, dz));
  const spin = distance / 0.328;
  for (const s of [-1, 1]) {
    for (const dz of [front, rear]) {
      const hub = s < 0 ? 0.3279425 : 0.3280045,
        offset = s < 0 ? 0.0000475 : 0.000015;
      part(
        'wheel' + s + '/' + dz,
        'wa11' + (s < 0 ? 'l' : 'r') + 'wl' + (name === 'go11' ? 3 : 1),
        s * track,
        0.328 + hub * cos(spin) + offset * sin(spin),
        dz + hub * sin(spin) - offset * cos(spin),
        spin,
      );
    }
    if (pp) part('mirror' + s, 'pp11mir' + (s < 0 ? 'l' : 'r'), s * 0.84, base + 0.397, 0.453);
  }
  if (pp || al) {
    part('head', name + 'hlgt', 0, base + (pp ? 0.06 : 0.011), pp ? 2.33218 : 1.733);
    part('tail', name + 'tlgt', 0, base + (pp ? 0.19658 : 0.011), pp ? -2.31797 : -1.733);
    part('pod', 'gmlp11gn', pp ? -0.32 : -0.274, base + (pp ? 0.8105 : 0.727), pp ? -0.294 : -0.256);
    if (pp) part('twin', 'gdup11gn', 0.315, base + 0.8631, -0.493);
  } else part('gun', 'gmhs11gn', 0, 1.66, -0.24);
}
function cockpit(add, x, z, t) {
  for (const [key, dx, y, dz] of [
    ['bdym', 0, 1, 0],
    ['bdyt', 0, 1.51446, -0.33777],
    ['dash', -0.00092, 1.23477, 0.65269],
    ['swhl', -0.4063, 1.38175, 0.33877],
    ['bdyf', 0, 0.98833, 1.51412],
    ['mirl', -0.83158, 1.39667, 0.45255],
    ['mirr', 0.84622, 1.39661, 0.45267],
  ]) {
    const m = pose(x + dx, y - 0.264, z + dz);
    if (key === 'swhl') {
      const a = 0.13 * sin(t * 3);
      m.splice(0, 6, cos(a), sin(a), 0, -sin(a), cos(a), 0);
    }
    add(key, 'pp51' + key, m, { isCockpit: true, isPlayerPart: true });
  }
}

function town(add, z) {
  function stack(x, at, yaw, ...pieces) {
    if (Math.abs(z - at) > 195) return;
    let y = 0;
    for (const [asset, h] of pieces) {
      add(asset + at, asset, pose(x, y + h, at, 0, yaw));
      y += 2 * h;
    }
  }
  stack(-15, 324, 1.13, ['dd1_bld1', 1.319], ['dd1_roo1', 0.15], ['dd1_sgn1', 1.9]);
  stack(22, 345, -1.06, ['fs1_bld1', 1.947]);
  add('roof', 'fs1_roo1', pose(17, 5.15, 348, 0, -1.06));
  for (const s of [-1, 1]) {
    add(
      'column' + s,
      s < 0 ? 'fs1_col1' : 'fs1_cor1',
      pose(11.76 + 1.95 * s, 2.154, 350.93 + 3.49 * s, 0, -1.06),
    );
    add('pump' + s, 'fg1_pm11', pose(13.5 + s, 0.77, 350 + 1.75 * s, 0, -1.06));
  }
  stack(-12, 514, 1.08, ['aw1_bas1', 5.359], ['aw1_tnk1', 1.362]);
  stack(16, 536, -1.06, ['dm1_bld1', 1.894], ['dm1_roo1', 0.906], ['dm1_sgn1', 4.15]);
  stack(-24, 646, 0, ['hb1_bld1', 4.5], ['hb1_roo1', 1.672]);
  stack(8, 296, 0, ['sl155xp1', 1.739], ['sl155xs1', 1.014]);
  stack(-8, 478, 0, ['sh138ep1', 1.502], ['sh138es1', 0.762]);
}

const opening = [
  ['title', 2.5],
  ['chase', 2.5],
  ['wheel', 2.5],
  ['blast', 2.5],
  ['duet', 2],
];
const ambush = [
  ['prologue', 2.5],
  ['chase', 2.5],
  ['wheel', 1.25],
  ['cab', 1.25],
  ['blast', 2.5],
  ['duet', 2],
];
const montage = ['cab', 'neon', 'chase', 'jump', 'wheel', 'blast', 'ridge', 'duet'];
const chapters = [
  ['ridge', 'tail', 'cab', 'neon', 'wheel', 'chase', 'bridge', 'duet'],
  ['cab', 'chase', 'wheel', 'tail', 'blast', 'jump', 'ridge', 'neon'],
  ['bridge', 'neon', 'tail', 'cab', 'ridge', 'wheel', 'chase', 'jump'],
  ['tail', 'chase', 'cab', 'bridge', 'neon', 'wheel', 'blast', 'ridge'],
  ['neon', 'wheel', 'tail', 'jump', 'chase', 'blast', 'ridge', 'duet'],
];
function timeline(intro, credit, duration) {
  const shots = credit
    ? [...opening]
    : intro
      ? [...ambush]
      : [
          ['ridge', 5],
          ['chase', 4],
          ['cab', 3],
        ];
  const reels = intro ? chapters : [montage];
  for (const reel of reels) {
    const span = (duration - 12) / reels.length;
    const fixed = reel.includes('blast') ? 1 : 0;
    const take = (span - fixed * 2.5) / (reel.length - fixed);
    for (const name of reel) shots.push([name, name === 'blast' ? 2.5 : take]);
  }
  return shots;
}

export function createCutsceneDirector(movieName, { style = 'comic' } = {}) {
  const name = String(movieName)
    .toLowerCase()
    .split(/[\\/]/)
    .pop()
    .replace(/\.[^.]*$/, '');
  const { durationSec, title } = Object.hasOwn(CUTSCENE_CATALOG, name)
    ? CUTSCENE_CATALOG[name]
    : CUTSCENE_CATALOG.fallback;
  const intro = name === 'introf01',
    credit = name === 'credf01';
  const shots = timeline(intro, credit, durationSec);
  function sample(tSec) {
    const t = Math.min(durationSec, Math.max(0, tSec));
    let elapsed = t,
      index = 0;
    while (index < shots.length - 1 && elapsed >= shots[index][1]) elapsed -= shots[index++][1];
    const [shot, length] = shots[index],
      last = index === shots.length - 1;
    const hold = last ? 0.86 : shot === 'duet' && index < 6 ? 0.91 : 1;
    const u = clamp(elapsed / length / hold),
      v = smooth(u),
      cycle = Math.max(
        0,
        Math.floor((index - (intro ? ambush.length : credit ? opening.length : 3)) / 8) + 1,
      );
    const entities = [];
    const add = (key, stem, xform, flags = {}) =>
      entities.push({
        id: entityId(key),
        asset: stem + '.geo',
        xform: new Float64Array(xform),
        classId: flags.classId || (stem.endsWith('bdym') ? 1 : 0),
        parentId: flags.parentId ? entityId(flags.parentId) : 0,
        isPlayerPart: !!flags.isPlayerPart,
        isCockpit: !!flags.isCockpit,
      });
    let z = 368 + u * length * 23,
      x = -1.45,
      camera,
      lightingPreset = 'midnight',
      lift = 0,
      pitch = 0;
    let caption = '',
      flash = 0;
    if (cycle) {
      // Alternate banks of the canyon and the time of night between chapters.
      z += [0, 22, -72, 118, 58, -18][cycle];
      if (intro && cycle === 3) lightingPreset = 'sunset';
    }
    switch (shot) {
      case 'title':
      case 'prologue':
      case 'ridge': {
        const high = shot !== 'title';
        lightingPreset = shot === 'prologue' ? 'midnight' : cycle % 2 === 0 ? 'golden' : 'sunset';
        z = (cycle ? 485 : 322) + u * length * 22;
        camera = look(7 - 12 * v, (high ? 16 : 6) - v * (high ? 11 : 4), z + 19 - 8 * v, 0, 2.1, z, 0.49);
        car(add, 'red', 'al11', 2, z - 2 + v, z);
        if (!credit && !intro && index === 0) caption = title;
        if (cycle > 0) {
          camera = look((cycle % 2 ? 1 : -1) * (7 - 10 * v), 8 + 17 * v, z - 15, 0, 0.9, z - 1, 0.53);
          if (credit) caption = 'High Desert  /  3D';
        }
        break;
      }
      case 'tail': {
        const side = cycle % 2 ? 1 : -1;
        z = 482 + 110 * u;
        camera = look(x + side * (4 - 6 * v), 0.5 + v * 1.3, z - 8, x, 0.87, z, 0.38);
        car(add, 'scout', 'fy11', 2.5, z + 14 - 6 * v, z + 14 - 6 * v);
        break;
      }
      case 'bridge': {
        // Crane down to the crossroads as the convoy closes ranks.
        z = 540 + 61 * u;
        camera = look(-7 + 11 * v, 27 - 21 * v, z + 16 - 7 * v, 0, 0.9, z - 3, 0.56);
        car(add, 'red', 'al11', 2, z - 7 + 6 * v, z - 7 + 6 * v);
        break;
      }
      case 'chase':
      case 'wheel': {
        const macro = shot === 'wheel';
        x = macro ? -1.2 : -0.2 + 0.45 * sin(5 * u);
        const gap = macro ? 8 : 13 - 5 * v;
        car(add, 'hound', 'go11', macro ? 0.2 : 3.7, z - gap, z - gap);
        car(add, 'crow', 'fy11', -4, z - gap - 4, z - gap - 4);
        if (!macro) {
          for (const s of [-1, 1])
            if ((elapsed * 6 + s * 0.18 + 1) % 1 < 0.43)
              add('flash' + s, 'x1_muzf1', pose(s > 0 ? 3.7 : -4, 1.74, z - gap + (s > 0 ? 0.55 : -3.45)));
        }
        camera = macro
          ? look(x + 1.92 - 0.16 * v, 0.35 + 0.19 * v, z + 2.57 + 0.19 * v, x + 1.19, 0.42, z + 1.23, 0.51)
          : look(x + 0.55 - 1.1 * v, 0.45 + 0.39 * v, z + 7.6 - 0.9 * v, x, 0.94, z + 0.5, 0.36);
        break;
      }
      case 'cab':
        cockpit(add, x, z, t);
        camera = look(
          x - 0.408,
          1.33,
          z + 0.025,
          x - 0.408 + 0.04 * sin(t * 3),
          1.02 - 0.12 * v,
          z + 1,
          1,
          0,
        );
        car(add, 'scout', 'fy11', 1.95, z + 17 - 8 * v, z + 17 - 8 * v);
        break;
      case 'blast': {
        // Track the projectile in slow motion; retain the blast's world position after impact.
        const dt = elapsed - 1.11,
          age = Math.max(0, dt),
          p = clamp((elapsed - 0.16) / 0.95);
        z = 420 + dt * 4;
        const target = 408 + dt * 4 + age * 4.5;
        car(add, 'hound', 'go11', 1, target, target, age * (13 - 8 * age), -age * 5);
        if (dt < 0 && elapsed >= 0.16)
          add(
            'flare',
            'mrocket',
            pose(x - 0.32 + 2.77 * p, 1.62 + 0.5 * sin(PI * p) - 0.58 * p, z - 0.6 - 10.15 * p, 0, PI - 0.25),
          );
        if (dt >= 0) {
          add('blast', 'x1_carx1', pose(1, 0.65, 409));
          add('embers', 'x1_fire1', pose(0.3, 0.65 + age * (13 - 8 * age), target - 1.6));
          flash = clamp(1 - age * 9);
        }
        const pull = smooth((dt + 0.4) / 0.76);
        camera = look(12.5 + 5 * pull, 1.65 + pull, z - 6 - pull, 0, 1.25 + 2.1 * pull, z - 5.7 - pull, 0.62);
        break;
      }
      case 'jump': {
        lightingPreset = 'golden';
        x = -24;
        z = 611 + u * 75;
        add('ramp', 'aa1_rmp5', pose(x, 8, 603, 0, PI));
        const f = clamp((z - 617.55) / 65);
        lift = z < 617.55 ? (16 * (z - 588.45)) / 29.1 : 16 * (1 - f) + 36 * f * (1 - f);
        pitch = -Math.atan(z < 617.55 ? 0.55 : (20 - 72 * f) / 65) * smooth((686 - z) / 5);
        camera = look(x + 23, 8 + 11 * (1 - smooth(u * 3)), z + 8 - 14 * v, x, lift * 0.82 + 1, z, 0.56);
        caption = credit ? 'Stunts  /  Barnstormer' : '';
        break;
      }
      case 'neon':
        z = 302 + u * 52;
        camera = look(8, 1.05 + v * 2, z + 4, x - 2, 1.7, z, 0.52);
        caption = credit ? 'On location  /  Mirage Co.' : 'Mirage County';
        break;
      case 'duet': {
        lightingPreset = intro ? 'golden' : 'sunset';
        z = 526 + 42 * u;
        const a = (v - 0.5) * 1.18 * (cycle % 2 ? -1 : 1);
        camera = look(10 * sin(a), 1.85 - 1.12 * v, z + 10 * cos(a), 0, 1.12, z, 0.36);
        car(add, 'red', 'al11', 1.8, z - 1.4 + 1.8 * v, z - 1.4 + 1.8 * v);
        break;
      }
    }
    if (cycle > 0 && intro && shot === 'duet' && !last) lightingPreset = 'sunset';
    if (shot !== 'cab') car(add, 'hero', 'pp11', x, z, z, lift, pitch);
    town(add, z);
    const scene = {
      timestampMs: t * 1000,
      missionPath: '',
      activeSmack: name + '.smk',
      active3d: true,
      camera: { ...camera, farClip: 1800, subjectEntity: entityId(shot === 'cab' ? 'bdym' : 'herom') },
      entities,
      telemetry: {
        playerPos: [X + x, 0.74 + lift, z],
        headingDeg: 0,
        speedMph: shot === 'blast' ? 9 : 49,
        firing: false,
        radarContacts: [],
      },
    };
    return {
      scene,
      options: { lightingPreset, style, bloom: true, biome: true },
      overlay: {
        shot,
        u,
        caption,
        flash,
        sting: shot === 'duet' && u > 0.48,
        iris: last ? clamp((elapsed - length + 0.48) / 0.48) : 0,
        wipe: index > 0 && shot !== 'duet' ? clamp(1 - elapsed / 0.135) : 0,
      },
    };
  }
  return { durationSec, sample, renderOverlay };
}

function renderOverlay(ctx, w, h, o, tSec) {
  ctx.save();
  const bar = Math.max(0, (h - w / 2.39) / 2);
  ctx.translate(w / 2, h / 2);
  ctx.scale(w / 1000, w / 1000);
  const edge = 500 / 2.39;
  ctx.fillStyle = '#050409';
  ctx.fillRect(-500, (-h * 500) / w, 1000, (bar * 1000) / w + 0.4);
  ctx.fillRect(-500, edge - 0.4, 1000, (bar * 1000) / w + 0.4);
  ctx.beginPath();
  ctx.rect(-500, -edge, 1000, 2 * edge);
  ctx.clip();
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  const colors = ['#611d38', '#bd342b', '#f77b23', '#ffcc54', '#fff3bb'];
  function marquee(text, x, y, size, width) {
    ctx.save();
    ctx.translate(x, y);
    ctx.transform(1, 0, -0.15, 1, 0, 0);
    ctx.font = '1000 ' + size + 'px "DejaVu Sans", sans-serif';
    ctx.scale(width / ctx.measureText(text).width, 1);
    for (let i = 0; i < 5; i++) {
      ctx.lineWidth = i === 0 ? 13 : 4;
      ctx.strokeStyle = i === 0 ? '#1d0d24' : colors[i - 1];
      ctx.strokeText(text, 0, 12 - 3 * i);
    }
    const g = ctx.createLinearGradient(0, -size * 0.74, 0, 0);
    for (const [p, c] of [
      [0, '#fffde4'],
      [0.42, '#ffca59'],
      [0.49, '#fffad4'],
      [0.5, '#da4d25'],
      [1, '#ffc141'],
    ])
      g.addColorStop(p, c);
    ctx.fillStyle = g;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }
  if (o.shot === 'title') {
    ctx.save();
    ctx.translate(-12, -77);
    ctx.scale(0.91 + 0.09 * smooth(o.u * 3), 1);
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = colors[4 - i];
      ctx.fillRect(-433, -56 + i * 13, 866, 9);
    }
    marquee('INTERSTATE ’76', 0, 2, 99, 713);
    ctx.restore();
  } else if (o.shot === 'prologue') {
    ctx.fillStyle = '#110a22b0';
    ctx.fillRect(-500, -edge, 1000, 2 * edge);
    marquee('SUMMER 1976', 0, -32, 72, 494);
    ctx.fillStyle = '#fff4cc';
    ctx.font = 'bold 23px monospace';
    ctx.fillText('FUEL IS SCARCE.', 0, 38);
    ctx.fillText('THE HIGHWAYS BELONG TO THE VIGILANTES.', 0, 76);
  }
  if (o.caption) {
    ctx.save();
    if (o.shot === 'neon') ctx.translate(623, -280);
    ctx.fillStyle = '#22112c';
    ctx.fillRect(-500, 116, 377, 58);
    ctx.fillStyle = '#ff9232';
    ctx.fillRect(-500, 174, 367, 6);
    ctx.font = 'italic 900 26px sans-serif';
    ctx.fillStyle = '#ffe595';
    ctx.fillText(o.caption.toUpperCase(), -303, 154, 317);
    ctx.restore();
  }
  if (o.shot === 'duet' || o.shot === 'wheel') {
    for (let i = 0; i < 28; i++) {
      const a = i * 2.4,
        r = 0.76 + 0.23 * (((o.u === 1 ? 0 : tSec) * 2 + i * 0.37) % 1);
      ctx.strokeStyle = '#fff2bf85';
      ctx.lineWidth = (i % 3) + 1;
      ctx.beginPath();
      ctx.moveTo(535 * cos(a), 245 * sin(a));
      ctx.lineTo(535 * cos(a) * r, 245 * sin(a) * r);
      ctx.stroke();
    }
  }
  if (o.sting) marquee('’76', 361, -82, 104, 173);
  if (o.flash) {
    ctx.fillStyle = 'rgba(255,230,161,' + o.flash * 0.69 + ')';
    ctx.fillRect(-500, -edge, 1000, 2 * edge);
  }
  if (o.wipe) {
    ctx.save();
    ctx.transform(1, 0, -0.32, 1, 0, 0);
    colors.forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.fillRect(690 - 1420 * o.wipe + 17 * i, -edge, 14, 2 * edge);
    });
    ctx.restore();
  }
  if (o.iris) {
    ctx.beginPath();
    ctx.rect(-500, -edge, 1000, 2 * edge);
    ctx.moveTo(550 * (1 - o.iris), 0);
    ctx.arc(0, 0, 550 * (1 - o.iris), 0, PI * 2, true);
    ctx.fillStyle = 'black';
    ctx.fill('evenodd');
  }
  ctx.restore();
}
