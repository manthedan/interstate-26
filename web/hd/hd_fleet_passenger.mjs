// Passenger coachwork. Work in assembled millimetres, +Z towards the nose,
// until the final translation into the individual detachable part frames.
import { buildSampleGlb } from './hd_pack_loader.mjs';

// Mount centres and half extents relative to the middle panel, in order
// middle, front, rear, top, headlights, tail and brake lenses.
const mounts = {
  cc: [
    [0, 0, 0, 909.3, 364.3, 1234.6],
    [0, 73.2, 1443.3, 898, 332.9, 870.5],
    [4.8, 25, -1712.9, 889.7, 339.3, 609.1],
    [0, 539.8, -482.5, 777.2, 235.8, 1185.9],
    [-5.7, 124.7, 2230.7, 874.6, 155.3, 29],
    [-2.6, 57.8, -2316.5, 855.6, 192.5, 14.8],
    [-2.6, 56.6, -2324.2, 855.6, 192.5, 14.8],
  ],
  cg: [
    [0, 0, 0, 960.7, 500.7, 974.4],
    [0.9, -103.9, 1427.2, 962.9, 396.8, 874.8],
    [0, 5, -1591.7, 958.5, 505.7, 754.7],
    [0, 369.7, -72.3, 794.2, 196.2, 808.6],
    [0.2, -104.7, 2151.6, 910.3, 155.3, 0],
    [3.4, -179.3, -2274.4, 811.9, 142.3, 49.5],
    [3.4, -185.5, -2280.5, 811.9, 142.3, 49.5],
  ],
  cm: [
    [0, 0, 0, 925.8, 541.4, 1097.1],
    [1.9, -186.3, 1668.4, 905.1, 355.2, 763],
    [3.2, 9, -1557.4, 929, 503.4, 663.4],
    [5, 337, 101.5, 672.1, 222, 995.5],
    [9.1, -109.4, 2403.1, 689.8, 155.3, 0],
    [2.6, -136.3, -2212.9, 459.2, 107.1, 35.8],
    [2.6, -140.3, -2219.5, 459.2, 107.1, 35.8],
  ],
  dl: [
    [0, 0, 0, 966.1, 370.2, 1018.8],
    [0, 49.3, 1257.5, 990.6, 320.9, 945.2],
    [0, 14.4, -1597.2, 1010.6, 384.6, 964.3],
    [0.1, 536.9, -486.7, 836, 212, 1105.5],
    [-5.5, 99.9, 2208.6, 892.7, 155.3, 0],
    [7.2, 59.6, -2569, 835, 137.8, 0.5],
    [7.2, 57.6, -2576.6, 835, 137.8, 0.5],
  ],
  dr: [
    [0, 0, 0, 912.9, 350.1, 1073.5],
    [0, -2.2, 1561.6, 884.4, 345.3, 906.5],
    [0, 47, -1769.5, 912.9, 347.9, 871.6],
    [-7.5, 540.8, -710.6, 803.9, 211, 1469.8],
    [-4, -1.4, 2497.3, 724.8, 155.3, 3.1],
    [3.6, 164.8, -2650.8, 833.1, 139.2, 0],
    [3.6, 162.7, -2658.4, 833.1, 139.2, 0],
  ],
  fc: [
    [0, 0, 0, 679.1, 547.3, 765.9],
    [0, -208, 1135.9, 479.5, 356, 609.6],
    [0, 71, -1019.1, 679.1, 541.5, 511],
    [-0.4, 372.9, 109.7, 677.6, 239.6, 656.2],
    [-0.4, -346.2, 1751.3, 547.2, 155.3, 0],
    [8.5, -119.7, -1461.6, 420, 126.3, 60.4],
    [8.5, -117.6, -1469.1, 420, 126.3, 60.4],
  ],
  fp: [
    [0, 0, 0, 885.6, 544.9, 1139.6],
    [0, -170, 1498.6, 916.6, 374.9, 664.3],
    [0, 18.9, -1694.9, 924.4, 563.8, 802.8],
    [0, 402.8, -269.5, 708.2, 196.7, 722.1],
    [3.1, -86.8, 2078.8, 756.2, 156, 61],
    [6.4, -15.2, -2475.8, 687.6, 136.5, 32.1],
    [6.4, -14.7, -2483.6, 687.6, 136.5, 32.1],
  ],
  fr: [
    [0, 0, 0, 899.3, 516.3, 994.3],
    [0, -158.3, 1243.7, 946.8, 358, 609.2],
    [0, 16.9, -1381, 919.7, 533.2, 670.1],
    [0, 344.2, -425.9, 733.3, 225.5, 568.4],
    [-0.5, -60.7, 1794.9, 849.3, 155.3, 0],
    [2.2, -165.7, -2057.9, 738.3, 142.9, 0],
    [2.2, -167.8, -2065.4, 738.3, 142.9, 0],
  ],
  jd: [
    [0, 0, 0, 1007.3, 350.8, 1311.5],
    [0, 35.9, 2446.8, 1007.3, 386.7, 1139.8],
    [0, 27.3, -2320.6, 1007.3, 378.1, 1011.3],
    [9.5, 561.4, 83, 914, 227.3, 2148.2],
    [14.6, 27.9, 3562.7, 962.6, 155.3, 0],
    [-0.9, 154.1, -3341.1, 1070.9, 178.7, 0],
    [0.6, 155.4, -3348.7, 1069.7, 173.8, 0],
  ],
  le: [
    [0, 0, 0, 796.5, 286.5, 852.8],
    [0, 26.4, 1290, 796.5, 302.7, 794],
    [0, 21.8, -1464.2, 797.4, 306.3, 725.6],
    [-1, 450.6, -444.4, 622.8, 191.1, 712],
    [-0.7, 92.9, 2114, 658.8, 154.5, 1.2],
    [-0.3, -0.8, -2169.1, 554.5, 169.4, 52],
    [-0.3, -3.3, -2176.7, 554.5, 169.4, 52],
  ],
  pj: [
    [0, 0, 0, 912.9, 350.1, 1073.5],
    [0, -2.2, 1761.6, 884.4, 345.3, 1106.6],
    [0, 47, -1769.5, 912.9, 347.9, 871.6],
    [-7.5, 540.8, -710.6, 803.9, 211, 1469.8],
    [-8.9, 61.2, 2813.8, 583, 155.3, 29.6],
    [3.6, 164.8, -2650.8, 833.1, 139.2, 0],
    [3.6, 162.7, -2658.4, 833.1, 139.2, 0],
  ],
  rm: [
    [0, 0, 0, 850.9, 521.4, 792.5],
    [0, -166.4, 1662.3, 850.9, 355, 896.2],
    [0, -19.8, -1605.5, 850.9, 501.5, 877.7],
    [0, 355.4, -10.4, 813.4, 208.8, 839.8],
    [4, -117.4, 2400.9, 905.7, 155.3, 0],
    [2.6, -312.2, -2446.7, 787.6, 126.8, 55.8],
    [2.6, -319, -2452, 787.6, 126.8, 55.8],
  ],
};
export const PASSENGER_PREFIXES = Object.freeze(Object.keys(mounts));

