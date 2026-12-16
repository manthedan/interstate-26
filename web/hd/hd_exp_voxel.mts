type RenderSettings = NonNullable<Parameters<import('../../types/hd').ExperimentRenderer['render']>[2]>;
import type { I76Archive, GeoModel, HdEntity, HdScene, RoadWorld, VfxSystem, ExperimentOptions, VoxelRenderer } from '../../types/hd';
type VoxelMesh = { start?: number, faces?: number, colors: number[], count: number, data?: Float32Array }
type Stats = {cachedVoxels: number, cachedFaces: number, drawCalls: number, tracers: number, debris: number, poolEnd: number, spawned?: number, totalSpawned?: number, combat?: object, sceneEntities?: number, sceneVoxels?: number}
import { createVfx, FX } from './hd_vfx.mts';

const finishes: Record<string, number> = { paint: 1, chrome: 2, glass: 3, emissive: 4, rubber: 5 };
const poolSize = 4096,
  fieldSize = 192,
  shadowSize = 1536;
const rgb = (r: number, g: number, b: number, kind: number) => r | (g << 8) | (b << 16) | (kind << 24);

// Sample triangles in local space, including their UV seams. Two empty cells
// of padding keep all neighbor probes valid even at the outermost corners.
function bake(model: GeoModel, archive: I76Archive, palette: Uint8Array | undefined, vehicle: unknown) {
  const { min, max } = model.bounds;
  const span = max.map((x, i) => x - min[i]);
  const pitch = Math.max(
    vehicle ? 0.115 : Math.min(0.4, Math.max(0.09, Math.max(...span) / 12)),
    Math.max(...span) / 96,
  );
  const dim = span.map((x) => Math.ceil(x / pitch) + 5);
  const stride = [1, dim[0], dim[0] * dim[1]];
  const cells = new Int32Array(stride[2] * dim[2]);
  const origin = min.map((x, i) => (x + max[i] - (dim[i] - 1) * pitch) * 0.5);
  const occupied = [];
  const rear = /bdyb/i.test(model.name),
    front = /bdyf/i.test(model.name);
  for (const batch of model.batches) {
    const image = batch.texName && archive.loadTexture?.(batch.texName, palette);
    const v = batch.vertices,
      tag = finishes[batch.materialClass] || 6;
    for (let k = 0; k < v.length; k += 36) {
      const edge = (a: number, b: number) => Math.hypot(v[a] - v[b], v[a + 1] - v[b + 1], v[a + 2] - v[b + 2]);
      const n = Math.ceil((2 * Math.max(edge(k, k + 12), edge(k, k + 24), edge(k + 12, k + 24))) / pitch) || 1;
      for (let i = 0; i <= n; i++)
        for (let j = 0; j <= n - i; j++) {
          const u = i / n,
            w = j / n;
          const at = (c: number) => v[k + c] * (1 - u - w) + v[k + 12 + c] * u + v[k + 24 + c] * w;
          const index = (a: number) => Math.round((at(a) - origin[a]) / pitch);
          const id = index(0) + index(1) * stride[1] + index(2) * stride[2];
          let r: number, g: number, b: number;
          if (image && image.rgba) {
            const x = Math.floor((at(6) - Math.floor(at(6))) * image.width);
            const y = Math.floor((at(7) - Math.floor(at(7))) * image.height);
            const p = (y * image.width + x) * 4;
            if (batch.alphaTest && image.rgba[p + 3] < 80) continue;
            r = image.rgba[p];
            g = image.rgba[p + 1];
            b = image.rgba[p + 2];
          } else {
            r = Math.round(at(8) * 255);
            g = Math.round(at(9) * 255);
            b = Math.round(at(10) * 255);
          }
          let kind = tag;
          if (vehicle && tag === 1) {
            if (b > r + 24 && b > g && g > r + 9) kind = 3;
            if (Math.min(r, g, b) > 137 && Math.max(r, g, b) - Math.min(r, g, b) < 28) kind = 2;
            // On painted end panels the lenses are baked into the body MAP.
            const across = Math.abs(at(0)) / span[0];
            if (across > 0.16 && across < 0.48) {
              if (rear && at(2) < min[2] + 0.15 && r > 50 && r > 2 * g && r > 2 * b) {
                kind = 4;
                r = 255;
                g = 24;
                b = 8;
              }
              if (front && at(2) > max[2] - 0.15 && r > 138 && g > 125) {
                kind = 4;
                r = 255;
                g = 225;
                b = 161;
              }
            }
          }
          if (vehicle && tag === 5 && r > 95) kind = 2;
          if (!cells[id]) occupied.push(id);
          cells[id] = rgb(r & 248, g & 248, b & 248, kind);
        }
    }
  }

  return greedy(cells, occupied, dim, stride, origin, pitch);
}

function greedy(cells: Int32Array, occupied: number[], dim: number[], stride: number[], origin: number[], pitch: number) {
  // Sweep exposed faces. Preserve the AO discontinuities at concave edges
  // by only merging constant-occlusion rectangles of the same finish.
  const faces = [],
    mask = new Int32Array(cells.length),
    ao = new Uint8Array(cells.length);
  for (let axis = 0; axis < 3; axis++)
    for (const sign of [-1, 1]) {
      const normal = sign * stride[axis],
        a = stride[(axis + 1) % 3],
        b = stride[(axis + 2) % 3];
      for (const id of occupied) {
        const p = id + normal;
        if (cells[p]) continue;
        mask[id] = cells[id];
        let bits = 0;
        for (let c = 0; c < 4; c++) {
          const du = c & 1 ? a : -a,
            dv = c & 2 ? b : -b;
          const sides = +!!cells[p + du] + +!!cells[p + dv];
          bits |= (sides === 2 ? 3 : sides + Number(!!cells[p + du + dv])) << (2 * c);
        }
        ao[id] = bits;
      }
      for (let id = 0; id < mask.length; id++) {
        const color = mask[id];
        if (!color) continue;
        const bits = ao[id];
        let width = 1,
          height = 1;
        if (bits % 85 === 0) {
          const same = (p: number) => mask[p] === color && ao[p] === bits;
          while (same(id + a * width)) width++;
          rows: for (; ; height++) for (let j = 0; j < width; j++) if (!same(id + b * height + a * j)) break rows;
        }
        for (let i = 0; i < height; i++) for (let j = 0; j < width; j++) mask[id + b * i + a * j] = 0;
        for (let i = 0; i < 3; i++)
          faces.push(origin[i] + pitch * ((Math.floor(id / stride[i]) % dim[i]) - 0.5 + Number(i === axis && sign > 0)));
        faces.push(pitch, width, height, axis * 2 + Number(sign > 0) + 8 * bits, color);
      }
    }
  const data = new Float32Array(faces),
    words = new Uint32Array(data.buffer);
  for (let i = 7; i < faces.length; i += 8) words[i] = faces[i];
  const colors = [];
  for (let i = 0; i < occupied.length; i += Math.ceil(occupied.length / 64)) colors.push(cells[occupied[i]]);
  return { data, colors, count: occupied.length };
}

