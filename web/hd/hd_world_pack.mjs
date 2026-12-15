// Original metric surfaces. No game installation or third-party authoring tools needed.
import { buildSampleGlb } from './hd_pack_loader.mjs';

function concat(parts) {
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    bytes.set(p, offset);
    offset += p.length;
  }
  return bytes;
}
const word = (n) => Uint8Array.of(n >>> 24, n >>> 16, n >>> 8, n);
const polynomial = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
function chunk(type, data) {
  const b = concat([new TextEncoder().encode(type), data]);
  let crc = -1;
  for (const x of b) crc = (crc >>> 8) ^ polynomial[(crc ^ x) & 255];
  return concat([word(data.length), b, word(~crc)]);
}
// One zlib stream of byte-aligned stored DEFLATE blocks.
function png(w, h, raw) {
  let a = 1,
    b = 0;
  for (const x of raw) {
    a = (a + x) % 65521;
    b = (b + a) % 65521;
  }
  const blocks = [Uint8Array.of(120, 1)];
  for (let i = 0; i < raw.length; i += 65535) {
    const data = raw.subarray(i, i + 65535),
      n = data.length;
    blocks.push(Uint8Array.of(i + n === raw.length, n, n >>> 8, ~n, ~n >>> 8), data);
  }
  blocks.push(word((b << 16) | a));
  return {
    mimeType: 'image/png',
    bytes: concat([
      Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
      chunk('IHDR', concat([word(w), word(h), Uint8Array.of(8, 2, 0, 0, 0)])),
      chunk('IDAT', concat(blocks)),
      chunk('IEND', new Uint8Array()),
    ]),
  };
}

const { sin, cos, PI, hypot, sqrt, abs, max, min } = Math,
  tau = 2 * PI;
const mix = (a, b, t) => a + (b - a) * t;
const sub = (a, b) => a.map((x, i) => x - b[i]);

// Symmetric attachment half-extents in metres. Rounding to the nearest
// micrometre keeps these independent of archive and floating point noise.
const sizes = {
  aw1_bas1: [2.537488, 5.359232, 2.422148],
  aw1_tnk1: [2.31878, 1.362271, 2.318786],
  hb1_bld1: [6.000002, 4.500001, 12.500014],
  hb1_roo1: [7.000002, 1.67176, 13.500001],
  hb1_bld2: [6.000002, 4.500001, 12.500003],
  hb1_roo2: [7.000002, 1.671762, 13.500001],
  hb1_hay2: [1.600001, 1, 3.500002],
  ah1_bld1: [1.249997, 1.738001, 1.848533],
  ah1_roo1: [1.390005, 0.715218, 2.499029],
  as1_bld1: [1.250008, 1.470003, 0.755009],
  as1_roo1: [1.390009, 0.358205, 1.027421],
  fs1_bld1: [4.365169, 1.947332, 3.164021],
  fs1_roo1: [4.700003, 1.260979, 9.271941],
  fs1_col1: [0.129339, 2.15355, 0.129339],
  fs1_cor1: [0.129339, 2.15355, 0.129339],
  fg1_bld1: [8.409397, 1.300002, 5.04567],
  fg1_pm11: [0.323164, 0.768641, 0.481225],
  fg1_is11: [0.565168, 0.095064, 3.968384],
  dd1_bld1: [6.009521, 1.318632, 4.521581],
  dd1_roo1: [7.000002, 0.150002, 6.000006],
  dd1_sgn1: [1.645449, 1.9, 0.523088],
  dm1_bld1: [6.009502, 1.893967, 4.521577],
  dm1_roo1: [6.999991, 0.905995, 5.970956],
  dm1_sgn1: [5.999998, 4.15, 4.014257],
  dz1_bld1: [7.187103, 1.649049, 5.692178],
  dz1_bld2: [7.187107, 1.649049, 5.692178],
  aa1_rmp3: [10, 1.000001, 7.500006],
  aa1_rmp5: [5.032901, 8, 14.553044],
  aa1_rlr5: [0.007504, 4.015021, 12.232451],
  aa1_rll5: [0.007504, 4.01502, 12.232449],
  af1_ral3: [0.095213, 0.5, 2.5],
  af1_fnc4: [0.498528, 0.650001, 2.498528],
  af1_fn15: [5.048528, 0.650001, 0.304075],
  af1_fn25: [5.04853, 0.650001, 0.304075],
  af1_gat5: [5, 0.8, 0.066023],
};
for (const code of 'ss1top1 sl155x1 sl135x1 sl150x1 sd1xin1 sd1tin1 sd1tin2 sd1tin3 sd1ded1 sd1crv1 sd1stp1 sd1arm1 sh138e1 sh138w1 sh138n1 sh138s1 sh128n1 sh128s1 sh112n1 sh112s1 sh187n1'.split(
  ' ',
)) {
  const id = code.slice(0, 6),
    v = code[6],
    family = id[1];
  sizes[id + 'p' + v] = [
    0.054291,
    family === 'l' ? 1.738617 : 1.502045,
    family === 'd' ? 0.000914 : 0.001172,
  ];
  sizes[id + 's' + v] = {
    s: [0.392251, 0.392251, 0.001323],
    l: [0.8112, 1.014, 0.001161],
    d: [0.643467, 0.643467, 0.000626],
    h: [0.610558, 0.762304, 0.000756],
  }[family];
}
export const WORLD_PACK_INFO = Object.freeze({
  name: 'Mirage County',
  version: 1,
  modelCount: Object.keys(sizes).length,
  description: 'High desert roadside architecture, ranches, stunt courses and painted highway signs, 1976.',
});

