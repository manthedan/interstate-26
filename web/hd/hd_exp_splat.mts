type RenderSettings = NonNullable<Parameters<import('../../types/hd').ExperimentRenderer['render']>[2]>;
import type { I76Archive, GeoModel, HdEntity, HdScene, RoadWorld, VfxSystem, ExperimentOptions, SplatRenderer } from '../../types/hd';
type Cloud = { data: Float32Array | null, count: number, base?: number, slot?: number }
import { createVfx, FX } from './hd_vfx.mts';

const stride = 20,
  capacity = 1 << 20,
  visible = 131072;
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: ArrayLike<number>, b: ArrayLike<number>) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (a: number[]) => {
  const n = Math.hypot(...a) || 1;
  return a.map((v) => v / n);
};
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const fract = (x: number) => x - Math.floor(x);

// Returns the same packed cloud as the GEO converter. Supply via
// archive.loadSplat(asset) to override any mesh. Rotation bytes are w,x,y,z.
export function parseStandardSplatBuffer(buffer: ArrayBuffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength % 32)
    throw new TypeError('Expected 32-byte splat records');
  const view = new DataView(buffer),
    bytes = new Uint8Array(buffer);
  const count = bytes.length / 32,
    data = new Float32Array(count * stride);
  for (let i = 0; i < count; ++i) {
    const p = i * 32,
      f = (k: number) => view.getFloat32(p + k, true);
    const sx = f(12),
      sy = f(16),
      sz = f(20);
    if (!Number.isFinite(f(0) + f(4) + f(8) + sx + sy + sz) || Math.min(sx, sy, sz) < 0)
      throw new RangeError('Invalid splat at ' + i);
    const q = Array.from(bytes.subarray(p + 28, p + 32), (v) => v - 128);
    const [w, x, y, z] = unit(q);
    data.set(
      [
        f(0),
        f(4),
        f(8),
        -1,
        1 - 2 * (y * y + z * z),
        2 * (x * y + w * z),
        2 * (x * z - w * y),
        sx,
        2 * (x * z + w * y),
        2 * (y * z - w * x),
        1 - 2 * (x * x + y * y),
        sy,
        bytes[p + 24] / 255,
        bytes[p + 25] / 255,
        bytes[p + 26] / 255,
        bytes[p + 27] / 255,
        0,
        0,
        0,
        sz,
      ],
      i * stride,
    );
  }
  return { count, data };
}

function convert(model: GeoModel, archive: I76Archive, palette: Uint8Array | undefined) {
  const triangles = [];
  let area = 0;
  for (const batch of model.batches) {
    const { vertices: v, texName, materialClass, alphaTest } = batch;
    const image = texName && archive.loadTexture?.(texName, palette);
    const kind = { paint: 1, glass: 2, chrome: 3, emissive: 4 }[materialClass] || 0;
    for (let i = 0; i < v.length; i += 36) {
      // Use the longest edge as the brush direction. A row lattice keeps
      // skinny triangles covered even when their area buys only one row.
      let a = i,
        b = i + 12,
        c = i + 24;
      const edge = (j: number, k: number) => sub(v.subarray(j, j + 3), v.subarray(k, k + 3));
      const length = (j: number, k: number) => Math.hypot(...edge(j, k));
      if (length(b, c) > length(a, b)) [a, b, c] = [b, c, a];
      if (length(c, a) > length(a, b)) [a, b, c] = [c, a, b];
      const ab = edge(b, a),
        ac = edge(c, a),
        n = cross(ab, ac);
      const size = Math.hypot(...n) * 0.5;
      if (!(size > 1e-9)) continue;
      area += size;
      const normal = unit(n);
      if (dot(normal, v.subarray(a + 3, a + 6)) < 0) for (let j = 0; j < 3; j++) normal[j] *= -1;
      triangles.push({
        v,
        a,
        b,
        c,
        normal,
        tangent: unit(ab),
        size,
        width: Math.hypot(...ab),
        image,
        kind,
        alphaTest,
      });
    }
  }
  const spacing = Math.max(0.031, Math.sqrt(area / 18000));
  const points = [];
  for (const { v, a, b, c, normal, tangent, size, width, image, kind, alphaTest } of triangles) {
    const height = (2 * size) / width,
      rows = Math.ceil(height / (spacing * 0.84));
    for (let row = 0; row < rows; row++) {
      const t = (row + 0.43) / rows,
        cols = Math.ceil((width * (1 - t)) / (spacing * 1.24));
      for (let col = 0; col < cols; col++) {
        const s = ((col + 0.35 + 0.3 * (row % 2)) * (1 - t)) / cols;
        const at = (k: number) => v[a + k] * (1 - s - t) + v[b + k] * s + v[c + k] * t;
        let r = at(8),
          g = at(9),
          b0 = at(10);
        if (image && image.rgba) {
          const { width: w, height: h, rgba } = image;
          const p = 4 * (Math.floor(fract(at(6)) * w) + w * Math.floor(fract(at(7)) * h));
          if (alphaTest && rgba[p + 3] < 128) continue;
          if (rgba[p + 3]) {
            r = rgba[p] / 255;
            g = rgba[p + 1] / 255;
            b0 = rgba[p + 2] / 255;
          }
        }
        const tone: number = 0.77 + fract(points.length * 0.0309017) * 0.46;
        points.push(
          at(0),
          at(1),
          at(2),
          kind,
          ...tangent,
          spacing * 0.95,
          ...normal,
          spacing * 0.58,
          r * tone,
          g * tone,
          b0 * tone,
          0.995,
          0,
          0,
          0,
          spacing * 0.14,
        );
      }
    }
  }
  return { data: new Float32Array(points), count: points.length / stride };
}

