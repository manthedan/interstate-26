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

const { sin, cos, PI, hypot, sqrt, abs, max, min, exp } = Math,
  tau = 2 * PI;
const mix = (a, b, t) => a + (b - a) * t;
const sub = (a, b) => a.map((x, i) => x - b[i]);
const unit = (a) => {
  const l = hypot(...a);
  return a.map((x) => x / l);
};
const Y = [0, 1, 0],
  sides = [-1, 1];

// Small deterministic dither tile under the full-resolution enamel and plant patterns.
const finishes = new Map();
const pigments = {
  hide: [201, 188, 172],
  wood: [198, 111, 48],
  tire: [190, 192, 195],
  russet: [156, 57, 33],
  lime: [180, 204, 37],
  glacier: [89, 136, 174],
  field: [98, 86, 49],
  teal: [12, 131, 136],
  cream: [240, 201, 135],
  pearl: [245, 241, 230],
};
function finish(kind) {
  if (finishes.has(kind)) return finishes.get(kind);
  const w = 256,
    h = 256,
    raw = new Uint8Array((3 * w + 1) * h);
  let seed = 76;
  const grain = Array.from(
    { length: 4096 },
    () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 28) - 8,
  );
  for (let x = 0; x < w; x++) {
    const rib = cos((tau * 16 * x) / w),
      stripe = abs(abs(x / w - 0.5) - 0.142);
    let rgb = pigments[kind];
    if (kind === 'sage') rgb = [97 + rib * 20, 148 + rib * 22, 80 + rib * 8];
    if (kind === 'onyx') rgb = stripe < 0.008 ? [224, 163, 53] : [39, 41, 47];
    if (kind === 'wine') rgb = abs(abs(x / w - 0.5) - 0.235) < 0.006 ? [255, 189, 74] : [111, 12, 38];
    if (kind === 'orange') rgb = stripe < 0.093 ? [29, 28, 31] : [255, 101, 19];
    for (let y = 0; y < h; y++) {
      const p = y * (3 * w + 1) + 1 + x * 3,
        d =
          grain[(x % 64) + 64 * (y % 64)] * (kind === 'hide' ? 3 : 1) +
          (kind === 'wood' ? 18 * sin(y * 0.67 + 3 * sin((x * tau) / 128)) : 0);
      if (kind === 'russet' && y >= 171) rgb = pigments.pearl;
      if (kind === 'field') {
        // Ragged boundaries and faded pigment on the canvas and pressed panels.
        const grainEdge = d * 0.014;
        const field =
          sin((tau * (2 * x + y)) / w + 1.3 * sin((tau * 3 * y) / h)) +
          0.62 * cos((tau * (x - 3 * y)) / h) +
          0.26 * sin((tau * (5 * x + 7 * y)) / w) +
          grainEdge;
        rgb = field > 0.24 ? [112, 62, 44] : field < -0.95 ? [66, 63, 35] : pigments.field;
      }
      for (let i = 0; i < 3; i++)
        raw[p + i] = min(
          255,
          rgb[i] + d + (kind === 'sage' ? (h - y) * 0.09 : max(0, y - 183) * [0.67, 0.45, 0.25][i]),
        );
    }
  }
  const texture = png(w, h, raw);
  finishes.set(kind, texture);
  return texture;
}
const mat = (name, color, metallicFactor, roughnessFactor, extra = {}) => ({
  name,
  pbrMetallicRoughness: { baseColorFactor: [...color, 1], metallicFactor, roughnessFactor },
  ...extra,
});
const chrome = mat('Brightwork', [0.93, 0.96, 1], 1, 0.16),
  steel = mat('Brushed alloy', [0.59, 0.61, 0.63], 0.78, 0.32);
const black = mat('Recess', [0.07, 0.075, 0.09], 0, 0.88),
  stripe = mat('Satin black', [0.115, 0.112, 0.12], 0.03, 0.79);
const gold = mat('Champagne', [1, 0.72, 0.32], 0.57, 0.28);
const glass = mat('Smoked glass', [0.12, 0.21, 0.28], 0.12, 0.16, { alphaMode: 'BLEND' });
const lamp = mat('Halogen', [0.96, 0.86, 0.58], 0.2, 0.2, { emissiveFactor: [0.8, 0.66, 0.32] });
const red = mat('Ruby', [0.67, 0.025, 0.012], 0.1, 0.3, { emissiveFactor: [0.55, 0.008, 0.002] });
const rubber = mat('Radial', [0.225, 0.225, 0.24], 0, 0.86, { embeddedTexture: finish('tire') });
const sage = mat('Saguaro', [1, 1, 1], 0, 0.82, { alphaMode: 'MASK', embeddedTexture: finish('sage') });

// Each patch owns its boundary normals. Weld the periodic parameter on tubes,
// but retain split normals where separate patches meet at styling creases.
class Sculpt {
  groups = new Map();
  patch(material, n, m, point, outward, uv, periodic = false) {
    if (!this.groups.has(material))
      this.groups.set(material, {
        positions: [],
        normals: [],
        uvs: [],
        indices: [],
        material: this.groups.size,
      });
    const { positions, normals, uvs, indices } = this.groups.get(material),
      start = positions.length / 3;
    const grid = [];
    for (let j = 0; j <= m; j++)
      for (let i = 0; i <= n; i++) {
        const u = i / n,
          v = j / m,
          p = point(u, v);
        grid.push(p);
        positions.push(p[0], p[1], p[2]);
        if (uv) {
          const texel = uv(p, u, v);
          uvs.push(texel[0], texel[1]);
        } else uvs.push(u, v);
      }
    const row = n + 1;
    let reverse;
    for (let j = 0; j <= m; j++)
      for (let i = 0; i <= n; i++) {
        const k = j * row + i;
        // Keep the normal loop allocation-free on the browser main thread.
        const right = grid[k + (i < n ? 1 : periodic ? 1 - n : 0)],
          left = grid[k - (i ? 1 : periodic ? 1 - n : 0)],
          top = grid[k + (j < m ? row : 0)],
          bottom = grid[k - (j ? row : 0)];
        const x = right[0] - left[0],
          y = right[1] - left[1],
          z = right[2] - left[2],
          a = top[0] - bottom[0],
          b = top[1] - bottom[1],
          c = top[2] - bottom[2];
        const nx = y * c - z * b,
          ny = z * a - x * c,
          nz = x * b - y * a;
        if (reverse === undefined) reverse = nx * outward[0] + ny * outward[1] + nz * outward[2] < 0;
        const inv = (reverse ? -1 : 1) / sqrt(nx * nx + ny * ny + nz * nz);
        normals.push(nx * inv, ny * inv, nz * inv);
        if (i < n && j < m) {
          const a = start + k,
            b = a + 1,
            c = a + row,
            d = c + 1;
          if (reverse) indices.push(a, c, b, b, c, d);
          else indices.push(a, b, c, b, d, c);
        }
      }
  }
  // Rounded cuboid from six trimmed and projected planes. Extra samples
  // concentrate at the fillets, leaving a broad, flat central highlight.
  box(material, center, size, r = 0, transform = (p) => p) {
    const h = size.map((x) => x / 2);
    r = min(r, ...h.map((x) => x * 0.95));
    const n = r ? 3 : 1;
    function coord(u, a) {
      return u < 0.5 ? -h[a] + u * n * r : h[a] - (1 - u) * n * r;
    }
    for (let a = 0; a < 3; a++)
      for (const s of sides) {
        const b = (a + 1) % 3,
          c = (a + 2) % 3;
        const normal = [0, 0, 0];
        normal[a] = s;
        this.patch(
          material,
          n,
          n,
          (u, v) => {
            const p = [0, 0, 0];
            p[a] = s * h[a];
            p[b] = coord(u, b);
            p[c] = coord(v, c);
            // Thousands of small cabin details share this path. Project
            // in place so each fillet sample needs only one point array.
            if (r) {
              const x = max(r - h[0], min(h[0] - r, p[0])),
                y = max(r - h[1], min(h[1] - r, p[1])),
                z = max(r - h[2], min(h[2] - r, p[2]));
              const length = hypot(p[0] - x, p[1] - y, p[2] - z);
              p[0] = x + r * ((p[0] - x) / length);
              p[1] = y + r * ((p[1] - y) / length);
              p[2] = z + r * ((p[2] - z) / length);
            }
            for (let i = 0; i < 3; i++) p[i] += center[i];
            return transform(p);
          },
          sub(transform(normal), transform([0, 0, 0])),
        );
      }
  }
  // Piecewise turned profile around X or Z. At angle zero the radial
  // direction is +Y. Profile coordinates are [axial distance,radius].
  turn(material, center, axis, profile, n = 48, transform = null) {
    for (let j = 1; j < profile.length; j++) {
      const [a, r] = profile[j - 1],
        [b, s] = profile[j];
      const dir = [0, b - a, 0];
      dir[axis] = r - s;
      this.patch(
        material,
        n,
        1,
        (u, v) => {
          const p = center.slice(),
            radius = mix(r, s, v);
          p[axis] += mix(a, b, v);
          p[1] += radius * cos(tau * u);
          p[2 - axis] += radius * sin(tau * u);
          return transform ? transform(p) : p;
        },
        dir,
        undefined,
        true,
      );
    }
  }
  write(emit, name, lo, hi) {
    // Map the complete sculpt to the attachment envelope. Transform normals
    // with the inverse transpose, including the elliptical tire correction.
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
      min: lo,
      max: hi,
    });
  }
  fit(emit, name, bounds) {
    this.write(emit, name, bounds.slice(0, 3), bounds.slice(3));
  }
}