const sides = [-1, 1],
  ring = (n, fn) => Array.from({ length: n }, (_, i) => fn((tau * i) / n, i));
function paint(
  name,
  rgb,
  metallicFactor = 0,
  roughnessFactor = 0.78,
  emissiveFactor = [0, 0, 0],
  embeddedTexture,
) {
  return {
    name,
    pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor, roughnessFactor },
    emissiveFactor,
    embeddedTexture,
  };
}
const iron = paint('Gunmetal', [0.054, 0.068, 0.08], 0.48, 0.45),
  silver = paint('Polished trim', [0.68, 0.72, 0.75], 0.8, 0.24),
  tin = paint('Zinc', [0.31, 0.39, 0.46], 0.5, 0.52),
  rust = paint('Oxide', [0.46, 0.137, 0.055]),
  red = paint('Vermilion', [0.69, 0.039, 0.022], 0.18, 0.43),
  wine = paint('Barn red', [0.39, 0.022, 0.013]),
  ivory = paint('Enamel', [0.97, 0.85, 0.62], 0.05, 0.45),
  mint = paint('Turquoise', [0.015, 0.53, 0.49], 0.1, 0.42),
  coral = paint('Coral', [0.99, 0.18, 0.115]),
  yellow = paint('Ochre', [0.99, 0.52, 0.022]),
  wood = paint('Mesquite', [0.32, 0.146, 0.066]),
  oak = paint('Cedar', [0.55, 0.303, 0.144]),
  sand = paint('Sandstone', [0.74, 0.537, 0.325]),
  dark = paint('Recess', [0.015, 0.018, 0.023]),
  glow = paint('Tungsten', [1, 0.53, 0.165], 0.1, 0.18, [0.72, 0.31, 0.065]),
  pink = paint('Sugar neon', [1, 0.09, 0.29], 0, 0.32, [0.96, 0.035, 0.16]),
  aqua = paint('Argon', [0.02, 0.9, 0.75], 0, 0.3, [0, 0.77, 0.62]);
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
  // The engine camera looks down +Z with screen right along +X.
  panel(mat, x, y, z, w, h, s = 1) {
    this.face(
      mat,
      [
        [1, -1],
        [-1, -1],
        [-1, 1],
        [1, 1],
      ]
        .map(([u, v]) => [x + (s * u * w) / 2, y + (v * h) / 2, z])
        .reverse(),
      [...quadUV].reverse(),
    );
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
// Five vertical strokes per glyph, high bit at the baseline.
const alphabet = {
  A: '7e0909097e',
  B: '7f49494936',
  C: '3e41414122',
  D: '7f4141413e',
  E: '7f49494941',
  F: '7f09090901',
  G: '3e41495172',
  H: '7f0808087f',
  I: '41417f4141',
  J: '2040413f01',
  K: '7f08142241',
  L: '7f40404040',
  M: '7f020c027f',
  N: '7f0408107f',
  O: '3e4141413e',
  P: '7f09090906',
  Q: '3e4151215e',
  R: '7f09192946',
  S: '2649494932',
  T: '01017f0101',
  U: '3f4040403f',
  V: '1f2040201f',
  W: '7f2018207f',
  X: '6314081463',
  Y: '0304780403',
  Z: '6151494543',
  0: '3e4141413e',
  1: '00427f4000',
  2: '6251494946',
  3: '2241494936',
  4: '1814127f10',
  5: '2745454539',
  6: '3e49494932',
  7: '0161110907',
  8: '3649494936',
  9: '264949493e',
  ' ': '0000000000',
};
const black = 0x12151a,
  white = 0xfff9e9,
  amber = 0xffbb08,
  scarlet = 0xcb1016;
function graphic(name, bg, draw, lit = false) {
  const raw = new Uint8Array(769 * 256);
  function rect(x, y, w, h, c) {
    for (let j = max(0, Math.round(y)); j < min(256, Math.round(y + h)); j++) {
      let p = 769 * j + 1 + 3 * max(0, Math.round(x));
      for (let i = max(0, Math.round(x)); i < min(256, Math.round(x + w)); i++) {
        raw[p++] = c >> 16;
        raw[p++] = c >> 8;
        raw[p++] = c;
      }
    }
  }
  function line(x, y, u, v, r, c) {
    const n = max(1, abs(u - x), abs(v - y));
    for (let i = 0; i <= n; i++) rect(mix(x, u, i / n) - r, mix(y, v, i / n) - r, 2 * r, 2 * r, c);
  }
  function text(str, y, w, h, c = black) {
    const dx = w / (6 * str.length - 1),
      dy = h / 7;
    [...str].forEach((letter, k) => {
      for (let i = 0; i < 5; i++) {
        const bits = parseInt(alphabet[letter].slice(2 * i, 2 * i + 2), 16);
        for (let j = 0; j < 7; j++)
          if (bits & (1 << j)) rect(128 - w / 2 + (6 * k + i) * dx, y + j * dy, dx + 0.7, dy + 0.7, c);
      }
    });
  }
  rect(0, 0, 256, 256, bg);
  draw({ rect, line, text, raw });
  return paint(name, [1, 1, 1], 0, 0.47, lit ? [0.13, 0.035, 0.015] : undefined, png(256, 256, raw));
}
function label(str, bg = black, ink = white, lit = true) {
  return graphic(
    str,
    bg,
    ({ text, rect }) => {
      rect(6, 10, 244, 8, ink);
      rect(6, 238, 244, 8, ink);
      text(str, 50, 215, 156, ink);
    },
    lit,
  );
}
// A light, repeatable film of sand, strongest along the lower rim.
function dustDiamond(raw) {
  let seed = 1976;
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const edge = abs(x - 128) + abs(y - 128);
      if (edge > 128) continue;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain = seed / 4294967296;
      const dust = grain * (0.04 + (y / 256) * max(0, edge - 88) * 0.005);
      const p = y * 769 + 1 + x * 3;
      raw[p] = mix(raw[p], 203, dust);
      raw[p + 1] = mix(raw[p + 1], 148, dust);
      raw[p + 2] = mix(raw[p + 2], 86, dust);
    }
  }
}