// Nested world-locked grids. Cache each tile, including its road and slope
// queries, until the camera leaves the ring. The inner hole aligns to the
// coarser grid, so moving across a boundary never opens a crack.
const tileSize = 16,
  tileSlots = 900,
  tileCapacity = 320,
  levels = 7;
function roadsOf(world: RoadWorld | null) {
  const segments = [];
  for (const { points: p, width = 12 } of world?.roads ?? []) {
    let distance = 0;
    for (let i = 3; i < p.length; i += 3) {
      const x = p[i - 3],
        z = p[i - 1],
        dx = p[i] - x,
        dz = p[i + 2] - z,
        len = Math.hypot(dx, dz);
      if (!len) continue;
      segments.push({
        x,
        z,
        dx: dx / len,
        dz: dz / len,
        len,
        distance,
        half: width / 2,
        minX: Math.min(x, x + dx) - width,
        maxX: Math.max(x, x + dx) + width,
        minZ: Math.min(z, z + dz) - width,
        maxZ: Math.max(z, z + dz) + width,
      });
      distance += len;
    }
  }
  return segments;
}

function groundTile(x0: number, z0: number, step: number, heights: Float32Array, segments: ReturnType<typeof roadsOf>) {
  const size = step * tileSize;
  const roads = segments.filter((r) => r.minX < x0 + size && r.maxX > x0 && r.minZ < z0 + size && r.maxZ > z0);
  const data = new Float32Array(tileCapacity * stride);
  let seed = (Math.imul(Math.round(x0 / step), 1664525) ^ Math.imul(Math.round(z0 / step), 1013904223)) | 0;
  let count = 0;
  for (let j = 0; j < tileSize; j++)
    for (let i = 0; i < tileSize; i++) {
      const x = x0 + (i + 0.25 + 0.5 * (j % 2)) * step,
        z = z0 + (j + 0.5) * step;
      const k0 = j * (tileSize + 1) + i,
        y0 = heights[k0];
      const dx = (heights[k0 + 1] - y0) / step,
        dz = (heights[k0 + tileSize + 1] - y0) / step;
      // At a cliff, center the stroke on the sloping interval instead of
      // extending a full sigma above the lip of the plateau.
      const steep = Math.min(1, (dx * dx + dz * dz) * 0.22);
      const shift = steep * 0.5;
      const y = y0 + step * (dx * ((j % 2 ? 0.25 : -0.25) * (1 - steep) + shift) + dz * shift);
      const l = 1 / Math.sqrt(dx * dx + 1 + dz * dz),
        m = 1 / Math.sqrt(1 + dx * dx);
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = seed / 4294967296;
      let road = false,
        line = 0,
        best = Infinity;
      for (const r of roads) {
        const u = x - r.x,
          v = z - r.z,
          t = Math.min(r.len, Math.max(0, u * r.dx + v * r.dz));
        const d = Math.sqrt((u - r.dx * t) ** 2 + (v - r.dz * t) ** 2);
        if (d > r.half || d >= best) continue;
        best = d;
        line = 0;
        road = true;
        if (d < Math.max(0.14, step * 0.56) && (t + r.distance) % 10 < 4) line = 1;
        else if (Math.abs(d - r.half + 0.45) < Math.max(0.12, step * 0.52)) line = 2;
      }
      const k = 0.65 + noise * 0.59 + 0.1 * Math.sin(z * 0.21 + x * 0.075);
      const p = count++ * stride;
      data[p] = x + step * shift;
      data[p + 1] = y;
      data[p + 2] = z + step * shift;
      data[p + 3] = 5;
      data[p + 4] = m;
      data[p + 5] = m * dx;
      data[p + 7] = (step * (1.04 - 0.45 * steep * (1 - m))) / m;
      data[p + 8] = -dx * l;
      data[p + 9] = l;
      data[p + 10] = -dz * l;
      data[p + 11] = (step * (0.69 + steep * ((0.36 * l) / m - 0.1)) * m) / l;
      data[p + 12] = line ? 1 : road ? k * 0.235 : k * 0.89;
      data[p + 13] = line ? (line === 1 ? 0.74 : 0.91) : road ? k * 0.235 : k * 0.57;
      data[p + 14] = line ? (line === 1 ? 0.14 : 0.73) : road ? k * 0.27 : k * 0.32;
      data[p + 15] = 1;
      data[p + 19] = step * 0.082;
      if (
        !road &&
        l > 0.86 &&
        noise > 0.987 &&
        step < 1.2 &&
        count + 5 <= tileCapacity - tileSize * tileSize + j * tileSize + i + 1
      ) {
        for (let a = -2; a <= 2; a++) {
          const angle = a * 0.46;
          data.set(
            [
              x + a * 0.052,
              y + 0.09,
              z,
              0,
              Math.sin(angle),
              Math.cos(angle),
              0,
              0.14,
              0,
              0,
              1,
              0.042,
              0.3 + 0.05 * a,
              0.33,
              0.135,
              0.91,
              0,
              0,
              0,
              0.07,
            ],
            count++ * stride,
          );
        }
      }
    }
  return { data, count };
}