// WA1 is shared with muscle cars. WA2 is the formal/wagon family and
// WA3 the utility/buggy family in the stock VCF -> WDF -> WGEO tables.
function wheel(emit, left, variant) {
  const mesh = new Sculpt(),
    side = left ? -1 : 1;
  // Lathe from the inner bead over the shoulder to the outer bead.
  const profile = [
    [-0.07, 0.202],
    [-0.092, 0.217],
    [-0.102, 0.259],
    [-0.098, 0.292],
    [-0.09, 0.316],
    [-0.077, 0.331],
  ];
  for (let i = -4; i <= 4; i++)
    profile.push([i * 0.016 - 0.006, 0.343], [i * 0.016 + 0.006, 0.343], [i * 0.016 + 0.008, 0.337]);
  profile.push([0.077, 0.331], [0.09, 0.316], [0.098, 0.292], [0.102, 0.259], [0.092, 0.217], [0.07, 0.202]);
  const center = [0, 0, 0];
  function spin(mat, points, n = 72) {
    mesh.turn(mat, center, 0, side === 1 ? points : points.map(([x, r]) => [-x, r]).reverse(), n);
  }
  spin(rubber, profile);
  spin(black, [
    [-0.078, 0.0001],
    [-0.078, 0.188],
    [-0.073, 0.188],
    [-0.073, 0.0001],
  ]);
  if (variant === 2) {
    spin(chrome, [
      [-0.077, 0.205],
      [0.077, 0.205],
      [0.091, 0.201],
      [0.091, 0.193],
      [0.078, 0.188],
    ]);
    spin(black, [
      [0.078, 0.189],
      [0.079, 0.177],
    ]);
    spin(silver, [
      [0.076, 0.18],
      [0.089, 0.171],
      [0.09, 0.149],
      [0.084, 0.14],
      [0.094, 0.118],
      [0.101, 0.063],
      [0.102, 0.0001],
    ]);
    spin(chrome, [
      [0.09, 0.155],
      [0.092, 0.154],
      [0.092, 0.149],
      [0.09, 0.148],
    ]);
  } else if (variant === 3) {
    const pressed = mat('Parkerized steel', [0.17, 0.175, 0.17], 0.58, 0.51);
    spin(pressed, [
      [-0.078, 0.205],
      [0.083, 0.205],
      [0.094, 0.2],
      [0.094, 0.188],
      [0.065, 0.18],
      [0.038, 0.166],
      [0.041, 0.13],
      [0.075, 0.096],
      [0.079, 0.055],
      [0.089, 0.052],
      [0.1, 0.037],
      [0.1, 0.0001],
    ]);
    for (let i = 0; i < 8; i++) {
      const a = (tau * i) / 8;
      mesh.turn(
        black,
        [side * 0.046, 0.149 * cos(a), 0.149 * sin(a)],
        0,
        [
          [0, 0.016],
          [side * 0.001, 0.0001],
        ],
        16,
      );
      mesh.turn(
        gunmetal,
        [side * 0.078, 0.073 * cos(a), 0.073 * sin(a)],
        0,
        [
          [0, 0.011],
          [side * 0.012, 0.011],
          [side * 0.012, 0.0001],
        ],
        6,
      );
    }
    spin(chrome, [
      [0.1, 0.032],
      [0.101, 0.031],
      [0.101, 0.029],
    ]);
  } else {
    spin(steel, [
      [0.101, 0.27],
      [0.102, 0.27],
      [0.102, 0.267],
      [0.101, 0.267],
    ]);
    spin(black, [
      [0.099, 0.293],
      [0.1, 0.293],
      [0.1, 0.289],
      [0.099, 0.289],
    ]);
    spin(chrome, [
      [-0.076, 0.207],
      [0.079, 0.207],
      [0.089, 0.203],
      [0.089, 0.19],
      [0.081, 0.185],
      [0.024, 0.182],
      [-0.065, 0.18],
    ]);
    spin(steel, [
      [-0.06, 0.001],
      [-0.06, 0.162],
      [-0.047, 0.166],
      [-0.04, 0.163],
      [-0.04, 0.001],
    ]);
    spin(black, [
      [-0.037, 0.146],
      [-0.036, 0.146],
      [-0.036, 0.142],
    ]);
    for (let i = 0; i < 5; i++) {
      const a = (i * tau) / 5;
      mesh.patch(
        chrome,
        20,
        14,
        (u, v) => {
          const r = 0.035 + 0.16 * v,
            t = tau * u,
            w = 0.022 + 0.018 * (2 * v - 1) ** 2;
          const x = 0.053 + 0.011 * sin(v * PI) + 0.019 * cos(t),
            y = w * sin(t);
          return [side * x, r * cos(a) - y * sin(a), r * sin(a) + y * cos(a)];
        },
        [side, 0, 0],
        undefined,
        true,
      );
      mesh.turn(
        steel,
        [0, 0.046 * cos(a), 0.046 * sin(a)],
        0,
        side === 1
          ? [
              [0.06, 0.009],
              [0.085, 0.009],
              [0.085, 0.0001],
            ]
          : [
              [-0.085, 0.0001],
              [-0.085, 0.009],
              [-0.06, 0.009],
            ],
        6,
      );
    }
    spin(chrome, [
      [0.02, 0.001],
      [0.02, 0.056],
      [0.067, 0.06],
      [0.072, 0.039],
      [0.094, 0.033],
      [0.1, 0.024],
      [0.1, 0.0001],
    ]);
    spin(black, [
      [0.1, 0.022],
      [0.101, 0.022],
      [0.101, 0.0001],
    ]);

    const rotate =
      (a) =>
      ([x, y, z]) => [side * x, y * cos(a) - z * sin(a), y * sin(a) + z * cos(a)];
    for (let j = 0; j < 20; j++)
      mesh.box(black, [-0.038, 0.123, 0], [0.006, 0.046, 0.006], 0, rotate((tau * j) / 20 + 0.15));
    mesh.box(
      mat('Vermilion caliper', [0.85, 0.066, 0.014], 0.36, 0.36),
      [side * -0.009, 0.018, 0.139],
      [0.065, 0.129, 0.057],
      0.016,
    );
    mesh.box(steel, [side * 0.024, 0.018, 0.148], [0.006, 0.074, 0.012], 0.002);
  }
  const sideName = left ? 'lwl' : 'rwl';
  const wa = left
    ? [0.636558, -0.655898, -0.343892, 0.841136, 0.000013, 0.343987]
    : [-0.840562, -0.65596, -0.343924, -0.63578, -0.000049, 0.343954];
  const wb = left
    ? [0.722253, -1.099317, -0.587288, 1.467585, 0.020651, 0.587264]
    : [-1.467526, -1.099385, -0.587324, -0.716662, 0.020582, 0.587228];
  const wf = left
    ? [0.914677, -1.10025, -0.588272, 1.274156, 0.021602, 0.588257]
    : [-1.27233, -1.100337, -0.588318, -0.912648, 0.021515, 0.588211];
  mesh.fit(emit, 'wa11' + sideName + variant, wa);
  if (variant === 1) {
    mesh.fit(emit, 'wb11' + sideName + 1, wb);
    mesh.fit(emit, 'wf11' + sideName + 1, wf);
  }
}

function cactus(emit, part) {
  const mesh = new Sculpt(),
    trunk = part === 'trk',
    left = part === 'arl';
  const radius = trunk ? 0.226 : 0.16,
    bend = trunk ? 0 : 0.45;
  const dx = trunk ? 1 : left ? -0.73 : 1,
    dz = left ? 0.683 : 0;
  // Arc length parameter along a quarter-circle elbow, shaft and hemisphere.
  const arc = (bend * PI) / 2,
    shaft = trunk ? 3.288 - radius : 1.39 - bend;
  const length = arc + shaft + radius * 1.568;
  mesh.patch(
    sage,
    96,
    48,
    (u, v) => {
      const s = length * v,
        a = bend ? min(s / bend, PI / 2) : PI / 2;
      const x = bend * sin(a),
        y = bend * (1 - cos(a)) + max(0, min(shaft, s - arc));
      const cap = max(0, (s - arc - shaft) / radius);
      const r = radius * (0.93 + 0.07 * sin(v * PI)) * (0.946 + 0.054 * cos(tau * 16 * u));
      const radial = r * cos(cap) * cos(tau * u),
        lateral = r * cos(cap) * sin(tau * u);
      const along = x + sin(a) * radial;
      return [dx * along - dz * lateral, y - cos(a) * radial + radius * sin(cap), dz * along + dx * lateral];
    },
    [dx, -1, dz],
    undefined,
    true,
  );
  const h = trunk
    ? [0.22649, 1.64396, 0.22649]
    : left
      ? [0.34339, 0.8538, 0.33203]
      : [0.35277, 0.8538, 0.16681];
  mesh.write(
    emit,
    'ns1_' + part + '1',
    h.map((x) => -x),
    h,
  );
}

// Half extents and attachment frames in meters, relative to the center panel.
const frames = {
  fy11: {
    f: [0.893901, 0.36934, 0.716865, -0.16868, 1.26088],
    m: [0.893901, 0.60632, 0.783849, 0, 0],
    b: [0.914958, 0.591445, 0.806674, 0.06282, -1.28822],
    t: [0.803308, 0.242953, 0.534177, 0.41131, 0.05263],
  },
  az11: {
    f: [1.008496, 0.377138, 0.972467, -0.14675, 1.60281],
    m: [0.976238, 0.519342, 0.72599, 0, 0],
    b: [0.999958, 0.533672, 0.806408, 0.01888, -1.15322],
    t: [0.852857, 0.198509, 0.58273, 0.37323, 0.21646],
  },
  pp11: {
    f: [0.96525, 0.38475, 0.8904, -0.01167, 1.51412],
    m: [0.96525, 0.39645, 1.17663, 0, 0],
    b: [0.96526, 0.35885, 0.76947, 0.03762, -1.56064],
    t: [0.83598, 0.19213, 1.16806, 0.51446, -0.33777],
  },
  al11: {
    f: [0.88251, 0.29934, 0.67287, -0.07939, 1.09773],
    m: [0.88627, 0.56895, 0.81707, 0, 0],
    b: [0.89299, 0.56273, 0.61667, 0.02339, -1.19267],
    t: [0.78193, 0.21462, 0.51418, 0.40228, -0.06178],
  },
};
// Slanted quarter numerals, laid directly over the compound side section.
function quarterMark(mesh, side, flank, tail) {
  const acid = mat('Citron lettering', [0.76, 0.94, 0.19], 0.1, 0.36);
  const decal = (z, v, offset) => {
    const top = flank(z, 2, offset);
    const bottom = flank(z, 4, offset);
    const y = top[1] - 0.008 - 0.135 * v;
    const fold = flank(z, 3, offset);
    const a = y > fold[1] ? top : fold,
      b = y > fold[1] ? fold : bottom;
    return [mix(a[0], b[0], (y - a[1]) / (b[1] - a[1])), y, z];
  };
  mesh.patch(stripe, 5, 24, (u, v) => decal(tail + 0.042 + 0.343 * v, u, 0.003), side);
  const digits = [
    [9, 9, 15, 1, 1],
    [15, 1, 7, 1, 15],
    [15, 1, 15, 8, 15],
  ];
  for (const [i, rows] of digits.entries())
    for (const [j, bits] of rows.entries())
      for (let k = 0; k < 4; k++)
        if (bits & (8 >> k))
          mesh.patch(
            acid,
            1,
            1,
            (u, v) => {
              const t = (j + v) / 5;
              const z = 0.071 + (i * 5 + k + u) * 0.019 + 0.024 * (1 - t);
              return decal(tail + (side[0] > 0 ? z : 0.427 - z), 0.08 + t * 0.84, 0.005);
            },
            side,
          );
}