function roadSign(m, id) {
  if (id[6] === 'p') {
    m.box(tin, 0, 0, 0, 1, 2, 0.3);
    for (const s of sides) m.box(silver, s * 0.44, 0, -0.35, 0.12, 2, 0.9);
    for (let i = -3; i <= 3; i++) m.box(iron, 0, i * 0.27, 0.17, 0.21, 0.009, 0.09);
    return;
  }
  const type = id[1],
    code = id.slice(3, 6);
  const poly =
    type === 's'
      ? ring(8, (a) => [cos(a + PI / 8) / cos(PI / 8), sin(a + PI / 8) / cos(PI / 8)])
      : type === 'd'
        ? [
            [1, 0],
            [0, 1],
            [-1, 0],
            [0, -1],
          ]
        : [
            [-0.94, -1],
            [0.94, -1],
            [1, -0.94],
            [1, 0.94],
            [0.94, 1],
            [-0.94, 1],
            [-1, 0.94],
            [-1, -0.94],
          ];
  const face = graphic(id, type === 's' ? scarlet : type === 'd' ? 0xffc608 : white, ({ rect, line, text, raw }) => {
    const border = (r, c, w) =>
      poly.forEach(([x, y], i) => {
        const [u, v] = poly[(i + 1) % poly.length];
        line(128 + r * x, 128 + r * y, 128 + r * u, 128 + r * v, w, c);
      });
    border(type === 'd' ? 117 : 120, type === 's' ? white : black, 3);
    if (type === 's') text('STOP', 86, 211, 84, white);
    else if (type === 'l') {
      text('SPEED', 24, 183, 44);
      text('LIMIT', 78, 175, 44);
      text(code.slice(0, 2), 139, 165, 94);
    } else if (type === 'h') {
      rect(10, 10, 236, 60, black);
      const [x, y] = { e: [1, 0], w: [-1, 0], n: [0, -1], s: [0, 1] }[code[2]];
      const arrow = (a, b) => [128 + 23 * (x * a - y * b), 40 + 18 * (y * a + x * b)];
      line(...arrow(-1, 0), ...arrow(1, 0), 4, white);
      for (const s of sides) line(...arrow(0.35, s * 0.7), ...arrow(1, 0), 4, white);
      const shield = [
        [128, 81],
        [173, 91],
        [218, 82],
        [227, 100],
        [211, 124],
        [218, 175],
        [205, 203],
        [128, 235],
      ];
      for (const s of sides)
        for (let i = 1; i < shield.length; i++) {
          const p = (j) => [128 + s * (shield[j][0] - 128), shield[j][1]];
          line(...p(i - 1), ...p(i), 3, black);
        }
      text('US', 96, 50, 20);
      rect(47, 121, 162, 4, black);
      text(code.slice(0, 2), 135, 137, 60);
    } else if (code === 'ded') {
      text('DEAD', 92, 126, 32);
      text('END', 137, 110, 31);
    } else if (code === 'stp' || code === 'crv') {
      // Both warnings share a solid arrowhead. Leave the tip clear for the bolt.
      for (let i = 0; i < 28; i++) rect(127 - i, 48 + i, 2 + 2 * i, 1, black);
      if (code === 'stp') {
        rect(117, 74, 22, 31, black);
        // Stop ahead uses a red octagon below the arrow, without lettering.
        for (let y = -40; y <= 40; y++) {
          const half = min(40, 56 - abs(y));
          rect(128 - half, 157 + y, 2 * half, 1, scarlet);
        }
      } else {
        // Winding road, with a continuous S bend and straight approach.
        for (let y = 74; y <= 204; y++) {
          const t = max(0, min(1, (y - 84) / 88));
          const x = 128 - 32 * sin(tau * t) * sin(PI * t);
          const half = 12 + 7 * sin(PI * t) ** 8;
          rect(x - half, y, 2 * half, 1, black);
        }
      }
    } else if (code === 'arm') {
      for (let i = -42; i <= 42; i++)
        rect(125 + i, 135 - sqrt(1764 - i * i), 1, 9 + sqrt(1764 - i * i), black);
      for (let i = -2; i <= 2; i++) line(125 + 10 * i, 95 + abs(i) * 2, 122 + 10 * i, 138, 1, amber);
      for (const x of [94, 144]) line(x, 140, x - 4, 156, 4, black);
      line(79, 131, 52, 145, 3, black);
      line(168, 128, 189, 139, 8, black);
      rect(169, 110, 6, 18, black);
      rect(176, 127, 3, 3, amber);
    } else {
      const turn = code === 'tin' ? +id[7] : 0;
      rect(turn === 2 ? 144 : turn === 3 ? 90 : 117, turn === 1 ? 90 : 58, 22, turn === 1 ? 104 : 140, black);
      rect(turn === 2 ? 61 : turn === 3 ? 103 : 58, turn === 1 ? 90 : 117, turn > 1 ? 91 : 140, 22, black);
    }
    if (type === 'd') dustDiamond(raw);
  });
  m.loft(tin, ...sides.map((s) => poly.map(([x, y]) => [x, y, s * 0.91])), false);
  for (const s of sides) {
    const p = poly.map(([x, y]) => [x, y, s * 0.91]);
    if (s < 0) p.reverse();
    m.face(
      face,
      p,
      p.map(([x, y]) => [0.5 - 0.499 * s * x, 0.5 - 0.499 * y]),
    );
    if (type === 'd') {
      for (const y of [-0.72, 0.72]) {
        const cap = (n, r, z) => ring(n, a => [r * cos(a), y + s * r * sin(a), s * z]);
        m.loft(tin, cap(12, 0.031, 0.91), cap(12, 0.028, 0.95));
        m.loft(silver, cap(6, 0.021, 0.95), cap(6, 0.017, 1));
      }
    } else {
      for (const y of [-0.61, 0.61]) m.box(tin, 0, y, s * 0.957, 0.023, 0.023, 0.086);
    }
  }
}