const shader = `
struct Camera { eye:vec4f, right:vec4f, up:vec4f, forward:vec4f, car:vec4f, blast:vec4f }
struct Point { p:vec4f, t:vec4f, n:vec4f, color:vec4f, motion:vec4f }
struct Pose { x:vec4f, y:vec4f, z:vec4f, origin:vec4f }
@group(0) @binding(0) var<uniform> cam:Camera;
@group(0) @binding(1) var<storage,read> atlas:array<Point>;
@group(0) @binding(2) var<storage,read> poses:array<Pose>;
@group(0) @binding(3) var<storage,read> order:array<u32>;
struct Out { @builtin(position) clip:vec4f, @location(0) delta:vec2f, @location(1) color:vec4f }
const horizon=vec3f(1.0,0.754,0.51);
const sun=vec3f(0.58,0.42,0.696);
fn hash(p:vec2f)->f32 {
  let v=fract(vec3f(p.xyx)*vec3f(0.1031,0.1030,0.0973));
  let q=v+dot(v,v.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
fn noise(p:vec2f)->f32 {
  let i=floor(p);
  let t=smoothstep(vec2f(0.),vec2f(1.),fract(p));
  return mix(mix(hash(i),hash(i+vec2f(1.,0.)),t.x),
    mix(hash(i+vec2f(0.,1.)),hash(i+1.),t.x),t.y);
}
@vertex fn sky(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
  return vec4f(f32(i&1u)*4-1,f32(i>>1u)*4-1,0,1);
}
@fragment fn atmosphere(@builtin(position) p:vec4f)->@location(0) vec4f {
  let ray=normalize(cam.forward.xyz+cam.right.xyz*(p.x-cam.right.w)/cam.eye.w+
    cam.up.xyz*(cam.up.w-p.y)/cam.eye.w);
  let alt=max(ray.y,0.0);
  let dusk=mix(horizon,vec3f(0.32,0.65,0.72),smoothstep(0.,0.28,alt));
  let skyColor=mix(dusk,vec3f(0.06,0.19,0.39),smoothstep(0.23,0.84,alt));
  let s=max(0.,dot(ray,sun));
  let uv=ray.xz/(0.12+alt)*vec2f(1.6,3.);
  let cirrus=noise(uv)*0.57+noise(uv*2.6)*0.28+noise(uv*6.)*0.15;
  let clouds=smoothstep(0.48,0.83,cirrus)*smoothstep(0.,0.13,alt);
  let warm=mix(skyColor,vec3f(1.,0.87,0.71),clouds*0.78);
  return vec4f(warm+vec3f(1.,0.66,0.31)*(0.45*pow(s,12.)+1.5*pow(s,900.)),1.);
}
@vertex fn project(@builtin(instance_index) i:u32,@builtin(vertex_index) j:u32)->Out {
  let token=order[i];
  let a=atlas[token&1048575u];
  let o=poses[token>>20u];
  let R=mat3x3f(o.x.xyz,o.y.xyz,o.z.xyz);
  let p=R*a.p.xyz+o.origin.xyz;
  let d=p-cam.eye.xyz;
  let depth=max(dot(d,cam.forward.xyz),0.08);
  let center=vec2f(dot(d,cam.right.xyz),dot(d,cam.up.xyz))/depth;
  // Factor Sigma as B B^T. Project the three scaled principal axes
  // and the independent shutter displacement with the perspective Jacobian.
  let B=R*mat3x3f(a.t.xyz*a.t.w,cross(a.n.xyz,a.t.xyz)*a.n.w,a.n.xyz*a.motion.w)*o.origin.w;
  let Jx=(cam.right.xyz-center.x*cam.forward.xyz)*(cam.eye.w/depth);
  let Jy=(cam.up.xyz-center.y*cam.forward.xyz)*(cam.eye.w/depth);
  let shutter=vec3f(o.x.w,o.y.w,o.z.w)+a.motion.xyz;
  let u=vec4f(Jx*B,dot(Jx,shutter));
  let v=vec4f(Jy*B,dot(Jy,shutter));
  let xx=dot(u,u)+0.25;
  let yy=dot(v,v)+0.25;
  let xy=dot(u,v);
  let mid=0.5*(xx+yy);
  let gap=length(vec2f(0.5*(xx-yy),xy));
  var axis=vec2f(1.,0.);
  if(gap>0.00001) {
    axis=normalize(select(vec2f(xy,mid+gap-xx),vec2f(mid+gap-yy,xy),xx>=yy));
  }
  let sigma=min(sqrt(max(vec2f(0.25),vec2f(mid+gap,mid-gap))),vec2f(250.));
  let delta=(vec2f(f32(j&1u),f32(j>>1u))*2.-1.)*2.8;
  let offset=mat2x2f(axis,vec2f(-axis.y,axis.x))*(sigma*delta);
  let clip=(center*cam.eye.w+offset)/vec2f(cam.right.w,cam.up.w);
  var c=a.color.rgb;
  let kind=a.p.w;
  if(kind>=0.) {
    let n=normalize(R*a.n.xyz);
    let view=normalize(-d);
    let diffuse=max(dot(n,sun),0.);
    let hemi=mix(vec3f(0.36,0.23,0.25),vec3f(0.74,0.8,0.98),n.y*0.5+0.5);
    let shine=pow(max(0.,dot(n,normalize(view+sun))),24.);
    let rim=pow(1.-abs(dot(view,n)),3.);
    c=c*(hemi+vec3f(0.91,0.72,0.42)*diffuse)+vec3f(0.028,0.025,0.057);
    if(kind==1. || kind==3.) { c+=vec3f(1.,0.8,0.55)*shine+vec3f(0.15,0.22,0.27)*rim; }
    if(kind==1.) {
      let gloss=smoothstep(0.05,0.65,reflect(-view,n).y);
      c=c*vec3f(1.36,1.4,1.23)+vec3f(0.12,0.17,0.21)*gloss;
    }
    if(kind==2.) { c=mix(vec3f(0.045,0.12,0.2),vec3f(0.58,0.87,0.92),0.22+rim*0.7)+shine; }
    if(kind==4.) { c=a.color.rgb*1.45; }
    if(kind==5.) {
      let strata=0.5+0.5*sin(p.y*0.82+0.6*sin(p.z*0.09+p.x*0.16));
      c=mix(c,vec3f(0.48,0.19,0.14)*(0.72+0.44*strata+diffuse),smoothstep(0.24,0.9,1.-n.y)*0.76);
      let t=p.xz-cam.car.xz;
      let h=vec2f(sin(cam.car.w),cos(cam.car.w));
      let q=vec2f(dot(t,h)/2.65,dot(t,vec2f(h.y,-h.x))/1.24);
      c*=1.-0.94*exp(-dot(q,q)*0.93);
    }
    // Roll bright enamel and chrome smoothly into the warm paper white.
    let peak=max(c.r,max(c.g,c.b));
    if(peak>0.76) { c*= (0.76+0.23*(1.-exp(-4.*(peak-0.76))))/peak; }
    let dist=p-cam.blast.xyz;
    c+=vec3f(1.,0.33,0.035)*cam.blast.w/(2.+dot(dist,dist));
  }
  c=mix(c,horizon,1.-exp(-0.0028*max(0.,depth-18.)));
  return Out(vec4f(clip,0.,1.),delta,vec4f(c,a.color.a));
}
@fragment fn paint(v:Out)->@location(0) vec4f {
  // delta is already in the eigenbasis in standard deviations.
  let alpha=v.color.a*exp(-0.5*dot(v.delta,v.delta));
  return vec4f(v.color.rgb*alpha,alpha);
}`;