function car(emit, name) {
  const hatch = name === 'al11',
    pony = name === 'fy11',
    amz = name === 'az11',
    compact = name !== 'pp11',
    frame = frames[name];
  const finishName = { pp11: 'orange', al11: 'russet', fy11: 'lime', az11: 'glacier' }[name];
  const paint = mat(finishName + ' pearl', [1, 1, 1], 0.36, 0.28, {
    embeddedTexture: finish(finishName),
  });
  const white = mat('Porcelain white', [0.98, 0.96, 0.9], 0.13, 0.28);
  const skyGlass = mat('Blue laminated glass', [0.27, 0.49, 0.66], 0.12, 0.16, { alphaMode: 'BLEND' });
  const deck = frame.t[3] - frame.t[1],
    front = frame.f[4] - frame.f[2],
    back = frame.b[4] + frame.b[2];
  const roofW = frame.t[0],
    roofH = frame.t[3] + frame.t[1],
    aft = frame.t[4] - frame.t[2],
    fore = frame.t[4] + frame.t[2];
  const width = frame.m[0],
    axleF = amz ? 1.563 : pony ? 1.124 : hatch ? 1.153 : 1.364,
    axleB = amz ? -1.19 : pony ? -1.148 : hatch ? -1.146 : -1.294;
  const paintUV = ([x, y, z]) => [0.5 + x / (2 * width), 0.18 + z * 0.06];
  const solid = ([, y, z]) => [0.865 + 0.032 * z, min(0.99, max(0.02, deck - y + 0.34))];
  const forward = new Sculpt(),
    middle = new Sculpt(),
    rear = new Sculpt(),
    roof = new Sculpt();
  const parts = { f: forward, m: middle, b: rear, t: roof };
  const nose = frame.f[4] + frame.f[2] - 0.085,
    tail = frame.b[4] - frame.b[2] + 0.11;
  const seamW = min(width, frame.f[0]) - 0.025;
  const sill = frame.f[3] - frame.f[1];
  const rearSill = frame.b[3] - frame.b[1];
  // Continuous beltline across three independently attached panels.
  for (const id of ['f', 'm', 'b']) {
    const mesh = parts[id],
      w = frame[id][0] - (id === 'f' && hatch ? 0.0007 : 0);
    const start = id === 'f' ? front : id === 'b' ? tail : back,
      end = id === 'f' ? nose : id === 'b' ? back : front;
    const segments = id === 'm' ? 32 : 96;
    const zAt = (v) => mix(start, end, v);
    const axle = id === 'f' ? axleF : axleB;
    const half = (z) => {
      const t = (z - start) / (end - start);
      const taper = id === 'm' ? 0 : max(0, id === 'f' ? 2 * t - 1 : 1 - 2 * t) ** 3;
      return (
        seamW +
        (w - seamW) * sin(PI * t) ** 2 -
        (id === 'f' ? (pony ? 0.106 : 0.083) : 0.049) * taper -
        (id === 'm' ? 0.053 * sin(PI * t) ** 2 : 0)
      );
    };
    const floor = (z) =>
      id === 'm'
        ? mix(rearSill, max(-frame.m[1], sill), (z - back) / (front - back)) -
          (amz ? 0 : 0.018) * sin((PI * (z - back)) / (front - back))
        : id === 'f'
          ? sill +
            (amz ? 0.153 : pony ? 0.164 : hatch ? 0.114 : 0.151) *
              max(0, (z - axle - 0.38) / (nose - axle - 0.38)) ** 1.4
          : rearSill + (compact ? 0.132 : 0.085) * max(0, (axle - z - 0.38) / (axle - tail - 0.38)) ** 1.4;
    const lower = (z) => {
      const d = abs(z - axle);
      if (id === 'm' || d >= 0.436) return floor(z);
      // Ease the arch down into the sill instead of terminating a
      // semicircle at a vertical tangent.
      const t = min(1, (0.436 - d) / 0.09);
      return mix(
        floor(z),
        max(floor(z), (pony ? -0.5 : compact ? -0.42 : -0.326) + sqrt(0.436 ** 2 - d * d)),
        t * t * (3 - 2 * t),
      );
    };
    const crown = (x, z) => {
      const t = max(0, (z - front) / (nose - front));
      const drop = (amz ? 0.15 : pony ? 0.099 : hatch ? 0.046 : 0.045) * max(0, 2 * t - 1) ** 2;
      const peak = frame.f[3] + frame.f[1] - deck - 0.012 - (hatch ? 0.002 : 0);
      const rib = max(0, 1 - ((abs(x) - 0.685) / 0.145) ** 2) ** 2;
      const shoulder = 0.038 * max(0, (abs(x) - roofW) / (seamW - roofW)) ** 2;
      const scoop = amz
        ? 0.047 * max(0, 1 - (x / 0.32) ** 4) ** 2 * max(0, 1 - ((z - 1.47) / 0.36) ** 4) ** 2
        : 0;
      return (
        deck +
        0.012 * (1 - (x / roofW) ** 2) -
        shoulder -
        drop -
        scoop +
        (compact ? sin(PI * t) ** 2 * (peak + 0.008 * rib) : 0)
      );
    };
    const lip = (z) => half(z) - 0.035;
    // Break the clearcoat at the two satin stripe boundaries.
    const bands = compact ? [-1, -0.72, -0.36, 0.36, 0.72, 1] : [-1, -0.57, -0.052, 0.052, 0.57, 1];
    for (let i = 1; i < bands.length; i++) {
      const edge = (q, z) => (abs(q) === 1 ? q * lip(z) : q * width);
      mesh.patch(
        compact || i % 2 ? paint : stripe,
        i === 1 || i === 5 || i === 3 ? 16 : 6,
        segments,
        (u, v) => {
          const z = zAt(v),
            x = mix(edge(bands[i - 1], z), edge(bands[i], z), u);
          return [x, crown(x, z), z];
        },
        Y,
        compact ? paintUV : solid,
      );
    }
    if (id === 'f' && pony) {
      for (const s of sides)
        for (let i = 0; i < 14; i++)
          mesh.patch(
            gunmetal,
            1,
            3,
            (u, v) => {
              const x = s * (0.165 + 0.032 * i + 0.016 * u),
                z = fore + 0.066 + 0.116 * v;
              return [x, crown(x, z) + 0.002, z];
            },
            Y,
          );
    }
    if (id === 'f' && amz) {
      const top = frame.f[3] + frame.f[1];
      mesh.box(gunmetal, [0, top - 0.014, fore + 0.035], [0.81, 0.028, 0.067], 0.008);
      // Intake floor follows the pressed depression in the bonnet.
      for (let j = 0; j < 6; j++)
        mesh.patch(
          j % 2 ? gunmetal : black,
          20,
          2,
          (u, v) => {
            const x = (u - 0.5) * 0.49,
              z = 1.345 + (j + v) * 0.04;
            return [x, crown(x, z) + 0.003, z];
          },
          Y,
        );
    }
    if (id === 'f' && hatch) {
      mesh.patch(
        white,
        48,
        6,
        (u, v) => {
          const z = 0.95 + 0.158 * v,
            x = (2 * u - 1) * lip(z);
          return [x, crown(x, z) + 0.002, z];
        },
        Y,
      );
      mesh.patch(
        white,
        12,
        32,
        (u, v) => {
          const x = (u - 0.5) * 0.37,
            z = mix(1.108, nose, v);
          return [x, crown(x, z) + 0.002, z];
        },
        Y,
      );
    }
    const section = (z, i) => {
      const flare =
        id === 'm'
          ? 0
          : 0.018 *
            exp(-((abs(z - axle) - 0.36) ** 2) / 0.042) *
            sin((PI * (z - start)) / (end - start)) ** 2;
      const w = half(z),
        h = crown(lip(z), z),
        l = lower(z);
      return [
        [lip(z), h],
        [w - 0.009, h - 0.018],
        [w, h - 0.061],
        [w - 0.007, h - 0.096],
        [w - 0.033, mix(h - 0.096, l + 0.032, 0.76)],
        [w - 0.055 + flare, l + 0.032],
        [w - 0.085, l],
        [0.545, l],
      ][i];
    };
    for (const s of sides) {
      const side = [s, 0, 0];
      for (let j = 0; j < 7; j++) {
        if (j === 3 && !compact) continue;
        mesh.patch(
          j === 6 ? black : hatch && j === 2 && id !== 'f' ? white : paint,
          1,
          segments,
          (u, v) => {
            const z = zAt(v),
              [x, y] = section(z, j),
              [tx, ty] = section(z, j + 1);
            return [s * mix(x, tx, u), mix(y, ty, u), z];
          },
          j === 6 ? [0, -1, 0] : side,
          solid,
        );
      }
      // Work in section coordinates so the graphics follow the rolled
      // fender edges and stop at the wheel openings.
      const flank = (z, t, offset = 0.001) => {
        const j = min(5, Math.floor(t)),
          [x, y] = section(z, j),
          [a, b] = section(z, j + 1);
        return [s * (mix(x, a, t - j) + offset), mix(y, b, t - j), z];
      };
      if (hatch) {
        const from = id === 'f' ? 0.95 : end;
        if (id === 'f')
          mesh.patch(white, 1, 48, (u, v) => flank(mix(start, from, v), 2 + u, 0.0007 * min(1, 8 * v)), side);
        mesh.patch(
          white,
          1,
          segments,
          (u, v) => {
            const z = mix(start, from, v);
            const depth = section(z, 3)[1] - section(z, 4)[1];
            return flank(z, 3 + min(0.48, 0.058 / depth) * u, 0.003);
          },
          side,
        );
        if (id === 'f')
          for (let j = 0; j < 4; j++)
            mesh.patch(
              white,
              1,
              12,
              (u, v) => flank(0.95 + 0.158 * v, j + (j === 3 ? 0.25 : 1) * u, j === 0 ? 0.001 : 0.0007),
              side,
            );
      }
      if (!compact) {
        // Split the enamel at the spear itself to avoid grazing-angle flicker.
        for (const upper of [true, false])
          mesh.patch(
            upper ? stripe : paint,
            1,
            segments,
            (u, v) => {
              const z = zAt(v),
                t = (z - tail) / (nose - tail);
              const gap = section(z, 3)[1] - section(z, 4)[1];
              const split = min(0.96, (0.137 - 0.105 * t) / gap);
              return flank(z, 3 + (upper ? u * split : mix(split, 1, u)), 0);
            },
            side,
            solid,
          );
        if (id === 'b') quarterMark(mesh, side, flank, tail);
      }
      mesh.patch(
        chrome,
        1,
        segments,
        (u, v) => {
          const z = zAt(v);
          return [
            s * (section(z, 5)[0] + 0.003 - (0.012 + (half(z) - 0.055 - section(z, 5)[0]) * -0.6) * u),
            lower(z) + 0.036 - 0.016 * u,
            z,
          ];
        },
        side,
      );
      if (id === 'm') {
        mesh.box(chrome, [s * (width - 0.012), deck - 0.177, back + 0.25], [0.024, 0.031, 0.177], 0.01);
        mesh.box(black, [s * (width - 0.042), deck - 0.174, back + 0.25], [0.071, 0.059, 0.21], 0.009);

        for (const t of [0.085, 0.905])
          for (let j = 2; j < 6; j++) {
            mesh.patch(
              black,
              1,
              1,
              (u, v) => {
                const z = zAt(t) + 0.006 * u,
                  [x, y] = section(z, j),
                  [tx, ty] = section(z, j + 1);
                return [s * (mix(x, tx, v) + 0.001), mix(y, ty, v), z];
              },
              side,
            );
          }
      } else {
        // Dark return into the wheel housing.

        mesh.patch(
          black,
          1,
          segments,
          (u, v) => {
            const z = zAt(v);
            return [s * 0.55, mix(lower(z) + 0.032, floor(z), u), z];
          },
          side,
        );
      }
    }
    if (id === 'm') {
      if (!compact) mesh.box(black, [0, 0.35845, 0.505], [1.39, 0.076, 0.17], 0.025);
      mesh.box(
        black,
        [0, (sill + 0.01 - frame.m[1]) / 2, 0],
        [1.14, frame.m[1] + sill + 0.01, 2 * frame.m[2]],
        0.012,
      );
    } else {
      const frontFace = id === 'f',
        sign = frontFace ? 1 : -1,
        z = frontFace ? nose : tail,
        bottom = floor(z);
      const face = (mat, x, y, d, dx, dy, dz, r) => mesh.box(mat, [x, y, z + sign * d], [dx, dy, dz], r);
      const lampHeights = {
        al11: [-0.031, -0.11],
        fy11: [-0.087, -0.075],
        az11: [-0.105, -0.075],
        pp11: [0.114, 0.19658],
      };
      const h = lampHeights[name][frontFace ? 0 : 1];
      const faceWidth = half(z) + 0.015;
      for (const side of sides) {
        if (!frontFace) {
          face(chrome, side * 0.413, h - 0.162, 0.065, 0.058, 0.148, 0.038, 0.014);
          face(black, side * 0.413, h - 0.162, 0.083, 0.036, 0.112, 0.004);
        }
        const at = z - sign * 0.19;
        mesh.box(
          frontFace ? amber : red,
          [side * (half(at) - 0.012), crown(lip(at), at) - (compact ? 0.139 : 0.189), at],
          [0.021, 0.028, 0.105],
          0.008,
        );
      }
      // End cap follows the same curved section as the deck.
      mesh.patch(
        paint,
        72,
        1,
        (u, v) => {
          const x = (2 * u - 1) * (half(z) - 0.09);
          return [x, mix(bottom, crown(x, z), v), z];
        },
        [0, 0, sign],
        paintUV,
      );
      for (const s of sides)
        for (let j = 0; j < 6; j++) {
          mesh.patch(
            paint,
            1,
            1,
            (u, v) => {
              const [x, y] = section(z, j),
                [tx, ty] = section(z, j + 1);
              const inner = half(z) - 0.09,
                level = mix(y, ty, v);
              return [
                s * mix(inner, mix(x, tx, v), u),
                mix(j === 0 ? mix(crown(inner, z), ty, v) : level, level, u),
                z,
              ];
            },
            [0, 0, sign],
            solid,
          );
        }
      face(chrome, 0, h, 0.002, 1.94 * faceWidth, 0.255, 0.022, 0.01);
      face(black, 0, h, frontFace && !compact ? -0.003 : 0.008, 1.92 * faceWidth, 0.24, 0.034, 0.015);
      face(!compact && frontFace ? paint : chrome, 0, h - 0.161, 0.025, 2 * faceWidth, 0.091, 0.12, 0.03);
      for (const s of sides)
        face(chrome, s * (faceWidth - 0.032), h - 0.161, -0.041, 0.067, 0.09, 0.18, 0.028);
      face(black, 0, h - 0.167, 0.083, 1.96 * faceWidth, 0.019, 0.004, 0);
      if (frontFace) {
        if (!compact) {
          face(black, 0, bottom + 0.043, 0.008, 1.71 * seamW, 0.074, 0.042, 0.014);
          face(chrome, 0, bottom + 0.081, 0.022, 1.62 * seamW, 0.009, 0.019, 0.003);
          for (const s of sides) face(steel, s * 0.552, bottom + 0.045, 0.029, 0.163, 0.041, 0.011, 0.004);
        }
        const spacing = 0.043;
        for (let row = -2; row <= 2; row++)
          for (let col = -11; col <= 11; col++) {
            const x = (col + 0.5 * (row & 1)) * spacing;
            if (!pony && abs(x) < faceWidth - 0.29)
              mesh.turn(
                steel,
                [x, h + row * 0.037, z],
                2,
                [
                  [0.026, 0.024],
                  [0.029, 0.024],
                  [0.029, 0.021],
                  [0.026, 0.021],
                ],
                6,
              );
          }
        if (pony) {
          for (let j = -3; j <= 3; j++) face(gunmetal, 0, h + j * 0.028, 0.027, 1.01, 0.009, 0.009);
        } else face(chrome, 0, h, 0.032, 0.022, 0.215, 0.025, 0.006);
        for (const s of sides) {
          const c = [s * (seamW - 0.17), h, z - (compact ? 0 : 0.026)];
          mesh.turn(chrome, c, 2, [
            [0.018, 0.103],
            [0.05, 0.099],
            [0.057, 0.089],
            [0.048, 0.08],
            [0.031, 0.078],
          ]);
          mesh.turn(lamp, c, 2, [
            [0.031, 0.079],
            [0.04, 0.063],
            [0.045, 0.035],
            [0.046, 0.0001],
          ]);
          if (compact) continue;
          const high = frame.f[3] + frame.f[1],
            x = s * 0.276 * width;
          mesh.patch(
            stripe,
            24,
            18,
            (u, v) => {
              const t = u * 2 - 1;
              return [
                x + t * (0.156 - 0.028 * v),
                deck + (high - deck) * (1 - t ** 6) * (0.25 + 0.75 * sin((PI * v) / 2)),
                fore + 0.05 + 0.73 * v,
              ];
            },
            Y,
            solid,
          );
          face(black, x, high - 0.014, fore + 0.781 - nose, 0.213, 0.023, 0.006, 0);
        }
        if (!compact) blower(mesh, deck, frame.f[3] + frame.f[1], fore + 0.47);
      } else {
        for (const s of sides) {
          if (pony || amz) {
            const lens = [s * (faceWidth - 0.162), h, z];
            mesh.turn(chrome, lens, 2, [
              [-0.102, 0.094],
              [-0.102, 0.113],
              [-0.024, 0.113],
            ]);
            mesh.turn(red, lens, 2, [
              [-0.108, 0.0001],
              [-0.107, 0.073],
              [-0.099, 0.098],
            ]);
          } else
            for (let i = 0; i < 3; i++) {
              const x = s * (seamW - 0.127 - i * 0.129);
              face(steel, x, h, 0.059, 0.12, 0.182, 0.076, 0.01);
              face(red, x, h, 0.091, 0.093, 0.154, 0.018, 0.007);
            }
          const c = [s * 0.61, bottom + 0.071, z];
          // Slash-cut tips, keeping the outer edge at the rear limit.
          const slash = ([x, y, z]) => [x, y, z + 0.32 * (c[1] + 0.063 - y)];
          mesh.turn(
            chrome,
            c,
            2,
            [
              [-0.11, 0.05],
              [-0.11, 0.063],
              [-0.094, 0.066],
              [0.03, 0.063],
            ],
            48,
            slash,
          );
          mesh.turn(
            black,
            c,
            2,
            [
              [-0.106, 0.0001],
              [-0.106, 0.051],
            ],
            48,
            slash,
          );
        }
        face(steel, 0, h - 0.009, 0.026, 0.318, 0.141, 0.016, 0.006);
        face(black, 0, h - 0.009, 0.035, 0.298, 0.126, 0.012, 0.005);
        plate(mesh, compact, h, z);
        if (!compact) face(stripe, 0, deck + 0.03614, -0.084, 1.73, 0.076, 0.143, 0.022);
      }
    }
  }
  // Work in the middle panel's coordinates until the last step. In the
  // compacts the rear shell owns the backlight and the aft sail panels.
  const A = hatch ? 0.117 : amz ? 0.311 : pony ? 0.168 : 0.272;
  const C = compact ? back : -0.712;
  const high = compact ? frame.m[1] : roofH - 0.031;
  const crownH = compact ? frame.b[3] + frame.b[1] : roofH;
  const topW = roofW - (pony ? 0.106 : amz ? 0.162 : 0.139);
  const heel = hatch ? tail + 0.028 : amz ? tail + 0.34 : pony ? tail + 0.18 : aft;
  const bow = (v) => (hatch ? 1 - (1 - v) ** 3 : pony ? 1 - (1 - v) ** 1.65 : v);
  const hatchZ = (v) => mix(heel, C, v);
  const widthAt = (v) => mix(roofW, topW, v);
  function canopy(mesh, point, normal, window) {
    const limits = [0, 0.043, 0.054, 0.946, 0.957, 1];
    for (let j = 0; j < 5; j++) {
      const finish = !window ? paint : j === 2 ? skyGlass : j % 2 ? chrome : paint;
      mesh.patch(
        finish,
        j === 2 ? 32 : 3,
        24,
        (u, v) => point(2 * mix(limits[j], limits[j + 1], u) - 1, v),
        normal,
        paintUV,
      );
    }
  }
  canopy(
    roof,
    (x, v) => [x * widthAt(v), mix(deck, high, v) + (roofH - high) * (1 - x * x) * v, mix(fore, A, v)],
    [0, 1, 1],
    true,
  );
  canopy(
    roof,
    (x, v) => [x * topW, high + (mix(crownH, roofH, v) - high) * (1 - x * x), mix(compact ? aft : C, A, v)],
    Y,
    false,
  );
  const rearShell = compact ? rear : roof;
  const backlight = (x, v) => {
    const t = bow(v);
    return [x * widthAt(t), mix(deck, high, t) + (crownH - high) * (1 - x * x) * t, hatchZ(v)];
  };
  const glassEnd = hatch ? 0.43 : pony ? 0.77 : 0.91;
  canopy(rearShell, (x, v) => backlight(x, v * glassEnd), [0, 1, -1], true);
  canopy(rearShell, (x, v) => backlight(x, mix(glassEnd, 1, v)), [0, 1, -1], false);
  for (const s of sides) {
    const side = [s, 0, 0],
      mid = compact ? middle : roof;
    const divider = hatch ? -0.36 : pony ? -0.28 : amz ? -0.252 : -0.262;
    const glassBase = hatch ? -0.81 : pony ? -0.973 : amz ? -0.611 : -1.066;
    const pane = (mesh, left, right, surface, material, from = 0, to = 1) => {
      mesh.patch(
        material,
        6,
        24,
        (u, v) => {
          const t = mix(from, to, v),
            y = surface(t);
          return [s * widthAt(y), mix(deck, high, y), mix(left(t), right(t), u)];
        },
        side,
        solid,
      );
    };
    const linear = (v) => v;
    // A solid sail separates the curved end of the quarter light from
    // the backlight. The short hatch carries a longer painted roof.
    const end = hatch ? 0.68 : pony ? 0.86 : amz ? 0.93 : 0.9;
    const post = (v) => {
      const t = bow(v) / bow(end);
      return mix(glassBase, C - 0.001, t) - (hatch ? 0.107 : 0.052) * sin(PI * t);
    };
    // Keep a finite top edge at the triangular tip for valid normals.
    const rearEdge = (v) => hatchZ(v) - 0.0001 * v;
    pane(rearShell, rearEdge, post, bow, paint, 0, end);
    pane(rearShell, post, () => C, bow, skyGlass, 0, end);
    pane(rearShell, rearEdge, () => C, bow, paint, end, 1);
    pane(
      mid,
      () => C,
      () => divider,
      linear,
      skyGlass,
    );
    pane(
      mid,
      () => divider,
      () => divider + 0.028,
      linear,
      pony ? chrome : paint,
    );
    const screen = (v) => mix(fore, A, v);
    const pillar = (v) => screen(v) - (amz ? 0.084 : 0.059);
    pane(mid, () => divider + 0.028, pillar, linear, skyGlass);
    pane(amz ? roof : mid, pillar, screen, linear, paint);
    const trim = pony ? chrome : silver;
    for (const v of [0, 1])
      mid.box(
        trim,
        [s * (widthAt(v) - 0.006), mix(deck + 0.008, high - 0.008, v), (C + pillar(v)) / 2],
        [0.012, 0.016, pillar(v) - C],
        0.004,
      );
    if (pony) {
      const surround = (mesh, edge, shape, to) =>
        mesh.patch(
          chrome,
          1,
          24,
          (u, v) => {
            const t = shape(v * to);
            return [s * (widthAt(t) + 0.002), mix(deck, high, t), edge(v * to) - 0.016 * u];
          },
          side,
        );
      surround(mid, pillar, linear, 1);
      surround(rearShell, post, bow, end);
      rearShell.box(
        chrome,
        [s * roofW, deck + 0.007, (glassBase + C) / 2],
        [0.012, 0.014, C - glassBase],
        0.004,
      );
    }
  }
  for (const [id, mesh] of Object.entries(parts)) {
    const h = frame[id].slice(0, 3);
    mesh.write(
      emit,
      name + 'bdy' + id,
      h.map((x) => -x),
      h,
    );
  }
}