// Small, deterministic roadside details share the object atlas and shadows.
// Place them well outside the drive corridor, independent of mission objects.
function desertDetail(kind: number) {
  const dim = [16, 24, 16],
    stride = [1, 16, 384],
    cells = new Int32Array(16 * 24 * 16),
    occupied: number[] = [];
  const pitch = [0.23, 0.18, 0.13][kind];
  function block(x: number, y: number, z: number, color: number) {
    const id = x + 8 + 16 * (y + 2) + 384 * (z + 8);
    if (!cells[id]) occupied.push(id);
    cells[id] = color;
  }
  if (kind === 0) {
    const jade = rgb(64, 126, 84, 6),
      pine = rgb(58, 96, 60, 6);
    for (let y = 0; y < 15; y++) {
      for (let x = -1; x <= 0; x++) for (let z = -1; z <= 0; z++) block(x, y, z, x === z ? jade : pine);
    }
    for (const side of [-1, 1]) {
      const h = 6 + side * 2;
      for (let i = 1; i <= 4; i++) block(side * i, h, 0, pine);
      for (let i = 1; i <= 5; i++) block(side * 4, h + i, 0, jade);
      block(side * 4, h + 6, 0, rgb(237, 79, 40, 6));
    }
  } else if (kind === 1) {
    for (let x = -4; x <= 4; x++)
      for (let z = -3; z <= 3; z++) {
        const h = 4.5 - 0.22 * x * x - 0.4 * z * z + 0.27 * x;
        for (let y = 0; y < h; y++) block(x, y, z, y < 3 ? rgb(146, 75, 50, 6) : rgb(192, 112, 70, 6));
      }
  } else {
    for (let x = -3; x <= 3; x++)
      for (let z = -2; z <= 2; z++) {
        const h = 3.7 - 0.31 * x * x - 0.72 * z * z + Math.sin(x * 7 + z * 4);
        for (let y = 0; y < h; y++) block(x, y, z, y < 2 ? rgb(117, 101, 44, 6) : rgb(179, 150, 56, 6));
      }
  }
  return greedy(cells, occupied, dim, stride, [-8 * pitch, -2 * pitch, -8 * pitch], pitch);
}

// Cache a window of native 5 m TER samples. Each texel also holds the
// closest road's local line equation and half width for sub-cell striping.
function field(world: RoadWorld | null, ox: number, oz: number) {
  const size = fieldSize,
    data = new Float32Array(size * size * 4);
  for (let z = 0; z < size; z++)
    for (let x = 0; x < size; x++)
      data[4 * (z * size + x)] = world?.terrain?.heightAt(ox + 5 * x, oz + 5 * z) ?? 0;
  const best = new Float32Array(size * size).fill(Infinity);
  for (const { points: p, width } of world?.roads ?? []) {
    const half = width / 2,
      pad = half + 5;
    for (let i = 0; i + 5 < p.length; i += 3) {
      const x = p[i] - ox,
        z = p[i + 2] - oz,
        dx = p[i + 3] - p[i],
        dz = p[i + 5] - p[i + 2];
      const len = Math.hypot(dx, dz);
      if (!len) continue;
      const nx = dz / len,
        nz = -dx / len;
      const start = (a: number, d: number) => Math.max(0, Math.ceil((a + Math.min(0, d) - pad) / 5));
      const end = (a: number, d: number) => Math.min(size - 1, (a + Math.max(0, d) + pad) / 5);
      for (let v = start(z, dz); v <= end(z, dz); v++)
        for (let u = start(x, dx); u <= end(x, dx); u++) {
          const a = u * 5 - x,
            b = v * 5 - z,
            t = Math.min(1, Math.max(0, (a * dx + b * dz) / (len * len)));
          const d = Math.hypot(a - t * dx, b - t * dz),
            j = v * size + u;
          if (d > pad || d >= best[j]) continue;
          best[j] = d;
          data[4 * j + 1] = a * nx + b * nz;
          data[4 * j + 2] = Math.atan2(nz, nx);
          data[4 * j + 3] = half;
        }
    }
  }
  return data;
}

function scatter(world: RoadWorld | null, map: ReturnType<typeof field>, ox: number, oz: number, x: number, z: number) {
  const instances: {kind: number, matrix: number[]}[] = [];
  if (!world?.terrain) return instances;
  for (let i = x - 11; i <= x + 11; i++)
    for (let j = z - 11; j <= z + 11; j++) {
      let seed = (Math.imul(i, 73856093) ^ Math.imul(j, 19349663)) >>> 0;
      const rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
      const wx = (i + rand()) * 7,
        wz = (j + rand()) * 7;
      const k = (Math.round((wx - ox) / 5) + fieldSize * Math.round((wz - oz) / 5)) * 4;
      if (map[k + 3] && Math.abs(map[k + 1]) < map[k + 3] + 4) continue;
      const kind = rand() < 0.07 ? 0 : rand() < 0.22 ? 1 : 2;
      const size = 0.6 + rand() * 0.85,
        angle = rand() * 6.28;
      const a = size * Math.cos(angle),
        b = size * Math.sin(angle);
      const h = world.terrain.heightAt(wx, wz);
      instances.push({ kind, matrix: [a, 0, b, 0, size, 0, -b, 0, a, wx, h - 0.08, wz] });
    }
  return instances;
}

