// Original metric surfaces. No game installation or third-party authoring tools needed.
import { buildSampleGlb } from './hd_pack_loader.mjs';
import { buildPassengerFleetEntries } from './hd_fleet_passenger.mjs';
import { buildCoachEntries, buildCoachVariantEntries } from './hd_fleet_coaches.mjs';
import { buildCommercialFleetEntries, STOCK_WHEEL_EXCLUSIONS } from './hd_fleet_commercial.mjs';
export { SHARED_VARIANT_TRIGGERS, resolveVehicleVariantStem } from './hd_vehicle_variants.mjs';

const { sin, cos, PI, hypot, max, min } = Math,
  tau = 2 * PI;
const sub = (a, b) => a.map((x, i) => x - b[i]);
const sides = [-1, 1],
  ring = (n, fn) => Array.from({ length: n }, (_, i) => fn((tau * i) / n, i));
function paint(
  name,
  rgb,
  metallicFactor = 0,
  roughnessFactor = 0.78,
  emissiveFactor = [0, 0, 0],
) {
  return {
    name,
    pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor, roughnessFactor },
    emissiveFactor,
  };
}
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a],
  unit = (v) => v.map((x) => x / hypot(...v));
const quadUV = [
  [0, 1],
  [1, 1],
  [1, 0],
  [0, 0],
];
class Mesh {
  constructor() {
    this.groups = new Map();
  }
  face(mat, points, uv = quadUV) {
    if (!this.groups.has(mat))
      this.groups.set(mat, { positions: [], normals: [], uvs: [], indices: [], material: this.groups.size });
    const g = this.groups.get(mat),
      start = g.positions.length / 3,
      n = unit(cross(sub(points[1], points[0]), sub(points[2], points[0])));
    points.forEach((p, i) => {
      g.positions.push(p[0], p[1], p[2]);
      g.normals.push(...n);
      g.uvs.push(...(uv[i] ?? [0, 0]));
      if (i >= 2) g.indices.push(start, start + i - 1, start + i);
    });
  }
  // Lower loop winds toward the upper loop. Caps and skirts share the seam.
  loft(mat, a, b, caps = true) {
    if (caps) {
      this.face(mat, [...a].reverse());
      this.face(mat, b);
    }
    a.forEach((p, i) => {
      const j = (i + 1) % a.length;
      this.face(mat, [p, a[j], b[j], b[i]]);
    });
  }
  tube(mat, x, y, z, r, h, n = 12, top = r) {
    const layer = (r, y) => ring(n, (a) => [x + r * cos(a), y, z - r * sin(a)]);
    this.loft(mat, layer(r, y - h / 2), layer(top, y + h / 2));
  }
  write(emit, name, lo, hi) {
    // Map the complete sculpt to the attachment envelope. Transform normals
    // with the inverse transpose.
    const groups = [...this.groups.values()],
      lower = [Infinity, Infinity, Infinity],
      upper = lower.map((x) => -x);
    for (const { positions: p } of groups)
      for (let i = 0; i < p.length; i++) {
        const k = i % 3;
        lower[k] = min(lower[k], p[i]);
        upper[k] = max(upper[k], p[i]);
      }
    const scale = lo.map((x, i) => (hi[i] - x) / (upper[i] - lower[i] || 1));
    for (const { positions: p, normals: n } of groups)
      for (let i = 0; i < p.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          p[i + k] = lo[k] + (p[i + k] - lower[k]) * scale[k];
          n[i + k] /= scale[k] || 1;
        }
        const l = hypot(n[i], n[i + 1], n[i + 2]);
        for (let k = 0; k < 3; k++) n[i + k] /= l;
      }
    const data = buildSampleGlb({ name, materials: [...this.groups.keys()], primitives: groups });
    emit({
      name,
      relPath: 'remaster/models/' + name + '.glb',
      bytes: data,
      file: data,
      triangles: groups.reduce((s, g) => s + g.indices.length / 3, 0),
    });
  }
}
// Attachment half-extents (metres), or min/max for off-centre pivots.
const sizes = {
  mbalfire: [0.34287, 0.36414, 0],
  mcaltrop: [2, 0, 2],
  mfirespl: [2, 0, 2],
  mlndmine: [0.20223, 0.03225, 0.20223],
  mmortar: [0.02826, 0.03994, 0.02826],
  moilspil: [2, 0, 2],
  mrocket: [0.06539, 0.05806, 0.25204],
  mwpmortr: [0.03239, 0.06768, 0.03239],
  wa11lwl0: [0.63656, -0.6559, -0.34389, 0.84114, 0.00001, 0.34399],
  wa11rwl0: [-0.84056, -0.65596, -0.34392, -0.63578, -0.00005, 0.34395],
  x1_muzf1: [-0.34764, -0.29412, -0.00676, 0.34649, 0.29209, 0.00085],
};