const { abs, min, max, sqrt, sin, cos, PI, hypot } = Math;
const pair = [-1, 1];
function finish(name, hex, metallicFactor = 0.31, roughnessFactor = 0.27, glow = 0) {
  const rgb = [16, 8, 0].map((i) => ((hex >> i) & 255) / 255);
  return {
    name,
    pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor, roughnessFactor },
    emissiveFactor: rgb.map((x) => x * glow),
  };
}
const bright = finish('Brightwork', 0xe6e9ef, 0.91, 0.2),
  alloy = finish('Brushed aluminium', 0x959fa8, 0.8, 0.3),
  black = finish('Shadow', 0x10121a, 0.1, 0.8),
  ink = finish('Jet', 0x141622),
  white = finish('Ivory', 0xfffdf5),
  ruby = finish('Signal red', 0xc51416),
  stop = finish('Stop', 0xda1009, 0.1, 0.21, 0.55),
  lamp = finish('Sealed beam', 0xffedd3, 0.2, 0.2, 0.8),
  amber = finish('Amber', 0xff7412, 0.2, 0.25, 0.45);
const pane = (rgb) => ({ ...finish('Laminated glass', rgb, 0.1, 0.15), alphaMode: 'BLEND' });
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x) => min(1, max(0, x));
const mix = (a, b, t) => a.map((x, i) => lerp(x, b[i], t));
const uv = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];
class Panel {
  constructor(name, [x, y, z, w, h, d]) {
    Object.assign(this, {
      name,
      x,
      y,
      z,
      w,
      h,
      d,
      span: [w, h, d],
      pivot: [x, y, z],
      lo: y - h,
      hi: y + h,
      start: z - d,
      end: z + d,
      groups: new Map(),
    });
  }
  // Clip small trim offsets at the attachment limits before computing normals.
  face(mat, points, out, tones) {
    const local = (v, k) => Math.fround(max(-this.span[k], min(this.span[k], v - this.pivot[k])) / 1000);
    const q = points.map(([x, y, z]) => [local(x, 0), local(y, 1), local(z, 2)]);
    for (let i = 2; i < q.length; i++) {
      const a = q[0],
        b = q[i - 1],
        c = q[i];
      const u = b[0] - a[0],
        v = b[1] - a[1],
        w = b[2] - a[2];
      const x = c[0] - a[0],
        y = c[1] - a[1],
        z = c[2] - a[2];
      const nx = v * z - w * y,
        ny = w * x - u * z,
        nz = u * y - v * x,
        len = hypot(nx, ny, nz);
      if (len < 1e-9) continue;
      const flip = out && nx * out[0] + ny * out[1] + nz * out[2] < 0;
      const scale = (flip ? -1 : 1) / len;
      let g = this.groups.get(mat);
      if (!g)
        this.groups.set(
          mat,
          (g = { positions: [], indices: [], normals: [], uvs: [], material: this.groups.size }),
        );
      for (let j of flip ? [0, i, i - 1] : [0, i - 1, i]) {
        if (tones) (g.colors ??= []).push(tones[j], tones[j], tones[j]);
        g.indices.push(g.indices.length);
        g.positions.push(q[j][0], q[j][1], q[j][2]);
        g.normals.push(nx * scale, ny * scale, nz * scale);
        g.uvs.push(uv[j % 4][0], uv[j % 4][1]);
      }
    }
  }