const shader = /* wgsl */ `
struct Frame {
  eye:vec4f, right:vec4f, up:vec4f, forward:vec4f,
  sun:vec4f, origin:vec4f, flash:vec4f, player:vec4f,
}
struct Face { p:vec4f, size:vec2f, code:f32, color:u32 }
struct Pose { x:vec4f, y:vec4f, z:vec4f, pos:vec4f }
struct Cube { p:vec4f, v:vec4f, color:vec4f, spin:vec4f }
@group(0) @binding(0) var<uniform> f:Frame;
@group(0) @binding(1) var<storage,read> faces:array<Face>;
@group(0) @binding(2) var<storage,read> poses:array<Pose>;
@group(0) @binding(3) var<storage,read> terrain:array<vec4f>;
@group(0) @binding(4) var<storage,read> cubes:array<Cube>;
@group(0) @binding(5) var shadow:texture_depth_2d;
@group(0) @binding(6) var comparison:sampler_comparison;
@group(0) @binding(7) var<storage,read_write> debris:array<Cube>;

fn sampleAt(p:vec2i)->vec4f {
  let q=clamp(p,vec2i(0),vec2i(${fieldSize - 1}));
  return terrain[q.y*${fieldSize}+q.x];
}
fn height(p:vec2f)->f32 {
  let q=(p-f.origin.xy)*0.2;
  let a=vec2i(floor(q));
  let b=fract(q);
  return mix(mix(sampleAt(a).x,sampleAt(a+vec2i(1,0)).x,b.x),
             mix(sampleAt(a+vec2i(0,1)).x,sampleAt(a+vec2i(1)).x,b.x),b.y);
}

@compute @workgroup_size(64)
fn integrate(@builtin(global_invocation_id) id:vec3u) {
  var s=debris[id.x];
  if(s.v.w<=0.){return;}
  let dt=f.eye.w;
  s.v.y-=16.*dt;
  s.p=vec4f(s.p.xyz+s.v.xyz*dt,s.p.w);
  let floorY=height(s.p.xz)+0.5*s.p.w;
  if(s.p.y<floorY) {
    s.p.y=floorY;
    s.v=vec4f(s.v.x*0.68,abs(s.v.y)*0.36,s.v.z*0.68,s.v.w);
    s.spin.z*=0.69;
  }
  s.spin.x+=s.spin.z*dt;
  s.spin.y+=s.spin.z*0.71*dt;
  s.v.w-=dt;
  debris[id.x]=s;
}

struct Out {
  @builtin(position) clip:vec4f,
  @location(0) pos:vec3f,
  @location(1) normal:vec3f,
  @location(2) @interpolate(flat) color:vec4f,
  @location(3) uv:vec2f,
  @location(4) ao:f32,
}
const corners=array<u32,6>(0,1,2,2,1,3);
const axes=array<vec3f,3>(vec3f(1,0,0),vec3f(0,1,0),vec3f(0,0,1));
fn st(i:u32)->vec2f {
  let c=corners[i%6];
  return vec2f(f32(c&1),f32(c>>1));
}
fn light(p:vec3f)->vec4f {
  let x=normalize(cross(vec3f(0,1,0),f.sun.xyz));
  let y=cross(f.sun.xyz,x);
  let d=p-f.eye.xyz;
  return vec4f(dot(d,x)/34.,dot(d,y)/34.,0.5-dot(d,f.sun.xyz)/160.,1.);
}
fn project(p:vec3f)->vec4f {
  let d=p-f.eye.xyz;
  let z=dot(d,f.forward.xyz);
  return vec4f(dot(d,f.right.xyz)*f.right.w,dot(d,f.up.xyz)*f.up.w,(z-0.06)*1.00002,z);
}

// One instance per greedy rectangle. Prefix sums let all visible parts
// reference a single immutable atlas without copying their faces each frame.
fn object(i:u32,id:u32)->Out {
  var lo=0u;
  var hi=u32(f.forward.w);
  while(lo+1<hi) {
    let mid=(lo+hi)/2;
    if(u32(poses[mid].x.w)<=id){lo=mid;}else{hi=mid;}
  }
  let t=poses[lo];
  let m=mat3x3f(t.x.xyz,t.y.xyz,t.z.xyz);
  let a=faces[u32(t.y.w)+id-u32(t.x.w)];
  let code=u32(a.code);
  let axis=(code>>1)&3;
  let uv=st(i)*a.size;
  let p=m*(a.p.xyz+a.p.w*(axes[(axis+1)%3]*uv.x+axes[(axis+2)%3]*uv.y))+t.pos.xyz;
  let n=normalize(m*axes[axis])*select(-1.,1.,(code&1)!=0);
  let ao=f32((code>>(3+corners[i]*2))&3);
  let c=unpack4x8unorm(a.color);
  return Out(project(p),p,n,vec4f(c.rgb*t.pos.w,round(c.a*255.)),uv,1.-ao*0.19);
}
@vertex fn model(@builtin(vertex_index)i:u32,@builtin(instance_index)id:u32)->Out {
  return object(i,id);
}
@vertex fn caster(@builtin(vertex_index)i:u32,@builtin(instance_index)id:u32)->@builtin(position) vec4f {
  return light(object(i,id).pos);
}
fn rotate(p:vec3f,a:vec2f)->vec3f {
  let q=p.x*cos(a.x)-p.y*sin(a.x);
  return vec3f(q*cos(a.y)+p.z*sin(a.y),p.x*sin(a.x)+p.y*cos(a.x),p.z*cos(a.y)-q*sin(a.y));
}
fn cube(i:u32,id:u32)->Out {
  let s=cubes[id];
  if(s.v.w<=0.){return Out();}
  let axis=i/12;
  let n=axes[axis]*select(-1.,1.,i%12>=6);
  let uv=st(i)-0.5;
  let q=0.5*n+axes[(axis+1)%3]*uv.x+axes[(axis+2)%3]*uv.y;
  let p=s.p.xyz+rotate(q,s.spin.xy)*s.p.w*min(1.,s.v.w*4.);
  return Out(project(p),p,rotate(n,s.spin.xy),s.color,uv+0.5,1.);
}
@vertex fn particle(@builtin(vertex_index)i:u32,@builtin(instance_index)id:u32)->Out {
  return cube(i,id);
}
@vertex fn shard(@builtin(vertex_index)i:u32,@builtin(instance_index)id:u32)->@builtin(position) vec4f {
  return light(cube(i,id).pos);
}
// Soft additive light around individual hot blocks. Test depth at the
// front of the block so a round cannot shine through a vehicle panel.
@vertex fn glow(@builtin(vertex_index)i:u32,@builtin(instance_index)id:u32)->Out {
  let s=cubes[id];
  if(s.v.w<=0. || s.color.w!=4.){return Out();}
  let uv=st(i)*2.-1.;
  let radius=s.p.w*min(1.,s.v.w*4.);
  let p=s.p.xyz+radius*(3.6*(f.right.xyz*uv.x+f.up.xyz*uv.y)-f.forward.xyz*0.83);
  return Out(project(p),p,vec3f(0),s.color,uv,1.);
}
@fragment fn radiance(o:Out)->@location(0) vec4f {
  let w=clamp(1.-length(o.uv),0.,1.);
  return vec4f(vec3f(1.,0.27,0.025)*w*w*0.36,0.);
}
fn hash(p:vec2f)->f32 {
  var v=fract(vec3f(p.xyx)*vec3f(0.1031,0.1030,0.0973));
  v+=dot(v,v.yzx+33.33);
  return fract((v.x+v.y)*v.z);
}
fn terrace(p:vec2f,step:f32)->f32 {
  let h=height(p);
  let r=select(min(1.4,step*0.25),0.0625,step<1.);
  return round(h/r)*r;
}
// Nested rings meet at integer cell boundaries. Draw tops and the two
// shared risers per column. The outer edge gets a skirt down to the next LOD.
@vertex fn land(@builtin(vertex_index)i:u32,@builtin(instance_index)id:u32)->Out {
  let level=id/9408;
  let local=id%9408;
  let border=local>=9216;
  if(border && (i>=6 || level==3)){return Out();}
  var cell=vec2f(f32(local%96),f32((local/96)%96))-48.;
  if(border){cell=select(vec2f(-48.,cell.x),vec2f(cell.x,-48.),local>=9312);}
  let ring=max(abs(cell.x+0.5),abs(cell.y+0.5));
  if(level>0 && ring<16.){return Out();}
  let step=array<f32,4>(0.5,1.5,4.5,13.5)[level];
  let center=round(f.eye.xz/13.5)*13.5;
  let base=center+cell*step;
  let mid=base+step*0.5;
  // Reject whole columns outside the horizontal frustum before sampling TER.
  let offset=mid-f.eye.xz;
  let margin=abs(f.right.y)*410.+step*3.;
  let ahead=dot(offset,f.forward.xz)+abs(f.forward.y)*410.;
  if(ahead+margin<abs(dot(offset,f.right.xz))*f.right.w){return Out();}
  let uv=st(i);
  var pos=base+uv*step;
  let h=terrace(mid,step);
  var y=h;
  var n=vec3f(0,1,0);
  if(i>=6 || border) {
    let d=select(vec2f(1,0),vec2f(0,1),i>=12 || local>=9312);
    let edge=dot(cell,d);
    if(!border && level>0 && edge== -17. && abs(dot(cell+0.5,1.-d))<16.){return Out();}
    let direction=select(1.,-1.,border);
    let next=mid+d*step*direction;
    var adj=terrace(next,step);
    if(border || (edge==47. && level<3)) {
      let coarse=step*3.;
      adj=terrace(center+(floor((next-center)/coarse)+0.5)*coarse,coarse);
    }
    pos=base+step*(select(d,vec2f(0),border)+(1.-d)*uv.x);
    y=mix(h,adj,uv.y);
    n=vec3f(d.x,0,d.y)*sign(h-adj)*direction;
  }
  let p=vec3f(pos.x,y,pos.y);
  return Out(project(p),p,n,vec4f(mid,step,0.),uv,1.);
}

fn haze()->vec3f {return mix(vec3f(0.98,0.78,0.59),vec3f(0.22,0.25,0.46),f.sun.w);}
@vertex fn sky(@builtin(vertex_index)i:u32)->Out {
  let xy=vec2f(f32(i&1),f32(i>>1))*4.-1.;
  let ray=f.forward.xyz+f.up.xyz*xy.y/f.up.w+f.right.xyz*xy.x/f.right.w;
  return Out(vec4f(xy,1,1),ray,vec3f(0),vec4f(0),xy,1.);
}
@fragment fn atmosphere(o:Out)->@location(0) vec4f {
  let ray=normalize(o.pos);
  let t=clamp(ray.y*4.2,0.,1.);
  let d=length(ray-f.sun.xyz);
  var c=mix(haze(),mix(vec3f(0.055,0.47,0.79),vec3f(0.023,0.042,0.15),f.sun.w),sqrt(t));
  let cloud=floor(ray.xz/max(0.02,ray.y)*vec2f(5.,8.));
  let vapor=hash(floor(cloud/vec2f(12.,5.)))+0.55*hash(floor(cloud/vec2f(6.,2.)))+0.12*hash(cloud);
  if(vapor>1.23){c=mix(c,vec3f(1.,0.92,0.78),0.62*t*(1.-f.sun.w));}
  c+=vec3f(1.,0.74,0.35)*(0.58*exp(-5.*d)+select(0.,1.,d<0.055));
  return vec4f(c,1);
}
@fragment fn shade(o:Out)->@location(0) vec4f {
  let n=normalize(o.normal);
  let l=f.sun.xyz;
  let v=normalize(f.eye.xyz-o.pos);
  let dist=length(f.eye.xyz-o.pos);
  let lp=light(o.pos+n*0.026);
  let shadeUV=lp.xy*vec2f(0.5,-0.5)+0.5;
  let lit=textureSampleCompareLevel(shadow,comparison,shadeUV,lp.z-0.00024);
  let vis=mix(lit,1.,smoothstep(0.89,1.,max(abs(lp.x),abs(lp.y))));
  let kind=o.color.w;
  var base=o.color.rgb;
  var occ=o.ao;
  var rough=0.85;
  if(kind==0.) {
    let q=o.color.xy;
    let grid=round((q-f.origin.xy)*0.2);
    let road=sampleAt(vec2i(grid));
    let offset=q-grid*5.-f.origin.xy;
    let side=abs(road.y+dot(offset,vec2f(cos(road.z),sin(road.z))));
    let jitter=hash(q);
    let grain=hash(floor(o.pos.xz*10.));
    let band=hash(floor(q/vec2f(6.,4.)));
    base=mix(vec3f(0.72,0.39,0.245),vec3f(0.98,0.735,0.46),band*0.5+jitter*0.45);
    if(n.y<0.5){base*=vec3f(0.91,0.76,0.74)*(0.76+0.3*hash(vec2f(floor(o.pos.y*2.),2.)));}
    if(road.w>0. && side<road.w) {
      base=vec3f(0.245,0.252,0.285)*(0.88+jitter*0.24);
      if(side<0.28){base=vec3f(1.,0.72,0.085);}
      if(abs(side-road.w+0.55)<0.22){base=vec3f(0.91,0.84,0.69);}
    }
    base+=(grain-0.5)*0.075;
    let d=o.pos.xz-f.player.xz;
    occ*=1.-f.player.w*0.63*exp(-dot(d,d)*0.43);
  }else if(kind==1.) {
    rough=0.34;
    base=mix(vec3f(dot(base,vec3f(0.3,0.6,0.1))),base,1.32);
  }else if(kind==2. || kind==3.) {
    rough=0.19;
    let r=reflect(-v,n);
    base=mix(vec3f(0.23,0.15,0.12),vec3f(0.64,0.85,0.98),smoothstep(-0.1,0.1,r.y));
    if(kind==3.){base=base*vec3f(0.22,0.56,0.76)+vec3f(0.04,0.13,0.18);}
  }else if(kind==5.){base=base*0.47+0.045;}
  let e=abs(fract(o.uv)-0.5);
  let edge=smoothstep(0.443,0.5,max(e.x,e.y))*(1.-smoothstep(7.,25.,dist));
  let sun=mix(vec3f(1.,0.85,0.66),vec3f(1.2,0.75,0.49),f.origin.z)*(1.-f.sun.w*0.8);
  let ambient=mix(vec3f(0.49,0.55,0.68),vec3f(0.16,0.22,0.41),f.sun.w);
  let lambert=max(0.,dot(n,l))*vis;
  let spec=pow(max(0.,dot(n,normalize(v+l))),2./(rough*rough))*vis;
  var c=base*(ambient*(0.83+0.34*n.y)+sun*lambert*0.89)*occ;
  c+=sun*spec*(1.-rough)*0.65;
  c+=edge*select(0.017,0.092,kind!=0.)*(0.55+lambert);
  let delta=f.flash.xyz-o.pos;
  c+=vec3f(1.,0.37,0.06)*f.flash.w*(0.24+max(0.,dot(n,normalize(delta))))/(1.+dot(delta,delta));
  if(kind==2. || kind==3.){c+=base*0.31*occ;}
  if(kind==4.) {c+=base*1.3;}
  c=mix(c,haze(),smoothstep(10.,360.,dist)*0.98);
  return vec4f(c,1.);
}
`;