const fxColors = [
  [0.88, 0.57, 0.34, 0.31],
  [0.64, 0.58, 0.57, 0.23],
  [0.86, 0.76, 0.64, 0.48],
  [0.19, 0.13, 0.16, 0.62],
  [0.64, 0.33, 0.19, 0.48],
  [2, 0.38, 0.025, 0.92],
  [4, 2, 0.45, 1],
  [4, 2.1, 0.58, 1],
  [1, 0.53, 0.12, 0.09],
  [4, 1.85, 0.41, 1],
  [4, 2, 0.48, 1],
  [3, 0.65, 0.09, 0.92],
];
function particles(vfx: VfxSystem, data: Float32Array) {
  const n = vfx.upload(0, 0),
    a = vfx.vertices;
  let count = 0;
  for (let i = 0; i < n; i += 72) {
    const type = a[i + 11],
      age = a[i + 8],
      tracer = type === FX.tracer;
    let [r, g, b, alpha] = fxColors[type];
    if (type === FX.fire) {
      const heat = fract(a[i + 10]) * (1 - age);
      r = 1.4 + heat;
      g = 0.12 + heat * heat * 1.62;
      b = 0.018 + heat ** 4 * 0.52;
    }
    const size =
      a[i + 9] *
      (type < FX.fire ? 0.28 + age * 0.64 : type === FX.ring ? age * 0.36 : type === FX.fire ? 0.25 : 0.42);
    const shutter = tracer ? 0.003 : type === FX.spark ? 0.007 : 0;
    const tail = tracer ? 0.0085 : 0;
    data.set(
      [
        a[i] - a[i + 3] * tail,
        a[i + 1] - a[i + 4] * tail,
        a[i + 2] - a[i + 5] * tail,
        -1,
        1,
        0,
        0,
        size,
        0,
        0,
        1,
        size,
        r,
        g,
        b,
        alpha * (1 - age),
        a[i + 3] * shutter,
        a[i + 4] * shutter,
        a[i + 5] * shutter,
        size,
      ],
      count++ * stride,
    );
  }
  return count;
}