function tower(m, base) {
  if (base) {
    for (const s of sides) {
      for (const t of sides) {
        m.tube(tin, 2.1 * s, 0.2, 2.1 * t, 0.29, 0.4, 8);
        m.beam(wood, [2.1 * s, 0.25, 2.1 * t], [1.48 * s, 10.34, 1.48 * t], 0.32);
        for (let i = 0; i < 3; i++) {
          const y = 0.54 + i * 3.2,
            r = 2.1 - i * 0.2;
          m.beam(iron, [r * s, y, r * t], [(0.2 - r) * s, y + 3.2, (r - 0.2) * t], 0.085);
          m.beam(wood, [r * s, y, r * t], [(r - 0.2) * s, y + 3.2, (0.2 - r) * t], 0.13);
        }
      }
      for (let i = 0; i <= 3; i++) {
        const y = 0.54 + i * 3.2,
          r = 2.1 - i * 0.2;
        m.box(wood, 0, y, s * r, 2 * r + 0.3, 0.23, 0.22);
        m.box(oak, s * r, y, 0, 0.22, 0.22, 2 * r + 0.3);
      }
      m.box(iron, s * 0.28, 5.28, 2.36, 0.068, 10.56, 0.068);
      m.box(iron, 0, 9.55, s * 1.75, 4.93, 0.28, 0.21);
    }
    for (let i = 0; i < 32; i++) m.box(tin, 0, 0.28 + i * 0.321, 2.36, 0.57, 0.046, 0.065);
    for (let i = -10; i <= 10; i++) m.box(i % 3 ? oak : wood, i * 0.235, 9.75, 0, 0.225, 0.16, 4.84);
    for (const s of sides)
      for (const swap of [false, true]) {
        const rail = (x, y, w, h) =>
          swap ? m.box(iron, s * 2.375, y, x, 0.055, h, w) : m.box(iron, x, y, s * 2.375, w, h, 0.055);
        for (let i = -2; i <= 2; i++) rail(i * 1.17, 10.25, 0.056, 0.94);
        for (const y of [10.31, 10.68]) rail(0, y, 4.8, 0.062, 0.072);
      }
    // Recess the central plinth within the perimeter handrail.
    m.tube(wood, 0, 10.22, 0, 1.8, 0.99, 24);
  } else {
    m.tube(wood, 0, 1, 0, 2.045, 2, 32);
    for (let i = 0; i < 48; i++) {
      const a = (tau * i) / 48;
      m.box([rust, wood, oak, wood, rust][i % 5], 0, 1, 2.05, 0.26, 1.98, 0.071, ([x, y, z]) => [
        x * cos(a) + z * sin(a),
        y,
        z * cos(a) - x * sin(a),
      ]);
    }
    for (const y of [0.07, 0.29, 1.63, 1.9]) m.tube(iron, 0, y, 0, 2.115, 0.085, 48);
    const logo = graphic('Mesa Water', 0x135358, ({ text, rect }) => {
      for (const y of [10, 236]) rect(4, y, 248, 9, amber);
      text('MESA', 40, 211, 93, white);
      text('WATER', 151, 180, 58, amber);
    });
    for (const s of sides)
      for (let i = 0; i < 14; i++) {
        const p = (u, y) => [s * 2.13 * sin((0.5 - u) * 1.55), y, s * 2.13 * cos((0.5 - u) * 1.55)];
        const a = i / 14,
          b = (i + 1) / 14;
        m.face(
          logo,
          [p(b, 0.42), p(a, 0.42), p(a, 1.52), p(b, 1.52)],
          [
            [b, 1],
            [a, 1],
            [a, 0],
            [b, 0],
          ],
        );
      }
    m.tube(tin, 0, 2.245, 0, 2.32, 0.55, 32, 0.09);
    for (let i = 0; i < 24; i++) {
      const a = (tau * i) / 24;
      m.beam(silver, [2.315 * cos(a), 1.98, 2.315 * sin(a)], [0, 2.555, 0], 0.035);
    }
    m.tube(iron, 0, 2.6, 0, 0.083, 0.27, 8, 0.02);
    m.tube(tin, 2.204, 1, 0, 0.086, 2);
    for (const y of [0.14, 1.77]) {
      m.tube(silver, 2.204, y, 0, 0.114, 0.1, 8);
      for (const s of sides) m.box(iron, 2.174, y, s * 0.093, 0.225, 0.053, 0.042);
    }
  }
}
function barn(m, x, h, z) {
  m.box(wine, 0, h / 2, 0, 2 * x - 0.46, h, 2 * z - 0.51);
  for (const s of sides) {
    for (let i = -25; i <= 25; i++)
      m.box(i % 3 ? red : wine, s * (x - 0.22), h / 2, i * 0.475, 0.16, h, 0.451);
    for (let i = -11; i <= 11; i++)
      m.box(i % 3 ? red : wine, i * 0.49, h / 2, s * (z - 0.24), 0.47, h, 0.092);
    for (const t of sides) m.box(ivory, s * (x - 0.15), h / 2, t * (z - 0.15), 0.3, h, 0.3);
    for (const y of [0.2, h - 0.25]) {
      m.box(ivory, 0, y, s * (z - 0.112), 2 * x, 0.34, 0.16);
      m.box(ivory, s * (x - 0.09), y, 0, 0.16, 0.34, 2 * z);
    }
    for (const y of [2.78, 7.15]) {
      const w = y > 6 ? 2.85 : 6.36,
        d = y > 6 ? 2.17 : 5.45;
      m.box(dark, 0, y, s * (z - 0.17), w, d, 0.093);
      for (const t of sides) {
        m.box(ivory, (t * w) / 2, y, s * (z - 0.08), 0.18, d, 0.16);
        m.box(ivory, 0, y + (t * d) / 2, s * (z - 0.078), w + 0.18, 0.17, 0.15);
        if (y < 6) {
          m.box(wine, t * 1.55, y, s * (z - 0.12), 3.03, 5.2, 0.066);
          for (const k of sides)
            m.beam(
              ivory,
              [t * 0.09, y - 2.51 * k, s * (z - 0.05)],
              [t * 3.02, y + 2.51 * k, s * (z - 0.05)],
              0.13,
              0.09,
            );
        } else {
          m.box(red, t * 2.19, y, s * (z - 0.13), 1.33, d, 0.1);
          m.beam(
            ivory,
            [t * 1.56, y - 0.9, s * (z - 0.048)],
            [t * 2.8, y + 0.9, s * (z - 0.048)],
            0.11,
            0.08,
          );
        }
      }
    }
    for (let i = -2; i <= 2; i++) {
      const q = i * 4.54;
      m.box(ivory, s * (x - 0.083), 5.74, q, 0.14, 2.27, 2.62);
      for (const u of sides)
        for (const v of sides) m.box(dark, s * (x - 0.032), 5.74 + u * 0.5, q + v * 0.584, 0.064, 0.87, 1.04);
    }
  }
}
function gable(m, x, h, z, barn, steep) {
  const ridge = h * (barn ? 0.73 : 0.62),
    eave = h * 0.08;
  const y = (u) => mix(eave, ridge, 1 - u) + (steep ? min(u * 0.57, (1 - u) * 0.32) * ridge : 0);
  for (const s of sides) {
    const cuts = steep ? [0, 0.36, 1] : [0, 1];
    for (let i = 1; i < cuts.length; i++) {
      const a = cuts[i - 1],
        b = cuts[i],
        p = (u, d) => [s * u * x, y(u), d];
      m.beam(barn ? tin : rust, p(a, 0), p(b, 0), eave, z * 2);
      const n = barn ? 54 : 18;
      for (let j = 0; j <= n; j++) {
        const d = z * ((2 * j) / n - 1),
          rib = (u) => [s * u * x, y(u) + eave * 0.53, d];
        m.beam(barn ? silver : j % 4 ? wood : tin, rib(a), rib(b), eave * 0.24, 0.037);
      }
      for (const t of sides) {
        const d = t * z * 0.914;
        m.beam(barn ? ivory : wood, p(a, d), p(b, d), eave * 1.35, 0.145);
        const points = [[a * x * s, 0, d], [b * x * s, 0, d], p(b, d), p(a, d)];
        if (s * t < 0) points.reverse();
        m.face(barn ? red : sand, points);
      }
    }
  }
  m.box(tin, 0, ridge, 0, eave, eave * 1.45, 2 * z);
  if (barn) {
    m.box(ivory, 0, ridge + 0.33, 0, 1.65, 0.86, 1.65);
    for (let i = 0; i < 4; i++) m.box(iron, 0, ridge + 0.12 + 0.14 * i, 0, 1.68, 0.073, 1.68);
    m.tube(tin, 0, ridge + 0.97, 0, 1.55, 0.46, 4, 0.1);
  } else {
    m.tube(iron, 0.64, h * 0.66, -z * 0.38, 0.083, h * 0.45, 8);
    m.beam(iron, [0.64, h * 0.85, -z * 0.38], [0.721, h, -z * 0.38], 0.143);
    m.tube(tin, 0.721, h, -z * 0.38, 0.13, 0.046, 8);
  }
}
function hay(m) {
  for (let i = -1; i <= 1; i++)
    for (let j = -2; j <= 2; j++)
      for (let k = 0; k < 3; k++) {
        if (k === 2 && i === 1) continue;
        const x = i * 1.07,
          y = 0.34 + 0.675 * k,
          z = j * 1.4;
        m.box((i + j + k) % 3 ? yellow : oak, x, y, z, 1.05, 0.66, 1.38);
        for (const s of sides) m.box(wood, x, y, z + s * 0.4, 1.062, 0.674, 0.027);
      }
}
function shack(m, x, h, z, hut) {
  const front = z * 0.55;
  m.box(wood, 0, h / 2, (front - z) / 2, 2 * x - 0.14, h, z + front);
  for (let i = 0; i < 17; i++) {
    const y = (h * (i + 0.5)) / 17,
      c = i % 4 === 1 ? oak : hut ? sand : wood;
    m.box(c, 0, y, front, 2 * x - 0.1, h / 18, 0.071);
    for (const s of sides) m.box(c, s * (x - 0.076), y, (front - z) / 2, 0.09, h / 18, z + front);
  }
  m.box(oak, 0, 0.073, z * 0.76, 2 * x, 0.146, z * 0.48);
  for (const s of sides) {
    m.beam(wood, [1.13 * s, 0.1, z - 0.082], [1.05 * s, h, z - 0.082], 0.136);
    m.box(wood, s * 1.17, h * 0.54, 0, 0.13, 1.21, z * 0.64);
    m.box(dark, s * 1.21, h * 0.54, 0, 0.07, 1, z * 0.56);
    for (const t of sides)
      m.beam(
        oak,
        [s * 1.23, h * 0.51, -z * 0.32],
        [s * 1.23, h * (0.54 + 0.086 * t), z * 0.32],
        0.086,
        0.129,
      );
  }
  m.box(wood, 0, h - 0.12, z - 0.08, 2 * x, 0.24, 0.16);
  m.box(dark, -0.51, 1.22, front + 0.05, 1.074, 2.34, 0.09);
  for (let i = 0; i < 5; i++)
    m.box(i % 3 ? oak : wood, -0.9 + 0.193 * i, 1.21, front + 0.101, 0.183, 2.08, 0.06);
  m.box(silver, -0.182, 1.14, front + 0.14, 0.083, 0.076, 0.094);
  m.box(iron, 0.6, 1.71, front + 0.055, 0.852, 1.07, 0.064);
  for (const t of sides) {
    m.box(oak, 0.61 + t * 0.452, 1.71, front + 0.122, 0.129, 1.15, 0.1);
    m.beam(wood, [0.16, 1.7 + t * 0.38, front + 0.166], [1.08, 1.7 - t * 0.38, front + 0.166], 0.137, 0.065);
  }
}