const amber = mat('Amber', [1, 0.29, 0.025], 0.2, 0.24, { emissiveFactor: [0.65, 0.16, 0.005] });
const brake = mat('Stop', [1, 0.028, 0.012], 0.16, 0.2, { emissiveFactor: [1, 0.055, 0.016] });
const vinyl = mat('Stitched vinyl', [0.36, 0.303, 0.259], 0.08, 0.74, { embeddedTexture: finish('hide') });
const walnut = mat('Walnut', [0.88, 0.79, 0.68], 0.16, 0.32, { embeddedTexture: finish('wood') });
const gunmetal = mat('Graphite', [0.235, 0.256, 0.275], 0.64, 0.36);
const ivory = mat('Ivory', [0.93, 0.89, 0.73], 0.1, 0.44);
function blower(mesh, deck, high, z) {
  const rise = high - deck;
  mesh.box(gunmetal, [0, deck + rise * 0.3, z], [0.395, rise * 0.64, 0.42], 0.009);
  mesh.box(chrome, [0, deck + rise * 0.68, z], [0.365, rise * 0.64, 0.38], 0.014);
  for (const s of sides) {
    mesh.box(black, [s * 0.086, deck + rise * 0.69, z + 0.19], [0.147, rise * 0.41, 0.006], 0.004);
    for (let j = -2; j <= 2; j++)
      mesh.box(steel, [s * 0.086 + 0.023 * j, deck + rise * 0.69, z + 0.194], [0.005, 0.35 * rise, 0.004]);
    mesh.box(stripe, [s * 0.084, deck + rise * 0.99, z], [0.012, 0.02 * rise, 0.335]);
  }
}
function plate(mesh, compact, h, z) {
  // Hand-lettered 5 x 7 enamel stamp, read from the rear.
  const letters = {
    7: [31, 1, 2, 4, 8, 8, 8],
    6: [14, 16, 16, 30, 17, 17, 14],
    '-': [0, 0, 0, 14, 0, 0, 0],
    G: [15, 16, 16, 23, 17, 17, 15],
    R: [30, 17, 17, 30, 20, 18, 17],
    O: [14, 17, 17, 17, 17, 17, 14],
    V: [17, 17, 17, 17, 17, 10, 4],
    E: [31, 16, 16, 30, 16, 16, 31],
    N: [17, 25, 25, 21, 19, 19, 17],
    I: [31, 4, 4, 4, 4, 4, 31],
    T: [31, 4, 4, 4, 4, 4, 4],
  };
  const label = compact ? '76-NITRO' : '76-GROOVE';
  for (let i = 0; i < label.length; i++)
    for (let j = 0; j < 7; j++)
      for (let k = 0; k < 5; k++) {
        if (letters[label[i]][j] & (16 >> k)) {
          const x = (i * 6 + k - label.length * 3 + 1) * 0.0052;
          mesh.patch(
            gold,
            1,
            1,
            (u, v) => [x + 0.0052 * u, h + 0.023 - (j + v) * 0.009, z - 0.042],
            [0, 0, -1],
          );
        }
      }
}
function lights(emit, hatch) {
  const prefix = hatch ? 'al11' : 'pp11';
  const head = new Sculpt();
  for (const s of sides) {
    // The AL light attachment is exactly planar. Keep even its Fresnel
    // rings planar, using a separate chrome bowl in the bodywork.
    const x = s * ((hatch ? 0.85751 : 0.94025) - 0.17);
    for (let j = 0; j < 5; j++) {
      head.patch(
        j === 4 ? steel : j === 3 ? ivory : lamp,
        40,
        1,
        (u, v) => {
          const r = 0.0001 + 0.016 * (j + v);
          return [
            x + r * sin(u * tau),
            r * cos(u * tau) + (hatch ? 0 : 0.054),
            hatch ? 0 : 0.013589 * (1 - (r / 0.08) ** 2),
          ];
        },
        [0, 0, 1],
        undefined,
        true,
      );
    }
    const w = hatch ? 0.795537 : 0.962591;
    for (const sign of sides)
      // Wrap the outer marker trim back into the bumper corners.
      head.patch(
        steel,
        1,
        1,
        (u, v) => [
          s * (w - (hatch ? 0.092 : 0.172) * u),
          sign * (0.155257 - 0.009 * v - 0.043 * u),
          hatch ? 0 : -0.013589,
        ],
        [0, 0, 1],
      );
  }
  const bounds = hatch ? [0.795537, 0.155257, 0] : [0.962591, 0.155257, 0.013589];
  head.write(
    emit,
    prefix + 'hlgt',
    bounds.map((x) => -x),
    bounds,
  );
  for (const stop of [true, false]) {
    const tail = new Sculpt();
    for (const s of sides)
      for (let i = 0; i < 3; i++) {
        const x = s * (0.81325 - i * 0.129);
        tail.box(gunmetal, [x, 0, hatch ? 0.018 : 0.034], [0.122, 0.22, hatch ? 0.044 : 0.012], 0.005);
        tail.box(stop ? brake : red, [x, 0, -0.003], [0.095, 0.158, 0.037], 0.009);
        for (let j = -3; j <= 3; j++)
          tail.box(stop ? brake : red, [x, 0.02 * j, -0.022], [0.086, 0.011, 0.005], 0.003);
      }
    const h = hatch ? [0.771942, stop ? 0.089006 : 0.089005, 0.069539] : [0.874538, 0.110273, 0.024447];
    tail.write(
      emit,
      prefix + (stop ? 'blgt' : 'tlgt'),
      h.map((x) => -x),
      h,
    );
  }
}
// F1 uses +Z forward. Distances are in metres. The original display cards
// (including the internal mirror) are culled by the scene extractor.
// Warm reflected light on the deeply shaded visor undersides.
const quilt = mat('Quilted headliner', [0.2, 0.157, 0.124], 0, 0.8, {
  embeddedTexture: finish('hide'),
  emissiveFactor: [0.019, 0.012, 0.009],
});
const saddle = mat('Saddle vinyl', [0.56, 0.36, 0.23], 0.04, 0.78, { embeddedTexture: finish('hide') });
const phosphor = mat('Radio phosphor', [0.12, 0.41, 0.24], 0, 0.4, { emissiveFactor: [0.03, 0.37, 0.093] });
const lume = mat('Instrument lume', [0.52, 0.4, 0.2], 0, 0.4, { emissiveFactor: [0.42, 0.27, 0.086] });
const silver = mat('Satin nickel', [0.74, 0.76, 0.8], 0.83, 0.29);

