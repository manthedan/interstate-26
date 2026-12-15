// Original metric surfaces. No game installation or third-party authoring tools needed.
import { buildSampleGlb } from './hd_pack_loader.mjs';
import { shared, wheelTypes, coachVariantKey } from './hd_vehicle_variants.mjs';
export { COACH_TRIGGERS as SHARED_VARIANT_TRIGGERS, coachVariantKey } from './hd_vehicle_variants.mjs';

// Local pivot envelopes in metres. A pair of triples denotes asymmetric bounds.
const sizes = {
  ch11bdyb: [0.95333, 0.38105, 1.11872],
  ch11bdyf: [0.95333, 0.36067, 0.8583],
  ch11bdym: [0.95333, 0.38168, 0.86508],
  ch11bdyt: [0.91631, 0.21389, 0.8137],
  ch11blgt: [0.95242, 0.17254, 0.08656],
  ch11hlgt: [0.92112, 0.15526, 0.00104],
  ch11tlgt: [0.95242, 0.17254, 0.08656],
  cp11sirn: [0.67185, 0.07566, 0.10306],
  cr11bdyb: [0.95696, 0.3574, 0.6623],
  cr11bdyf: [0.95696, 0.33178, 0.75047],
  cr11bdym: [0.95696, 0.37248, 1.1846],
  cr11bdyt: [0.90341, 0.24013, 1.20816],
  cr11blgt: [0.87258, 0.1282, 0],
  cr11hlgt: [0.9626, 0.15526, 0],
  cr11tlgt: [0.87258, 0.1282, 0],
  ds11bdyb: [0.96444, 0.82213, 0.86906],
  ds11bdyf: [0.96444, 0.78991, 0.83628],
  ds11bdym: [0.96444, 0.84723, 1.07948],
  ds11bdyt: [0.96444, 0.05733, 1.0123],
  ds11blgt: [0.9629, 0.13749, 0],
  ds11hlgt: [0.87424, 0.15526, 0],
  ds11tlgt: [0.9629, 0.13749, 0],
  fd11bdyb: [0.91775, 0.62122, 0.70715],
  fd11bdyf: [0.91775, 0.3472, 0.61602],
  fd11bdym: [0.88873, 0.61415, 0.80062],
  fd11bdyt: [0.85468, 0.27877, 0.75949],
  fd11blgt: [0.88767, 0.09918, 0],
  fd11hlgt: [0.80508, 0.15526, 0],
  fd11tlgt: [0.88767, 0.09918, 0],
  js11horn: [0.711321, 0.050683, 0.102827],
  js51horn: [0.711321, 0.050683, 0.102827],
  js11bdyb: [1.00733, 0.34595, 0.84738],
  js11bdyf: [1.00733, 0.33577, 0.75139],
  js11bdym: [1.00733, 0.37812, 1.25552],
  js11bdyt: [0.91403, 0.22735, 1.33067],
  js11blgt: [1.06974, 0.17377, 0],
  js11hlgt: [0.9626, 0.15526, 0],
  js11tlgt: [1.07095, 0.17875, 0],
  wc11lwl1: [0.73885, -0.20775, -0.10829, 0.73885, -0.00113, 0.10839],
  wc11rwl1: [-0.73817, -0.20782, -0.10833, -0.73817, -0.0012, 0.10835],
  wf11bdyb: [1.09885, 0.82855, 0.70626],
  wf11bdyf: [0.96231, 0.74178, 0.82814],
  wf11bdym: [0.87096, 0.79277, 1.35217],
  wf11bdyt: [0.71434, 0.1089, 1.04953],
  wf11blgt: [0.86181, 0.11556, 0.09723],
  wf11hlgt: [0.88062, 0.18004, 0.06863],
  wf11tlgt: [0.86181, 0.11556, 0.09723],
  xh11bdyb: [0.99948, 0.71071, 1.03836],
  xh11bdyf: [0.99948, 0.59867, 1.00055],
  xh11bdym: [0.99948, 0.71241, 1.13164],
  xh11bdyt: [0.70024, 0.12822, 1.12632],
  xh11blgt: [0.9922, 0.21938, 0.00274],
  xh11hlgt: [0.97907, 0.15526, 0.03097],
  xh11tlgt: [0.99365, 0.22567, 0.00274],
  wf11bwll: [1.06275, 0.25958, 0.64233],
  wf11fwll: [0.95869, 0.2536, 0.6233],
  wc11bean: [0.42371, 0.17778, 0.42371],
  wc11nose: [0.23108, 0.21483, 0.21483],
  xh11bmpf: [1.00918, 0.1048, 0.18903],
  xh11bwll: [0.99265, 0.22833, 0.48506],
  xh11fwll: [0.99948, 0.23627, 0.4886],
  xa11hmp_: [0.73608, 0.16611, 1.43831],
  xa11lgta: [0.08309, 0.08309, 0.40727],
  xa11lgtb: [0.08309, 0.08309, 0.40727],
  xa11lgtc: [0.13057, 0.12106, 0.13057],
  xa11lgtd: [0.13057, 0.12106, 0.13057],
  cr11bwll: [0.95696, 0.22284, 0.41458],
  cr11fwll: [0.95696, 0.24006, 0.40503],
  cp11gunm: [0.32379, 0.11618, 0.46698],
  cp11slht: [0.08578, 0.08968, 0.06867],
  js11bwll: [1.00733, 0.22284, 0.43755],
  js11fwll: [1.00733, 0.24015, 0.42748],
  ch11bwll: [0.93463, 0.19629, 0.37327],
  ch11cbed: [0.84763, 0.25319, 1.04674],
  ch11fwll: [0.93463, 0.20671, 0.43452],
  fd11bwll: [0.88871, 0.20696, 0.42042],
  fd11fwll: [0.89266, 0.20573, 0.43319],
  ds11bwll: [0.96338, 0.21091, 0.42109],
  ds11fwll: [0.96337, 0.20573, 0.43319],
};
const wheelBounds = {
  wa11lwl0: [0.63656, -0.6559, -0.34389, 0.84114, 0.00001, 0.34399],
  wa11rwl0: [-0.84056, -0.65596, -0.34392, -0.63578, -0.00005, 0.34395],
};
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
const chrome = paint('Mirror trim', [0.91, 0.95, 1], 0.94, 0.17),
  steel = paint('Machine finish', [0.49, 0.55, 0.62], 0.74, 0.31),
  dark = paint('Black oxide', [0.075, 0.079, 0.095], 0.35, 0.4),
  rubber = paint('Rubber', [0.108, 0.105, 0.117]),
  glass = { ...paint('Smoke blue', [0.24, 0.43, 0.56], 0.12, 0.14), alphaMode: 'BLEND' },
  cream = paint('Porcelain', [0.99, 0.93, 0.78], 0.16, 0.29),
  gold = paint('Honey gold', [1, 0.69, 0.19], 0.45, 0.28),
  scarlet = paint('Cardinal', [0.83, 0.025, 0.01], 0.24, 0.32),
  light = (name, rgb) => paint(name, rgb, 0.1, 0.21, rgb),
  lamp = light('Halogen', [1, 0.81, 0.48]),
  red = light('Stop', [0.94, 0.009, 0.002]),
  amber = light('Marker', [1, 0.24, 0.009]),
  blue = light('Patrol', [0.008, 0.15, 1]);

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
function band(m, mat, x, y, z, w, h, d, c = 0.04) {
  c = min(c, w * 0.4, d * 0.4);
  const layer = (v) =>
    [
      [-w / 2, -d / 2 + c],
      [-w / 2, d / 2 - c],
      [c - w / 2, d / 2],
      [w / 2 - c, d / 2],
      [w / 2, d / 2 - c],
      [w / 2, -d / 2 + c],
      [w / 2 - c, -d / 2],
      [c - w / 2, -d / 2],
    ].map(([a, b]) => [x + a, y + (v * h) / 2, z + b]);
  m.loft(mat, layer(-1), layer(1));
}
// Keep the existing Sovereign ornament identical in exterior and cockpit views.
function longhorn(m) {
  const bone = paint('Polished longhorn ivory', [1, 0.91, 0.69], 0.29, 0.19);
  const stations = [
    // distance from centre, lift, sweep, radius
    [0.049, 0.064, 0, 0.046],
    [0.098, 0.062, 0.009, 0.047],
    [0.116, 0.059, 0.014, 0.046],
    [0.165, 0.048, 0.029, 0.042],
    [0.251, 0.028, 0.053, 0.036],
    [0.341, 0.011, 0.067, 0.031],
    [0.43, 0.008, 0.065, 0.026],
    [0.514, 0.021, 0.045, 0.022],
    [0.588, 0.045, 0.011, 0.018],
    [0.649, 0.079, -0.037, 0.013],
    [0.69, 0.125, -0.09, 0.008],
    [0.711, 0.165, -0.132, 0.001],
  ];
  for (const s of sides) {
    let last;
    for (const [i, [x, y, z, r]] of stations.entries()) {
      const loop = ring(12, (a) => [s * x, y + 1.3 * r * cos(a), z + s * r * sin(a)]);
      if (last) m.loft(i === 2 ? gold : i <= 3 || i >= 9 ? chrome : bone, last, loop, false);
      last = loop;
    }
    m.face(chrome, last);
  }
  // Tapered skull, brow, recessed eyes and gold nose ring.
  shell(
    m,
    chrome,
    [-0.048, 0.033, 0.002, 0.079, 0.013],
    [0.043, 0.081, -0.046, 0.068, 0.026],
    [0.114, 0.062, -0.041, 0.041, 0.018],
  );
  for (const s of sides) m.beam(dark, [s * 0.033, 0.023, 0.073], [s * 0.056, 0.041, 0.069], 0.012);
  band(m, gold, 0, -0.034, 0.08, 0.062, 0.012, 0.014);
}