function storefront(m, id, x, h, z) {
  const garage = id.startsWith('f'),
    accent = /^(dm|fs|dz1_bld2)/.test(id) ? mint : coral;
  m.box(ivory, 0, h / 2, 0, x * 1.92, h, z * 1.89);
  for (const [level, depth, mat] of [
    [0.055, 0.11, iron],
    [0.16, 0.14, accent],
    [0.24, 0.033, silver],
    [0.908, 0.164, accent],
    [0.993, 0.014, silver],
    [0.84, 0.035, garage ? red : aqua],
  ])
    m.box(mat, 0, level * h, 0, x * 2, h * depth, z * 2);
  for (const s of sides) {
    for (let i = -3; i <= 3; i++) {
      m.box(iron, s * x * 0.959, h * 0.533, i * z * 0.24, 0.13, h * 0.53, z * 0.234);
      m.box(glow, s * x * 0.968, h * 0.533, i * z * 0.24, 0.09, h * 0.456, z * 0.205);
    }
    for (const t of sides) m.box(accent, s * x * 0.941, h * 0.51, t * z * 0.919, 0.29, h * 0.62, 0.36);
  }
  const n = garage ? (x > 6 ? 4 : 2) : 9;
  const w = (x * 1.82) / n;
  for (let i = 0; i < n; i++) {
    const a = (i - (n - 1) / 2) * w;
    if (garage && i !== n - 1) {
      m.box(iron, a, h * 0.42, z * 0.95, w * 0.984, h * 0.84, 0.14);
      for (let k = 0; k < 10; k++)
        m.box(k === 6 ? dark : tin, a, h * (0.05 + 0.078 * k), z * 0.95 + 0.08, w * 0.934, h * 0.071, 0.064);
      for (let k = -1; k <= 1; k++)
        m.box(glow, a + k * w * 0.3, h * 0.518, z * 0.95 + 0.124, w * 0.24, h * 0.057, 0.038);
      continue;
    }
    const door = i === Math.floor(n / 2),
      y = (door ? 0.416 : 0.54) * h,
      height = (door ? 0.82 : 0.563) * h;
    const warp = ([x, y, d]) => [x, y, d + (garage || door ? 0 : (y - h * 0.26) * 0.109)];
    m.box(iron, a, y, z * 0.95, w * 0.996, height, 0.1, warp);
    m.box(glow, a, y, z * 0.95 + 0.058, w * 0.897, height - 0.18, 0.044, warp);
    m.box(silver, a, h * 0.688, z * 0.95 + 0.091, w, 0.068, 0.043, warp);
    if (!garage) {
      m.box(iron, a, h * 0.802, z * 0.95 + 0.091, w, 0.063, 0.089, warp);
      if (!door) {
        for (const level of [0.365, 0.394])
          m.box(accent, a, h * level, z * 0.95 + 0.093, w * 0.902, 0.034, 0.02, warp);
      }
    }
    if (door) m.box(iron, a + 0.29, 1.05, z * 0.95 + 0.112, 0.054, 0.55, 0.094);
  }
  if (id.startsWith('dz')) {
    const title = id.endsWith('1') ? 'SUNSET' : 'CAFE';
    m.panel(label(title), 0, h * 0.916, z + 0.01, 4, h * 0.135);
  }
}
function marquee(m, id, x, h, z) {
  const gas = id.startsWith('fs'),
    flat = id.startsWith('dd'),
    a = flat ? mint : coral;
  const warp = ([u, y, v]) => [u, y + (flat ? 0 : ((v + z) / (2 * z)) * h * 0.57), v];
  for (const [f, size, mat] of [
    [0.22, 0.4, a],
    [0.035, 0.07, silver],
    [0.124, 0.038, gas ? ivory : pink],
    [0.411, 0.039, iron],
  ])
    m.box(
      mat,
      0,
      h * f,
      0,
      x * 2 + (size < 0.4 ? 0.064 : 0),
      h * size,
      2 * z + (size < 0.4 ? 0.06 : 0),
      warp,
    );
  // Trim the overhang with a string of recessed incandescent bulbs.
  for (let i = -12; i <= 12; i++) {
    m.box(iron, (i * x) / 13, 0.02, z * 0.926, 0.195, 0.054, 0.195, warp);
    m.box(glow, (i * x) / 13, -0.011, z * 0.926, 0.14, 0.023, 0.14, warp);
  }
  if (!flat) {
    // A tapered soffit meets the wall line and the taller pair of columns.
    m.box(ivory, 0, 0.5, 0, x * 1.94, 1, z * 1.96, ([u, v, d]) => {
      const top = h * (0.038 + (0.57 * (d + z)) / (2 * z));
      return [u, v ? top : gas ? max(0, (0.416 * (d + z)) / (z + 6)) : 0, d];
    });
    if (gas) m.panel(label('GAS 76', 0x156566), 0, h * 0.819, z + 0.05, 5.89, 0.79);
  }
}
function pump(m) {
  m.box(iron, 0, 0.065, 0, 0.625, 0.13, 0.945);
  m.box(red, 0, 0.48, 0, 0.53, 0.81, 0.797);
  m.box(ivory, 0, 1.106, 0, 0.612, 0.59, 0.86);
  for (const y of [0.145, 0.813, 1.376]) m.box(silver, 0, y, 0, 0.642, 0.048, 0.902);
  m.box(red, 0, 1.433, 0, 0.628, 0.083, 0.875);
  m.box(glow, 0, 1.503, 0, 0.415, 0.07, 0.535);
  const dial = graphic(
    'Regular',
    white,
    ({ text, rect }) => {
      text('REGULAR', 18, 211, 44, scarlet);
      rect(15, 80, 226, 100, black);
      text('059', 92, 169, 74, white);
      text('GAL', 192, 104, 41);
    },
    true,
  );
  for (const s of sides) {
    m.panel(dial, 0, 1.11, s * 0.432, 0.51, 0.421, s);
    m.box(silver, 0, 0.5, s * 0.407, 0.398, 0.224, 0.025);
    m.box(red, 0, 0.5, s * 0.423, 0.337, 0.18, 0.014);
    m.beam(iron, [0.24 * s, 1.27, 0], [0.29 * s, 0.29, 0.091], 0.049);
    m.beam(iron, [0.29 * s, 0.29, 0.091], [0.26 * s, 0.76, 0.3], 0.05);
  }
}
function rooftop(m, donut) {
  const title = label(donut ? 'DONUTS' : 'DINER', 0x221932, 0xffdf83);
  if (donut) {
    m.box(mint, 0, 0.42, 0, 3.29, 0.84, 0.71);
    const point = (i, j) => {
      const a = (tau * i) / 40,
        b = (tau * j) / 16,
        r = 0.968 + 0.502 * cos(b);
      return [r * cos(a), 2.337 + r * sin(a), 0.502 * sin(b)];
    };
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < 16; j++) {
        const icing = (j > 0 && j < 8) || j > 8;
        m.face(icing ? pink : j === 0 ? oak : rust, [
          point(i, j),
          point(i + 1, j),
          point(i + 1, j + 1),
          point(i, j + 1),
        ]);
      }
      for (const s of sides) {
        const [x, y, z] = point(i, s * (3 + (i % 3)));
        m.beam([yellow, aqua, ivory][i % 3], [x - 0.056, y - 0.06, z], [x + 0.056, y + 0.06, z], 0.061);
      }
    }
    for (const s of sides) m.panel(title, 0, 0.42, s * 0.36, 3.13, 0.71, s);
  } else {
    for (const s of sides) {
      m.beam(tin, [s * 3.8, 0, 0], [s * 2, 6.45, 0], 0.3);
      m.beam(tin, [0, 0, 4 * s], [0, 3.7, 0], 0.23);
    }
    m.box(iron, 0, 5.24, 0, 11.98, 3.32, 0.72);
    for (const s of sides) {
      m.box(pink, 0, 5.24 + s * 1.592, 0, 12, 0.152, 0.81);
      m.panel(title, 0, 5.24, s * 0.378, 11.5, 2.9, s);
    }
    for (let i = 0; i < 8; i++) {
      const a = (i * PI) / 4,
        r = i % 2 ? 0.79 : 1.17;
      m.beam(aqua, [0, 7.11, 0], [r * cos(a), 7.11 + r * sin(a), 0], 0.135);
    }
  }
}
function fence(m, id, x, h, z) {
  const gate = id.includes('gat'),
    swap = x < z,
    l = swap ? z : x;
  const p = (a, y, b = 0) => (swap ? [b, y, a] : [a, y, b]);
  for (const s of sides) {
    for (const t of sides) {
      const a = l * (s + 0.5 * t) * 0.5;
      if (!gate || t === s) {
        const r = l * 0.245 * (id === 'af1_fn25' ? -1 : 1);
        m.beam(wood, p(a - r, 0.18), p(a + r, h - 0.14), 0.075, 0.078);
      }
    }
  }
  for (let i = -2; i <= 2; i++) {
    const a = i * l * 0.477;
    if (gate) m.box(wood, a, h * 0.5, 0, 0.153, h, 0.127);
    else {
      const [u, , v] = p(a, 0);
      m.tube(wood, u, h * 0.5, v, 0.119, h, 6, 0.092);
      if (id === 'af1_fnc4' && abs(i) === 2)
        for (const side of sides) m.beam(oak, p(a, 0, side * 0.46), p(a, h * 0.68), 0.096);
    }
  }
  for (let i = 0; i < 3; i++) {
    const b = gate ? 0.03 : min(0.125, min(x, z) * 0.49);
    const level = h * (0.23 + 0.31 * i),
      c = i === 2 ? oak : wood;
    if (gate) m.beam(c, p(-l, level, b), p(l, level, b), 0.121, 0.105);
    else {
      const end = (a) => ring(6, (t) => p(a, level + 0.071 * cos(t), b + (swap ? -1 : 1) * 0.06 * sin(t)));
      m.loft(c, end(-l), end(l));
    }
  }
}
function ramp(m, id, x, h, z) {
  const rail = x < 1,
    t = rail ? 0.17 : 0.31;
  const deck = (v) => h * 0.012 + (h - t) * (0.5 - v / (2 * z));
  const slope = ([u, y, v]) => [u, y + deck(v), v];
  if (!rail) {
    m.box(iron, 0, 0, 0, x * 1.972, t, 2 * z, slope);
    for (let i = 0; i < 36; i++) {
      const v = z * ((i + 0.5) / 18 - 1);
      m.box(i % 3 ? oak : wood, 0, t * 0.61, v, x * 1.82, t * 0.3, z / 18.6, slope);
    }
  }
  for (const s of rail ? [1] : sides) {
    const a = rail ? 0 : s * x * 0.954;
    m.box(iron, a, 0, 0, rail ? x * 2 : x * 0.092, t * 1.75, z * 2, slope);
    const stripes = rail ? 11 : 26;
    for (let i = 0; i < stripes; i++) {
      const v = z * (((i + 0.5) * 2) / stripes - 1),
        w = rail ? x * 2.14 : x * 0.095;
      m.box(yellow, a, 0, v, w, t * 1.83, z / stripes, ([u, y, d]) =>
        slope([u, y, d + (((s * (u - a)) / w) * z) / stripes]),
      );
      if (!rail && i % 5 === 2) {
        for (const side of sides) {
          const cx = side * x * 0.325;
          m.box(iron, cx, 0.77 * t, v, x * 0.65, 0.03, 0.83, ([u, y, d]) =>
            slope([u, y, d + side * (u - cx) * 0.4]),
          );
          m.box(yellow, cx, 0.81 * t, v, x * 0.65, 0.032, 0.49, ([u, y, d]) =>
            slope([u, y, d + side * (u - cx) * 0.4]),
          );
        }
      }
    }
    const bays = rail ? 4 : 6;
    const step = (2 * z) / bays;
    for (let i = 0; i < bays; i++) {
      const v = i * step - z,
        b = rail ? deck(v) - 0.8 : 0.05;
      m.beam(iron, [a, b, v], [a, deck(v), v], 0.228);
      m.beam(rust, [a, b, v], [a, deck(v + step), v + step], 0.173);
      m.beam(iron, [a, b, v], [a, rail ? deck(v + step) - 0.8 : b, v + step], 0.16);
    }
  }
}
export function buildWorldPackEntries({ onProgress } = {}) {
  const entries = [];
  function emit(entry) {
    entries.push(entry);
    onProgress?.(entries.length, WORLD_PACK_INFO.modelCount, entry.name);
  }
  for (const [id, [x, y, z]] of Object.entries(sizes)) {
    const m = new Mesh(),
      h = 2 * y,
      kind = id.slice(0, 2);
    if (id.startsWith('s')) roadSign(m, id);
    else if (kind === 'aw') tower(m, id.includes('bas'));
    else if (kind === 'aa') ramp(m, id, x, h, z);
    else if (kind === 'af') fence(m, id, x, h, z);
    else if (id.includes('hay')) hay(m);
    else if (['hb', 'ah', 'as'].includes(kind)) {
      if (id.includes('roo')) gable(m, x, h, z, kind === 'hb', id.endsWith('2'));
      else if (kind === 'hb') barn(m, x, h, z);
      else shack(m, x, h, z, kind === 'ah');
    } else if (id.includes('bld')) storefront(m, id, x, h, z);
    else if (id.includes('roo')) marquee(m, id, x, h, z);
    else if (id.includes('sgn')) rooftop(m, kind === 'dd');
    else if (id.includes('pm')) pump(m);
    else if (id.includes('is')) {
      m.box(tin, 0, y, 0, 2 * x, h, 2 * (z - x));
      for (const s of sides) m.tube(tin, 0, y, s * (z - x), x, h, 16);
    } else {
      m.tube(mint, 0, y, 0, 0.105, h, 16);
      for (let i = 0; i < 12; i++)
        m.tube(silver, 0.106 * cos((tau * i) / 12), y, 0.106 * sin((tau * i) / 12), 0.012, h, 5);
      for (const a of [0.14, h - 0.14]) m.tube(iron, 0, a, 0, x, 0.28, 16);
    }
    m.write(emit, id, [-x, -y, -z], [x, y, z]);
  }
  return entries;
}