// A painted horizon in silvered glass, with two receding ridgelines.
// Use planar UVs on the mirror faces so the reflection stays upright.
function reflection() {
  const raw = new Uint8Array(769 * 256);
  for (let x = 0; x < 256; x++)
    for (let y = 0; y < 256; y++) {
      const h = y / 256,
        ridge = sin(x * 0.058) + 0.48 * sin(x * 0.17) + 0.22 * sin(x * 0.4);
      const c =
        h < 0.33 + 0.034 * ridge
          ? [175, 103, 56]
          : h < 0.42 + 0.03 * sin(x * 0.095)
            ? [135, 107, 98]
            : [235 - 170 * (h - 0.45), 203 - 65 * (h - 0.45), 163 + 89 * (h - 0.45)];
      raw.set(c, 769 * y + 1 + x * 3);
    }
  return png(256, 256, raw);
}
const silvered = mat('Mirrored desert', [0.9, 0.98, 1], 0.16, 0.23, { embeddedTexture: reflection() });
function mirror(mesh, s, paint, x = 0, y = 0, z = 0) {
  mesh.box(silver, [x - s * 0.04, y - 0.051, z + 0.045], [0.029, 0.11, 0.043], 0.012);
  mesh.box(chrome, [x - s * 0.04, y - 0.09, z - 0.024], [0.037, 0.032, 0.114], 0.009);
  const c = [x, y, z];
  mesh.turn(
    paint,
    c,
    2,
    [
      [-0.015, 0.062],
      [0.005, 0.07],
      [0.053, 0.064],
      [0.087, 0.047],
      [0.116, 0.022],
      [0.121, 0.0001],
    ],
    24,
  );
  mesh.turn(
    chrome,
    c,
    2,
    [
      [-0.017, 0.056],
      [-0.017, 0.065],
      [-0.008, 0.066],
      [0.006, 0.07],
    ],
    24,
  );
  mesh.patch(
    silvered,
    24,
    1,
    (u, v) => {
      const r = 0.0001 + 0.056 * v;
      return [x + r * sin(tau * u), y + r * cos(tau * u), z - 0.018 + 0.001 * v];
    },
    [0, 0, -1],
    ([a, b]) => [0.5 + (a - x) / 0.115, 0.5 + (b - y) / 0.115],
    true,
  );
}

function dial(mesh, x, r, light) {
  const y = 0.105,
    c = [x, y, 0.048];
  mesh.turn(
    chrome,
    c,
    2,
    [
      [-0.008, 0.87 * r],
      [-0.018, 0.91 * r],
      [-0.018, r],
      [-0.012, 1.05 * r],
      [0.006, 1.05 * r],
    ],
    32,
  );
  mesh.turn(
    black,
    c,
    2,
    [
      [-0.008, 0.0001],
      [-0.008, 0.9 * r],
    ],
    32,
  );
  const rot =
    (a) =>
    ([u, v, w]) => [x + u * cos(a) - v * sin(a), y + u * sin(a) + v * cos(a), w];
  for (let j = -12; j <= 12; j++)
    mesh.box(
      j > 8 ? red : light,
      [0, r * 0.736, 0.028],
      [j % 3 ? 0.0013 : 0.0025, r * (j % 3 ? 0.09 : 0.235), 0.001],
      0,
      rot(-j * 0.192),
    );
  // The projected live pointer is drawn by hd_cockpit_view.
  mesh.turn(
    gold,
    c,
    2,
    [
      [-0.015, 0.0001],
      [-0.015, 0.005],
      [-0.009, 0.006],
    ],
    12,
  );
}

function dashboard(mesh, hide, insert) {
  // Keep the instruments high and outboard of the speed HUD. The face is
  // inset towards the firewall so the padded lip casts a narrow reveal.
  mesh.box(hide, [0, 0, 0.069], [1.58, 0.326, 0.021], 0.009);
  mesh.box(insert, [-0.274, 0.07, 0.06], [1.02, 0.156, 0.017], 0.008);
  mesh.box(hide, [0, 0.155, 0.044], [1.58, 0.016, 0.07], 0.007);
  mesh.box(silver, [0, 0.144, 0.034], [1.55, 0.004, 0.025]);
  mesh.box(hide, [0, -0.083, -0.006], [1.58, 0.158, 0.147], 0.035);
  for (let j = -60; j <= 60; j++) mesh.box(gold, [j * 0.0128, 0.155, 0.009], [0.006, 0.0018, 0.001]);
  for (const s of sides) {
    dial(mesh, -0.407 + s * 0.199, 0.039, lume);
    dial(mesh, -0.407 + s * 0.278, 0.03, phosphor);
  }
  // Twin knobs, ruled tuning scale, cartridge throat and preset keys.
  mesh.box(silver, [0.091, 0.08, 0.035], [0.208, 0.111, 0.024], 0.009);
  mesh.box(black, [0.091, 0.08, 0.022], [0.197, 0.1, 0.008], 0.003);
  mesh.box(phosphor, [0.091, 0.107, 0.017], [0.119, 0.016, 0.003]);
  for (let i = -10; i <= 10; i++)
    mesh.box(black, [0.091 + i * 0.0055, 0.11, 0.015], [0.0014, i % 5 ? 0.005 : 0.011, 0.002]);
  mesh.box(amber, [0.11, 0.107, 0.013], [0.003, 0.019, 0.002]);
  mesh.box(silver, [0.091, 0.076, 0.016], [0.122, 0.021, 0.005]);
  mesh.box(black, [0.091, 0.076, 0.012], [0.114, 0.013, 0.004]);
  for (const s of sides)
    mesh.turn(
      chrome,
      [0.091 + s * 0.079, 0.093, 0.019],
      2,
      [
        [-0.019, 0.0001],
        [-0.019, 0.012],
        [-0.016, 0.015],
        [0, 0.015],
      ],
      16,
    );
  for (let j = -2; j <= 2; j++) {
    mesh.box(ivory, [0.091 + 0.025 * j, 0.049, 0.013], [0.019, 0.009, 0.012]);
    mesh.box(silver, [-0.407 + j * 0.041, 0.074, 0.025], [0.009, 0.025, 0.035], 0.004);
    mesh.box(j === 2 ? amber : ivory, [-0.407 + j * 0.041, 0.089, 0.007], [0.018, 0.011, 0.015]);
  }
  mesh.box(insert, [0.432, 0.068, 0.041], [0.39, 0.126, 0.02], 0.009);
  mesh.box(silver, [0.432, 0.108, 0.025], [0.081, 0.017, 0.018], 0.005);
  for (const x of [-0.052, 0.714]) {
    mesh.box(silver, [x, 0.092, 0.032], [0.08, 0.092, 0.019], 0.006);
    mesh.box(black, [x, 0.092, 0.02], [0.07, 0.083, 0.01]);
    for (let i = -3; i <= 3; i++) mesh.box(gunmetal, [x, 0.092 + i * 0.011, 0.013], [0.067, 0.005, 0.009]);
  }
}
function steering(mesh, rim = walnut) {
  mesh.patch(
    rim,
    64,
    10,
    (u, v) => {
      const r = 0.299 + 0.029 * cos(tau * v);
      return [r * cos(tau * u), r * sin(tau * u), 0.028 * sin(tau * v)];
    },
    [1, 0, 0],
    (_, u, v) => [u * 5, v],
    true,
  );
  // Preserve the wide, nearly planar attachment with indicator stalks.
  for (const s of sides) {
    mesh.box(silver, [s * 0.519, -0.05, 0.039], [0.918, 0.016, 0.013], 0, ([x, y, z]) => [
      x,
      y + s * x * 0.105,
      z,
    ]);
    mesh.box(vinyl, [s * 0.847, 0.039, 0.034], [0.222, 0.064, 0.054], 0.019);
    for (let j = 0; j < 3; j++) mesh.box(steel, [s * (0.79 + j * 0.041), 0.039, 0.031], [0.009, 0.068, 0.06]);
  }
  for (let j = 0; j < 24; j++) {
    const a = (tau * j) / 24;
    mesh.turn(
      gold,
      [0.299 * cos(a), 0.299 * sin(a), -0.028],
      2,
      [
        [-0.003, 0.0001],
        [-0.003, 0.007],
        [0.002, 0.009],
      ],
      10,
    );
  }
  // Each spoke is a row of square patches with open circular centres.
  for (const a of [0.16, PI - 0.16, PI * 1.5]) {
    const rot = (x, y, z) => [x * cos(a) - y * sin(a), x * sin(a) + y * cos(a), z];
    for (let j = 0; j < 3; j++) {
      const x = 0.104 + j * 0.072,
        hole = 0.021 - j * 0.003;
      mesh.patch(
        silver,
        24,
        2,
        (u, v) => {
          const c = cos(tau * u),
            s = sin(tau * u),
            r = v === 0 ? hole : v === 0.5 ? hole + 0.004 : 0.036 / max(abs(c), abs(s));
          return rot(x + r * c, r * s, 0.035 - 0.16 * (x + r * c) + (v === 0 ? 0.005 : 0));
        },
        [0, 0, -1],
        undefined,
        true,
      );
    }
  }
  mesh.turn(
    chrome,
    [0, 0, 0],
    2,
    [
      [-0.044, 0.063],
      [-0.044, 0.078],
      [-0.015, 0.091],
      [0.028, 0.084],
    ],
    32,
  );
  mesh.turn(
    vinyl,
    [0, 0, 0],
    2,
    [
      [-0.048, 0.0001],
      [-0.044, 0.065],
    ],
    32,
  );
  for (const s of sides)
    mesh.box(gold, [s * 0.02, 0, -0.05], [0.039, 0.012, 0.002], 0, ([x, y, z]) => [x, y + 0.48 * abs(x), z]);
}