const black = paint('Midnight lacquer', [0.045, 0.053, 0.073], 0.28, 0.21),
  white = paint('Snow', [0.985, 0.986, 1], 0.17, 0.29),
  silver = paint('Pearl silver', [0.88, 0.915, 0.965], 0.32, 0.24),
  lime = paint('Lime', [0.58, 0.89, 0.045], 0.22, 0.24),
  yellow = paint('Lemon', [1, 0.83, 0.028], 0.18, 0.28),
  cobalt = paint('Cobalt', [0.014, 0.22, 0.91], 0.2, 0.29),
  liner = paint('Bed liner', [0.036, 0.04, 0.052]),
  satin = paint('Brushed aluminum', [0.73, 0.75, 0.79], 0.46, 0.39);
const finish = {
  wf: lime,
  wc: white,
  xh: black,
  xa: scarlet,
  js: silver,
  cr: black,
  cp: black,
  ch: yellow,
  ds: scarlet,
  fd: white,
};

// Draw in vehicle space (+z forward). Split the rocker and belt at the
// door seams, letting the inner floor pans lap into the adjoining panels.
// Width, sill, belt, front/rear axle stations and rolling centre height.
const chassis = {
  cr: [0.957, 0.255, 0.942, 1.5, -1.582, 0.328],
  js: [1.007, 0.285, 0.96, 1.558, -1.73, 0.328],
  xh: [0.999, 0.207, 0.898, 2.442, -1.455, 0.328],
  ch: [0.953, 0.23, 0.974, 1.623, -1.225, 0.328],
  fd: [0.89, 0.377, 1.074, 1.376, -1.037, 0.378],
  ds: [0.964, 0.38, 1.06, 2.247, -0.959, 0.378],
};
function lower(m, p, body, b, f, top, skirt = false, bed = false) {
  const [w, y, h, front, rear, cy] = chassis[p],
    r = cy > 0.35 ? 0.425 : 0.398;
  const steps = p === 'ds' ? 9 : 12;
  const stations = [b, f];
  for (const axle of [front, rear])
    if (!skirt || axle > 0)
      for (let i = 0; i <= steps; i++) {
        const z = axle + r * cos((i * PI) / steps);
        if (z > b + 0.0001 && z < f - 0.0001) stations.push(z);
      }
  if (skirt && b < rear) stations.push(rear - 0.437, rear - 0.394, rear + 0.394, rear + 0.437);
  stations.sort((a, b) => a - b);
  const cut = (z) => {
    const d = min(abs(z - front), abs(z - rear));
    return d > r ? y : skirt && z < 0 ? 0.401 : cy + Math.sqrt(max(0, r * r - d * d));
  };
  const height = (z) => h + ((top - h) * (z - b)) / (f - b);
  for (const s of sides) {
    const section = (z) => {
      const low = cut(z),
        high = height(z),
        x = bed ? 0.806 : 0;
      const row = [
        [x, low],
        [w - 0.043, low],
        [w - 0.014, min(low + 0.045, high - 0.122)],
        [w - 0.014, high - 0.106],
        [w - 0.035, high - 0.036],
        [w - 0.095, high],
        [x, high],
      ];
      if (s < 0) row.reverse();
      return row.map(([u, v]) => [u * s, v, z]);
    };
    let prev = section(b);
    m.face(body, [...prev].reverse());
    for (const z of stations.slice(1)) {
      const next = section(z);
      m.loft(body, prev, next, false);
      prev = next;
    }
    m.face(body, prev);
    m.beam(chrome, [s * (w - 0.022), h - 0.064, b], [s * (w - 0.022), top - 0.064, f], 0.013);
    // Return lip around the actual opening, with the centre left clear.
    for (let i = 1; i < stations.length; i++) {
      const a = stations[i - 1],
        z = stations[i];
      if (cut(a) > y && cut(z) > y && z - a < 0.13 && p !== 'ds') {
        const edge = (t) => [s * (w - 0.028), cut(t) + 0.028, t];
        m.beam(p === 'js' ? chrome : body, edge(a), edge(z), 0.036, 0.026);
      }
    }
  }
  if (!bed) m.box(liner, 0, y + 0.08, (b + f) / 2, 1.02, 0.13, f - b);
}
function doors(m, p, edges) {
  const [w, y, h] = chassis[p];
  for (const s of sides) {
    for (const z of edges) m.box(dark, s * (w - 0.014), (h + y) / 2, z, 0.006, h - y - 0.15, 0.012);
    for (const z of edges.slice(0, -1)) {
      m.box(dark, s * (w - 0.011), h - 0.157, z + 0.164, 0.008, 0.041, 0.164);
      m.box(chrome, s * (w - 0.007), h - 0.145, z + 0.164, 0.014, 0.033, 0.15);
    }
    m.box(
      chrome,
      s * (w - 0.022),
      y + 0.062,
      (edges[0] + edges.at(-1)) / 2,
      0.024,
      0.027,
      edges.at(-1) - edges[0],
    );
  }
}
// Slightly tapered glasshouse, bright reveals, painted A/C pillars.
// Each row gives y, half-width, rear, front and corner radius.
function cabin(m, body, base, roof, posts = [], rearPillar = 0.085) {
  const [y, w, b, f] = base,
    [t, v, r, n] = roof;
  shell(m, glass, base, roof);
  for (const s of sides) {
    for (const [a, z, d] of [[b, r, rearPillar], [f, n, 0.057], ...posts]) {
      m.beam(body, [s * (w - 0.022), y, a], [s * (v - 0.022), t, z], 0.062, d);
    }
    m.beam(chrome, [s * w, y, b], [s * w, y, f], 0.018);
    m.beam(chrome, [s * v, t, r], [s * v, t, n], 0.018);
  }
  shell(
    m,
    body,
    [t - 0.008, v + 0.024, r - 0.036, n + 0.036, 0.12],
    [t + 0.039, v - 0.014, r + 0.007, n - 0.006, 0.122],
    [t + 0.065, v - 0.105, r + 0.093, n - 0.1, 0.154],
  );
}
function nose(m, p, z, y, w) {
  const js = p === 'js',
    round = ['ch', 'fd', 'ds'].includes(p);
  const gw = round ? 0.57 : 0.449;
  band(m, chrome, 0, y, z - 0.042, gw * 2 + 0.081, 0.322, 0.094);
  m.box(black, 0, y, z + 0.006, gw * 2, 0.268, 0.012);
  const count = js ? 12 : 3;
  for (let j = -count; j <= count; j++) {
    if (js) m.box(steel, j * 0.035, y, z + 0.018, 0.011, 0.256, 0.015);
    else m.box(steel, 0, y + j * 0.037, z + 0.018, gw * 2, 0.011, 0.016);
  }
  m.box(chrome, 0, y, z + 0.028, 0.043, 0.277, 0.022);
  for (const s of sides) {
    m.box(dark, (s * (gw + w - 0.04)) / 2, y, z - 0.023, w - gw - 0.04, 0.293, 0.046);
    m.box(amber, s * (w - 0.018), y - 0.04, z - 0.208, 0.024, 0.041, 0.132);
  }
  const offset = p === 'ch' ? -0.018 : p === 'xh' ? -0.004 : p === 'fd' ? -0.029 : -0.063;
  band(m, chrome, 0, y - 0.245, z + offset, w * 2, 0.119, 0.189, 0.084);
  band(m, dark, 0, y - 0.242, z + offset + 0.006, w * 2 + 0.003, 0.029, 0.18, 0.083);
}
function tail(m, w, z, y) {
  band(m, chrome, 0, y, z, w * 2, 0.12, 0.138, 0.053);
  m.box(black, 0, y + 0.149, z - 0.019, 0.396, 0.17, 0.085);
  m.box(cream, 0, y + 0.149, z - 0.064, 0.357, 0.131, 0.012);
  m.box(chrome, 0, y + 0.285, z - 0.049, 0.252, 0.034, 0.04);
}
// Orthographic paint on the flat door skins.
function decal(m, s, x, y, z, mat, points) {
  const poly = points.map(([u, v]) => [s * x, y + v, z + s * u]);
  m.face(mat, poly.reverse());
}
function spot(m, s, x, y, z, r, mat) {
  decal(
    m,
    s,
    x,
    y,
    z,
    mat,
    ring(20, (a) => [r * cos(a), r * sin(a)]),
  );
}
function sheriff(m) {
  const font = {
    S: [7, 4, 7, 1, 7],
    H: [5, 5, 7, 5, 5],
    E: [7, 4, 6, 4, 7],
    R: [6, 5, 6, 5, 5],
    I: [7, 2, 2, 2, 7],
    F: [7, 4, 6, 4, 4],
  };
  for (const s of sides) {
    const z = 0.36;
    spot(m, s, 0.945, 0.58, z, 0.251, black);
    spot(m, s, 0.946, 0.58, z, 0.232, white);
    for (let i = 0; i < 5; i++) {
      const a = (i * tau) / 5 + PI / 2;
      const pt = (t, r) => [cos(t) * r, sin(t) * r];
      decal(m, s, 0.948, 0.58, z, gold, [pt(a - 0.628, 0.124), pt(a, 0.263), pt(a + 0.628, 0.124)]);
      spot(m, s, 0.95, 0.58 + 0.262 * sin(a), z + s * 0.262 * cos(a), 0.023, gold);
    }
    spot(m, s, 0.949, 0.58, z, 0.13, gold);
    spot(m, s, 0.951, 0.58, z, 0.068, black);
    spot(m, s, 0.952, 0.58, z, 0.052, gold);
    [...'SHERIFF'].forEach((letter, i) =>
      font[letter].forEach((bits, j) => {
        for (let k = 0; k < 3; k++)
          if (bits & (4 >> k)) {
            const u = (4 * i + k - 13) * 0.029,
              v = (2 - j) * 0.035;
            decal(m, s, 0.946, 0.555, -0.637, black, [
              [u, v],
              [u + 0.03, v],
              [u + 0.03, v + 0.036],
              [u, v + 0.036],
            ]);
          }
      }),
    );
  }
}
function passenger(m, root, k) {
  const js = root === 'js',
    cp = root === 'cp',
    ch = root === 'ch',
    p = cp ? 'cr' : root;
  const body = finish[root],
    trim = cp ? white : body,
    [w, y, h] = chassis[p];
  const b = ch ? -0.644 : js ? -1.27 : -1.135,
    f = ch ? 0.846 : js ? 0.932 : 0.85;
  if (k === 'm') {
    lower(m, p, trim, b, f, h);
    doors(m, p, ch ? [-0.595, 0.806] : [b + 0.044, -0.144, f - 0.049]);
    if (cp) sheriff(m);
    // Floor and cowl tabs extend into adjoining quarter panels.
    const [rear, front] = ch ? [-0.865, 0.865] : js ? [-1.353, 1.158] : [-1.224, 1.145];
    m.box(liner, 0, 0.27, (front + rear) / 2, 1.02, 0.092, front - rear);
    m.box(trim, 0, h, f - 0.073, 1.54, 0.042, 0.133);
  } else if (k === 't') {
    if (ch)
      cabin(m, body, [0.906, 0.906, -0.644, 0.984, 0.065], [1.269, 0.755, -0.507, 0.555, 0.082], [], 0.138);
    else
      cabin(
        m,
        trim,
        [0.909, 0.906, js ? -1.681 : -1.528, js ? 0.981 : 0.889, 0.067],
        [js ? 1.298 : 1.323, 0.774, js ? -1.273 : -1.147, js ? 0.53 : 0.445, 0.078],
        [[-0.144, -0.144, 0.056]],
        0.126,
      );
  } else if (k === 'f') {
    const z = js ? 2.312 : ch ? 2.318 : 2.24;
    lower(m, p, body, f - 0.004, z - 0.014, ch ? 0.857 : js ? 0.898 : 0.856);
    m.box(liner, 0, y + 0.073, f, 0.81, 0.075, js ? 0.198 : ch ? 0.014 : 0.195);
    nose(m, p, z, js ? 0.726 : ch ? 0.653 : 0.664, w);
    for (const s of sides) {
      if (ch)
        for (const [x, d] of [
          [0.318, 0.27],
          [0.5, 0.028],
        ])
          m.box(white, s * x, 0, (z + f) / 2, d, 0.006, z - f - 0.021, ([x, y, t]) => [
            x,
            h + 0.005 + y - (0.117 * (t - f)) / (z - f),
            t,
          ]);
      else m.beam(body, [s * 0.658, h, f], [s * 0.748, js ? 0.898 : 0.856, z - 0.034], 0.024);
    }
    if (ch) band(m, chrome, 0, 0.347, 2.435, 1.677, 0.083, 0.242, 0.112);
  } else {
    const z = ch ? -2.881 : js ? -2.947 : -2.457;
    lower(m, p, body, z + 0.054, b + 0.004, h, false, ch);
    if (ch) m.box(body, 0, 0.654, -2.799, 1.824, 0.613, 0.147);
    else m.box(body, 0, h - 0.018, b - 0.089, 1.566, 0.075, 0.19);
    if (js) for (const side of sides) band(m, chrome, side * 0.926, 0.729, -2.895, 0.16, 0.346, 0.104);
    tail(m, w, z + 0.069, ch ? 0.307 : js ? 0.41 : 0.35);
  }
}

