// Clean-room commercial fleet. Coordinates are metres, +Z faces the road.
// Keep the ordinary stems available even when a tanker is in the same scene.
import { buildSampleGlb } from './hd_pack_loader.mjs';
import { blueCab } from './hd_vehicle_variants.mjs';

export const STOCK_WHEEL_EXCLUSIONS = Object.freeze([
  'wo11rwl1',
  'wo11lwl1',
  'wc11rwl1',
  'wc11lwl1',
  'wd11rwl1',
  'wd11lwl1',
  'we11rwl1',
  'we11lwl1',
]);
export { COMMERCIAL_TRIGGERS as SHARED_VARIANT_TRIGGERS } from './hd_vehicle_variants.mjs';
// Attachment envelopes shared with the fleet dispatcher. Off-centre wheel
// pivots use min/max pairs. All other values are half-extents.
const sizes = {
  cv11bdyb: [1.04031, 0.90109, 0.73852],
  cv11bdyf: [1.0297, 0.89641, 0.73383],
  cv11bdym: [1.01533, 0.86615, 1.1414],
  cv11bdyt: [0.95442, 0.03276, 1.14617],
  cv11blgt: [1.01256, 0.1129, 0.00345],
  cv11hlgt: [0.90412, 0.15526, 0],
  cv11tlgt: [1.00216, 0.17887, 0.00345],
  xk11bdyf: [0.53543, 0.75777, 1.22072],
  xk11bdym: [0.53543, 0.75415, 0.24403],
  xk11bdyb: [0.79119, 0.75511, 0.86372],
  xk11bdyt: [0.98676, 0.47008, 0.86301],
  mc11bdyb: [1.5, 1.35, 3],
  ml11bdyb: [0.08757, 0, 0.14725],
  ml11bdyf: [1.15269, 1.00558, 0.93104],
  ml11bdym: [0.08757, 0, 0.14725],
  ml11bdyt: [1.08338, 0.10328, 0.92126],
  ml11blgt: [1.30551, 0.16662, 0.00049],
  ml11bmpb: [1.315, 0.32083, 0.055],
  ml11chas: [0.45239, 0.33224, 3.14159],
  ml11gasl: [0.3298, 0.21629, 0.39878],
  ml11gasr: [0.3298, 0.21629, 0.39878],
  ml11hlgt: [1.02883, 0.18631, 0],
  ml11tlgt: [1.30551, 0.16662, 0.00049],
  mt11bdyb: [1.33477, 0.93011, 3.38665],
  mt11blgt: [1.30551, 0.16662, 0.00049],
  mt11bmpb: [1.315, 0.32083, 0.055],
  mt11chas: [0.50018, 0.09795, 4.87656],
  mt11feed: [0.175, 0.28356, 0.39288],
  mt11tlgt: [1.30551, 0.16662, 0.00049],
  mx11bdyb: [1.44262, 0.20379, 0.02761],
  mx11bdyf: [1.63139, 0.64357, 0.87399],
  mx11bdym: [1.29833, 0.4892, 0.61428],
  mx11bdyt: [1.23841, 0.35465, 0.58026],
  mx11blgt: [1.38181, 0.16662, 0.00049],
  mx11boxl: [0.22546, 0.09489, 0.14912],
  mx11chas: [0.50688, 0.10979, 3.15423],
  mx11fwll: [1.55624, 0.23721, 0.60265],
  mx11gasl: [0.50247, 0.21629, 0.39878],
  mx11gasr: [0.50247, 0.21629, 0.39878],
  mx11hlgt: [1.54173, 0.18631, 0],
  mx11padd: [0.50324, 0.01292, 0.69467],
  mx11pipl: [0.09895, 1.44662, 0.1029],
  mx11pipr: [0.09908, 1.44662, 0.1029],
  mx11tbxl: [0.50933, 0.2636, 0.29063],
  mx11tbxr: [0.50934, 0.2636, 0.29063],
  mx11tlgt: [1.38181, 0.16662, 0.00049],
  sv11bdyb: [1.04031, 0.9011, 0.73852],
  sv11bdyf: [1.0297, 0.89641, 0.73382],
  sv11bdym: [1.01533, 0.86615, 1.1414],
  sv11bdyt: [0.95442, 0.03276, 1.14618],
  sv11blgt: [0.98138, 0.1129, 0.00345],
  sv11hlgt: [0.90412, 0.15526, 0],
  sv11tlgt: [0.98138, 0.1129, 0.00345],
  wx11lwl1: [0.68392, -1.30857, -0.68679, 1.0154, -0.00167, 0.68381],
  wx11rwl1: [-1.01583, -1.30865, -0.68682, -0.68417, -0.00174, 0.68378],
  wy11lwl1: [0.98196, -1.75205, -0.92136, 1.51686, -0.00077, 0.91528],
  wy11rwl1: [-1.52581, -1.75216, -0.92142, -0.97419, -0.00088, 0.91522],
  xb11bdyb: [1.2537, 1.34688, 1.41501],
  xb11bdyf: [1.2537, 1.34688, 1.42474],
  xb11bdym: [1.2537, 1.34688, 1.42245],
  xb11bdyt: [0.99983, 0, 1.42245],
  xb11blgt: [0.98016, 0.21344, 0.00049],
  xb11hlgt: [0.99367, 0.15526, 0],
  xb11tlgt: [0.98016, 0.21344, 0.00049],
};

export const COMMERCIAL_STEMS = Object.freeze(Object.keys(sizes));