function roof(mesh, hide, overhang, slim) {
  // The forward corners of the pillars carry the long Z extent, not the
  // leading edge of the roof. The eye is only 196 mm below the roof skin.
  const lip = slim ? 0.03 : 0.132;
  const back = -1.55 - overhang;
  mesh.box(hide, [0, 0.187, (back + lip) / 2], [1.43, 0.018, lip - back], 0.007);
  mesh.box(silver, [0, 0.179, lip - 0.001], [1.43, 0.006, 0.008], 0.002);
  for (const s of sides) {
    // The Manta eye sits close to the header. Recess the leading edge
    // and omit the hanging visor, retaining both full-length A pillars.
    if (slim) {
      mesh.box(quilt, [s * 0.354, 0.177, 0.022], [0.58, 0.004, 0.015], 0.001);
    } else {
      // Quilted visor underside. Depress the seams before deriving normals.
      mesh.patch(
        quilt,
        112,
        8,
        (u, v) => {
          const diamond = abs(cos(tau * 14 * u) + cos(tau * v));
          return [s * 0.354 + 0.56 * (u - 0.5), 0.1599 - 0.0018 * min(1, diamond * 2), 0.081 + 0.05 * v];
        },
        [0, -1, 0],
        (_, u, v) => [4 * u, v],
      );
      mesh.box(hide, [s * 0.354, 0.169, 0.104], [0.58, 0.018, 0.064], 0.008);
      mesh.box(gold, [s * 0.354, 0.157, 0.128], [0.563, 0.001, 0.002]);
      mesh.box(silver, [s * 0.107, 0.158, 0.106], [0.069, 0.004, 0.012], 0.001);
    }
    const rake = ([x, y, z]) => [
      s * (0.743 - 0.2 * y) + 0.82 * x * (1 - 0.62 * y),
      y,
      0.355 - 1.21 * y + 0.83 * z,
    ];
    mesh.box(hide, [0, -0.047, 0], [0.041, 0.458, 0.029], 0.009, rake);
    mesh.box(chrome, [-s * 0.021, -0.047, -0.007], [0.006, 0.458, 0.017], 0.002, rake);
    mesh.box(silver, [s * 0.016, -0.047, -0.014], [0.006, 0.458, 0.004], 0, rake);
  }
  // The internal bezel, glass and dice now share one live screen rectangle.
}

function hoodPanel(mesh, color, split) {
  const paint = mat('Lacquer', [1, 1, 1], 0.36, 0.28, { embeddedTexture: finish(color) });
  const height = (x, v) =>
    0.29 -
    0.072 * v * v +
    0.046 * exp(-((abs(x) - 0.84) ** 2) / 0.008) -
    0.038 * x * x +
    0.024 * max(0, 1 - abs(x) / 0.38);
  mesh.patch(
    paint,
    56,
    12,
    (u, v) => {
      const x = 2 * u - 1;
      return [0.91 * x, height(x, v), v * 1.6];
    },
    Y,
    (_, u, v) => [u, 0.3 * v],
  );
  for (const s of sides) {
    const p = [s * 0.55, height(0.55 / 0.91, 0.67), 1.072];
    const flat = ([x, y, z]) => [x + p[0], p[1] - z - 0.06 * y, p[2] + y];
    mesh.turn(
      chrome,
      [0, 0, 0],
      2,
      [
        [-0.009, 0.0001],
        [-0.009, 0.028],
        [0.009, 0.033],
      ],
      20,
      flat,
    );
    mesh.box(steel, [s * 0.55, p[1] + 0.014, p[2]], [0.009, 0.014, 0.04], 0.004);
    mesh.patch(
      silver,
      1,
      10,
      (u, v) => {
        const x = s * (0.716 + 0.004 * u - 0.07 * v);
        return [0.91 * x, height(x, v) + 0.002, 1.6 * v];
      },
      Y,
    );
  }
  if (color === 'pearl') {
    // The grille crest meets the independent horn attachment at the nose.
    mesh.box(chrome, [0, 0.26, 1.559], [0.153, 0.041, 0.082], 0.015);
    mesh.box(gold, [0, 0.28, 1.573], [0.116, 0.009, 0.052], 0.004);
    return paint;
  }
  // Paired fictional gun pods, integrated into the outer hood shoulders.
  for (const s of sides) {
    const x = s * 0.687;
    mesh.box(gunmetal, [x, 0.31, 0.81], [0.117, 0.102, 0.52], 0.019);
    mesh.box(steel, [x, 0.361, 0.808], [0.088, 0.013, 0.499], 0.006);
    mesh.turn(
      gunmetal,
      [x, 0.336, 1.05],
      2,
      [
        [0, 0.038],
        [0.25, 0.038],
        [0.28, 0.024],
        [0.51, 0.024],
      ],
      16,
    );
    for (let j = 0; j < 4; j++)
      mesh.turn(
        silver,
        [x, 0.336, 1.08 + j * 0.059],
        2,
        [
          [0, 0.038],
          [0.004, 0.042],
          [0.016, 0.042],
          [0.02, 0.038],
        ],
        16,
      );
    for (let j = -2; j <= 2; j++) mesh.box(black, [x, 0.368, 0.83 + j * 0.067], [0.057, 0.003, 0.026]);
  }
  // Ribbed cast shaker, with either a divided or continuous plenum.
  for (const x of split ? [-0.118, 0.118] : [0]) {
    const w = split ? 0.207 : 0.404;
    const sweep = ([x, y, z]) => [x, y + 0.06 * (z - 0.8), z];
    mesh.box(gunmetal, [x, 0.318, 0.8], [w, 0.105, 0.53], 0.023, sweep);
    mesh.box(silver, [x, 0.369, 0.8], [w + 0.01, 0.025, 0.534], 0.011, sweep);
    mesh.box(black, [x, 0.337, 0.531], [w - 0.03, 0.039, 0.016], 0.007, sweep);
    for (let j = -2; j <= 2; j++) {
      mesh.box(steel, [x + j * w * 0.16, 0.382, 0.81], [0.007, 0.009, 0.433], 0.003, sweep);
      mesh.box(chrome, [x + j * w * 0.16, 0.337, 0.52], [0.004, 0.037, 0.007], 0, sweep);
    }
  }
  return paint;
}