// High-roof passenger coach. The small BDYT is only the centre roof insert.
// The front panel carries the lower windshield and the rear carries the fins.
function coach(m, root, k) {
  const medical = root === 'xa',
    body = finish[root],
    upper = medical ? white : black;
  if (k === 'f') {
    lower(m, 'xh', body, 1.225, 3.089, 0.832);
    if (medical)
      shell(
        m,
        white,
        [0.772, 0.988, 1.225, 3.089, 0.035],
        [0.825, 0.977, 1.225, 3.091, 0.061],
        [0.912, 0.893, 1.225, 3.074, 0.069],
      );
    nose(m, 'xh', 3.105, 0.635, 1);
    shell(m, glass, [0.873, 0.903, 1.225, 1.709, 0.06], [1.4, 0.769, 1.225, 1.309, 0.035]);
    for (const s of sides) {
      m.beam(upper, [s * 0.886, 0.885, 1.684], [s * 0.745, 1.395, 1.29], 0.074);
      m.beam(chrome, [s * 0.889, 0.873, 1.231], [s * 0.889, 0.873, 1.702], 0.032);
    }
  } else if (k === 't') {
    shell(
      m,
      upper,
      [1.39, 0.695, -1.025, 1.227, 0.04],
      [1.605, 0.7, -1.025, 1.104, 0.08],
      [1.646, 0.613, -0.968, 0.999, 0.09],
    );
  } else if (k === 'm') {
    lower(m, 'xh', body, -0.967, 1.237, 0.898, true);
    doors(m, 'xh', [-0.887, 0.114, 1.171]);
    shell(m, glass, [0.879, 0.907, -1.026, 1.236, 0.015], [1.546, 0.762, -1.026, 1.236, 0.016]);
    shell(
      m,
      upper,
      [1.526, 0.79, -1.026, 1.237, 0.046],
      [1.598, 0.752, -1.026, 1.133, 0.065],
      [1.631, 0.655, -1.026, 1.038, 0.075],
    );
    for (const s of sides) {
      for (const z of [-0.959, 0.114, 1.204])
        m.beam(upper, [s * 0.896, 0.885, z], [s * 0.756, 1.545, z], 0.067, z < 0 ? 0.131 : 0.071);
      m.box(chrome, s * 0.914, 0.886, 0.105, 0.039, 0.039, 2.258);
      if (medical) m.box(white, s * 0.977, 0.824, 0.131, 0.022, 0.095, 2.166);
      if (medical) {
        for (let j = 0; j < 3; j++) {
          const a = (j * PI) / 3;
          decal(
            m,
            s,
            0.986,
            0.569,
            0.641,
            cobalt,
            [
              [-0.082, -0.268],
              [0.082, -0.268],
              [0.082, 0.268],
              [-0.082, 0.268],
            ].map(([x, y]) => [x * cos(a) - y * sin(a), x * sin(a) + y * cos(a)]),
          );
        }
        spot(m, s, 0.988, 0.569, 0.641, 0.057, white);
      } else {
        const fold = (i, y) => [
          s * (0.911 - (y - 0.878) * 0.218 + (i % 2) * 0.018),
          y,
          -0.88 + i * 0.038 + 0.019 * sin(i * 1.25) * (1.5 - y),
        ];
        for (let j = 0; j < 24; j++) {
          const quad = [fold(j, 0.929), fold(j, 1.501), fold(j + 1, 1.501), fold(j + 1, 0.929)];
          m.face(j % 2 ? scarlet : paintCurtain, s > 0 ? quad : quad.reverse());
        }
        m.box(gold, s * 0.781, 1.489, -0.425, 0.033, 0.021, 0.923);
      }
    }
  } else {
    lower(m, 'xh', body, -2.973, -0.952, 0.898, true);
    shell(
      m,
      upper,
      [0.881, 0.906, -2.781, -0.94, 0.025],
      [1.535, 0.769, -2.533, -0.94, 0.035],
      [1.599, 0.747, -2.526, -0.94, 0.055],
      [1.631, 0.651, -2.414, -0.94, 0.076],
    );
    m.box(glass, 0, 1.219, 0, 1.317, 0.493, 0.027, ([x, y, z]) => [x, y, z - 2.793 + 0.378 * (y - 0.881)]);
    for (const s of sides) {
      m.beam(upper, [s * 0.865, 0.864, -2.952], [s * 0.876, 0.986, -3.009], 0.101, 0.09);
      m.beam(upper, [s * 0.886, 0.952, -2.986], [s * 0.882, 0.885, -2.057], 0.083, 0.102);
      m.beam(chrome, [s * 0.895, 0.993, -2.999], [s * 0.895, 0.921, -2.07], 0.017);
      if (!medical) {
        m.beam(chrome, [s * 0.81, 1.351, -1.857], [s * 0.87, 1.135, -1.625], 0.022);
        const point = (i) => {
          const t = i / 18,
            y = 1.234 + 0.109 * (2 * t - 1) ** 3 + 0.062 * sin(2 * PI * t);
          return [s * (0.93 - 0.21 * (y - 0.881)), y, -2.381 + 1.211 * t];
        };
        for (let j = 0; j < 18; j++) m.beam(chrome, point(j), point(j + 1), 0.028);
        for (const j of [0, 9, 18]) m.tube(chrome, ...point(j), 0.054, 0.055, 10);
      }
    }
    if (!medical)
      for (let i = -8; i <= 8; i++) {
        const x = i * 0.071;
        m.beam(i % 2 ? scarlet : paintCurtain, [x, 0.995, -2.779], [x, 1.435, -2.613], 0.072, 0.054);
      }
    if (medical) {
      m.box(white, 0, 0.832, -1.868, 1.978, 0.103, 1.846);
      for (let j = 0; j < 3; j++) {
        const a = (j * PI) / 3;
        m.beam(
          cobalt,
          [-0.197 * sin(a), 0.639 - 0.197 * cos(a), -2.98],
          [0.197 * sin(a), 0.639 + 0.197 * cos(a), -2.98],
          0.105,
          0.032,
        );
      }
    }
    tail(m, 1, -2.938, 0.322);
  }
}
const paintCurtain = paint('Velvet', [0.43, 0.012, 0.064], 0, 0.88);
function medicalRoof(m) {
  shell(
    m,
    white,
    [-0.166, 0.649, -1.348, 1.404, 0.09],
    [-0.021, 0.736, -1.438, 1.438, 0.108],
    [0.128, 0.685, -1.336, 1.275, 0.12],
    [0.166, 0.601, -1.215, 1.18, 0.127],
  );
  for (const s of sides)
    for (const x of [0.36, 0.515]) m.box(x > 0.4 ? red : amber, s * x, 0.021, 1.393, 0.078, 0.058, 0.041);
}
function suv(m, k) {
  if (k === 'f') {
    lower(m, 'fd', white, 0.854, 2.018, 0.984);
    nose(m, 'fd', 2.031, 0.772, 0.918);
    for (const s of sides) m.beam(white, [s * 0.606, 1.068, 0.857], [s * 0.656, 0.98, 1.983], 0.034);
  } else if (k === 't') {
    shell(m, glass, [1.071, 0.842, -0.63, 0.889, 0.033], [1.564, 0.741, -0.63, 0.546, 0.033]);
    shell(
      m,
      white,
      [1.552, 0.765, -0.63, 0.58, 0.021],
      [1.603, 0.728, -0.63, 0.537, 0.047],
      [1.629, 0.636, -0.63, 0.445, 0.071],
    );
    for (const s of sides) {
      m.beam(white, [s * 0.834, 1.071, -0.184], [s * 0.73, 1.564, -0.184], 0.064, 0.093);
      m.beam(chrome, [s * 0.766, 1.559, -0.63], [s * 0.766, 1.559, 0.563], 0.018);
    }
  } else if (k === 'm') {
    lower(m, 'fd', white, -0.633, 0.861, 1.074);
    doors(m, 'fd', [-0.153, 0.825]);
    m.box(liner, 0, 0.385, 0.166, 1.03, 0.096, 1.601);
    for (const s of sides) m.beam(white, [s * 0.823, 1.07, 0.906], [s * 0.727, 1.533, 0.556], 0.062);
  } else {
    lower(m, 'fd', white, -1.982, -0.63, 1.074);
    shell(m, glass, [1.064, 0.842, -1.996, -0.63, 0.012], [1.564, 0.741, -1.865, -0.63, 0.012]);
    for (const s of sides) {
      m.beam(white, [s * 0.812, 1.064, -1.947], [s * 0.716, 1.565, -1.821], 0.079, 0.135);
      m.beam(dark, [s * 0.845, 1.064, -1.1], [s * 0.744, 1.565, -1.1], 0.025);
      m.box(chrome, s * 0.842, 1.072, -1.301, 0.022, 0.019, 1.34);
      m.beam(chrome, [s * 0.766, 1.559, -1.875], [s * 0.766, 1.559, -0.63], 0.018);
    }
    shell(
      m,
      white,
      [1.552, 0.765, -1.916, -0.63, 0.021],
      [1.603, 0.728, -1.869, -0.63, 0.047],
      [1.629, 0.636, -1.79, -0.63, 0.071],
    );
    tail(m, 0.918, -1.976, 0.459);
  }
}
function camper(m, k) {
  if (k === 'f') {
    lower(m, 'ds', scarlet, 1.284, 2.858, 0.985);
    nose(m, 'ds', 2.899, 0.742, 0.964);
    shell(m, glass, [1.049, 0.859, 1.226, 1.631, 0.046], [1.527, 0.781, 1.226, 1.312, 0.022]);
    for (const s of sides) m.beam(scarlet, [s * 0.84, 1.06, 1.613], [s * 0.77, 1.526, 1.298], 0.068);
    band(m, satin, 0, 1.77, 1.295, 1.9, 0.293, 0.137);
    m.box(glass, 0, 1.776, 1.366, 0.782, 0.174, 0.014);
    for (const s of sides) m.box(amber, s * 0.696, 1.844, 1.371, 0.103, 0.056, 0.03);
    return;
  }
  if (k === 't') {
    band(m, satin, 0, 1.97, 0.214, 1.928, 0.115, 2.025);
    for (let i = -6; i <= 6; i++) m.box(steel, i * 0.135, 2.026, 0.214, 0.023, 0.012, 1.954);
    return;
  }
  const back = k === 'b',
    b = back ? -2.537 : -0.799,
    f = back ? -0.799 : 0.128;
  lower(m, 'ds', scarlet, back ? -2.007 : b, back ? f : 1.304, 1.06);
  if (!back) {
    doors(m, 'ds', [0.203, 1.263]);
    cabin(
      m,
      scarlet,
      [1.046, 0.86, 0.132, 1.36, 0.029],
      [1.53, 0.776, 0.132, 1.306, 0.033],
      [[0.971, 0.961, 0.029]],
    );
    m.box(liner, 0, 0.396, 0.279, 1.018, 0.117, 2.158);
    m.box(satin, 0, 1.769, 0.67, 1.884, 0.296, 1.14);
    for (const s of sides)
      for (const y of [1.715, 1.805, 1.895]) m.box(steel, s * 0.943, y, 0.674, 0.012, 0.017, 1.112);
    m.box(steel, 0, 1.962, -0.62, 1.83, 0.138, 0.024);
    for (const s of sides) m.box(steel, s * 0.94, 1.63, 0.674, 0.013, 0.031, 1.112);
  } else {
    tail(m, 0.96, -2.021, 0.461);
    m.box(satin, 0, 0.767, -2.281, 1.662, 0.526, 0.507);
    m.box(steel, 0, 1.348, -2.531, 0.804, 1.326, 0.022);
    m.box(glass, 0, 1.523, -2.544, 0.675, 0.479, 0.021);
    m.box(chrome, 0.29, 1.146, -2.565, 0.122, 0.04, 0.036);
  }
  const z = (b + f) / 2,
    d = f - b;
  m.box(satin, 0, 1.503, z, 1.858, 0.996, d);
  if (back) m.box(satin, 0, 1.971, z, 1.896, 0.12, d);
  for (const s of sides) {
    m.box(scarlet, s * 0.932, 1.461, z, 0.015, 0.262, d);
    for (let j = 0; j < 12; j++)
      m.box(j >= 4 && j <= 6 ? scarlet : steel, s * 0.939, 1.067 + j * 0.081, z, 0.013, 0.015, d);
    for (const y of [1.023, back ? 2.006 : 1.894]) m.box(steel, s * 0.952, y, z, 0.024, 0.05, d);
    const a = back ? -1.878 : b,
      e = back ? f : -0.194;
    m.box(dark, s * 0.948, 1.516, (a + e) / 2, 0.012, 0.588, e - a);
    m.box(glass, s * 0.955, 1.514, (a + e) / 2, 0.009, 0.528, e - a - 0.025);
    m.box(steel, s * 0.96, 1.519, back ? -1.036 : a, 0.008, 0.567, 0.029);
    m.box(red, s * 0.951, back ? 1.94 : 1.85, back ? b + 0.089 : f - 0.085, 0.015, 0.041, 0.094);
  }
}