// The pack's metric mesh conventions, with material groups local to each GLB.
const { sin, cos, PI, hypot, abs, max, min } = Math,
  tau = 2 * PI;
const sub = (a, b) => a.map((x, i) => x - b[i]);
const sides = [-1, 1],
  ring = (n, fn) => Array.from({ length: n }, (_, i) => fn((tau * i) / n, i));
function paint(name, rgb, metallicFactor = 0, roughnessFactor = 0.78, emissiveFactor = [0, 0, 0]) {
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
  groups = new Map();
  face(mat, points, uv = quadUV) {
    if (!this.groups.has(mat))
      this.groups.set(mat, { positions: [], normals: [], uvs: [], indices: [], material: this.groups.size });
    const g = this.groups.get(mat),
      start = g.positions.length / 3,
      n = unit(cross(sub(points[1], points[0]), sub(points[2], points[0])));
    points.forEach((p, i) => {
      g.positions.push(...p);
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
  box(mat, x, y, z, w, h, d, warp = (p) => p) {
    const layer = (s) =>
      [
        [-1, -1],
        [-1, 1],
        [1, 1],
        [1, -1],
      ].map(([u, v]) => warp([x + (u * w) / 2, y + (s * h) / 2, z + (v * d) / 2]));
    this.loft(mat, layer(-1), layer(1));
  }
  tube(mat, x, y, z, r, h, n = 12, top = r) {
    const layer = (r, y) => ring(n, (a) => [x + r * cos(a), y, z - r * sin(a)]);
    this.loft(mat, layer(r, y - h / 2), layer(top, y + h / 2));
  }
  beam(mat, a, b, w, d = w) {
    const t = unit(sub(b, a)),
      u = unit(cross(t, abs(t[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0])),
      v = cross(t, u);
    const layer = (p) =>
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([i, j]) => p.map((q, k) => q + (i * w * u[k] + j * d * v[k]) / 2));
    this.loft(mat, layer(a), layer(b));
  }
  write(name, lo, hi) {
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
    return {
      name,
      relPath: 'remaster/models/' + name + '.glb',
      bytes: data,
      file: data,
      triangles: groups.reduce((s, g) => s + g.indices.length / 3, 0),
    };
  }
}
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
// Horizontal sections with clipped corners. Each station gives height,
// half-width, rear and front edges, then corner setback.
function shell(m, mat, ...stations) {
  const section = ([y, x, b, f, c = 0.07]) =>
    [
      [-x, b + c],
      [-x, f - c],
      [c - x, f],
      [x - c, f],
      [x, f - c],
      [x, b + c],
      [x - c, b],
      [c - x, b],
    ].map(([u, v]) => [u, y, v]);
  const layers = stations.map(section);
  m.face(mat, [...layers[0]].reverse());
  layers.slice(1).forEach((p, i) => m.loft(mat, layers[i], p, false));
  m.face(mat, layers.at(-1));
}

const color = (name, rgb) => paint(name, rgb, 0.24, 0.36),
  yellow = color('Marigold', [1, 0.63, 0.035]),
  school = color('School yellow', [1, 0.57, 0.015]),
  white = color('Fleet white', [0.98, 0.98, 0.95]),
  cream = color('Sun bleached ivory', [0.84, 0.8, 0.64]),
  faded = paint('Exposed primer', [0.49, 0.478, 0.266]),
  olive = paint('Olive drab', [0.37, 0.395, 0.175], 0.08, 0.62),
  gold = color('Ochre', [0.95, 0.63, 0.065]),
  bronze = color('Copper bronze', [0.509, 0.259, 0.133]),
  red = color('Oxide red', [0.625, 0.066, 0.038]),
  blue = color('Cobalt', [0.029, 0.265, 0.529]),
  ink = paint('Enamel black', [0.052, 0.051, 0.055], 0.1, 0.55),
  rubber = paint('Tire rubber', [0.082, 0.078, 0.075]),
  frame = paint('Graphite', [0.145, 0.153, 0.17], 0.4, 0.47),
  chrome = paint('Polished trim', [0.89, 0.91, 0.95], 0.89, 0.21),
  silver = paint('Aluminium', [0.69, 0.73, 0.79], 0.56, 0.38),
  glass = { ...paint('Blue smoke', [0.32, 0.628, 0.91], 0.18, 0.14), alphaMode: 'BLEND' },
  lamp = paint('Lens', [1, 0.88, 0.64], 0.12, 0.27, [0.68, 0.54, 0.33]),
  amber = color('Amber', [1, 0.28, 0.014]),
  stop = color('Stop ruby', [0.84, 0.015, 0.008]);

// Hand-lettered centreline alphabet on a 4 by 6 grid. Stroke faces follow
// the panel so the same alphabet reads correctly on either flank.
const glyphs = {
  A: '060210304246 0343',
  B: '06003041423303 3344453606',
  C: '4130100105163645',
  D: '06002041452606',
  E: '40000646 0333',
  F: '400006 0333',
  G: '401001051636454323',
  H: '0006 4046 0343',
  I: '0040 2026 0646',
  K: '0006 4004 1346',
  L: '000646',
  M: '0600234046',
  N: '06004640',
  O: '103041453616050110',
  R: '06003041423303 2346',
  S: '40100102133344453606',
  T: '0040 2026',
  U: '000516364540',
  V: '002640',
  Y: '002340 2326',
};
function lettering(m, mat, text, width, height, point, weight = 0.75) {
  const dx = width / (6 * text.length - 2),
    dy = height / 6;
  const project = (x, y) => point(x * dx - width / 2, height / 2 - y * dy);
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ' ') continue;
    for (const path of glyphs[text[i]].split(' ')) {
      for (let j = 2; j < path.length; j += 2) {
        const x = i * 6 + Number(path[j - 2]),
          y = Number(path[j - 1]),
          a = i * 6 + Number(path[j]) - x,
          b = Number(path[j + 1]) - y;
        const k = weight / (2 * hypot(a, b)),
          u = a * k,
          v = b * k;
        m.face(mat, [
          project(x - 0.5 * u + v, y - 0.5 * v - u),
          project(x + a + 0.5 * u + v, y + b + 0.5 * v - u),
          project(x + a + 0.5 * u - v, y + b + 0.5 * v + u),
          project(x - 0.5 * u - v, y - 0.5 * v + u),
        ]);
      }
    }
  }
}
function sign(m, mat, text, x, y, z, w, h, weight) {
  for (const s of sides) lettering(m, mat, text, w, h, (u, v) => [s * x, y + v, z + s * u], weight);
}

// Skirt with a real opening. Each station runs from the wheel arch to the
// common belt line. The clamped ends also support arches split over a seam.
function skirt(m, mat, width, back, front, floor, top, center, r, axle) {
  const stations = [[back, floor]];
  for (let i = 0; i <= 14; i++) {
    const a = (PI * i) / 14,
      z = center - r * cos(a);
    if (z > back && z < front) {
      if (i === 0 && z - 0.045 > back) stations.push([z - 0.045, floor]);
      stations.push([z, axle + r * sin(a)]);
      if (i === 14 && z + 0.045 < front) stations.push([z + 0.045, floor]);
    }
  }
  const edge = (z) => (abs(z - center) < r ? axle + Math.sqrt(r * r - (z - center) ** 2) : floor);
  stations[0][1] = edge(back);
  stations.push([front, edge(front)]);
  const layer = ([z, y]) => [
    [-width, y, z],
    [width, y, z],
    [width, top, z],
    [-width, top, z],
  ];
  m.face(mat, layer(stations[0]).reverse());
  for (let i = 1; i < stations.length; i++) {
    m.loft(mat, layer(stations[i - 1]), layer(stations[i]), false);
    for (const s of sides) {
      if (stations[i - 1][1] === floor && stations[i][1] === floor) continue;
      const pt = ([z, y]) => [s * width, y + 0.013, z];
      m.beam(mat, pt(stations[i - 1]), pt(stations[i]), 0.032);
    }
  }
  m.face(mat, layer(stations.at(-1)));
}
function grille(m, y, z, w, h) {
  m.box(chrome, 0, y, z, w + 0.064, h + 0.064, 0.047);
  m.box(ink, 0, y, z + 0.025, w, h, 0.024);
  for (let i = -3; i <= 3; i++) m.box(frame, 0, y + (i * h) / 8, z + 0.04, w, 0.016, 0.018);
}
function rearDoors(m, z, y, h, w) {
  m.box(ink, 0, y, z, 0.021, h, 0.017);
  for (const s of sides) {
    m.box(ink, s * w, y, z, 0.019, h, 0.015);
    for (const t of sides) {
      m.box(chrome, s * w, y + t * h * 0.35, z - 0.012, 0.1, 0.054, 0.027);
      m.box(ink, (s * w) / 2, y + (t * h) / 2, z, w, 0.018, 0.016);
    }
    m.box(chrome, s * 0.105, y - 0.105, z - 0.021, 0.147, 0.045, 0.034);
  }
}
function van(m, part, service) {
  const base = service ? olive : yellow,
    top = service ? cream : yellow;
  if (part === 'bdyt') {
    shell(m, top, [0, 0.954, -1.012, 1.28, 0.015], [0.065, 0.923, -1.012, 1.28, 0.016]);
    return;
  }
  const front = part === 'bdyf',
    back = part === 'bdyb';
  // Coordinates relative to the CV frame. SV shifts all four panels together.
  const a = front ? 1.194 : back ? -2.489 : -1.014,
    b = front ? 2.662 : back ? -1.012 : 1.269;
  const start = back ? -2.365 : a,
    end = front ? 2.524 : b;
  if (front || back) skirt(m, base, 0.982, start, end, 0.317, 0.853, front ? 1.675 : -1.481, 0.407, 0.38);
  else m.box(base, 0, 0.584, (a + b) / 2, 1.962, 0.536, b - a);
  m.box(base, 0, 0.981, (start + end) / 2, 1.965, 0.259, end - start);
  m.box(top, 0, 1.197, (start + end) / 2, 1.965, 0.177, end - start);
  if (front) {
    // A short, falling bonnet ahead of the angled screen.
    shell(
      m,
      top,
      [1.28, 0.981, a, 2.543, 0.025],
      [1.367, 0.962, a, 2.432, 0.028],
      [1.402, 0.957, a, 2.028, 0.022],
    );
    shell(m, glass, [1.397, 0.954, a, 2.025, 0.04], [2.038, 0.932, a, 1.579, 0.036]);
    shell(
      m,
      top,
      [2.031, 0.952, a, 1.603, 0.026],
      [2.07, 0.957, a, 1.593, 0.03],
      [2.114, 0.921, a, 1.538, 0.02],
    );
    for (const s of sides) {
      m.beam(top, [s * 0.934, 1.37, 2.018], [s * 0.911, 2.052, 1.553], 0.083);
      m.beam(ink, [s * 0.95, 1.407, 1.75], [s * 0.932, 1.75, 1.75], 0.02);
      m.beam(frame, [s * 0.125, 1.44, 2.004], [s * 0.778, 1.49, 1.968], 0.022);
      m.box(chrome, s * 0.793, 0.951, 2.51, 0.34, 0.335, 0.04);
      m.box(amber, s * 0.951, 1.172, 2.468, 0.089, 0.067, 0.091);
    }
    grille(m, 0.941, 2.518, 1.133, 0.345);
    m.box(chrome, 0, 0.545, 2.563, 2.059, 0.21, 0.198);
    m.box(frame, 0, 0.538, 2.655, 1.98, 0.05, 0.014);
  } else {
    m.box(top, 0, 1.666, (start + b) / 2, 1.964, 0.765, b - start);
    if (back) {
      shell(m, top, [2.043, 0.958, start, b, 0.016], [2.114, 0.922, start + 0.058, b, 0.02]);
      rearDoors(m, -2.37, 1.255, 1.452, 0.832);
      m.box(chrome, 0, 0.46, -2.391, 2.08, 0.186, 0.196);
      for (const s of sides) {
        m.box(stop, s * 0.927, 0.969, -2.38, 0.084, 0.456, 0.038);
        m.box(ink, s * 0.418, 1.657, -2.37, 0.731, 0.552, 0.028);
        m.box(glass, s * 0.418, 1.657, -2.389, 0.682, 0.507, 0.017);
      }
      m.box(frame, 0, 0.48, -2.484, 1.898, 0.041, 0.01);
    } else {
      // Sliding side door, driver door and retained forward quarter pane.
      for (const s of sides) {
        for (const z of [-0.947, 0.106, 0.414]) m.box(frame, s * 0.984, 1.211, z, 0.008, 1.53, 0.014);
        for (const y of [0.453, 1.975]) m.box(frame, s * 0.985, y, -0.421, 0.009, 0.014, 1.064);
        for (const z of [-0.03, 0.554]) m.box(chrome, s * 0.997, 1.266, z, 0.036, 0.046, 0.166);
        m.box(ink, s * 0.985, 1.69, 0.866, 0.01, 0.604, 0.778);
        m.box(glass, s * 0.991, 1.69, 0.88, 0.008, 0.552, 0.733);
        m.box(chrome, s * 0.991, 2.022, -0.335, 0.024, 0.035, 1.33);
      }
      if (service) sign(m, white, 'SKEETER', 1.001, 1.673, -0.418, 0.904, 0.182);
    }
  }
  for (const s of sides) {
    m.box(base, s * 0.989, 1.11, (start + end) / 2, 0.043, 0.062, end - start);
    if (service) {
      m.box(ink, s * 0.999, 1.103, (start + end) / 2, 0.027, 0.131, end - start);
      m.box(gold, s * 1.011, 1.104, (start + end) / 2, 0.015, 0.074, end - start);
      // Dry-brush scoring in the weathered paint.
      for (let j = 0; j < 29; j++) {
        const z = start + 0.115 + ((end - start - 0.23) * ((j * 37) % 29)) / 29;
        m.box(
          j % 3 ? olive : faded,
          s * 0.986,
          0.879 + 0.13 * sin(j * 59),
          z,
          0.006,
          0.005 + (j % 4) * 0.003,
          0.035 + 0.026 * (j % 6),
        );
      }
    }
  }
}

function bus(m, part) {
  if (part === 'bdyt') return m.box(white, 0, 0, 0, 2, 0.001, 2.845);
  const front = part === 'bdyf',
    back = part === 'bdyb',
    a = back ? -4.355 : front ? 1.32 : -1.525,
    b = back ? -1.525 : front ? 4.169 : 1.32;
  const end = front ? 4.087 : b;
  const mid = (a + end) / 2,
    d = end - a;
  if (front || back) skirt(m, school, 1.223, a, end, 0.349, 1.224, front ? 3.234 : -2.144, 0.605, 0.545);
  else m.box(school, 0, 0.786, mid, 2.446, 0.875, d);
  m.box(school, 0, 1.954, mid, 2.446, 1.464, d);
  shell(m, school, [2.683, 1.222, a, end, 0.011], [2.886, 1.133, a, end, 0.015]);
  shell(m, white, [2.882, 1.14, a, end, 0.019], [3.043, 0.993, a, end, 0.02]);
  for (const s of sides) {
    const entry = front && s > 0;
    const start = entry ? a + 0.972 : a;
    for (const y of [0.577, 0.754, 1.347, 1.652, 1.743]) {
      let runs = [[start, end]];
      if (y < 1 && front)
        runs = [
          [start, 2.58],
          [3.89, end],
        ];
      if (y < 1 && back) runs = [[a, -2.79]];
      for (const [l, r] of runs) m.box(ink, s * 1.237, y, (l + r) / 2, 0.033, 0.068, r - l);
    }
    const count = entry ? 3 : 4;
    for (let i = 0; i < count; i++) {
      const w = (end - start) / count,
        z = start + (i + 0.5) * w;
      m.box(ink, s * 1.226, 2.176, z, 0.019, 0.843, w - 0.034);
      m.box(glass, s * 1.237, 2.176, z, 0.012, 0.778, w - 0.088);
      m.box(frame, s * 1.245, 2.264, z, 0.009, 0.035, w - 0.075);
    }
    if (entry) {
      m.box(ink, 1.229, 1.499, a + 0.49, 0.018, 2.261, 0.96);
      for (const z of [a + 0.264, a + 0.713]) {
        m.box(school, 1.24, 1.498, z, 0.014, 2.21, 0.427);
        for (const y of [1, 2.041]) {
          m.box(ink, 1.249, y, z, 0.006, 0.93, 0.387);
          m.box(glass, 1.253, y, z, 0.004, 0.848, 0.33);
        }
      }
    }
    m.box(stop, s * 1.203, 2.735, mid, 0.042, 0.071, 0.12);
  }
  if (!front)
    sign(
      m,
      ink,
      back ? 'VALDES' : 'SCHOOL BUS',
      1.232,
      1.055,
      back ? mid - 0.462 : mid,
      back ? 1.564 : 2.553,
      0.189,
      0.91,
    );
  if (front) {
    m.box(school, 0, 1.088, 4.092, 2.424, 1.113, 0.13);
    m.box(ink, 0, 2.145, 4.114, 2.383, 1.045, 0.088);
    m.box(school, 0, 2.757, 4.106, 2.19, 0.257, 0.12);
    for (const s of sides) {
      m.box(glass, s * 0.575, 2.149, 4.161, 1.094, 0.826, 0.009);
      m.beam(ink, [s * 0.093, 1.779, 4.164], [s * 0.886, 1.97, 4.164], 0.017);
      m.box(chrome, s * 0.849, 0.825, 4.149, 0.396, 0.364, 0.038);
    }
    grille(m, 1.002, 4.145, 0.86, 0.81);
    lettering(m, ink, 'SCHOOL BUS', 1.716, 0.163, (u, v) => [-u, 2.758 + v, 4.17], 0.95);
    m.box(ink, 0, 0.461, 4.125, 2.497, 0.212, 0.088);
    for (const s of sides) m.box(stop, s * 0.978, 2.759, 4.166, 0.091, 0.12, 0.01);
  } else {
    rearDoors(m, a - 0.004, 1.586, 2.067, 0.474);
    for (const x of [-0.828, 0, 0.828]) m.box(glass, x, 2.173, a - 0.019, x ? 0.535 : 0.765, 0.745, 0.027);
    m.box(ink, 0, 0.457, a + 0.004, 2.495, 0.219, 0.096);
    lettering(m, ink, 'SCHOOL BUS', 1.607, 0.16, (u, v) => [u, 2.744 + v, a - 0.008]);
    for (const s of sides) m.box(stop, s * 0.931, 1.185, a - 0.023, 0.223, 0.287, 0.037);
  }
}

function cargo(m) {
  shell(m, white, [0, 1.466, -2.957, 3, 0.028], [2.7, 1.466, -2.957, 3, 0.028]);
  for (const y of [0.065, 2.651]) m.box(silver, 0, y, 0.015, 3, 0.094, 5.96);
  for (const s of sides) {
    for (const z of [-2.898, -1.45, 0, 1.45, 2.926]) m.box(silver, s * 1.467, 1.335, z, 0.005, 2.562, 0.011);
    m.box(red, s * 1.476, 1.189, 0, 0.009, 0.058, 5.588);
  }
  sign(m, red, 'MONDO', 1.488, 1.877, 0, 4.684, 0.879, 1.03);
  sign(m, red, 'BURGER', 1.488, 0.681, 0, 3.865, 0.606, 1);
  rearDoors(m, -2.957, 1.337, 2.376, 1.338);
  for (const s of sides) m.box(chrome, s * 1.122, 1.335, -2.986, 0.04, 2.288, 0.028);
  lettering(m, red, 'MONDO', 1.84, 0.426, (u, v) => [u, 1.86 + v, -2.985], 1);
  lettering(m, red, 'BURGER', 1.83, 0.34, (u, v) => [u, 1.277 + v, -2.985], 1);
}
function tank(m) {
  // Wide, nearly flat crown and vertical belt facets.
  const profile = [
    [1.33, 0.32],
    [1.15, 0.65],
    [0.84, 0.861],
    [-0.84, 0.861],
    [-1.15, 0.65],
    [-1.33, 0.32],
    [-1.33, -0.32],
    [-1.12, -0.65],
    [-0.77, -0.94],
    [0.77, -0.94],
    [1.12, -0.65],
    [1.33, -0.32],
  ];
  const section = (z, k) => profile.map(([x, y]) => [x * k, y * k, z]);
  for (const s of sides) {
    const a = section(s * 3.19, 1),
      b = section(s * 3.38, 0.804);
    m.loft(silver, ...(s > 0 ? [a, b] : [b, a]), false);
    m.face(silver, s > 0 ? b : b.reverse());
    m.tube(frame, 0, 0.88, s * 1.608, 0.293, 0.076);
    m.tube(silver, 0, 0.946, s * 1.608, 0.316, 0.066);
  }
  const a = section(-3.19, 1),
    b = section(3.19, 1);
  for (let i = 0; i < a.length; i++) {
    const j = (i + 1) % a.length;
    m.face(i === 5 || i === 11 ? blue : silver, [a[i], a[j], b[j], b[i]]);
  }
  sign(m, white, 'MILK', 1.334, 0, 0, 2.055, 0.441, 1.15);
  m.box(blue, 0, 0, -3.381, 2.133, 0.519, 0.003);
  lettering(m, white, 'MILK', 1.224, 0.305, (u, v) => [u, v, -3.384], 1.18);
}
function cabOver(m) {
  // Arch at the trailing edge. Side seals sit proud of the divided glass.
  skirt(m, bronze, 1.126, 0.495, 2.329, 0.664, 1.356, 0.661, 0.643, 0.561);
  m.box(bronze, 0, 1.573, 1.412, 2.252, 0.444, 1.834);
  shell(m, glass, [1.785, 1.087, 0.535, 2.294], [2.607, 1.087, 0.535, 2.294]);
  m.box(bronze, 0, 2.627, 1.412, 2.214, 0.095, 1.829);
  m.box(bronze, 0, 2.185, 2.299, 0.061, 0.863, 0.055);
  m.box(bronze, 0, 2.192, 0.526, 2.218, 0.852, 0.06);
  m.box(ink, 0, 2.213, 0.493, 1.78, 0.612, 0.018);
  m.box(glass, 0, 2.213, 0.48, 1.692, 0.529, 0.012);
  m.box(chrome, 0, 0.739, 2.3, 2.274, 0.147, 0.109);
  grille(m, 1.165, 2.309, 1.081, 0.58);
  for (const s of sides) {
    for (const z of [0.583, 1.121, 2.244]) m.box(bronze, s * 1.091, 2.186, z, 0.083, 0.843, 0.161);
    for (const y of [1.834, 2.55]) m.box(ink, s * 1.09, y, 1.41, 0.019, 0.04, 1.68);
    for (const z of [1.12, 2.144]) m.box(ink, s * 1.127, 1.51, z, 0.012, 0.509, 0.017);
    m.box(chrome, s * 1.139, 1.641, 1.294, 0.028, 0.049, 0.179);
    m.box(frame, s * 1.098, 2.205, 0.86, 0.018, 0.036, 0.382);
    m.box(chrome, s * 1.139, 1.938, 1.128, 0.025, 0.658, 0.028);
    m.box(gold, s * 1.129, 1.757, 1.413, 0.012, 0.021, 1.764);
    m.box(amber, s * 1.129, 1.629, 2.216, 0.03, 0.117, 0.105);
    m.box(frame, s * 0.857, 1.151, 2.326, 0.466, 0.438, 0.04);
    m.box(chrome, s * 0.857, 1.151, 2.348, 0.411, 0.383, 0.018);
    m.box(lamp, s * 0.857, 1.151, 2.358, 0.338, 0.303, 0.01);
    m.beam(ink, [s * 0.133, 1.863, 2.311], [s * 0.939, 2.01, 2.311], 0.023);
  }
}
function conventional(m, part, body) {
  if (part === 'bdyt') {
    shell(m, glass, [0, 1.197, -0.567, 0.567], [0.585, 1.163, -0.568, 0.486]);
    for (const s of sides) {
      for (const z of sides)
        m.beam(body, [s * 1.154, 0, z * 0.522], [s * 1.13, 0.594, z > 0 ? 0.447 : -0.52], 0.113);
      m.box(frame, s * 1.183, 0.29, 0.22, 0.045, 0.565, 0.036);
      m.beam(ink, [s * 0.091, 0.042, 0.565], [s * 0.952, 0.139, 0.55], 0.019);
    }
    m.beam(frame, [0, 0, 0.565], [0, 0.591, 0.481], 0.042);
    shell(m, body, [0.56, 1.238, -0.58, 0.58], [0.631, 1.232, -0.58, 0.558], [0.708, 1.106, -0.53, 0.481]);
    return;
  }
  if (part === 'bdym') {
    shell(m, body, [0, 1.223, -0.61, 0.61], [0.095, 1.263, -0.61, 0.61], [0.979, 1.25, -0.61, 0.61]);
    for (const s of sides) {
      for (const z of [-0.505, 0.428]) m.box(ink, s * 1.26, 0.538, z, 0.018, 0.809, 0.017);
      m.box(ink, s * 1.267, 0.134, -0.038, 0.015, 0.018, 0.94);
      m.box(chrome, s * 1.278, 0.778, -0.32, 0.04, 0.052, 0.207);
    }
    return;
  }
  shell(
    m,
    body,
    [0.615, 0.904, 1.523, 3.152],
    [1.708, 0.904, 1.523, 3.162],
    [1.842, 0.862, 1.523, 3.111],
    [1.9, 0.783, 1.523, 3.067],
  );
  for (const s of sides) {
    // Rolled fender periphery. Section loops are normal to the long axis.
    const profile = [
      [1.522, 0.847, 1.188],
      [1.646, 0.962, 1.318],
      [1.865, 1.139, 1.417],
      [2.079, 1.206, 1.463],
      [2.714, 1.206, 1.463],
      [2.952, 1.108, 1.411],
      [3.118, 0.835, 1.326],
      [3.189, 0.796, 1.267],
    ];
    const layer = ([z, y, h]) =>
      [
        [0.83, y],
        [1.547, y],
        [1.611, y + 0.065],
        [1.611, h - 0.077],
        [1.534, h],
        [0.83, h],
      ].map(([x, v]) => [x * s, v, z]);
    const layers = profile.map(layer);
    if (s < 0) layers.reverse();
    m.face(body, [...layers[0]].reverse());
    layers.slice(1).forEach((b, i) => m.loft(body, layers[i], b, false));
    m.face(body, layers.at(-1));
    m.box(chrome, s * 1.344, 1.139, 3.181, 0.458, 0.403, 0.052);
    m.box(amber, s * 1.597, 1.217, 3.038, 0.031, 0.079, 0.114);
    for (let i = 0; i < 6; i++) m.box(frame, s * 0.349, 1.902, 1.852 + i * 0.065, 0.395, 0.012, 0.027);
  }
  m.box(chrome, 0, 1.33, 3.169, 1.605, 1.027, 0.066);
  m.box(ink, 0, 1.328, 3.206, 1.496, 0.929, 0.019);
  for (let i = -10; i <= 10; i++) m.box(frame, i * 0.069, 1.319, 3.217, 0.021, 0.873, 0.017);
  m.box(chrome, 0, 0.708, 3.177, 3.262, 0.189, 0.185);
}

function tractor(m, part) {
  if (part === 'bdyt') {
    shell(m, white, [0.846, 0.986, -0.86, 0.86], [0.94, 0.921, -0.807, 0.807]);
    for (const s of sides)
      for (const t of sides) m.beam(white, [s * 0.722, 0, t * 0.725], [s * 0.878, 0.864, t * 0.781], 0.069);
    m.box(frame, 0, 0.25, -0.408, 0.715, 0.515, 0.107);
    m.box(rubber, 0, 0.107, -0.164, 0.755, 0.191, 0.599);
    m.beam(frame, [0, 0, 0.653], [0, 0.446, 0.404], 0.057);
    m.tube(ink, 0, 0.435, 0.391, 0.229, 0.038);
    return;
  }
  if (part === 'bdyb' || part === 'bdym') {
    m.box(red, 0, 0.917, 0, 1.046, 1.184, 1.685);
    m.box(frame, 0, 0.217, 0, 0.873, 0.433, 1.715);
    if (part === 'bdyb')
      for (const s of sides) {
        m.box(red, s * 0.657, 1.209, 0, 0.266, 0.471, 1.72);
        m.box(stop, s * 0.635, 1.299, -0.861, 0.148, 0.087, 0.036);
      }
    return;
  }
  shell(
    m,
    red,
    [0, 0.405, -1.22, 0.809],
    [0.548, 0.525, -1.22, 0.952],
    [1.429, 0.525, -1.22, 1.172],
    [1.515, 0.454, -1.212, 1.152],
  );
  const rake = ([x, y, z]) => [x, y, z + 0.25 * y];
  m.box(chrome, 0, 0.81, 0.833, 0.952, 1.241, 0.041, rake);
  m.box(ink, 0, 0.81, 0.865, 0.866, 1.165, 0.029, rake);
  for (let j = -6; j <= 6; j++) m.box(frame, j * 0.064, 0.81, 0.888, 0.024, 1.113, 0.016, rake);
  for (const s of sides) {
    m.box(cream, s * 0.53, 1.308, -0.081, 0.01, 0.064, 2.052);
    for (let j = 0; j < 7; j++) m.box(ink, s * 0.528, 0.987, 0.178 + j * 0.071, 0.012, 0.402, 0.025);
  }
}
function farmWheel(m) {
  spin(
    m,
    rubber,
    [0, 0, 0],
    0,
    [
      [-0.31, 0.763],
      [-0.291, 0.862],
      [-0.212, 0.931],
      [0.212, 0.931],
      [0.291, 0.862],
      [0.31, 0.763],
    ],
    40,
  );
  for (const s of sides) {
    for (let j = 0; j < 24; j++) {
      const angle = (tau * (j + (s > 0 ? 0.5 : 0))) / 24;
      m.box(ink, s * 0.137, 0.937, 0, 0.272, 0.118, 0.088, ([x, y, z]) => {
        const u = z + abs(x) * 0.518;
        return [x, y * cos(angle) - u * sin(angle), y * sin(angle) + u * cos(angle)];
      });
    }
    const disk = (mat, x, r, h) =>
      spin(
        m,
        mat,
        [s * x, 0, 0],
        0,
        [
          [-h, r],
          [h, r],
        ],
        28,
      );
    disk(silver, 0.307, 0.638, 0.021);
    disk(red, 0.325, 0.565, 0.017);
    disk(ink, 0.341, 0.418, 0.012);
    disk(red, 0.354, 0.306, 0.02);
    disk(frame, 0.381, 0.15, 0.022);
    for (let i = 0; i < 8; i++)
      spin(
        m,
        silver,
        [s * 0.379, 0.232 * cos((i * PI) / 4), 0.232 * sin((i * PI) / 4)],
        0,
        [
          [-0.016, 0.031],
          [0.016, 0.031],
        ],
        6,
      );
  }
}
function lenses(m, p, kind) {
  for (const s of sides) {
    if (kind === 'h') {
      // ML's legacy glow plane sits 46 mm beyond the front envelope. Keep its
      // four small glints over the solid reflector modelled on the cab itself.
      if (p === 'ml') {
        for (const t of sides)
          for (const u of sides) m.box(lamp, s * (0.857 + t * 0.17), u * 0.184, 0, 0.004, 0.004, 0.001);
      } else {
        const x = p === 'mx' ? 1.355 : p === 'xb' ? 0.84 : 0.75;
        spin(
          m,
          lamp,
          [s * x, 0, 0],
          2,
          [
            [-0.01, 0.155],
            [0.01, 0.155],
            [0.013, 0.134],
          ],
          20,
        );
      }
    } else {
      const x = p === 'mx' ? 1.25 : p === 'ml' || p === 'mt' ? 1.174 : 0.919;
      m.box(kind === 'b' ? stop : red, s * x, 0, 0, 0.143, 0.235, 0.008);
      m.box(amber, s * x, 0.139, 0, 0.142, 0.034, 0.008);
    }
  }
}
function rig(m, p, part, body) {
  if (p === 'mc') return cargo(m);
  if (p === 'mt' && part === 'bdyb') return tank(m);
  if (p === 'ml' && part === 'bdyf') return cabOver(m);
  if (p === 'ml' && part === 'bdyt')
    return shell(
      m,
      bronze,
      [0, 1.083, -0.92, 0.92],
      [0.103, 1.063, -0.92, 0.91],
      [0.207, 0.99, -0.828, 0.837],
    );
  if (p === 'mx' && ['bdyt', 'bdym', 'bdyf'].includes(part)) return conventional(m, part, body);
  if (part === 'chas') {
    for (const s of sides) m.box(frame, s * 0.403, 0, 0, 0.097, 0.184, 6.28);
    for (let j = -4; j <= 4; j++) m.box(ink, 0, 0, j * 0.712, 0.863, 0.128, 0.103);
    // ML's tall envelope includes suspension hangers. Keep the rails shallow.
    if (p === 'ml')
      for (const s of sides) {
        m.box(ink, s * 0.375, -0.169, -1.413, 0.13, 0.327, 0.425);
        m.box(frame, s * 0.35, 0.17, -1.423, 0.17, 0.325, 0.25);
      }
  } else if (part.startsWith('pip')) {
    m.tube(chrome, 0, 0, 0, 0.068, 2.881, 20);
    m.tube(silver, 0, -0.476, 0, 0.096, 1.32, 20);
    for (const y of [-1.121, 0.16, 1.406]) m.tube(chrome, 0, y, 0, 0.1, 0.062, 20);
    m.tube(ink, 0, 1.442, 0, 0.058, 0.006);
  } else if (part.startsWith('gas') || part === 'feed') {
    spin(m, silver, [0, 0, 0], 2, [
      [-0.4, 0.221],
      [-0.333, 0.282],
      [0.333, 0.282],
      [0.4, 0.221],
    ]);
    for (const s of sides)
      spin(m, frame, [0, 0, s * 0.24], 2, [
        [-0.025, 0.29],
        [0.025, 0.29],
      ]);
  } else if (part === 'fwll') {
    // Curve the liner above the tire instead of stretching a mud flap across it.
    for (const s of sides) {
      const layer = (angle) => {
        const pt = (x, r) => [s * x, r * sin(angle), r * cos(angle)];
        const loop = [pt(0.832, 0.608), pt(1.556, 0.608), pt(1.556, 0.639), pt(0.832, 0.639)];
        return s > 0 ? loop.reverse() : loop;
      };
      const layers = Array.from({ length: 17 }, (_, i) => layer(0.33 + (i * (PI - 0.66)) / 16));
      layers.slice(1).forEach((b, i) => m.loft(rubber, layers[i], b, false));
    }
  } else if (part === 'bmpb' || (p === 'mx' && part === 'bdyb')) {
    const y = p === 'mx' ? 0 : 0.197;
    m.box(frame, 0, y, 0, 2.63, 0.26, 0.115);
    if (p !== 'mx') m.box(frame, 0, -0.307, 0, 1.543, 0.056, 0.107);
    for (const s of sides) {
      if (p !== 'mx') m.box(frame, s * 0.63, -0.098, 0, 0.087, 0.436, 0.084);
      m.box(stop, s * 1.173, y, -0.065, 0.223, 0.191, 0.033);
    }
  } else if (part === 'padd' || (p === 'ml' && part.startsWith('bdy'))) {
    m.tube(frame, 0, 0, 0, 0.491, 0.027, 20);
  } else if (part.startsWith('tbx') || part === 'boxl') {
    m.box(frame, 0, 0, 0, 1, 0.5, 0.58);
    m.box(ink, 0, 0.192, 0, 1.019, 0.061, 0.594);
    m.box(silver, 0, 0.049, 0, 1.022, 0.051, 0.129);
  } else throw Error(p + part);
}

function build(stem, variant) {
  const m = new Mesh(),
    p = stem.slice(0, 2),
    part = stem.slice(4);
  if (part.endsWith('lgt')) lenses(m, p, part[0]);
  else if (p === 'cv' || p === 'sv') van(m, part, p === 'sv');
  else if (p === 'xb') bus(m, part);
  else if (p === 'xk') tractor(m, part);
  else if (p === 'wx' || p === 'wy') farmWheel(m);
  else rig(m, p, part, variant === 'mt' ? blue : red);
  const bounds = sizes[stem],
    hi = bounds.slice(-3),
    lo = bounds.length === 6 ? bounds.slice(0, 3) : hi.map((v) => -v);
  for (let i = 0; i < 3; i++)
    if (lo[i] === hi[i]) {
      lo[i] -= 0.00045;
      hi[i] += 0.00045;
    }
  const result = m.write(variant ? variant + '_' + stem : stem, lo, hi);
  return variant ? { ...result, variant, variantOf: stem } : result;
}
// Entries use the standard pack ABI. A variant also carries variantOf (the
// unmodified stock stem) and variant (the per-vehicle selection key).
export function buildCommercialFleetEntries() {
  return [...COMMERCIAL_STEMS.map((stem) => build(stem)), ...blueCab.map((stem) => build(stem, 'mt'))];
}