function combatPool() {
  const particles = new Float32Array(poolSize * 16),
    expires = new Float64Array(poolSize);
  const vfx = createVfx(),
    health = new Map();
  let cursor = 0,
    clock = 0,
    previous = new Set(),
    flash: {x: number, y: number, z: number, time: number, power: number} | null = null,
    total = 0;
  function step(scene: HdScene, dt: number, world: RoadWorld | null, palettes: Map<number, number[]>, queue: GPUQueue, buffer: GPUBuffer, stats: Stats) {
    clock += dt;
    const seen = new Set(),
      t = scene.telemetry;
    const start = cursor;
    let spawned = 0;
    function burst(x: number, y: number, z: number, count: number, id?: number) {
      if (!Number.isFinite(x + y + z)) return;
      const power = count > 150 ? 17 : 10;
      if (!id) {
        let closest = 25;
        for (const root of scene.vehicleRoots ?? []) {
          const m = root.xform,
            d = (x - m[9]) ** 2 + (z - m[11]) ** 2;
          if (d < closest) {
            id = root.id;
            closest = d;
          }
        }
      }
      const colors = palettes.get(id!) ?? [0x434d58, 0x8893a4, 0x242328, 0x425795];
      flash = { x, y, z, time: clock, power };
      for (let i = 0; i < count; i++) {
        const rand = Math.random,
          speed = (0.23 + rand() * 0.8) * power,
          a = rand() * 6.283;
        const ember = rand() < 0.32,
          life = ember ? 0.38 + rand() * 0.6 : 1.8 + rand() * 1.4;
        const k = cursor * 16,
          c = colors[Math.floor(rand() * colors.length)];
        particles.set(
          [
            x,
            y,
            z,
            ember ? 0.044 + rand() * 0.065 : 0.072 + rand() * 0.12,
            Math.sin(a) * speed,
            1 + rand() * power,
            Math.cos(a) * speed,
            life,
            ember ? 1 : (c & 255) / 255,
            ember ? 0.14 + rand() * 0.32 : ((c >>> 8) & 255) / 255,
            ember ? 0.018 : ((c >>> 16) & 255) / 255,
            ember ? 4 : 6,
            a,
            rand() * 6,
            (rand() - 0.5) * 44,
            0,
          ],
          k,
        );
        expires[cursor] = clock + life;
        cursor = (cursor + 1) % poolSize;
        spawned++;
      }
    }
    const muzzle = vfx.step(scene, dt, world?.terrain);
    for (const blast of vfx.explosions) {
      if (!previous.has(blast)) burst(blast.x, blast.y, blast.z, 280);
      seen.add(blast);
    }
    for (const e of scene.entities)
      if (/^x1_bul[cb]1\./i.test(e.asset)) {
        const key = e.id + e.asset;
        if (!previous.has(key)) burst(e.xform[9], e.xform[10], e.xform[11], 64);
        seen.add(key);
      }
    function track(id: number, x: number, y: number, z: number, armor?: number, chassis?: number, wreck?: boolean) {
      const old = health.get(id);
      if (wreck && !old?.wreck) burst(x, y + 1, z, 260, id);
      else if (!wreck && old && (armor! < old.armor || chassis! < old.chassis)) burst(x, y + 1, z, 80, id);
      health.set(id, { x, y, z, armor, chassis, wreck });
    }
    if (t?.playerPos && (t.armor || t.wrecked)) {
      let armor = 0;
      for (const facet of Object.values(t.armor ?? {})) armor += facet?.cur ?? 0;
      track(scene.camera!.subjectEntity!, ...t.playerPos as [number, number, number], armor, t.armor?.chassis?.cur, t.wrecked);
    }
    for (const e of t?.enemies ?? []) {
      if (!t.wrecks?.includes(e.id)) track(e.id, e.x, e.y, e.z, e.armorPct, e.chassisPct, e.wrecked);
    }
    for (const id of t?.wrecks ?? []) {
      const old = health.get(id);
      const m = scene.vehicleRoots?.find((r) => r.id === id)?.xform;
      if (old || m) track(id, m?.[9] ?? old.x, m?.[10] ?? old.y, m?.[11] ?? old.z, 0, 0, true);
    }
    previous = seen;
    // Only upload newly allocated slots. All subsequent integration is GPU-side.
    const write = (slot: number, n: number) => queue.writeBuffer(buffer, slot * 64, particles, slot * 16, n * 16);
    if (spawned >= poolSize) write(0, poolSize);
    else if (spawned) {
      const n = Math.min(spawned, poolSize - start);
      write(start, n);
      if (n < spawned) write(0, spawned - n);
    }
    stats.debris = stats.poolEnd = 0;
    for (let i = 0; i < poolSize; i++)
      if (expires[i] > clock) {
        stats.debris++;
        stats.poolEnd = i + 1;
      }
    stats.spawned = spawned;
    stats.totalSpawned = total += spawned;
    stats.combat = vfx.combat;
    if (flash && clock - flash.time < 0.55)
      return [flash.x, flash.y, flash.z, flash.power * 0.8 * Math.exp(-6 * (clock - flash.time))];
    return muzzle ? [muzzle.x, muzzle.y, muzzle.z, 2] : [0, 0, 0, 0];
  }
  return { step, vfx };
}