for (const side of 'lr')
  for (const v of '456789a') sizes['wa11' + side + 'wl' + v] = sizes['wa11' + side + 'wl0'];

export const COMBAT_FLEET_INFO = Object.freeze({
  name: 'Last Run to Mirage County',
  version: 3,
  modelCount: 287,
  description: '1976 pursuit cars, desert customs, heavy haulers and arcade combat effects.',
});

const chrome = paint('Mirror trim', [0.91, 0.95, 1], 0.94, 0.17),
  steel = paint('Machine finish', [0.49, 0.55, 0.62], 0.74, 0.31),
  dark = paint('Black oxide', [0.075, 0.079, 0.095], 0.35, 0.4),
  rubber = paint('Rubber', [0.108, 0.105, 0.117]),
  cream = paint('Porcelain', [0.99, 0.93, 0.78], 0.16, 0.29),
  gold = paint('Honey gold', [1, 0.69, 0.19], 0.45, 0.28),
  scarlet = paint('Cardinal', [0.83, 0.025, 0.01], 0.24, 0.32),
  light = (name, rgb) => paint(name, rgb, 0.1, 0.21, rgb),
  lamp = light('Halogen', [1, 0.81, 0.48]),
  red = light('Stop', [0.94, 0.009, 0.002]),
  amber = light('Marker', [1, 0.24, 0.009]);

// Axis-aligned lathe. Split normals between profile steps for hard machined edges.
function spin(m, mat, center, axis, profile, n = 16) {
  const layer = ([d, r]) =>
    ring(n, (a) => {
      const p = center.slice();
      p[axis] += d;
      p[(axis + 1) % 3] += r * cos(a);
      p[(axis + 2) % 3] += r * sin(a);
      return p;
    });
  let prev = layer(profile[0]);
  m.face(mat, [...prev].reverse());
  for (const row of profile.slice(1)) {
    const next = layer(row);
    m.loft(mat, prev, next, false);
    prev = next;
  }
  m.face(mat, prev);
}
function wheels(m, name) {
  const variant = parseInt(name.at(-1), 16);
  spin(
    m,
    rubber,
    [0, 0, 0],
    0,
    [
      [-0.35, 0.86],
      [-0.287, 0.978],
      [-0.214, 1],
      [0.214, 1],
      [0.287, 0.978],
      [0.35, 0.86],
    ],
    24,
  );
  for (const s of sides) {
    const side = (mat, x, r, depth, n = 20) =>
      spin(
        m,
        mat,
        [s * x, 0, 0],
        0,
        [
          [-depth, r],
          [depth, r],
        ],
        n,
      );
    side(steel, 0.35, 0.789, 0.008, 28);
    side(rubber, 0.361, 0.756, 0.007, 28);
    side(chrome, 0.37, 0.661, 0.019, 28);
    side(dark, 0.392, 0.573, 0.01, 28);
    side(steel, 0.404, 0.458, 0.009, 24);
    side(dark, 0.416, 0.391, 0.005, 24);
    const count = 5 + (variant % 4);
    for (let j = 0; j < count; j++) {
      const a = (j * tau) / count;
      const point = (t, r, d) => [s * t, r * cos(a) - d * sin(a), r * sin(a) + d * cos(a)];
      const spoke = (t) => [
        point(t, 0.153, -0.062),
        point(t, 0.569, -0.112),
        point(t, 0.569, 0.112),
        point(t, 0.153, 0.062),
      ];
      m.loft(variant % 3 === 1 ? gold : chrome, spoke(0.409), spoke(0.453));
      spin(
        m,
        chrome,
        point(0.466, 0.142, 0),
        0,
        [
          [-0.013, 0.027],
          [0.013, 0.027],
        ],
        6,
      );
    }
    side(steel, 0.428, 0.205, 0.035, 12);
    side(variant % 3 === 1 ? scarlet : chrome, 0.475, 0.099, 0.019, 12);
  }
}