  box(mat, x, y, z, w, h, d) {
    for (let axis = 0; axis < 3; axis++)
      for (let s of pair) {
        let normal = [0, 0, 0];
        normal[axis] = s;
        this.face(
          mat,
          uv.map(([i, j]) =>
            [x, y, z].map(
              (v, k) => v + ([w, h, d][k] / 2) * (k === axis ? s : (k === (axis + 1) % 3 ? i : j) * 2 - 1),
            ),
          ),
          normal,
        );
      }
  }
  // Blend normals on curved stampings, retaining creases at folded edges.
  smooth() {
    for (const g of this.groups.values()) {
      const { positions: q, normals: n } = g,
        vertices = new Map();
      for (let i = 0; i < q.length; i += 3) {
        // Pack three signed tenths of a millimetre into an exact integer.
        const key =
          Math.round(q[i] * 10000) * 1e10 + Math.round(q[i + 1] * 10000) * 1e5 + Math.round(q[i + 2] * 10000);
        let bucket = vertices.get(key);
        if (!bucket) vertices.set(key, (bucket = []));
        bucket.push(i);
      }
      const src = n.slice();
      for (const ids of vertices.values())
        for (const i of ids) {
          let x = 0,
            y = 0,
            z = 0;
          for (const j of ids)
            if (src[i] * src[j] + src[i + 1] * src[j + 1] + src[i + 2] * src[j + 2] > 0.51) {
              x += src[j];
              y += src[j + 1];
              z += src[j + 2];
            }
          const len = hypot(x, y, z);
          n[i] = x / len;
          n[i + 1] = y / len;
          n[i + 2] = z / len;
        }
    }
  }
  entry() {
    const name = this.name,
      primitives = [...this.groups.values()],
      bytes = buildSampleGlb({ name, materials: [...this.groups.keys()], primitives });
    return {
      name,
      relPath: 'remaster/models/' + name + '.glb',
      bytes,
      file: bytes,
      triangles: primitives.reduce((t, g) => t + g.indices.length / 3, 0),
    };
  }
}