function effects(vfx: VfxSystem, data: Float32Array, stats: Stats) {
  const end = vfx.upload(0, 0),
    p = vfx.vertices;
  let count = 0;
  stats.tracers = 0;
  for (let i = 0; i < end && count < data.length / 16 - 24; i += 72) {
    const age = p[i + 8],
      r = p[i + 9],
      seed = p[i + 10],
      tag = p[i + 11];
    if (tag === FX.ring) continue;
    const tracer = tag === FX.tracer;
    if (tracer) stats.tracers++;
    const hot = tag >= FX.fire,
      dust = tag === FX.dust || tag === FX.dirt;
    const shade = tag === FX.diesel ? 0.17 : dust ? 0.86 : 0.55;
    const size = dust
      ? r * (0.065 + age * 0.18)
      : tracer
        ? 0.092
        : tag === FX.spark
          ? 0.055
          : hot
            ? r * (0.22 + 0.23 * (1 - age))
            : r * (0.12 + age * 0.52);
    const steps = tracer ? Math.min(24, Math.ceil(Math.hypot(p[i + 3], p[i + 4], p[i + 5]) * 0.12)) : 1;
    for (let j = 0; j < steps; j++) {
      const t = (j * 0.017) / steps;
      data.set(
        [
          p[i] - p[i + 3] * t,
          p[i + 1] - p[i + 4] * t,
          p[i + 2] - p[i + 5] * t,
          size * (1 - (0.6 * j) / steps),
          0,
          0,
          0,
          1 - age,
          hot ? 1 : shade,
          hot ? (tracer ? 0.54 : 0.36 * (1 - age)) : shade * (dust ? 0.72 : 0.96),
          hot ? (tracer ? 0.12 : 0.025) : shade * (dust ? 0.48 : 0.98),
          hot ? 4 : 6,
          seed + age,
          seed,
          0,
          0,
        ],
        16 * count++,
      );
    }
  }
  return count;
}