function sight(emit, prefix, hy, hz) {
  // The ring is a zero-depth attachment. Draw annuli directly without
  // extruding or flattening a solid, preserving winding and unit normals.
  const ring = new Sculpt(),
    base = new Sculpt();
  for (const [m, r, R] of [
    [gunmetal, 0.88, 0.93],
    [chrome, 0.93, 0.98],
    [silver, 0.98, 1],
  ]) {
    ring.patch(
      m,
      48,
      1,
      (u, v) => [mix(r, R, v) * cos(tau * u), mix(r, R, v) * sin(tau * u), 0],
      [0, 0, -1],
      undefined,
      true,
    );
  }
  for (const a of [0, PI, PI * 1.5]) {
    ring.patch(
      gold,
      1,
      1,
      (u, v) => {
        const x = 0.63 + 0.25 * u,
          y = 0.03 * (2 * v - 1);
        return [x * cos(a) - y * sin(a), x * sin(a) + y * cos(a), 0];
      },
      [0, 0, -1],
    );
  }
  ring.fit(emit, prefix + 'rtc6', [-0.046626, -0.050191, 0, 0.046626, 0.050191, 0]);
  base.box(gunmetal, [0, -0.09, 0], [0.039, 0.028, 0.082], 0.009);
  base.box(silver, [0, 0, -0.035], [0.012, 0.208, 0.012], 0.004);
  base.box(chrome, [0, -0.051, -0.035], [0.02, 0.068, 0.012], 0.004);
  base.fit(emit, prefix + 'rtcb', [-0.019458, -hy, -hz, 0.019458, hy, hz]);
}
// Metric attachment envelopes, common to both editions. The instrument
// panel and stalk dimensions are shared across all families.
const cabins = {
  cm: {
    color: 'orange',
    split: false,
    hide: vinyl,
    insert: walnut,
    sightHalfSize: [0.109117, 0.101419],
    front: [-1.038184, 0.089781, -1.405418, 0.988879, 0.368069, 0.371571],
    middle: [-1.009725, -0.486359, -1.482423, 0.903882, 0.179957, 0.410953],
    top: [-0.797624, -0.221665, -1.811528, 0.815808, 0.236629, 0.16657],
  },
  js: {
    color: 'pearl',
    hide: mat('Cream leather', [1, 0.95, 0.83], 0.04, 0.73, { embeddedTexture: finish('hide') }),
    insert: walnut,
    sightHalfSize: [0.101417, 0.133201],
    front: [-0.905928, 0.204642, -0.871461, 0.914948, 0.351206, 0.723083],
    middle: [-0.975385, -0.442534, -1.564578, 0.938222, 0.44517, 0.927655],
    top: [-0.793043, -0.14721, -1.46423, 0.8251, 0.311088, 1.067993],
  },
  pp: {
    color: 'orange',
    split: false,
    hide: vinyl,
    insert: walnut,
    sightHalfSize: [0.102618, 0.102426],
    front: [-0.90512, 0.138393, -0.785284, 0.905545, 0.405566, 0.822573],
    middle: [-0.985518, -0.49737, -1.167219, 0.928111, 0.402911, 0.834659],
    top: [-0.789043, -0.182431, -1.177491, 0.824389, 0.275876, 1.059916],
  },
  al: {
    color: 'wine',
    split: true,
    hide: saddle,
    insert: walnut,
    sightHalfSize: [0.103748, 0.041337],
    front: [-0.902646, 0.231298, -0.573984, 0.902646, 0.331913, 0.722994],
    middle: [-0.947303, -0.588668, -1.441046, 0.908919, 0.265798, 0.644434],
    top: [-0.789044, -0.271678, -1.4785, 0.824389, 0.296751, 0.584285],
  },
  fy: {
    color: 'teal',
    split: false,
    hide: saddle,
    insert: silver,
    sightHalfSize: [0.103747, 0.041336],
    front: [-0.902645, 0.251554, -0.66123, 0.902647, 0.348762, 0.635749],
    middle: [-0.947301, -0.667957, -1.866614, 0.908918, 0.18651, 0.706694],
    top: [-0.791541, -0.360009, -2.018658, 0.821891, 0.208423, 0.532139],
  },
  az: {
    color: 'cream',
    split: true,
    hide: vinyl,
    insert: walnut,
    sightHalfSize: [0.122582, 0.081222],
    front: [-0.905173, 0.181828, -0.680808, 0.905492, 0.449002, 0.927055],
    middle: [-0.98556, -0.578686, -0.974008, 0.928047, 0.321603, 1.027871],
    top: [-0.789043, -0.12252, -1.538499, 0.824389, 0.335782, 0.698909],
  },
  go: {
    color: 'onyx',
    split: true,
    hide: vinyl,
    insert: silver,
    sightHalfSize: [0.108704, 0.060418],
    front: [-0.761036, 0.108154, -0.394427, 0.747387, 0.124865, 0.620153],
    middle: [-0.880036, -0.600469, -1.145019, 0.928051, 0.057751, 0.765613],
    top: [-0.789626, -0.507909, -1.152357, 0.823807, 0.053058, 0.653095],
  },
  mx: {
    color: 'teal',
    split: true,
    hide: saddle,
    insert: walnut,
    sightHalfSize: [0.122589, 0.08122],
    front: [-1.2659, 0.630164, -0.790282, 1.279498, 0.643566, 0.683876],
    middle: [-1.314629, -0.330909, -0.818216, 1.256152, 0.561792, 0.636601],
    top: [-1.238408, -0.354639, -0.815521, 1.238408, 0.354654, 0.580257],
  },
  dr: {
    color: 'wine',
    split: false,
    hide: vinyl,
    insert: silver,
    sightHalfSize: [0.122584, 0.081221],
    front: [-0.912047, 0.18833, -0.700714, 0.898619, 0.455503, 0.910217],
    middle: [-0.992437, -0.437991, -1.709516, 0.92119, 0.46229, 0.969778],
    top: [-0.788421, -0.149436, -1.347699, 0.825011, 0.308864, 1.567909],
  },
};
function cockpit(emit, id) {
  const prefix = id + '51';
  const { color, split, hide, insert, sightHalfSize, front, middle, top } = cabins[id];
  const hood = new Sculpt(),
    dash = new Sculpt(),
    rim = new Sculpt(),
    trim = new Sculpt(),
    header = new Sculpt();
  const paint = hoodPanel(hood, color, split);
  hood.fit(emit, prefix + 'bdyf', front);
  dashboard(dash, hide, insert);
  dash.fit(emit, prefix + 'dash', [-0.790748, -0.163189, -0.079612, 0.790748, 0.163189, 0.079612]);
  steering(
    rim,
    id === 'js' ? mat('Ivory rim', [1, 1, 1], 0.17, 0.29, { embeddedTexture: finish('pearl') }) : walnut,
  );
  const depth = id === 'pp' ? 0.000006 : id === 'az' ? 0.000003 : 0.000004;
  rim.fit(emit, prefix + 'swhl', [-0.339417, -0.116043, -depth, 0.339417, 0.116043, depth]);
  for (const s of sides) {
    trim.box(hide, [s * 0.842, -0.098, 0], [0.113, 0.72, 2], 0.039);
    trim.box(chrome, [s * 0.783, 0.207, 0], [0.015, 0.019, 1.99], 0.007);
    trim.box(insert, [s * 0.78, 0.113, -0.08], [0.02, 0.063, 1.72], 0.009);
    trim.box(chrome, [s * 0.759, 0.094, 0.41], [0.041, 0.033, 0.214], 0.01);
    // Padded end caps close the reveal between the fascia and the door.
    trim.box(
      hide,
      [s * (id === 'pp' ? 0.772 : 0.852), id === 'pp' ? 0.135 : 0.294, 0.857],
      [0.19, 0.183, 0.264],
      0.023,
    );
    if (id !== 'pp') mirror(trim, s, paint, s * 0.925, 0.325, 0.873);
    if (id === 'al' || id === 'pp') {
      const pod = new Sculpt();
      mirror(pod, s, paint);
      pod.fit(
        emit,
        prefix + (s < 0 ? 'mirl' : 'mirr'),
        s < 0
          ? [-0.122305, -0.027687, -0.04073, 0.014601, 0.131252, 0.192956]
          : [-0.026719, -0.036401, -0.040852, 0.110187, 0.124456, 0.194724],
      );
      if (id === 'pp') {
        const h = s < 0 ? [0.051795, 0.078284, 0.061886] : [0.051793, 0.078284, 0.061887];
        pod.write(
          emit,
          s < 0 ? 'pp11mirl' : 'pp11mirr',
          h.map((x) => -x),
          h,
        );
      }
    }
  }
  trim.box(hide, [0, -0.193, 0.71], [1.654, 0.447, 0.48], 0.026);
  trim.box(hide, [0, -0.292, -0.124], [1.683, 0.237, 1.529], 0.038);
  trim.fit(emit, prefix + 'bdym', middle);
  roof(header, hide, id === 'pp' ? 0.17 : 0, id === 'cm');
  header.fit(emit, prefix + 'bdyt', top);
  sight(emit, prefix, ...sightHalfSize);
}

// Fictional roof props. The short armored pod and long fairings are
// separate scene attachments, including the AI side mount.
const props = {
  gmlp11gn: [0.130422, 0.13005, 0.576812],
  gdup11gn: [0.211264, 0.183061, 0.406163],
  gmhs11gn: [0.266065, 0.179567, 0.640491],
  gmmp11gn: [0.243774, 0.156945, 0.66999],
  gcmp11gn: [0.212134, 0.145203, 0.776357],
};
function roofProp(emit, name, h) {
  const mesh = new Sculpt(),
    pod = name === 'gdup11gn',
    heavy = name === 'gcmp11gn';
  mesh.box(black, [0, -0.12, -0.11], [0.27, 0.09, 0.46], 0.027);
  mesh.box(gunmetal, [0, 0, -0.19], [0.36, 0.254, 0.65], 0.049);
  mesh.box(steel, [0, 0.006, -0.485], [0.37, 0.229, 0.046], 0.015);
  for (const s of sides) {
    mesh.box(steel, [s * 0.173, 0.006, -0.136], [0.026, 0.163, 0.397], 0.012);
    for (let j = 0; j < 6; j++)
      mesh.box(black, [s * 0.188, 0.006, -0.29 + j * 0.057], [0.008, 0.088, 0.023], 0, ([x, y, z]) => [
        x,
        y,
        z + 0.29 * y,
      ]);
    mesh.box(gold, [s * 0.166, 0.088, -0.109], [0.015, 0.012, 0.335]);
  }
  if (pod) mesh.box(black, [0, 0, 0.141], [0.346, 0.232, 0.018], 0.009);
  const count = pod ? 6 : heavy ? 1 : 3;
  for (let j = 0; j < count; j++) {
    const c = pod
      ? [((j % 3) - 1) * 0.107, j < 3 ? 0.054 : -0.054, 0.13]
      : [
          count === 1 ? 0 : 0.064 * sin((tau * j) / count),
          count === 1 ? 0 : 0.064 * cos((tau * j) / count),
          0,
        ];
    const r = pod ? 0.046 : heavy ? 0.103 : 0.04;
    const end = pod ? 0.033 : 0.68;
    mesh.turn(
      gunmetal,
      c,
      2,
      [
        [0, r],
        [end, r],
        [end, r * 0.68],
        [end - 0.015, r * 0.68],
      ],
      24,
    );
    mesh.turn(
      steel,
      c,
      2,
      [
        [end - 0.016, r * 1.05],
        [end + 0.001, r * 1.05],
        [end + 0.001, r * 0.8],
      ],
      24,
    );
    mesh.turn(
      black,
      c,
      2,
      [
        [end - 0.014, r * 0.71],
        [end - 0.014, 0.0001],
      ],
      24,
    );
  }
  if (!pod)
    for (const z of [0.2, 0.261, 0.56])
      mesh.turn(
        steel,
        [0, 0, z],
        2,
        [
          [-0.022, 0.001],
          [-0.022, 0.115],
          [0.015, 0.115],
          [0.015, 0.0001],
        ],
        32,
      );
  mesh.write(
    emit,
    name,
    h.map((x) => -x),
    h,
  );
}