// Transverse oval sections for the compact's hood, crown and engine lid.
// Each station is [z, half-width, bottom, crown].
function oval(m, mat, rows) {
  const section = ([z, w, y, t]) => ring(20, (a) => [w * cos(a), y + (t - y) * (0.5 + 0.5 * sin(a)), z]);
  let prev = section(rows[0]);
  m.face(mat, [...prev].reverse());
  for (const row of rows.slice(1)) {
    const next = section(row);
    m.loft(mat, prev, next, false);
    prev = next;
  }
  m.face(mat, prev);
}
function fender(m, body, front) {
  const axle = front ? 2.05 : -1.357,
    w = front ? 0.959 : 1.096;
  for (const s of sides) {
    const section = (i) => {
      const a = ((i / 18) * 1.12 - 0.06) * PI;
      const point = ([x, r]) => [x * s, 0.331 + r * sin(a), axle + 1.096 * r * cos(a)];
      const loop = [
        [w - 0.381, 0.42],
        [w - 0.027, 0.42],
        [w, 0.447],
        [w - 0.018, 0.484],
        [w - 0.09, 0.518],
        [w - 0.231, 0.54],
        [w - 0.382, 0.499],
      ];
      return (s > 0 ? loop : loop.reverse()).map(point);
    };
    let prev = section(0);
    m.face(body, [...prev].reverse());
    for (let i = 1; i <= 18; i++) {
      const next = section(i);
      m.loft(body, prev, next, false);
      prev = next;
    }
    m.face(body, prev);
  }
}
function compact(m, root, k) {
  const body = finish[root],
    clown = root === 'wc';
  if (k === 't') {
    oval(m, body, [
      [-0.981, 0.526, 1.679, 1.854],
      [-0.75, 0.675, 1.707, 1.886],
      [-0.231, 0.714, 1.724, 1.897],
      [0.45, 0.704, 1.711, 1.882],
      [0.846, 0.675, 1.697, 1.839],
      [1.118, 0.604, 1.679, 1.749],
    ]);
    if (clown)
      for (const [x, z, r, mat] of [
        [-0.29, 0.439, 0.122, lime],
        [0.325, 0.639, 0.118, cobalt],
        [0.43, -0.46, 0.087, yellow],
        [-0.404, -0.66, 0.093, scarlet],
      ])
        m.face(
          mat,
          ring(24, (a) => {
            const u = x + r * cos(a),
              v = z - r * sin(a);
            return [u, 1.902 - 0.11 * u * u - 0.038 * (v + 0.21) ** 2, v];
          }),
        );
  } else if (k === 'm') {
    shell(
      m,
      body,
      [0.24, 0.644, -0.934, 1.531, 0.146],
      [0.357, 0.763, -1.039, 1.656, 0.155],
      [1.007, 0.763, -1.039, 1.665, 0.166],
      [1.119, 0.742, -1.008, 1.537, 0.129],
    );
    shell(
      m,
      glass,
      [1.105, 0.733, -1.008, 1.487, 0.087],
      [1.593, 0.682, -0.951, 1.211, 0.109],
      [1.761, 0.631, -0.865, 1.076, 0.127],
    );
    shell(
      m,
      body,
      [1.704, 0.672, -0.914, 1.123, 0.134],
      [1.783, 0.613, -0.873, 1.056, 0.154],
      [1.825, 0.514, -0.789, 0.891, 0.122],
    );
    for (const s of sides) {
      m.beam(body, [s * 0.724, 1.103, -0.106], [s * 0.644, 1.742, -0.121], 0.081);
      m.beam(body, [s * 0.693, 1.117, 1.416], [s * 0.614, 1.746, 1.019], 0.079);
      m.box(chrome, s * 0.757, 1.066, 0.242, 0.022, 0.025, 2.412);
      m.box(dark, s * 0.827, 0.282, 0.332, 0.087, 0.068, 2.17);
      m.box(chrome, s * 0.774, 0.971, 0.069, 0.034, 0.042, 0.177);
      for (const z of [-0.114, 1.354]) m.box(dark, s * 0.763, 0.681, z, 0.004, 0.675, 0.013);
      if (clown) {
        for (const [y, z, r, mat] of [
          [0.574, -0.402, 0.148, cobalt],
          [0.47, 1.158, 0.113, yellow],
          [0.921, 1.139, 0.078, lime],
          [0.768, -0.703, 0.103, scarlet],
        ])
          spot(m, s, 0.766, y, z, r, mat);
        for (const d of sides) spot(m, s, 0.767, 0.731, 0.58 + d * 0.212, 0.145, scarlet);
        spot(m, s, 0.768, 0.702, 0.58, 0.26, yellow);
        spot(m, s, 0.769, 0.702, 0.58, 0.227, white);
        for (const d of sides) spot(m, s, 0.77, 0.779, 0.58 + d * 0.081, 0.039, cobalt);
        spot(m, s, 0.771, 0.695, 0.58, 0.065, scarlet);
        for (let j = -4; j <= 4; j++)
          spot(m, s, 0.771, 0.562 + 0.004 * j * j, 0.58 + 0.031 * j, 0.023, black);
        for (const d of sides) spot(m, s, 0.77, 0.403, 0.58 + d * 0.086, 0.086, cobalt);
      }
    }
  } else if (k === 'f') {
    fender(m, body, true);
    oval(m, body, [
      [1.296, 0.604, 0.266, 1.137],
      [1.54, 0.645, 0.255, 1.127],
      [1.851, 0.597, 0.265, 1.043],
      [2.153, 0.56, 0.259, 0.925],
      [2.448, 0.521, 0.261, 0.77],
      [2.645, 0.477, 0.296, 0.592],
      [2.73, 0.409, 0.359, 0.467],
    ]);
    // Painted scuttle and windscreen frame share the front attachment.
    shell(m, body, [1.039, 0.7, 1.074, 1.526, 0.091], [1.124, 0.667, 1.114, 1.473, 0.075]);
    for (const s of sides) {
      m.beam(body, [s * 0.698, 1.114, 1.434], [s * 0.612, 1.696, 1.093], 0.062);
      spin(
        m,
        body,
        [s * 0.7, 0.542, 2.425],
        2,
        [
          [-0.021, 0.193],
          [0.092, 0.206],
          [0.185, 0.167],
        ],
        20,
      );
      m.tube(amber, s * 0.737, 0.779, 2.398, 0.046, 0.041);
    }
    m.box(chrome, 0, 0.316, 2.657, 1.589, 0.077, 0.146);
    if (clown) {
      for (const [x, z, y, mat] of [
        [-0.247, 1.739, 1.038, cobalt],
        [0.198, 1.943, 0.994, yellow],
        [0.029, 2.283, 0.862, scarlet],
      ])
        m.face(
          mat,
          ring(24, (a) => {
            const u = x + 0.121 * cos(a),
              v = z - 0.121 * sin(a);
            return [u, y + 0.019 - (v - z) * (0.31 + (z - 1.74) * 0.38) - 0.57 * (u * u - x * x), v];
          }),
        );
      spin(m, scarlet, [0, 0.511, 2.654], 2, [
        [-0.081, 0.082],
        [0.076, 0.082],
      ]);
    } else {
      const line = [
        [1.509, 1.134],
        [1.851, 1.05],
        [2.153, 0.932],
        [2.448, 0.777],
        [2.645, 0.599],
        [2.717, 0.49],
      ];
      for (let i = 1; i < line.length; i++)
        m.beam(chrome, [0, line[i - 1][1], line[i - 1][0]], [0, line[i][1], line[i][0]], 0.017);
    }
  } else {
    fender(m, body, false);
    oval(m, body, [
      [-2.127, 0.464, 0.302, 0.726],
      [-1.982, 0.581, 0.246, 1.034],
      [-1.721, 0.678, 0.24, 1.361],
      [-1.472, 0.726, 0.24, 1.619],
      [-1.14, 0.756, 0.24, 1.829],
      [-0.951, 0.706, 0.24, 1.897],
      [-0.714, 0.644, 0.248, 1.757],
    ]);
    // Follow the compound curvature of the engine lid.
    const windowPoint = (u, v) => {
      const x = u * (0.46 - 0.039 * v),
        y = 1.434 + 0.187 * v * (1 - 0.17 * u ** 4) - 0.041 * u * u;
      return [x, y, -1.681 + 0.975 * (y - 1.434) + 0.765 * x * x];
    };
    for (let i = -4; i < 4; i++)
      for (let j = -2; j < 2; j++) {
        const point = (a, b) => windowPoint((i + a) / 4, (j + b) / 2);
        m.face(glass, [point(0, 0), point(0, 1), point(1, 1), point(1, 0)]);
      }
    for (const s of sides)
      for (let i = -3; i < 3; i++) m.beam(chrome, windowPoint(i / 3, s), windowPoint((i + 1) / 3, s), 0.017);
    m.box(chrome, 0, 0.349, -2.063, 1.64, 0.087, 0.128);
    for (let i = 0; i < 4; i++) m.box(dark, 0, 0.822 + i * 0.039, -2.094 + i * 0.018, 0.536, 0.018, 0.019);
    if (clown) for (const s of sides) spot(m, s, 0.756, 1.074, -1.142, 0.124, lime);
  }
}
function beanie(m) {
  const colors = [scarlet, yellow, cobalt, lime];
  for (let i = 0; i < 16; i++) {
    const p = (j, k) => [
      0.424 * cos((j * PI) / 8) * cos(k * 0.303),
      0.253 * sin(k * 0.303),
      0.424 * sin((j * PI) / 8) * cos(k * 0.303),
    ];
    for (let k = 0; k < 5; k++)
      m.face(colors[(i >> 1) % 4], [p(i, k), p(i, k + 1), p(i + 1, k + 1), p(i + 1, k)]);
  }
  m.tube(gold, 0, 0.282, 0, 0.033, 0.101);
  for (const s of sides)
    m.box(lime, s * 0.193, 0.332, 0, 0.39, 0.036, 0.086, ([x, y, z]) => [x, y + s * 0.23 * z, z]);
}
function wheel(m, root, type) {
  const work = root === 'fd' || root === 'ds',
    small = root === 'wf' || root === 'wc';
  const hub = work ? black : root === 'wc' ? (type === '7' ? cobalt : scarlet) : chrome;
  spin(
    m,
    rubber,
    [0, 0, 0],
    0,
    [
      [-0.094, 0.282],
      [-0.085, 0.317],
      [-0.063, 0.339],
      [0.063, 0.339],
      [0.085, 0.317],
      [0.094, 0.282],
    ],
    28,
  );
  for (const s of sides) {
    const disc = (mat, x, r) =>
      spin(
        m,
        mat,
        [s * x, 0, 0],
        0,
        [
          [-0.002, r],
          [0.002, r],
        ],
        24,
      );
    disc(work ? liner : chrome, 0.095, 0.223);
    if (root === 'ch') {
      disc(black, 0.099, 0.203);
      for (let i = 0; i < 5; i++) {
        const a = (i * tau) / 5;
        m.beam(steel, [s * 0.108, 0, 0], [s * 0.107, 0.199 * cos(a), 0.199 * sin(a)], 0.044, 0.024);
      }
      disc(chrome, 0.132, 0.065);
      continue;
    }
    disc(work ? dark : black, 0.099, 0.208);
    disc(hub, 0.103, small ? 0.15 : 0.191);
    disc(work ? liner : steel, 0.107, small ? 0.092 : 0.143);
    const profile = [
      [0.109, 0.136],
      [0.121, 0.128],
      [0.133, 0.109],
      [0.141, 0.073],
      [0.145, 0.049],
    ];
    spin(
      m,
      work ? black : chrome,
      [0, 0, 0],
      0,
      (s > 0 ? profile : profile.reverse()).map(([x, r]) => [x * s, r * (small ? 0.73 : 1)]),
      24,
    );
    disc(hub, 0.146, small ? 0.034 : 0.047);
    if (work)
      for (let i = 0; i < 8; i++)
        spin(
          m,
          liner,
          [s * 0.111, 0.167 * cos((i * PI) / 4), 0.167 * sin((i * PI) / 4)],
          0,
          [
            [-0.002, 0.02],
            [0.002, 0.02],
          ],
          8,
        );
  }
}