function splash(m, name) {
  const fire = name !== 'moilspil',
    vertical = name === 'mbalfire';
  const palette = fire
    ? [
        light('Ember', [0.69, 0.008, 0.001]),
        light('Flame', [1, 0.061, 0.002]),
        amber,
        light('Solar', [1, 0.56, 0.025]),
        lamp,
      ]
    : [
        [0.032, 0.033, 0.058],
        [0.255, 0.093, 0.317],
        [0.028, 0.27, 0.316],
        [0.3, 0.162, 0.059],
        [0.036, 0.044, 0.073],
      ].map((c) => paint('Oil film', c, 0.64, 0.103));
  const contours = palette.map((_, j) => {
    const loop = ring(80, (a, i) => {
      const r =
        (1 - j * 0.154) *
        (1 +
          0.091 * sin(a * 5 + j * 0.68) +
          0.056 * cos(a * 9) +
          0.038 * cos(a * 13 + j) +
          (fire ? 0.184 * sin(i * 7.88) : 0));
      return [r * cos(a), j * 0.111, -r * sin(a)];
    });
    return loop.map(([x, y, z]) => (vertical ? [x, -z, y] : [x, y, z]));
  });
  contours.forEach((loop, j) => {
    const inner = contours[j + 1];
    if (inner) m.loft(palette[j], loop, inner, false);
    else
      for (let i = 0; i < loop.length; i++)
        m.face(palette[j], [vertical ? [0, 0, 0.5] : [0, 0.5, 0], loop[i], loop[(i + 1) % loop.length]]);
  });
}
function effects(m, name) {
  if (['moilspil', 'mbalfire', 'mfirespl'].includes(name)) return splash(m, name);
  if (name === 'mrocket') {
    spin(
      m,
      steel,
      [0, 0, 0],
      2,
      [
        [-1.94, 0.233],
        [-1.69, 0.309],
        [1.21, 0.309],
        [1.413, 0.267],
      ],
      24,
    );
    spin(
      m,
      scarlet,
      [0, 0, 0],
      2,
      [
        [1.411, 0.27],
        [1.69, 0.245],
        [2.093, 0.131],
        [2.33, 0.014],
      ],
      24,
    );
    for (const z of [-1.71, -1.48, 1.116])
      spin(
        m,
        dark,
        [0, 0, z],
        2,
        [
          [-0.044, 0.318],
          [0.044, 0.318],
        ],
        24,
      );
    spin(
      m,
      chrome,
      [0, 0, 0],
      2,
      [
        [-2.194, 0.299],
        [-1.911, 0.199],
      ],
      20,
    );
    spin(
      m,
      amber,
      [0, 0, 0],
      2,
      [
        [-2.21, 0.249],
        [-2.195, 0.249],
      ],
      20,
    );
    spin(
      m,
      lamp,
      [0, 0, 0],
      2,
      [
        [-2.225, 0.154],
        [-2.212, 0.154],
      ],
      20,
    );
    for (let i = 0; i < 4; i++) {
      const a = (i * PI) / 2 + 0.39;
      const layer = (t) =>
        [
          [0.231, -2.09],
          [0.72, -2.26],
          [0.709, -1.844],
          [0.23, -0.865],
        ].map(([r, z]) => [r * cos(a) - t * sin(a), r * sin(a) + t * cos(a), z]);
      m.loft(i % 2 ? scarlet : chrome, layer(0.037), layer(-0.037));
    }
  } else if (name === 'mmortar' || name === 'mwpmortr') {
    const hot = name === 'mwpmortr';
    spin(
      m,
      hot ? cream : dark,
      [0, 0, 0],
      1,
      [
        [-1, 0.59],
        [-0.88, 0.91],
        [-0.67, 1],
        [0.37, 1],
        [0.69, 0.875],
        [0.927, 0.544],
        [1, 0.32],
      ],
      24,
    );
    for (let i = -3; i <= 2; i++) m.tube(hot ? amber : steel, 0, i * 0.186, 0, 1.027, 0.062, 24);
    m.tube(gold, 0, 0.669, 0, 0.916, 0.082, 24);
    m.tube(hot ? lamp : scarlet, 0, 1.02, 0, 0.337, 0.171, 16, 0.213);
  } else if (name === 'mlndmine') {
    const olive = paint('Ranger', [0.28, 0.33, 0.098], 0.4, 0.4);
    spin(
      m,
      olive,
      [0, 0, 0],
      1,
      [
        [0, 0.89],
        [0.079, 1],
        [0.407, 1],
        [0.571, 0.86],
      ],
      8,
    );
    m.tube(dark, 0, 0.19, 0, 1.012, 0.089, 8);
    m.tube(steel, 0, 0.602, 0, 0.69, 0.089, 16);
    m.tube(olive, 0, 0.731, 0, 0.591, 0.191, 16, 0.546);
    m.tube(dark, 0, 0.82, 0, 0.241, 0.087);
    m.tube(red, 0, 0.913, 0, 0.178, 0.142, 16, 0.118);
    for (let j = 0; j < 8; j++)
      m.tube(gold, 0.776 * cos((j * PI) / 4), 0.583, 0.776 * sin((j * PI) / 4), 0.051, 0.066, 6);
  } else if (name === 'mcaltrop') {
    m.tube(steel, 0, 0.199, 0, 0.186, 0.699, 8, 0.093);
    for (let i = 0; i < 4; i++) {
      const a = [0.16, 1.39, 2.87, 4.54][i],
        tip = [cos(a), i === 1 ? 1 : 0.31, sin(a)];
      const base = [
        [0.165, 0.14, 0],
        [0, 0.28, 0.199],
        [-0.165, 0.14, 0],
        [0, -0.32, -0.195],
      ];
      const loop = base.map(([u, h, r]) => [r * cos(a) - u * sin(a), h, r * sin(a) + u * cos(a)]);
      for (let j = 0; j < 4; j++) m.face([steel, chrome, dark, steel][j], [tip, loop[(j + 1) % 4], loop[j]]);
    }
  } else if (name === 'x1_muzf1') {
    for (const [i, mat] of [amber, gold, lamp].entries()) {
      const rim = ring(16, (a, j) => {
        const r = (j % 4 === 0 ? 1 : j % 2 ? 0.213 : 0.404) * (1 - 0.218 * i);
        return [r * cos(a), r * sin(a), i * 0.17];
      });
      for (let j = 0; j < 16; j++) m.face(mat, [[0, 0, i * 0.17 + 0.129], rim[j], rim[(j + 1) % 16]]);
    }
  } else throw Error('Unknown effect ' + name);
}
export function buildCombatFleetEntries({ onProgress } = {}) {
  const entries = [];
  function emit(entry) {
    if (STOCK_WHEEL_EXCLUSIONS.includes(entry.name)) return;
    entries.push(entry);
    onProgress?.(entries.length, COMBAT_FLEET_INFO.modelCount, entry.name);
  }
  for (const build of [buildPassengerFleetEntries, buildCoachEntries, buildCoachVariantEntries, buildCommercialFleetEntries])
    for (const entry of build()) emit(entry);
  for (const [name, bounds] of Object.entries(sizes)) {
    const m = new Mesh();
    if (name.startsWith('wa')) wheels(m, name);
    else effects(m, name);
    // Keep a submillimetre relief on flat attachments to avoid degenerate triangles.
    const hi = bounds.slice(-3),
      lo = bounds.length === 6 ? bounds.slice(0, 3) : hi.map((v) => -v);
    for (let i = 0; i < 3; i++)
      if (hi[i] === lo[i]) {
        lo[i] -= 0.00075;
        hi[i] += 0.00075;
      }
    m.write(emit, name, lo, hi);
  }
  return entries;
}