// Short-wheelbase Bushmaster. Design in vehicle
// coordinates, preserving the separately attached glass and roof joints.
function bandit(emit) {
  const paint = mat('Faded field paint', [1, 1, 1], 0.11, 0.62, { embeddedTexture: finish('field') });
  const olive = mat('Olive drab', [0.34, 0.32, 0.16], 0.24, 0.59);
  const canvas = mat('Oxide canvas', [0.37, 0.205, 0.166], 0.02, 0.89);
  const welt = mat('Waxed piping', [0.246, 0.153, 0.107], 0.04, 0.72);
  const f = new Sculpt(),
    m = new Sculpt(),
    b = new Sculpt(),
    t = new Sculpt();
  const parts = { f, m, b, t };
  const bounds = {
    f: [0.775245, 0.564577, 0.673738],
    m: [0.75258, 0.605879, 0.523911],
    b: [0.775245, 0.615754, 0.457964],
    t: [0.677279, 0.051177, 0.523911],
  };
  const tail = -1.233544,
    join = -0.317616,
    cowl = 0.370842;
  const sideUV = ([, y, z]) => [0.44 + 0.34 * z, 0.39 - 0.58 * y];
  // The rear attachment owns the hardtop behind the doors. Match the
  // height, rain rail and taper of the independently mounted cab roof.
  t.box(canvas, [0, 0, 0], [1.354558, 0.102354, 1.047822], 0.028);
  b.box(canvas, [0, 0.5547, -0.84095], [1.354558, 0.102354, 0.686], 0.028);
  b.box(canvas, [0, 0.292, -1.148], [1.31, 0.474, 0.066], 0.028);
  b.box(welt, [0, 0.297, -1.18], [1.087, 0.334, 0.035], 0.016);
  b.box(glass, [0, 0.297, -1.196], [1.033, 0.29, 0.015], 0.007);
  b.box(paint, [0, -0.255, -1.134], [1.412, 0.61, 0.098], 0.025);
  b.box(olive, [0, -0.546, tail + 0.05], [1.55049, 0.159, 0.1], 0.012);
  m.box(black, [0, -0.487, 0], [1.17, 0.237758, 1.047822], 0.019);
  m.box(paint, [0, 0.037, 0.028], [1.391, 0.112, 0.898], 0.02);
  for (const s of sides) {
    const outward = [s, 0, 0];
    // Body under the rear quarter, with a deep return to the wheel well.
    const arch = (z) => -0.62562 + sqrt(max(0, 0.407 ** 2 - (z + 0.673) ** 2));
    b.patch(
      paint,
      72,
      3,
      (u, v) => {
        const z = mix(-1.172, join, u);
        return [s * (0.724 + 0.017 * sin(PI * v)), mix(arch(z), 0.078, v), z];
      },
      outward,
      sideUV,
    );
    b.patch(
      black,
      72,
      1,
      (u, v) => {
        const z = mix(-1.172, join, u);
        return [s * (0.724 - 0.34 * v), arch(z), z];
      },
      [0, -1, 0],
    );
    b.box(olive, [s * 0.733, 0.054, -0.751], [0.04, 0.065, 0.867], 0.01);
    b.box(red, [s * 0.622, -0.316, -1.193], [0.142, 0.173, 0.056], 0.023);
    b.box(amber, [s * 0.743, -0.018, -1.083], [0.015, 0.053, 0.09], 0.006);
    b.box(steel, [s * 0.477, -0.156, -1.188], [0.129, 0.026, 0.022], 0.006);
    b.patch(
      canvas,
      36,
      5,
      (u, v) => [s * (0.721 - 0.061 * v + 0.009 * cos(tau * 4 * u)), 0.074 + 0.47 * v, mix(-1.164, join, u)],
      outward,
    );
    for (let j = 0; j <= 4; j++) {
      const z = join - 0.21 * j;
      b.box(welt, [s * 0.702, 0.304, z - 0.009], [0.022, 0.472, 0.017], 0.007, ([x, y, z]) => [
        x - s * 0.13 * (y - 0.304),
        y,
        z,
      ]);
      b.box(gunmetal, [s * 0.75, 0.063, z - 0.021], [0.022, 0.054, 0.035], 0.004);
    }
    // Flat doors, sill steps, external hinges and recessed window seals.
    m.patch(
      paint,
      8,
      6,
      (u, v) => [s * (0.724 + 0.01 * sin(PI * v)), mix(-0.587, 0.095, v), mix(join, cowl, u)],
      outward,
      sideUV,
    );
    m.box(olive, [s * 0.689, -0.575, 0.03], [0.12716, 0.049, 0.687], 0.009);
    m.box(black, [s * 0.722, -0.232, join + 0.008], [0.027, 0.681, 0.013]);
    m.box(chrome, [s * 0.74, -0.027, -0.17], [0.022, 0.032, 0.148], 0.008);
    for (const y of [-0.058, -0.431]) m.box(olive, [s * 0.736, y, 0.342], [0.03, 0.093, 0.064], 0.007);
    m.box(canvas, [s * 0.685, 0.548, 0.088], [0.058, 0.115758, 0.859], 0.02);
    m.box(welt, [s * 0.695, 0.297, join + 0.025], [0.073, 0.461, 0.066], 0.016);
    const window = (u, v) => [s * (0.719 - 0.06 * v), 0.081 + 0.4225 * v, mix(-0.271, 0.576 - 0.092 * v, u)];
    m.patch(glass, 8, 8, (u, v) => window(u * 0.91, v), outward);
    f.patch(glass, 2, 8, (u, v) => window(0.91 + 0.09 * u, v), outward);
    f.patch(
      paint,
      2,
      4,
      (u, v) => [s * (0.72 - 0.055 * v), 0.078 + 0.421 * v, mix(0.568 - 0.09 * v, 0.611 - 0.092 * v, u)],
      outward,
      sideUV,
    );
    f.box(paint, [s * 0.664, 0.297, 0.53], [0.081, 0.411, 0.048], 0.014, ([x, y, z]) => [
      x,
      y,
      z - 0.215 * (y - 0.297),
    ]);
    // Independent folded wings with a return lip. The forward ends carry
    // the indicators, leaving the central grille clear of the wheel arches.
    const wing = [
      [cowl, -0.5576],
      [0.626, -0.13],
      [0.682, -0.092],
      [1.381, -0.092],
      [1.476, -0.139],
      [1.506, -0.33],
    ];
    for (let i = 1; i < wing.length; i++) {
      const [z0, y0] = wing[i - 1],
        [z1, y1] = wing[i];
      f.patch(
        paint,
        4,
        2,
        (u, v) => [s * (0.429 + 0.346245 * u), mix(y0, y1, v), mix(z0, z1, v)],
        Y,
        ([x, , z]) => [0.5 + x * 0.42, z * 0.5],
      );
      f.patch(
        olive,
        2,
        1,
        (u, v) => [s * (0.775245 - 0.007 * v), mix(y0, y1, u) - 0.068 * v, mix(z0, z1, u)],
        outward,
      );
    }
    f.box(olive, [s * 0.621, -0.279, 1.481], [0.297, 0.238, 0.049], 0.019);
    f.box(amber, [s * 0.672, -0.223, 1.513], [0.094, 0.045, 0.029], 0.012);
    f.box(paint, [s * 0.46, -0.17, 1.021], [0.072, 0.473, 1.178], 0.016);
    for (const z of [0.705, 1.399]) f.box(steel, [s * 0.504, 0.005, z], [0.021, 0.077, 0.037], 0.006);
    const center = [s * 0.353, -0.061, 1.608];
    f.turn(gunmetal, center, 2, [
      [0, 0.141],
      [0.037, 0.137],
      [0.052, 0.128],
      [0.042, 0.109],
    ]);
    f.turn(lamp, center, 2, [
      [0.042, 0.111],
      [0.059, 0.077],
      [0.064, 0.0001],
    ]);
  }
  f.box(glass, [0, 0.291, 0.527], [1.317, 0.422, 0.036], 0.013, ([x, y, z]) => [
    x,
    y,
    z - 0.215 * (y - 0.291),
  ]);
  f.box(paint, [0, -0.235, 0.485], [1.417, 0.689, 0.228], 0.023);
  f.box(olive, [0, -0.537, 0.704], [0.813, 0.177254, 0.666], 0.015);
  f.box(paint, [0, 0.048, 1.079], [1.017, 0.115, 1.09], 0.025);
  f.box(paint, [0, -0.175, 1.56], [1.022, 0.495, 0.117], 0.026);
  for (let j = -4; j <= 4; j++) f.box(black, [j * 0.051, -0.149, 1.619], [0.03, 0.346, 0.019], 0.009);
  f.box(olive, [0, -0.46, 1.654318], [1.54, 0.161, 0.128], 0.012);
  for (const s of sides) f.box(gunmetal, [s * 0.439, -0.459, 1.71], [0.078, 0.082, 0.016], 0.006);
  for (const [id, h] of Object.entries(bounds))
    parts[id].write(
      emit,
      'go11bdy' + id,
      h.map((x) => -x),
      h,
    );
}

const brushBounds = {
  ng1_b011: [-0.299995, -0.260987, 0, 0.299995, 0.260987, 0],
  ng1_b021: [-0.300003, -0.321476, 0, 0.300003, 0.321476, 0],
  ng1_b031: [-0.300003, -0.260987, 0, 0.299995, 0.260987, 0],
  ng1_b041: [-0.200001, -0.219723, 0, 0.200001, 0.219723, 0],
  ng1_b051: [-0.299999, -0.321476, 0, 0.299999, 0.321476, 0],
  ng1_b061: [-0.300003, -0.321476, 0, 0.299999, 0.321476, 0],
  ng1_b071: [-0.199997, -0.219723, 0, 0.199997, 0.219723, 0],
  ng1_b081: [-0.299999, -0.260987, 0, 0.299999, 0.260987, 0.000004],
  ng1_b091: [-0.300003, -0.260987, 0, 0.300003, 0.260987, 0],
  ng1_b101: [-0.300003, -0.260987, 0, 0.299995, 0.260987, 0],
  ng1_b111: [-0.300003, -0.321476, 0, 0.299995, 0.321476, 0],
  ng1_b121: [-0.299999, -0.260987, 0, 0.299999, 0.260987, 0],
  ng1_b131: [-0.200001, -0.219723, 0, 0.200001, 0.219723, 0],
  ng1_b141: [-0.300003, -0.321476, 0, 0.300003, 0.321476, 0],
  ng1_b151: [-0.300003, -0.321476, 0, 0.299995, 0.321476, 0],
  ng1_b161: [-0.199997, -0.219723, 0, 0.200005, 0.219723, 0],
  ng2_b011: [-1.024048, -0.288031, 0, 0.325935, 0.88641, 0.000001],
  ng2_b021: [-0.734489, -0.297643, 0, 0.585526, 1.116853, 0],
  ng2_b031: [-1.029327, -0.279647, 0, 0.53067, 1.077485, 0],
  ng2_b041: [-0.420002, -0.211165, 0, 0.420002, 0.711672, 0],
  ng2_b051: [-0.600002, -0.307821, 0, 0.599995, 0.978085, 0],
  ng2_b061: [-0.518291, -0.302732, 0, 0.741714, 1.047469, 0],
  ng2_b071: [-0.44521, -0.230753, 0, 0.434738, 0.736029, 0],
  ng2_b081: [-0.959606, -0.25588, 0, 0.660389, 1.15345, 0.000004],
  ng2_b091: [-0.321091, -0.277314, 0, 1.118919, 0.975423, 0],
  ng2_b101: [-0.560272, -0.274982, 0, 0.759727, 0.873361, 0],
  ng2_b111: [-0.592766, -0.302732, 0, 0.667229, 1.047469, 0],
  ng2_b121: [-0.799866, -0.253548, 0, 0.700134, 1.051387, 0],
  ng2_b131: [-0.399998, -0.219723, 0, 0.400005, 0.65917, 0],
  ng2_b141: [-0.500008, -0.321476, 0.100006, 0.099998, 0.321476, 0.100006],
  ng2_b151: [-0.87619, -0.32979, 0, 0.503815, 1.149001, 0],
  ng2_b161: [-0.423676, -0.210732, 0, 0.376328, 0.668161, 0],
};
function brush(emit, name, bounds) {
  const mesh = new Sculpt(),
    variant = Number(name.slice(5, 7));
  const straw = mat('Straw', [0.68, 0.54, 0.27], 0, 0.91, { alphaMode: 'MASK' });
  const leaf = mat('Agave', [0.36, 0.47, 0.22], 0, 0.84, { alphaMode: 'MASK' });
  for (let j = 0; j < 32; j++) {
    const angle = sin(variant + j * 13.31) * 1.249,
      len = 0.49 + 0.42 * abs(cos(j * 7 + variant));
    mesh.patch(
      j % 3 ? leaf : straw,
      1,
      6,
      (u, v) => {
        const x = angle * (0.17 + v * 0.53) + 0.08 * (u - 0.5) * (1.02 - v);
        return [x, v * len * (1 - 0.31 * v * angle ** 2), j];
      },
      [0, 0, 1],
    );
  }
  mesh.fit(emit, name, bounds);
}

export const BUILTIN_PACK_INFO = Object.freeze({
  name: 'High Desert',
  version: 4,
  modelCount:
    4 * Object.keys(frames).length +
    6 +
    7 * Object.keys(cabins).length +
    4 +
    2 +
    10 +
    3 +
    4 +
    Object.keys(props).length +
    Object.keys(brushBounds).length,
  description:
    'Original compacts, fastbacks, off-roaders, driver cabins, wheels, roof props and Sonoran plants.',
});
/** Synchronously generate the fleet. file aliases bytes for loadEntries.
 * onProgress(completed, total, stem) runs after each model is serialized. */
export function buildBuiltinPackEntries({ onProgress, sceneryOnly = false } = {}) {
  const entries = [];
  function emit(entry) {
    entries.push(entry);
    onProgress?.(entries.length, BUILTIN_PACK_INFO.modelCount, entry.name);
  }
  if (!sceneryOnly) {
    for (const name of Object.keys(frames)) car(emit, name);
    for (const left of [false, true]) {
      lights(emit, left);
      for (const variant of [1, 2, 3]) wheel(emit, left, variant);
    }
  }
  for (const id of Object.keys(cabins)) cockpit(emit, id);
  if (!sceneryOnly) {
    bandit(emit);
    for (const [name, h] of Object.entries(props)) roofProp(emit, name, h);
  }
  for (const part of ['trk', 'arl', 'arr']) cactus(emit, part);
  for (const [name, bounds] of Object.entries(brushBounds)) brush(emit, name, bounds);
  return entries;
}
export function buildBuiltinPackManifest(entries) {
  const models = entries.map(({ name, triangles, min, max }) => ({
    name,
    file: 'models/' + name + '.glb',
    triangles,
    min,
    max,
  }));
  return (
    JSON.stringify({ ...BUILTIN_PACK_INFO, modelCount: models.length, units: 'meters', models }, null, 2) +
    '\n'
  );
}