// Recessed inner tubs replace the solid dark faces across the wheel openings.
function tubs(m, compact) {
  for (const s of sides) {
    m.box(liner, s * 0.393, compact ? 0.118 : 0.202, 0, 0.021, compact ? 0.236 : 0.409, 0.82);
    // A curved flange sits above the tire, with its returns well inside
    // the fender. The compact's narrow wings need a shorter flange.
    const flange = (a) => [s * (0.961 - 0.53 * abs(sin(a))), 0.204 + 0.187 * cos(a), 0.37 * sin(a)];
    for (let j = -5; j < 5; j++) {
      const step = (compact ? 0.72 : 1.19) / 5;
      m.beam(liner, flange(j * step), flange((j + 1) * step), 0.036);
    }
  }
}
function lenses(m, p, kind) {
  const wf = p === 'wf',
    single = wf || ['ch', 'fd', 'ds'].includes(p);
  for (const s of sides) {
    if (kind === 'h') {
      const r = single ? 0.155 : 0.107;
      for (const x of single ? [wf ? 0.71 : p === 'fd' ? 0.65 : 0.752] : [0.565, 0.797]) {
        spin(
          m,
          chrome,
          [s * x, 0, 0],
          2,
          [
            [-0.065, r + 0.018],
            [0.012, r + 0.016],
          ],
          20,
        );
        spin(
          m,
          lamp,
          [s * x, 0, 0],
          2,
          [
            [0.013, r],
            [0.052, 0.88 * r],
            [0.063, 0.63 * r],
          ],
          20,
        );
      }
      if (!single) m.box(amber, s * 0.939, 0, 0, 0.055, 0.305, 0.071);
    } else {
      const lens = kind === 'b' ? red : running;
      if (p === 'cr' || p === 'ch' || p === 'fd') {
        const x = p === 'ch' ? 0.604 : 0.549;
        band(m, chrome, s * x, 0, 0, 0.659, 0.261, 0.045);
        band(m, lens, s * x, 0, -0.027, 0.595, 0.213, 0.025);
        m.box(white, s * (x - 0.212), 0, -0.046, 0.083, 0.168, 0.012);
        continue;
      }
      if (wf) {
        spin(m, chrome, [s * 0.75, 0, 0], 2, [
          [-0.052, 0.126],
          [0.066, 0.119],
        ]);
        spin(m, lens, [s * 0.75, 0, 0], 2, [
          [-0.091, 0.091],
          [-0.052, 0.109],
        ]);
      } else {
        const x = p === 'js' ? 0.963 : 0.88;
        m.box(chrome, s * x, 0, 0, 0.168, 0.37, 0.028);
        m.box(lens, s * x, 0, -0.026, 0.121, 0.321, 0.027);
        m.box(white, s * x, -0.066, -0.041, 0.122, 0.045, 0.008);
      }
    }
  }
}
const running = light('Tail', [0.44, 0.004, 0.001]);
function accessory(m, part) {
  switch (part) {
    case 'horn':
      return longhorn(m);
    case 'nose':
      return spin(
        m,
        scarlet,
        [0, 0, 0],
        2,
        Array.from({ length: 15 }, (_, i) => [-cos(0.105 + i * 0.209), sin(0.105 + i * 0.209)]),
        24,
      );
    case 'bean':
      return beanie(m);
    case 'hmp_':
      return medicalRoof(m);
    case 'lgta':
    case 'lgtb':
      spin(m, chrome, [0, 0, 0], 2, [
        [-0.4, 0.059],
        [0.318, 0.083],
      ]);
      spin(m, blue, [0, 0, 0], 2, [
        [0.318, 0.08],
        [0.4, 0.059],
      ]);
      break;
    case 'lgtc':
    case 'lgtd':
      m.tube(chrome, 0, 0, 0, 0.13, 0.072);
      m.tube(red, 0, 0.092, 0, 0.104, 0.122);
      m.tube(red, 0, 0.18, 0, 0.104, 0.058, 12, 0.041);
      break;
    case 'bmpf':
      band(m, chrome, 0, 0, 0, 2, 0.18, 0.378, 0.091);
      band(m, rubber, 0, 0, 0.014, 2.01, 0.044, 0.371, 0.093);
      break;
    case 'sirn':
      band(m, dark, 0, 0, 0, 1.341, 0.05, 0.201);
      for (const s of sides) {
        band(m, s > 0 ? blue : red, s * 0.436, 0.073, 0, 0.471, 0.101, 0.194);
        for (let i = 0; i < 4; i++) m.box(chrome, s * (0.23 + 0.134 * i), 0.073, 0, 0.012, 0.103, 0.201);
      }
      band(m, chrome, 0, 0.073, 0, 0.401, 0.103, 0.194);
      break;
    case 'slht':
      spin(m, chrome, [0, 0, 0], 2, [
        [-0.059, 0.052],
        [0.04, 0.084],
      ]);
      spin(m, lamp, [0, 0, 0], 2, [
        [0.04, 0.074],
        [0.071, 0.069],
      ]);
      break;
    case 'gunm':
      for (const s of sides) {
        for (const z of [-0.407, 0.407]) m.box(steel, 0.286 * s, 0, z, 0.048, 0.21, 0.061);
        m.box(steel, 0.286 * s, 0.084, 0, 0.048, 0.043, 0.907);
        for (const z of [-0.404, 0])
          m.beam(chrome, [s * 0.286, -0.066, z], [s * 0.286, 0.083, z + 0.403], 0.03);
        m.beam(chrome, [s * 0.281, 0.093, -0.44], [-s * 0.281, 0.093, 0.44], 0.036);
      }
      break;
    case 'cbed':
      m.box(liner, 0, 0, 0, 1.694, 0.058, 2.094);
      for (const s of sides) {
        m.box(liner, s * 0.822, 0.224, 0, 0.05, 0.475, 2.094);
        m.box(liner, 0, 0.224, s * 1.023, 1.65, 0.475, 0.045);
        m.box(liner, s * 0.689, 0.084, 0.468, 0.288, 0.182, 0.887);
      }
      for (let i = -6; i <= 6; i++) m.box(rubber, i * 0.079, 0.041, 0, 0.022, 0.023, 2.057);
      break;
    default:
      throw Error('Unknown coach attachment ' + part);
  }
}
function model(root, stem, bounds) {
  const m = new Mesh(),
    part = stem.slice(4),
    k = part.at(-1);
  if (part.startsWith('bdy')) {
    switch (shared[root] ?? root) {
      case 'wf':
        compact(m, root, k);
        break;
      case 'xh':
        coach(m, root, k);
        break;
      case 'ds':
        camper(m, k);
        break;
      case 'fd':
        suv(m, k);
        break;
      default:
        passenger(m, root, k);
    }
  } else if (part.endsWith('lgt')) lenses(m, root, part[0]);
  else if (part.endsWith('wll')) tubs(m, root === 'wf');
  else if (part.includes('wl')) wheel(m, root, k);
  else accessory(m, part);
  const hi = bounds.slice(-3),
    lo = bounds.length === 6 ? bounds.slice(0, 3) : hi.map((v) => -v);
  for (let i = 0; i < 3; i++)
    if (hi[i] === lo[i]) {
      hi[i] += 0.00065;
      lo[i] -= 0.00065;
    }
  return m.write(coachVariantKey(root, stem), lo, hi);
}
export function buildCoachEntries() {
  return Object.entries(sizes).map(([stem, bounds]) => model(stem.slice(0, 2), stem, bounds));
}
export function buildCoachVariantEntries() {
  const entries = [];
  for (const [root, base] of Object.entries(shared))
    for (const k of 'fmbt') {
      const stem = base + '11bdy' + k;
      entries.push(model(root, stem, sizes[stem]));
    }
  for (const [root, types] of Object.entries(wheelTypes))
    for (const side of 'lr')
      for (const type of types) {
        const stem = 'wa11' + side + 'wl';
        entries.push(model(root, stem + type, wheelBounds[stem + '0']));
      }
  return entries;
}