export function createSplatExperimentRenderer({ device, format, canvas }: ExperimentOptions): SplatRenderer {
  const context = canvas.getContext('webgpu');
  if (!context) throw Error('No WebGPU canvas context');
  const ctx = context;
  ctx.configure({ device, format, alphaMode: 'opaque' });
  const module = device.createShaderModule({ code: shader });
  const blend = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' };
  const pipeline = (vertex: string, fragment: string) =>
    device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: vertex },
      primitive: { topology: 'triangle-strip' },
      fragment: { module, entryPoint: fragment, targets: [{ format, blend: { color: blend, alpha: blend } }] },
    });
  const sky = pipeline('sky', 'atmosphere'),
    paint = pipeline('project', 'paint');
  const poses = new Float32Array(4096 * 16),
    frame = new Float32Array(24);
  const ids = new Uint32Array(visible),
    sorted = new Uint32Array(visible);
  const keys = new Uint16Array(visible),
    bins = new Uint32Array(65536);
  const fx = new Float32Array(1536 * stride),
    vfx = createVfx();
  const buffers = [frame.byteLength, capacity * stride * 4, poses.byteLength, sorted.byteLength].map((size, i) =>
    device.createBuffer({
      size,
      usage: GPUBufferUsage.COPY_DST | (i ? GPUBufferUsage.STORAGE : GPUBufferUsage.UNIFORM),
    }),
  );
  const group = (p: GPURenderPipeline, n: number) =>
    device.createBindGroup({
      layout: p.getBindGroupLayout(0),
      entries: buffers.slice(0, n).map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  const skyGroup = group(sky, 1),
    paintGroup = group(paint, 4);
  const models = new Map(),
    tiles = new Map(),
    previous = new Map();
  const modelStart = 1536 + tileSlots * tileCapacity;
  let archive: I76Archive & {loadSplat?(asset: string): Cloud | null},
    world: RoadWorld | null,
    roads: ReturnType<typeof roadsOf>,
    tail = modelStart,
    stats = {},
    serial = 0;
  function reset() {
    models.clear();
    tiles.clear();
    previous.clear();
    vfx.clear();
    tail = modelStart;
  }
  // Keep only centers and culling radii on the CPU. Reading 16 bytes
  // instead of striding through 80 saves cache traffic during sorting.
  const centers = new Float32Array(capacity * 4);
  function upload(cloud: Cloud, base: number) {
    cloud.base = base;
    if (cloud.count) device.queue.writeBuffer(buffers[1], base * stride * 4, cloud.data!, 0, cloud.count * stride);
    const a = cloud.data!;
    for (let i = 0; i < cloud.count; i++) {
      const dst = (base + i) * 4,
        src = i * stride;
      centers[dst] = a[src];
      centers[dst + 1] = a[src + 1];
      centers[dst + 2] = a[src + 2];
      centers[dst + 3] = Math.max(a[src + 7], a[src + 11]);
    }
    cloud.data = null;
    return cloud;
  }
  function mesh(e: HdEntity, modelFor: RenderSettings["modelFor"]) {
    const asset = modelFor ? modelFor(e) : e.asset;
    if (!models.has(asset)) {
      const override = !modelFor && archive?.loadSplat?.(asset as string);
      const model = modelFor ? asset as GeoModel : !override && archive?.loadGeo?.(asset as string, world?.paletteRgb);
      const cloud = override ? { ...override } : model && convert(model, archive, world?.paletteRgb);
      if (cloud && tail + cloud.count > capacity) return null;
      if (cloud) {
        upload(cloud, tail);
        tail += cloud.count;
      }
      models.set(asset, cloud);
    }
    return models.get(asset);
  }
  function tile(level: number, x: number, z: number, step: number) {
    const key = level * 2 ** 40 + x * 2 ** 20 + z;
    let cloud = tiles.get(key);
    if (!cloud) {
      let slot = tiles.size;
      if (slot === tileSlots) {
        const first = tiles.keys().next().value;
        slot = tiles.get(first).slot;
        tiles.delete(first);
      }
      const x0 = x * tileSize * step,
        z0 = z * tileSize * step;
      const heights = new Float32Array((tileSize + 1) ** 2);
      let low = Infinity,
        high = -Infinity;
      for (let j = 0; j <= tileSize; j++)
        for (let i = 0; i <= tileSize; i++) {
          const y = world!.terrain!.heightAt(x0 + (i + 0.5) * step, z0 + (j + 0.5) * step);
          heights[j * (tileSize + 1) + i] = y;
          low = Math.min(low, y);
          high = Math.max(high, y);
        }
      cloud = { x0, z0, low, high, heights };
      cloud.slot = slot;
    } else tiles.delete(key);
    tiles.set(key, cloud);
    return cloud;
  }
  function render(scene: HdScene, dtSec = 1 / 60, opts: RenderSettings = {}) {
    if (!scene?.camera || scene.active3d === false) return;
    const started = performance.now();
    const { eye, right, up, forward: f, fovTanHalf, mode } = scene.camera;
    const focal = canvas.height / (1.5 * (fovTanHalf || 1));
    const tanX = canvas.width / (2 * focal),
      tanY = canvas.height / (2 * focal);
    const dt = Math.min(0.1, Math.max(0, dtSec));
    serial++;
    if (tail > capacity - 60000) {
      models.clear();
      tail = modelStart;
    }
    vfx.step(scene, dt, world?.terrain);
    const blast = vfx.explosions.at(-1),
      car = scene.telemetry?.playerPos;
    frame.set([
      ...eye,
      focal,
      ...right,
      canvas.width / 2,
      ...up,
      canvas.height / 2,
      ...f,
      0,
      ...(car as number[] || [1e6, 0, 1e6]),
      ((scene.telemetry?.headingDeg || 0) * Math.PI) / 180,
      ...(blast ? [blast.x, blast.y, blast.z, 55 * Math.exp(-blast.age * 3)] : [0, 0, 0, 0]),
    ]);
    let n = 0,
      poseCount = 0,
      stretched = 0,
      entities = 0;
    const objects = [];
    let requested = 0;
    bins.fill(0);
    function pose(t: ArrayLike<number>, v: number[], scale: number) {
      const id = poseCount++;
      poses.set(
        [t[0], t[1], t[2], v[0], t[3], t[4], t[5], v[1], t[6], t[7], t[8], v[2], t[9], t[10], t[11], scale],
        id * 16,
      );
      return id;
    }
    pose(identity, [0, 0, 0], 1);
    // Transform the camera axes into object space once per instance.
    // Nonlinear 16-bit depth gives sub-mm buckets at chase distances.
    function collect(cloud: Cloud, t: ArrayLike<number>, id: number, skip = 1) {
      const { base, count } = cloud as Required<Cloud>,
        a = centers;
      const x = t[9] - eye[0],
        y = t[10] - eye[1],
        z = t[11] - eye[2];
      const d0 = x * f[0] + y * f[1] + z * f[2];
      const dx = dot(t, f),
        dy = t[3] * f[0] + t[4] * f[1] + t[5] * f[2],
        dz = t[6] * f[0] + t[7] * f[1] + t[8] * f[2];
      const token = (id << 20) + base;
      for (let i = 0; i < count && n < visible; i += skip) {
        const k = (base + i) * 4;
        const d = d0 + a[k] * dx + a[k + 1] * dy + a[k + 2] * dz;
        if (d < 0.08) continue;
        if (!id) {
          const u = x + a[k],
            v = y + a[k + 1],
            w = z + a[k + 2],
            margin = a[k + 3] * 4 + 0.25;
          if (
            Math.abs(u * right[0] + v * right[1] + w * right[2]) > d * tanX + margin ||
            Math.abs(u * up[0] + v * up[1] + w * up[2]) > d * tanY + margin
          )
            continue;
        }
        const bucket = ((65535 * 24) / (24 + d)) | 0;
        bins[bucket]++;
        keys[n] = bucket;
        ids[n++] = token + i;
      }
    }
    const effects = particles(vfx, fx);
    collect(upload({ data: fx, count: effects }, 0), identity, 0);
    const fxCount = n;
    for (const e of scene.entities) {
      if (e.flight === null || vfx.cards.has(e) || (e.isCockpit && mode !== 0)) continue;
      if (
        mode === 0 &&
        e.isPlayerPart &&
        !e.isCockpit &&
        /bdy|roof|hood|door|cab|lgt|mir|[fb]wll|chas/i.test(e.asset)
      )
        continue;
      const t = e.xform,
        x = t[9],
        y = t[10],
        z = t[11];
      const old = previous.get(e.id);
      previous.set(e.id, { x, y, z, serial });
      const dist = Math.hypot(x - eye[0], y - eye[1], z - eye[2]);
      if (dist > 800 || objects.length >= 4095) continue;
      const cloud = mesh(e, opts.modelFor);
      if (!cloud?.count) continue;
      const v = [0, 0, 0];
      if (old && dt && opts.velocity !== false) {
        const delta = [x - old.x, y - old.y, z - old.z],
          speed = Math.hypot(...delta) / dt;
        if (speed > 6 && speed < 1000) {
          const exposure = Math.min(0.0016, 0.12 / speed) * (1 - 6 / speed);
          for (let j = 0; j < 3; j++) v[j] = (delta[j] * exposure) / dt;
          stretched++;
        }
      }
      const skip = Math.min(64, Math.max(1, Math.floor((dist * dist) / 324)));
      objects.push({ cloud, t, v, skip });
      requested += cloud.count / skip;
      entities++;
    }
    for (const [id, o] of previous) if (o.serial !== serial) previous.delete(id);
    // Preserve room for the ground in crowded combat, and compensate
    // the footprint for the lower sample density.
    const thinning = Math.max(1, Math.ceil(requested / 82000));
    for (const { cloud, t, v, skip } of objects) {
      const ratio = skip * thinning;
      collect(cloud, t, pose(t, v, Math.sqrt(ratio)), ratio);
    }
    const meshCount = n - fxCount;
    if (world?.terrain) {
      let innerX = 0, innerZ = 0;
      for (let level = 0; level < levels; level++) {
        const step = 0.14 * (1 << level),
          span = step * tileSize;
        const cx = 2 * Math.floor(eye[0] / (2 * span) + 0.5),
          cz = 2 * Math.floor(eye[2] / (2 * span) + 0.5);
        for (let x = cx - 4; x < cx + 4; x++)
          for (let z = cz - 4; z < cz + 4; z++) {
            if (level && x >= innerX - 2 && x < innerX + 2 && z >= innerZ - 2 && z < innerZ + 2) continue;
            const cloud = tile(level, x, z, step);
            const u = (x + 0.5) * span - eye[0],
              v = (cloud.low + cloud.high) * 0.5 - eye[1],
              w = (z + 0.5) * span - eye[2];
            const radius = span + 0.75 * (cloud.high - cloud.low) + 0.5;
            const depth = u * f[0] + v * f[1] + w * f[2];
            if (
              depth < -radius ||
              Math.abs(u * right[0] + v * right[1] + w * right[2]) > tanX * depth + (1 + tanX) * radius ||
              Math.abs(u * up[0] + v * up[1] + w * up[2]) > tanY * depth + (1 + tanY) * radius
            )
              continue;
            if (cloud.heights) {
              Object.assign(cloud, groundTile(cloud.x0, cloud.z0, step, cloud.heights, roads));
              cloud.heights = null;
              upload(cloud, 1536 + cloud.slot * tileCapacity);
            }
            collect(cloud, identity, 0);
          }
        innerX = cx / 2;
        innerZ = cz / 2;
      }
    }
    const sorting = performance.now();
    let offset = 0;
    for (let i = 0; i < bins.length; i++) {
      const size = bins[i];
      bins[i] = offset;
      offset += size;
    }
    for (let i = 0; i < n; i++) sorted[bins[keys[i]]++] = ids[i];
    const sortMs = performance.now() - sorting;
    device.queue.writeBuffer(buffers[0], 0, frame);
    device.queue.writeBuffer(buffers[2], 0, poses, 0, poseCount * 16);
    if (n) device.queue.writeBuffer(buffers[3], 0, sorted, 0, n);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(sky);
    pass.setBindGroup(0, skyGroup);
    pass.draw(3);
    pass.setPipeline(paint);
    pass.setBindGroup(0, paintGroup);
    pass.draw(4, n);
    pass.end();
    device.queue.submit([encoder.finish()]);
    stats = {
      splats: n,
      meshCount,
      groundCount: n - meshCount - fxCount,
      fxCount,
      entities,
      stretched,
      explosions: vfx.explosions.length,
      cachedMeshes: models.size,
      sortMs,
      submitMs: performance.now() - started,
    };
  }
  return {
    setAssets(value) {
      reset();
      archive = value;
    },
    setWorld(value) {
      reset();
      world = value;
      roads = roadsOf(world);
    },
    resize(w, h) {
      if (canvas.width !== w) canvas.width = Math.max(1, Math.round(w));
      if (canvas.height !== h) canvas.height = Math.max(1, Math.round(h));
    },
    render,
    parseStandardSplatBuffer,
    getStats: () => ({ ...stats }),
    destroy() {
      reset();
      for (const b of buffers) b.destroy();
      ctx.unconfigure();
    },
  };
}