// Paint, front and rear axle (Z,Y), roof header stations (front, back),
// foot of the rear screen, nose and tail half widths, end crown heights.
const designs = {
  cm: [0x07412b, 1542, -385, -1195, -385, 435, -925, -1520, 709, 764, 32, 69],
  cg: [0xffbd21, 1417, -431, -1374, -431, 327, -875, -1370, 932, 928, 121, 131],
  fp: [0xcb1925, 1271, -438, -1463, -438, 54, -941, -1900, 789, 877, 82, 203],
  fr: [0x15478e, 1124, -313, -1165, -313, -180, -765, -1270, 839, 751, 49, 61],
  rm: [0xfffdf8, 1516, -444, -1341, -444, 252, -777, -1500, 839, 760, 93, 57],
  fc: [0x1365bc, 1697, -417, -1059, -417, 576, -540, -775, 335, 523, 80, -5],
  jd: [0x161922, 2809, -246, -2115, -246, 1630, -1720, -2065, 976, 995, 316, 344],
  le: [0x06452b, 1190, -187, -1170, -187, -77, -793, -1156, 657, 630, 193, 159],
  cc: [0x96a0a6, 1486, -239, -1345, -239, 264, -844, -1668, 859, 842, 293, 289],
  dr: [0xff7815, 1360, -269, -1431, -269, 218, -826, -2180, 811, 867, 219, 342],
  pj: [0x181b23, 1360, -269, -1431, -269, 183, -806, -2180, 609, 876, 172, 348],
  dl: [0x913e2c, 1234, -258, -1447, -250, 142, -847, -1592, 910, 902, 254, 284],
};
const fire = finish('Marigold', 0xffb319);
const patch = finish('Sanded filler', 0x656770, 0.08, 0.85);
const graphite = finish('Graphite fade', 0xe2e3ec);
function sculpt(p) {
  const [m, f, b, t, h, l, r] = mounts[p].map(
    (v, i) => new Panel(p + '11' + ['bdym', 'bdyf', 'bdyb', 'bdyt', 'hlgt', 'tlgt', 'blgt'][i], v),
  );
  const [color, front, fy, rear, ry, header, back, deck, nose, tail, ny, ty] = designs[p];
  const paint = finish(p + ' enamel', color, 0.3, p === 'cc' ? 0.59 : 0.26);
  const sport = ['cm', 'le', 'fr', 'pj'].includes(p),
    rod = p === 'fc',
    formal = p === 'jd',
    twin = p === 'fp' || p === 'fr';
  const glass = pane(
    p === 'le' ? 0xabedff : p === 'pj' || p === 'dr' ? 0x7ec8ff : formal ? 0x344568 : 0x619ddd,
  );
  const roof = p === 'le' ? finish('Camel canvas', 0xc59763, 0.05, 0.82) : paint;
  const belt = t.lo;
  const fs = (f.start + m.end) / 2,
    bs = (m.start + b.end) / 2;
  const frontEnd = min(f.end - 44, h.z - 13),
    rearEnd = max(b.start + 30, l.z + 14);
  const sill = max(m.lo, b.lo, f.lo) + 12;
  const stripe = p === 'fr' ? 312 : 222;
  // Shared sections at the two cuts. The arches run through the cuts on
  // short-wheelbase bodies, so calculate clearance in the common frame.
  const stations = [rearEnd, rearEnd + 240, rear, bs, 0, fs, front, frontEnd - 209, frontEnd];
  if (p === 'pj') stations.push(rearEnd + 290);
  if (!rod) stations.push(lerp(front, frontEnd, 0.68), lerp(front, frontEnd, 0.84));
  const axles = rod
    ? [[rear, ry]]
    : [
        [rear, ry],
        [front, fy],
      ];
  for (const [z] of axles) for (let i = 0; i <= 12; i++) stations.push(z + 390 * cos((i * PI) / 12));
  const endWidth = (z, a, edge, w) =>
    lerp(w, a, clamp(1 - abs(edge - z) / min(abs(edge - (z > 0 ? front : rear)), sport ? 715 : 415)) ** 2);
  function section(z) {
    const aft = z < bs,
      fore = z > fs && !rod,
      panel = fore ? f : aft ? b : m;
    const edge = fore ? frontEnd : rearEnd;
    const seam = fore ? fs : bs;
    const hub = fore ? front : rear;
    const blend = clamp((z - seam) / (hub - seam));
    const width =
      !fore && !aft
        ? lerp(min(m.w, b.w - 6), rod ? m.w : min(m.w, f.w - 3), clamp((z - bs) / (fs - bs)))
        : lerp(fore ? (rod ? m.w : min(m.w, f.w - 3)) : min(m.w, b.w - 6), panel.w, blend);
    const w = fore || aft ? endWidth(z, fore ? nose : tail, edge, width) : width;
    const end = fore || aft ? clamp((z - hub) / (edge - hub)) ** (sport ? 2 : 3) : 0;
    const crown = lerp(
      belt + 9 + (abs(z) < 1 && m.hi - belt < 60 ? m.hi - belt - 9 : 0),
      fore ? ny : ty,
      end,
    );
    let peak = crown - (sport ? 28 : 18);
    let bottom = sill + end * (sport ? 146 : rod ? 110 : formal ? 23 : 83);
    if (p === 'le') bottom -= end * 46;
    if (p === 'rm' && aft) bottom -= end * 79;
    const floor = bottom;
    for (const [center, y] of axles) {
      const u = abs(z - center);
      if (u <= 390) bottom = max(bottom, y + sqrt(max(0, 390 ** 2 - u ** 2)));
      const height =
        center === front
          ? p === 'cg'
            ? belt + 33
            : f.hi
          : b.hi - belt < 145
            ? b.hi
            : belt + (sport ? 114 : p === 'fp' ? 98 : 42);
      peak = lerp(peak, height, (1 + cos(PI * clamp(u / (sport ? 760 : 680)))) / 2);
    }
    peak = min(panel.hi, max(bottom + 45, peak));
    return { z, w, peak, crown, bottom, floor, offset: panel.x * blend };
  }
  function rows({ z, w, peak, crown, bottom, offset }, s) {
    const top = peak - (sport ? 58 : 32);
    const tuck = clamp(1 - min(abs(z - frontEnd), abs(z - rearEnd)) / 525);
    const bevel = tuck * (sport ? 147 : 68);
    return [
      [w - (sport ? 94 : 53) - bevel, bottom],
      [w - 32 - bevel * 0.6, bottom + 21],
      [w, lerp(bottom, top, 0.45)],
      [w, top],
      [w - 28, peak],
      [w * 0.81, lerp(peak, crown, sport ? 0.15 : 0.7)],
      [w * 0.63, crown - 6],
      [0, crown],
    ].map(([x, y]) => [s * x + offset, y, z]);
  }
  const cuts = [
    ...new Set(
      stations.filter((z) => z >= rearEnd && z <= (rod ? m.end : frontEnd)).concat(rod ? [m.end] : []),
    ),
  ].sort((a, b) => a - b);
  const sections = cuts.map(section);
  for (let i = 1; i < cuts.length; i++) {
    const z0 = cuts[i - 1],
      z1 = cuts[i],
      mid = (z0 + z1) / 2;
    const panel = mid < bs ? b : mid > fs && !rod ? f : m;
    const pigment = p === 'cc' && panel === f ? ruby : p === 'pj' && mid < rearEnd + 290 ? ruby : paint;
    for (const s of pair) {
      const a = rows(sections[i - 1], s),
        d = rows(sections[i], s);
      const strip = (mat, A, B, C, D, up = false) =>
        panel.face(mat, [A, B, C, D], up ? [0, 1, 0] : [s, 0, 0]);
      for (let j = 0; j < 6; j++) {
        const mat = p === 'cc' && j === 5 ? paint : pigment;
        const tones = [0.08, 0.13, 0.21, 0.73, 0.38, 0.12, 0.09];
        if (p === 'pj' && pigment !== ruby)
          panel.face(graphite, [a[j], a[j + 1], d[j + 1], d[j]], j >= 4 ? [0, 1, 0] : [s, 0, 0], [
            tones[j],
            tones[j + 1],
            tones[j + 1],
            tones[j],
          ]);
        else strip(mat, a[j], a[j + 1], d[j + 1], d[j], j >= 4);
      }
      function hood(x, q) {
        return mix(q[7], q[6], x / abs(q[6][0]));
      }
      const band = twin || (p === 'dr' && mid >= fs);
      if (band) {
        const x = twin ? 40 : 0,
          y = twin ? stripe : 375;
        const lane = (z) => (p === 'fr' ? x + 92 * clamp(1 - abs(z - front + 174) / 416) : x);
        if (x) strip(paint, a[7], hood(lane(z0), a), hood(lane(z1), d), d[7], true);
        strip(twin ? white : ink, hood(lane(z0), a), hood(y, a), hood(y, d), hood(lane(z1), d), true);
        strip(paint, hood(y, a), a[6], d[6], hood(y, d), true);
      } else strip(paint, a[7], a[6], d[6], d[7], true);
      // Return the sheet metal under the lip and line the inside of the wheel well.
      const inner = (q) => [s * min(460, abs(q[0][0]) - 35), q[0][1], q[0][2]];
      panel.face(black, [a[0], d[0], inner(d), inner(a)], [0, -1, 0]);
      const floorA = sections[i - 1].floor,
        floorD = sections[i].floor;
      const ia = [inner(a)[0], floorA, z0],
        id = [inner(d)[0], floorD, z1];
      if (a[0][1] > floorA || d[0][1] > floorD) strip(black, inner(a), inner(d), id, ia);
      panel.face(black, [ia, id, [0, floorD, z1], [0, floorA, z0]], [0, -1, 0]);
    }
  }
  // Boxed chassis rails span the overlapping attachment zones.
  for (const panel of [m, b, f]) {
    const frontRail = panel === f,
      backRail = panel === b;
    const a = panel.start,
      d = panel.end;

    const w = rod ? 286 : 320;
    const rail = (z, y) => [
      [-w, y, z],
      [w, y, z],
      [w, y + 45, z],
      [-w, y + 45, z],
    ];
    const rings = [
      rail(a, backRail ? section(rearEnd).floor + 36 : panel.lo),
      rail(panel.z, panel.lo),
      rail(d, frontRail && !rod ? section(frontEnd).floor + 36 : panel.lo),
    ];
    for (let i = 1; i < 3; i++)
      for (let j = 0; j < 4; j++) {
        const k = (j + 1) % 4;
        panel.face(black, [rings[i - 1][j], rings[i - 1][k], rings[i][k], rings[i][j]]);
      }
  }
  // Window perimeter, drip rail and crown share one longitudinal cage.
  // The low coupes carry the rear slope on BDYB beyond the top's mount.
  const top = t.hi;
  const foot = abs(deck - t.start) < 1 ? t.start : deck;
  const extra = foot < t.start;
  const rake = rod ? 37 : sport ? 121 : formal ? 68 : 96;
  const pillar = formal ? 170 : p === 'rm' ? 156 : 210;
  const sideBack =
    back +
    (p === 'dl'
      ? 65
      : p === 'pj' || p === 'dr'
        ? -339
        : rod
          ? 192
          : p === 'le'
            ? 36
            : p === 'cm'
              ? 65
              : pillar);
  const bays = formal
    ? [-1200, -1030, 70, 240, 1200]
    : ['dl', 'cg', 'le', 'fr', 'fc'].includes(p)
      ? []
      : [p === 'rm' ? -384 : p === 'cm' ? -570 : back + 397];
  const frames = [
    foot,
    back,
    sideBack,
    sideBack + 61,
    sideBack + 139,
    header - 86,
    header,
    t.end,
    ...bays,
    ...bays.map((z) => z + 24),
    lerp(header, t.end, 0.3),
    lerp(header, t.end, 0.67),
    lerp(foot, back, 0.32),
    lerp(foot, back, 0.67),
  ];
  if (extra) frames.push(t.start);
  const roofCuts = [...new Set(frames)].filter((z) => z >= foot && z <= t.end).sort((a, b) => a - b);
  function canopy(z, s) {
    const ratio = clamp(min((z - foot) / (back - foot), (t.end - z) / (t.end - header)));
    const y = lerp(belt + 8, top, ratio) + sin(PI * ratio) * (sport ? 32 : 17);
    const x = t.w - rake * ratio;
    const base = belt + min(27, (y - belt) * 0.1);
    const edge = max(base, y - (rod ? 91 : 52) * ratio);
    const rounding = clamp((sideBack + 139 - z) / 139) ** 2;
    const corner = z >= sideBack ? rounding * (rod ? 127 : p === 'dl' ? 134 : 77) : 0;
    const arc = clamp((z - back) / (header - back));
    const soft = sin(PI * arc) * (rod ? 50 : 22);
    const border = rod ? 66 : 23;
    // Curve the glass across its width, with the ends held at the pillars.
    const bow = (z > header ? 1 : -1) * sin(PI * ratio) * (sport ? 58 : 32);
    return [
      [t.w, belt],
      [t.w - 2, base + corner * 0.47 + border * ratio * 0.34],
      [x + 15 + soft * 0.35, max(base, edge + soft * 0.4 - corner - border * ratio)],
      [x + 9, edge + soft * 0.42],
      [x - 22, edge + 24 * ratio + soft * 0.25],
      [x * 0.73, y - 8 * ratio],
      [0, y],
    ].map(([u, v]) => [t.x + s * u, v, z + bow * (1 - (u / t.w) ** 2)]);
  }
  for (let i = 1; i < roofCuts.length; i++) {
    const u = roofCuts[i - 1],
      v = roofCuts[i],
      z = (u + v) / 2,
      panel = extra && z < t.start ? b : t;
    const screen = z < back || z > header;
    const post = bays.some((k) => z > k && z < k + 24);
    const side = z >= sideBack && z < t.end;
    for (const s of pair) {
      const a = canopy(u, s),
        d = canopy(v, s);
      const trim = formal || p === 'le' ? bright : rod || p === 'fr' || p === 'cm' ? paint : alloy;
      const mats = [
        side ? trim : roof,
        post ? trim : side ? glass : roof,
        side && z >= sideBack + 139 ? trim : roof,
        roof,
        screen ? glass : roof,
        screen ? glass : roof,
      ];
      for (let j = 0; j < 6; j++) {
        const out = j < 3 ? [s, 0, 0] : [0, 1, screen ? (z < back ? -1 : 1) : 0];
        if (j === 5 && twin && !screen) {
          const at = (q, x) => mix(q[6], q[5], x / abs(q[5][0] - t.x));
          for (let [x, y, mat] of [
            [0, 40, paint],
            [40, stripe, white],
            [stripe, abs(a[5][0] - t.x), paint],
          ])
            panel.face(mat, [at(a, x), at(a, y), at(d, y), at(d, x)], out);
        } else {
          const quad = [a[j], a[j + 1], d[j + 1], d[j]];
          const tint =
            mats[j] === glass ? quad.map((q) => 1 - 0.54 * clamp((q[1] - belt) / (top - belt))) : undefined;
          panel.face(mats[j], quad, out, tint);
        }
      }
    }
  }
  // Upper cross members inside the front and rear headers.
  if (m.hi > belt + 60) m.box(roof, 0, m.hi - 18, header - 46, t.w * 1.38, 36, 80);
  if (b.hi > belt + 145) b.box(roof, 0, b.hi - 24, min(back + 40, b.end - 15), t.w * 1.32, 48, 30);
  for (const panel of [m, f, b, t]) panel.smooth();

  // Park lamps, wing vents and rear reflectors sit on the side stamping.
  for (const s of pair) {
    for (const [panel, end, dir] of [
      [b, rearEnd, 1],
      [f, frontEnd, -1],
    ]) {
      if (rod || p === 'fr' || p === 'cm' || p === 'le' || p === 'pj') continue;
      const at = (z, y) => {
        const q = section(z);
        return [s * (q.w + 4) + q.offset, q.peak - 97 + y, z];
      };
      const z = end + dir * 290;
      for (let j = -2; j < 2; j++) {
        const x = z + j * 31;
        panel.face(
          panel === f ? amber : stop,
          [at(x, -12), at(x + 31, -12), at(x + 31, 12), at(x, 12)],
          [s, 0, 0],
        );
      }
    }
    if (p === 'cm') {
      for (let i = 0; i < 4; i++) {
        const z = 729 + i * 38;
        m.box(black, s * (section(z).w - 10), -211, z, 25, 193 - i * 15, 17);
      }
    }
  }
  // Two-door flanks. Move the contrasting moulding with the shoulder.
  for (let s of pair) {
    const zA = max(rear + 430, bs),
      zB = min(front - 430, rod ? m.end : fs);
    const doors = formal ? [-1730, -1150, 190, 1420] : [zA + 55, zB - 45];
    for (let i = 0; i < doors.length; i++) {
      let z = doors[i],
        panel = z < bs ? b : z > fs && !rod ? f : m;
      const x = section(z).w;
      panel.box(black, s * (x - 17), lerp(sill, belt, 0.52), z, 39, (belt - sill) * 0.76, 9);
      if (i < doors.length - 1)
        panel.box(bright, s * (section(z + 145).w - 8), belt - 135, z + 145, 35, 25, 133);
    }
    m.box(
      formal ? bright : p === 'dr' ? ink : sport || rod ? paint : alloy,
      s * (m.w - 55),
      sill + (formal ? 82 : 47),
      (zA + zB) / 2,
      110,
      formal ? 137 : p === 'dr' ? 72 : 23,
      zB - zA,
    );
    if (formal)
      for (const [panel, z0, z1] of [
        [b, rear + 419, bs],
        [f, fs, front - 419],
      ])
        panel.box(bright, s * (panel.w - 26), sill + 82, (z0 + z1) / 2, 52, 137, z1 - z0);
    if (formal)
      for (const z of [-1115, 155]) {
        const a = canopy(z, s);
        t.box(bright, a[1][0] - s * 37, (a[1][1] + a[2][1]) / 2, z, 90, a[2][1] - a[1][1], 82);
      }
    if (p === 'dl')
      for (let z of [310, 432]) {
        m.box(ink, s * (m.w - 16), -9, z, 32, 363, 48);
        m.box(bright, s * (m.w - 14), -9, z - 27, 28, 359, 11);
      }
    if (p === 'cc') {
      for (let [z, y, size] of [
        [-382, 16, 131],
        [215, -81, 99],
        [352, 128, 51],
        [-1743, 102, 87],
        [928, 128, 79],
      ]) {
        let panel = z < bs ? b : z > fs ? f : m;
        const point = (u, v) => [s * (section(z + u * size).w + 2), y + v * size, z + u * size];
        const pts = [
          [-1, 0.12],
          [-0.74, -0.48],
          [0.1, -0.35],
          [0.84, -0.53],
          [1, 0.26],
          [0.35, 0.72],
          [-0.32, 0.47],
        ].map((v) => point(...v));
        panel.face(patch, pts, [s, 0, 0]);
      }
    }
    if (p === 'cm' || rod) {
      const z = rod ? 572 : 353,
        y = -179,
        length = rod ? 1064 : 632;
      // Each tongue is a tapered ribbon. Inset a second, warmer core.
      for (const j of [-1, 0, 1])
        for (const k of [0, 1]) {
          const point = (u, v) => [
            s * (section(z - u * length).w + 1.3 + k),
            y + v * (rod ? 104 : 85),
            z - u * length,
          ];
          const ribbon = [
            [0.03, 0.01, 0.12],
            [0.18, 0.42, 0.83],
            [0.31, 0.95, 0.46],
            [0.46, 1.23, 0.38],
            [0.57, 1.05, 0.32],
            [0.69, 0.81, 0.27],
            [0.79, 0.89, 0.16],
            [0.99, 1.54, 0.003],
          ];
          const row = ([u, v, w], dir) =>
            point(
              (u + k * 0.13 * (1 - u)) * (1 - abs(j) * 0.113),
              j * v + sin(u * 10) * 0.23 + w * dir * (k ? 0.53 : 1),
            );
          for (let i = 1; i < ribbon.length; i++) {
            const a = ribbon[i - 1],
              b = ribbon[i];
            m.face(k ? fire : ruby, [row(a, 1), row(a, -1), row(b, -1), row(b, 1)], [s, 0, 0]);
          }
        }
    }
  }
  // Bumper returns, recessed grille and tail panel.
  function fascia(panel, z, sign) {
    const q = section(z);
    for (let s of pair) {
      const side = rows(q, s);
      panel.face(p === 'pj' && sign < 0 ? ruby : paint, [[0, q.bottom, z], ...side], [0, 0, sign]);
    }
    const y = sign > 0 ? h.y : l.y;
    const bz = sign > 0 ? panel.end : panel.start;
    const inset = abs(bz - z);
    const bumperY = max(q.bottom + 39, y - 179);
    const bumperHalfWidth = q.w * (sport ? 0.77 : 0.94);

    // Sweep the bumper ends back towards the front wings.
    const bumper = (u, v, k) => [
      bumperHalfWidth * u,
      bumperY + v * (formal ? 61 : 39),
      bz - sign * ((1 - k) * (inset + 38) + abs(u) ** 2 * min(inset, 115)),
    ];
    for (const s of pair) {
      for (const [u, v] of [
        [0, 0.73],
        [0.73, 0.94],
        [0.94, 1],
      ]) {
        for (let dir of pair)
          panel.face(
            sport ? paint : bright,
            [bumper(s * u, dir, 0), bumper(s * v, dir, 0), bumper(s * v, dir, 1), bumper(s * u, dir, 1)],
            [0, dir, 0],
          );
        panel.face(
          sport ? paint : bright,
          [bumper(s * u, -1, 1), bumper(s * v, -1, 1), bumper(s * v, 1, 1), bumper(s * u, 1, 1)],
          [0, 0, sign],
        );
      }
      panel.face(
        sport ? paint : bright,
        [bumper(s, -1, 0), bumper(s, -1, 1), bumper(s, 1, 1), bumper(s, 1, 0)],
        [s, 0, 0],
      );
    }
    if (sign > 0) {
      const width = formal ? 762 : sport ? q.w * 0.87 : q.w * 1.22;
      const height = formal ? 389 : sport ? 136 : 188;
      if (sport) {
        const cy = p === 'cm' ? y - 73 : p === 'fr' ? y - 59 : y - 30;
        const oval = (i, k) => [
          width * 0.52 * k * cos((i * PI) / 14),
          cy + height * 0.69 * k * sin((i * PI) / 14),
          z + 14 - k * 7,
        ];
        for (let i = 0; i < 28; i++) {
          panel.face(
            p === 'cm' ? paint : bright,
            [oval(i, 1), oval(i + 1, 1), oval(i + 1, 0.92), oval(i, 0.92)],
            [0, 0, 1],
          );
          panel.face(black, [[0, cy, z + 7], oval(i, 0.92), oval(i + 1, 0.92)], [0, 0, 1]);
        }
        return;
      }
      panel.box(bright, 0, y, z - 14, width + 38, height + 34, 48);
      panel.box(black, 0, y, z - 6, width, height, 43);
      if (formal) for (let i = -9; i <= 9; i++) panel.box(bright, 39 * i, y, z + 14, 11, height, 14);
      else for (let i = -2; i <= 2; i++) panel.box(alloy, 0, y + i * 32, z + 14, width, 7, 12);
      if (p === 'rm' || p === 'cg') panel.box(paint, 0, y, z + 24, 45, height + 40, 59);
    } else {
      if (p === 'cm' || p === 'fp' || p === 'cc') panel.box(ink, 0, y, z + 6, q.w * 1.87, 238, 21);
      panel.box(black, 0, y, z + 9, 353, 151, 34);
      panel.box(alloy, 0, y, z - 6, 302, 118, 12);
    }
  }
  fascia(b, rearEnd, -1);
  if (!rod) fascia(f, frontEnd, 1);
  else {
    const q = section(m.end);
    for (let s of pair) m.face(paint, [[0, sill, m.end], ...rows(q, s)], [0, 0, 1]);
    f.box(paint, 0, f.y, f.end - 139, 663, f.h * 2, 212);
    f.box(bright, 0, f.y, f.end - 32, 604, 654, 28);
    f.box(black, 0, f.y, f.end - 15, 545, 605, 12);
    for (let i = -8; i <= 8; i++) f.box(alloy, i * 30, f.y, f.end - 4, 10, 590, 8);
    f.box(bright, 0, h.y, f.end - 71, f.w * 2, 43, 45);
  }
  // Bonnet details and side mouldings.
  if (['cg', 'rm', 'fr', 'le'].includes(p)) {
    for (const s of p === 'rm' ? pair : [0]) {
      const z = p === 'cg' ? 1260 : p === 'le' ? 1040 : front - 174;
      const y = section(z).crown;
      const x = s * 245,
        w = p === 'cg' ? 287 : 239,
        d = p === 'fr' ? 403 : 883;
      if (p === 'le') {
        for (let i = 0; i < 12; i++) {
          const at = (j, u) => {
            let v = cos((j * PI) / 12);
            return [
              u * 118 * sin((j * PI) / 12),
              section(z + v * 611).crown + (1 - u * u) * 48 * sin((j * PI) / 12) - 3,
              z + v * 611,
            ];
          };
          for (let j = -3; j < 3; j++)
            f.face(
              paint,
              [at(i, j / 3), at(i + 1, j / 3), at(i + 1, (j + 1) / 3), at(i, (j + 1) / 3)],
              [0, 1, 0],
            );
        }
        continue;
      }
      const mat = p === 'cg' ? alloy : paint;
      const ring = (k) => [
        [x - w / 2, y - 25, z + (k * d) / 2],
        [x - w * 0.36, p === 'cg' ? f.hi - 10 + 10 * k : y + 56 + k * 27, z + (k * d) / 2],
        [x + w * 0.36, p === 'cg' ? f.hi - 10 + 10 * k : y + 56 + k * 27, z + (k * d) / 2],
        [x + w / 2, y - 25, z + (k * d) / 2],
      ];
      const a = ring(-1),
        v = ring(1);
      for (let i = 0; i < 3; i++) f.face(mat, [a[i], v[i], v[i + 1], a[i + 1]], [i - 1, 1, 0]);
      f.face(ink, v, [0, 0, 1]);
      if (p === 'cg') for (const side of pair) f.box(bright, side * 116, y + 18, z, 14, 18, d);
      if (p === 'rm')
        for (let j = 0; j < 4; j++) f.box(ink, x, y + 78 - j * 6, z + 308 - j * 87, 141, 11, 34);
      f.face(mat, a, [0, 0, -1]);
    }
  }
  if (p === 'fr') {
    // The stock side pipes remain attached. Roll a polished heat shield
    // over the outer edge, clear of both wheel openings.
    for (const s of pair) {
      const tube = (a, z) => [s * (m.w - 47 + 47 * cos(a)), sill + 78 + 47 * sin(a), z];
      for (let i = 0; i < 10; i++) {
        const a = (i * PI) / 5,
          v = a + PI / 5;
        m.face(bright, [tube(a, -684), tube(a, 654), tube(v, 654), tube(v, -684)], [s * cos(a), sin(a), 0]);
      }
    }
  }
  if (formal || p === 'rm') {
    for (let i = 1; i < cuts.length; i++)
      for (let s of pair) {
        const u = cuts[i - 1],
          v = cuts[i],
          panel = v <= bs ? b : u >= fs ? f : m;
        const at = (z, dy) => {
          const { w, peak, offset } = section(z);
          return [s * (w + 1) + offset, peak - 49 + dy, z];
        };
        panel.face(formal ? bright : ink, [at(u, 0), at(u, 17), at(v, 17), at(v, 0)], [s, 0, 0]);
      }
  }
  return [m, f, b, t, ...[h, l, r].map((panel) => optics(panel, p))].map((panel) => panel.entry());
}
function optics(panel, p) {
  const front = panel.name.endsWith('hlgt'),
    sign = front ? 1 : -1;
  const { x, y, z, w, h, d } = panel;
  const single = p !== 'jd';
  for (let s of pair) {
    if (front) {
      const count = single ? 1 : 2;
      for (let i = 0; i < count; i++) {
        const radius = single ? h : 104,
          cx = x + s * (w - radius - i * radius * 2);
        const point = (a, k) => [cx + cos(a) * radius * k, y + sin(a) * h * k, z + d * (k === 1 ? -1 : 1)];
        for (let j = 0; j < 16; j++) {
          let a = (j * PI) / 8,
            b = a + PI / 8;
          panel.face(bright, [point(a, 1), point(b, 1), point(b, 0.84), point(a, 0.84)], [0, 0, 1]);
          panel.face(lamp, [[cx, y, z + d], point(a, 0.84), point(b, 0.84)], [0, 0, 1]);
        }
      }
    } else {
      if (['cm', 'fr', 'le', 'cc', 'fc', 'fp', 'rm'].includes(p)) {
        const rad = min(h * 1.13, w * 0.36);
        const point = (a, k) => [
          x + s * (w - rad + rad * k * cos(a)),
          y + h * k * sin(a),
          z + d * (k === 1 ? 1 : -0.44),
        ];
        for (let j = 0; j < 20; j++) {
          const a = (j * PI) / 10,
            b = a + PI / 10;
          panel.face(ink, [point(a, 1), point(b, 1), point(b, 0.84), point(a, 0.84)], [0, 0, -1]);
          panel.face(stop, [[x + s * (w - rad), y, z - d], point(a, 0.84), point(b, 0.84)], [0, 0, -1]);
        }
        continue;
      }
      const inner = p === 'pj' ? 0 : p === 'jd' ? w * 0.87 : w * 0.51;
      const at = (u, v) => [x + s * lerp(inner, w, u), y + v * h, z - d + 2 * d * (u === 1 ? 1 : 0)];
      for (let [u, v, mat] of [
        [0, 0.56, stop],
        [0.56, 0.6, bright],
        [0.6, 0.91, stop],
        [0.91, 1, amber],
      ])
        panel.face(mat, [at(u, -1), at(v, -1), at(v, 1), at(u, 1)], [0, 0, sign]);
    }
  }
  return panel;
}
export function buildPassengerFleetEntries({ onProgress } = {}) {
  const entries = [];
  for (const p of PASSENGER_PREFIXES)
    for (const e of sculpt(p)) {
      entries.push(e);
      onProgress?.(entries.length, PASSENGER_PREFIXES.length * 7, e.name);
    }
  return entries;
}