// opts.targetView and opts.depthView may be supplied by a compositor.
// The caller owns device, canvas, and any supplied attachments.
export function createVoxelExperimentRenderer({ device, format, canvas, depthFormat = 'depth24plus' }: ExperimentOptions): VoxelRenderer {
  const module = device.createShaderModule({ code: shader });
  const queue = device.queue,
    buffers = new Set<GPUBuffer>();
  const storage = GPUBufferUsage.STORAGE;
  function buffer(size: number, kind = storage) {
    const result = device.createBuffer({ size, usage: kind | GPUBufferUsage.COPY_DST });
    buffers.add(result);
    return result;
  }
  const frame = new Float32Array(32),
    poses = new Float32Array(2048 * 16),
    fx = new Float32Array(8192 * 16);
  const sunDepth = device.createTexture({
    size: [shadowSize, shadowSize],
    format: 'depth32float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const shadow = sunDepth.createView();
  const resources: [GPUBuffer, GPUBuffer, GPUBuffer, GPUBuffer, GPUBuffer, GPUTextureView, object, GPUBuffer?] = [
    buffer(128, GPUBufferUsage.UNIFORM),
    buffer(32 * 65536),
    buffer(poses.byteLength),
    buffer(fieldSize * fieldSize * 16),
    buffer(poolSize * 64),
    shadow,
    device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' }),
  ];
  resources[7] = resources[4];
  const stream = buffer(fx.byteLength);
  function pass(entryPoint: string, bindings: number[], fragment?: string, alternate = false) {
    const glow = fragment === 'radiance';
    const add = { srcFactor: 'one', dstFactor: 'one', operation: 'add' };
    const pipeline =
      entryPoint === 'integrate'
        ? device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } })
        : device.createRenderPipeline({
            layout: 'auto',
            vertex: { module, entryPoint },
            fragment: fragment
              ? {
                  module,
                  entryPoint: fragment,
                  targets: [{ format, blend: glow ? { color: add, alpha: add } : undefined }],
                }
              : undefined,
            depthStencil: {
              format: fragment ? depthFormat : 'depth32float',
              depthWriteEnabled: !glow,
              depthCompare: 'less-equal',
            },
          });
    let group: object;
    function bind() {
      group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: bindings.map((binding) => {
          const res = binding === 4 && alternate ? stream : resources[binding];
          return { binding, resource: buffers.has(res as GPUBuffer) ? { buffer: res } : res };
        }),
      });
    }
    bind();
    function run(pass: GPURenderPassEncoder | GPUComputePassEncoder, vertices: number, instances: number) {
      if (!instances) return;
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      if (vertices) {
        (pass as GPURenderPassEncoder).draw(vertices, instances);
        stats.drawCalls++;
      } else (pass as GPUComputePassEncoder).dispatchWorkgroups(instances);
    }
    run.bindResources = bind;
    return run;
  }
  const integrate = pass('integrate', [0, 3, 7]),
    caster = pass('caster', [0, 1, 2]),
    shard = pass('shard', [0, 4]);
  const sky = pass('sky', [0], 'atmosphere'),
    land = pass('land', [0, 3, 5, 6], 'shade');
  const model = pass('model', [0, 1, 2, 3, 5, 6], 'shade');
  const embers = pass('glow', [0, 4], 'radiance'),
    flame = pass('glow', [0, 4], 'radiance', true);
  const particle = pass('particle', [0, 3, 4, 5, 6], 'shade'),
    smoke = pass('particle', [0, 3, 4, 5, 6], 'shade', true);
  let width = canvas?.width || 1,
    height = canvas?.height || 1,
    depth: GPUTexture | null,
    context: GPUCanvasContext,
    archive: I76Archive | null,
    world: RoadWorld | null;
  let ox: number,
    oz: number,
    map: ReturnType<typeof field> | null,
    tileX: number,
    tileZ: number,
    details: ReturnType<typeof scatter> | null,
    atlas = new Float32Array(resources[1].size / 4),
    used = 0,
    combat: ReturnType<typeof combatPool> | null,
    mission: number | undefined;
  const cache = new Map(),
    palettes = new Map();
  let stats: Stats;
  function reset() {
    used = 0;
    cache.clear();
    palettes.clear();
    ox = oz = tileX = tileZ = NaN;
    stats = { cachedVoxels: 0, cachedFaces: 0 } as Stats;
    combat = combatPool();
    queue.writeBuffer(resources[4], 0, new Float32Array(poolSize * 16));
  }
  function getMesh(e: HdEntity, modelFor: RenderSettings["modelFor"]) {
    const key = modelFor ? modelFor(e) : e.asset;
    if (cache.has(key)) return cache.get(key);
    const geo = modelFor ? key as GeoModel : archive?.loadGeo(e.asset, world?.paletteRgb);
    if (!geo) {
      cache.set(key, null);
      return null;
    }
    const mesh = bake(geo, archive!, world?.paletteRgb, e.vehicleRootId || e.isPlayerPart || e.flight);
    return uploadMesh(key, mesh);
  }
  function uploadMesh(key: unknown, mesh: VoxelMesh) {
    mesh.start = used / 8;
    mesh.faces = mesh.data!.length / 8;
    if (used + mesh.data!.length > atlas.length) {
      const grown = new Float32Array(Math.max(atlas.length * 2, used + mesh.data!.length));
      grown.set(atlas);
      atlas = grown;
      buffers.delete(resources[1]);
      resources[1].destroy();
      resources[1] = buffer(atlas.byteLength);
      queue.writeBuffer(resources[1], 0, atlas, 0, used);
      model.bindResources();
      caster.bindResources();
    }
    atlas.set(mesh.data!, used);
    queue.writeBuffer(resources[1], used * 4, mesh.data!);
    used += mesh.data!.length;
    delete mesh.data;
    stats.cachedVoxels += mesh.count;
    stats.cachedFaces += mesh.faces;
    cache.set(key, mesh);
    return mesh;
  }
  function render(scene: HdScene, dtSec = 1 / 60, opts: RenderSettings = {}) {
    if (!scene?.camera || scene.active3d === false) return;
    const start = performance.now(),
      dt = Math.min(0.1, Math.max(dtSec, 0));
    if (mission !== scene.missionGen) {
      if (used) reset();
      mission = scene.missionGen;
    }
    const { eye, right, forward, up, fovTanHalf } = scene.camera;
    const player = scene.telemetry?.playerPos;
    if (!(Math.abs(eye[0] - ox - 480) < 120 && Math.abs(eye[2] - oz - 480) < 120)) {
      ox = Math.round(eye[0] / 5) * 5 - 480;
      oz = Math.round(eye[2] / 5) * 5 - 480;
      map = field(world, ox, oz);
      queue.writeBuffer(resources[3], 0, map);
    }
    const flash = combat!.step(scene, dt, world, palettes, queue, resources[4], stats);
    let count = 0,
      faces = 0,
      voxels = 0;
    function place(mesh: VoxelMesh, m: ArrayLike<number>, tint: number) {
      const k = count++ * 16;
      poses.set(
        [m[0], m[1], m[2], faces, m[3], m[4], m[5], mesh.start!, m[6], m[7], m[8], 0, m[9], m[10], m[11], tint],
        k,
      );
      faces += mesh.faces!;
      voxels += mesh.count;
    }
    for (const e of scene.entities) {
      if (e.flight === null || combat!.vfx.cards.has(e) || (e.isCockpit && scene.camera.mode !== 0)) continue;
      if (
        scene.camera.mode === 0 &&
        e.isPlayerPart &&
        !e.isCockpit &&
        /bdy|roof|hood|door|cab|lgt|mir|[fb]wll|chas/i.test(e.asset)
      )
        continue;
      const m = e.xform;
      const d = Math.hypot(m[9] - eye[0], m[10] - eye[1], m[11] - eye[2]);
      if (d > 360 || count >= poses.length / 16) continue;
      const mesh = getMesh(e, opts.modelFor);
      if (!mesh?.faces) continue;
      const root = e.vehicleRootId || e.id;
      if (mesh.colors.length && (!palettes.has(root) || /bdym/i.test(e.asset))) palettes.set(root, mesh.colors);
      place(mesh, m, scene.telemetry?.wrecks?.includes(root) ? 0.32 : 1);
    }
    stats.sceneVoxels = voxels;
    stats.sceneEntities = count;
    const tx = Math.floor(eye[0] / 7),
      tz = Math.floor(eye[2] / 7);
    if (tx !== tileX || tz !== tileZ) {
      tileX = tx;
      tileZ = tz;
      details = scatter(world, map!, ox, oz, tx, tz);
    }
    for (const { kind, matrix } of details!) {
      if (count >= poses.length / 16) break;
      const dx = matrix[9] - eye[0],
        dz = matrix[11] - eye[2];
      if (dx * forward[0] + dz * forward[2] < -12) continue;
      place(cache.get(kind) ?? uploadMesh(kind, desertDetail(kind)), matrix, 1);
    }
    const n = effects(combat!.vfx, fx, stats);
    const b = 1 / (0.75 * (fovTanHalf || 1));
    const preset = opts.lightingPreset;
    const sun =
      preset === 'midnight'
        ? [-0.4, 0.7, 0.55]
        : preset === 'sunset'
          ? [-0.6, 0.39, 0.7]
          : preset === 'golden'
            ? [0.63, 0.64, -0.46]
            : (world?.sky?.sunDir ?? [-0.45, 0.8, 0.36]);
    const sy = Math.max(0.12, sun[1]);
    const length = Math.hypot(sun[0], sy, sun[2]);
    frame.set([
      ...eye,
      dt,
      ...right,
      (b * height) / width,
      ...up,
      b,
      ...forward,
      count,
      sun[0] / length,
      sy / length,
      sun[2] / length,
      +(preset === 'midnight'),
      ox,
      oz,
      +(preset === 'sunset'),
      0,
      ...flash,
      ...(player as number[] ?? [0, 0, 0]),
      +!!player,
    ]);
    queue.writeBuffer(resources[0], 0, frame);
    if (count) queue.writeBuffer(resources[2], 0, poses, 0, count * 16);
    if (n) queue.writeBuffer(stream, 0, fx, 0, n * 16);
    let view = opts.targetView ?? opts.view ?? opts.target;
    if (!view) {
      if (!context) {
        context = canvas.getContext('webgpu')!;
        if (!context) throw Error('No WebGPU canvas context');
        context.configure({ device, format, alphaMode: 'opaque' });
      }
      view = context.getCurrentTexture().createView();
    }
    if (!opts.depthView)
      depth ??= device.createTexture({
        size: [width, height],
        format: depthFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    const encoder = device.createCommandEncoder();
    stats.drawCalls = 0;
    if (stats.debris) {
      const compute = encoder.beginComputePass();
      integrate(compute, 0, poolSize / 64);
      compute.end();
    }
    const attachment = (view: GPUTextureView) => ({ view, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' });
    const sunPass = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: attachment(shadow) });
    caster(sunPass, 6, faces);
    shard(sunPass, 36, stats.poolEnd);
    sunPass.end();
    const main = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: attachment(opts.depthView ?? depth!.createView()),
    });
    sky(main, 3, 1);
    land(main, 18, 4 * 9408);
    model(main, 6, faces);
    particle(main, 36, stats.poolEnd);
    smoke(main, 36, n);
    embers(main, 6, stats.poolEnd);
    flame(main, 6, n);
    main.end();
    queue.submit([encoder.finish()]);
    Object.assign(stats, {
      voxels,
      faces,
      entities: count,
      cachedModels: cache.size,
      particles: n,
      cpuMs: performance.now() - start,
    });
  }
  reset();
  return {
    setAssets(a) {
      archive = a;
      reset();
    },
    setWorld(w) {
      world = w;
      reset();
    },
    resize(w, h) {
      width = Math.max(1, Math.round(w));
      height = Math.max(1, Math.round(h));
      if (canvas) {
        canvas.width = width;
        canvas.height = height;
      }
      depth?.destroy();
      depth = null;
    },
    render,
    getStats: () => ({ ...stats }),
    destroy() {
      for (const b of buffers) b.destroy();
      depth?.destroy();
      sunDepth.destroy();
      cache.clear();
      palettes.clear();
      world = archive = combat = map = details = null;
      atlas = new Float32Array(0);
    },
  };
}
