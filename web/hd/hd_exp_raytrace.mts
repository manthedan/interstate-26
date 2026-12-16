type RenderSettings = NonNullable<Parameters<import('../../types/hd').ExperimentRenderer['render']>[2]>;
import type { I76Archive, GeoModel, HdScene, RoadWorld, ExperimentOptions, RaytraceRenderer } from '../../types/hd';
type Bounds = { lo: number[], hi: number[] }
import { createVfx } from './hd_vfx.mts';

// Each Triangle packs three position/normal pairs (UVs in the W lanes),
// face color/material, and a rectangle in the shared RGBA atlas!.
// Instance rows store the inverse linear map and camera-relative translation.
const axes = [0, 1, 2];
const empty = () => ({ lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] });
function extend<T extends Bounds>(a: T, b: {lo: ArrayLike<number>, hi: ArrayLike<number>}) {
  for (const k of axes) {
    a.lo[k] = Math.min(a.lo[k], b.lo[k]);
    a.hi[k] = Math.max(a.hi[k], b.hi[k]);
  }
  return a;
}
function area({ lo, hi }: Bounds) {
  const x = hi[0] - lo[0],
    y = hi[1] - lo[1],
    z = hi[2] - lo[2];
  return x * y + y * z + z * x;
}
// Preorder nodes with an escape link. Both trees traverse without a
// per-ray stack. A TLAS leaf contains exactly one instance.
function build(items: (Bounds & {data: number[]})[], nodes: number[], data: number[], stride: number): Bounds & {index: number} {
  const index = nodes.length / 12,
    bounds = items.reduce(extend, empty());
  nodes.push(...bounds.lo, 0, ...bounds.hi, 0, 0, 0, 0, 0);
  let left, right;
  if (stride === 16 && items.length > 1) {
    const size = (k: number) => bounds.hi[k] - bounds.lo[k];
    const k = axes.reduce((i, j) => (size(i) > size(j) ? i : j));
    items.sort((a, b) => a.lo[k] + a.hi[k] - b.lo[k] - b.hi[k]);
    left = items.slice(0, items.length >> 1);
    right = items.slice(left.length);
  } else if (items.length > 4) {
    let cost = items.length * area(bounds);
    for (const k of axes) {
      const scale = 8 / (bounds.hi[k] - bounds.lo[k]);
      if (!Number.isFinite(scale)) continue;
      const bin = (a: Bounds) => Math.min(7, Math.floor(((a.lo[k] + a.hi[k]) * 0.5 - bounds.lo[k]) * scale));
      const bins = Array.from({ length: 8 }, () => ({ ...empty(), n: 0 }));
      for (const a of items) extend(bins[bin(a)], a).n++;
      const lo = empty();
      let count = 0;
      for (let i = 0; i < 7; i++) {
        extend(lo, bins[i]);
        count += bins[i].n;
        if (!count || count === items.length) continue;
        const hi = bins.slice(i + 1).reduce(extend, empty());
        const c = area(lo) * count + area(hi) * (items.length - count);
        if (c < cost) {
          cost = c;
          left = items.filter((a) => bin(a) <= i);
          right = items.filter((a) => bin(a) > i);
        }
      }
    }
  }
  if (left) {
    build(left, nodes, data, stride);
    build(right!, nodes, data, stride);
  } else {
    nodes[index * 12 + 7] = data.length / stride;
    nodes[index * 12 + 8] = items.length;
    for (const a of items) data.push(...a.data);
  }
  nodes[index * 12 + 3] = nodes.length / 12;
  return { ...bounds, index };
}

function meshTree(mesh: GeoModel, nodes: number[], triangles: number[], tile: (name: string | null) => number[]) {
  const items = [];
  for (const batch of mesh.batches) {
    const v = batch.vertices;
    const mat = Math.max(
      0,
      ['matte', 'paint', 'chrome', 'glass', 'rubber', 'emissive'].indexOf(batch.materialClass),
    );
    const tex = tile(batch.texName);
    for (let i = 0; i < v.length; i += 36) {
      const box = empty(),
        data = [];
      for (let j = i; j < i + 36; j += 12) {
        const p = v.subarray(j, j + 3);
        extend(box, { lo: p, hi: p });
        data.push(...p, v[j + 6], ...v.subarray(j + 3, j + 6), v[j + 7]);
      }
      data.push(...v.subarray(i + 8, i + 11), mat, ...tex);
      items.push({ ...box, data });
    }
  }
  return items.length ? build(items, nodes, triangles, 32) : null;
}
const cross = (a: ArrayLike<number>, b: ArrayLike<number>) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function instance(tree: Bounds & {index: number}, t: Float64Array | number[], eye: ArrayLike<number>, id: number) {
  const a = t.slice(0, 3),
    b = t.slice(3, 6),
    c = t.slice(6, 9);
  const rows = [cross(b, c), cross(c, a), cross(a, b)],
    det = dot(a, rows[0]);
  if (!(Math.abs(det) > 1e-9)) return null;
  const lo = [],
    hi = [],
    data = [];
  for (const k of axes) {
    const offset = t[9 + k] - eye[k];
    lo[k] = offset - 0.001;
    hi[k] = offset + 0.001;
    for (const j of axes) {
      const l = t[3 * j + k] * tree.lo[j],
        h = t[3 * j + k] * tree.hi[j];
      lo[k] += Math.min(l, h);
      hi[k] += Math.max(l, h);
    }
    data.push(...rows[k].map((x) => x / det), offset);
  }
  return { lo, hi, data: [...data, tree.index, id, 0, 0] };
}
// Cache a 2.56 km square at native TER spacing. The road texture
// interpolates signed cross-track distance, half-width and route mileage.
function ground(device: GPUDevice, world: RoadWorld | null, x: number, z: number) {
  const heights = new Float32Array(512 * 512);
  const roads = new Float32Array(1024 * 1024 * 4);
  for (let j = 0; j < 512; j++)
    for (let i = 0; i < 512; i++)
      heights[j * 512 + i] = world?.terrain?.heightAt(x + (i - 256) * 5, z + (j - 256) * 5) ?? 0;
  for (const { points: p, width } of world?.roads ?? []) {
    let mileage = 0;
    for (let i = 3; i < p.length; i += 3) {
      const a = p[i - 3] - x + 512,
        b = p[i - 1] - z + 512,
        dx = p[i] - p[i - 3],
        dz = p[i + 2] - p[i - 1];
      const len = Math.hypot(dx, dz),
        r = Math.min(100, width / 2 + 3);
      if (!len) continue;
      for (
        let j = Math.max(0, Math.floor(b + Math.min(0, dz) - r));
        j <= Math.min(1023, b + Math.max(0, dz) + r);
        j++
      )
        for (
          let k = Math.max(0, Math.floor(a + Math.min(0, dx) - r));
          k <= Math.min(1023, a + Math.max(0, dx) + r);
          k++
        ) {
          const along = ((k - a) * dx + (j - b) * dz) / len,
            side = ((k - a) * dz - (j - b) * dx) / len;
          const dist = Math.hypot(side, Math.max(0, -along, along - len)),
            q = (j * 1024 + k) * 4;
          if (dist > r || (roads[q + 1] && dist >= roads[q + 3])) continue;
          roads.set([side, r - 3, mileage + along, dist], q);
        }
      mileage += len;
    }
  }
  function upload(data: Float32Array, size: number, format: string) {
    const texture = device.createTexture({
      size: [size, size],
      format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture }, data, { bytesPerRow: data.byteLength / size }, [size, size]);
    return texture;
  }
  return { x, z, height: upload(heights, 512, 'r32float'), road: upload(roads, 1024, 'rgba32float') };
}
// Material indices match meshTree. Terrain reserves 6 (road) and 7 (sand).
const shader = /* wgsl */ `
struct Lamp { pos:vec4f, color:vec4f, axis:vec4f }
struct Frame {
  right:vec4f, up:vec4f, forward:vec4f, eye:vec4f,
  sun:vec4f, info:vec4f, lamps:array<Lamp,16>
}
struct Node { lo:vec3f, escape:f32, hi:vec3f, start:f32, count:vec4f }
struct Instance { a:vec4f, b:vec4f, c:vec4f, info:vec4f }
struct Triangle { a:vec4f, na:vec4f, b:vec4f, nb:vec4f, c:vec4f, nc:vec4f, color:vec4f, tile:vec4f }
struct Hit { t:f32, n:vec3f, rgb:vec3f, mat:i32, car:f32 }
@group(0) @binding(0) var<uniform> u:Frame;
@group(0) @binding(1) var<storage,read> top:array<Node>;
@group(0) @binding(2) var<storage,read> bottom:array<Node>;
@group(0) @binding(3) var<storage,read> objects:array<Instance>;
@group(0) @binding(4) var<storage,read> tris:array<Triangle>;
@group(0) @binding(5) var atlas:texture_2d<f32>;
@group(0) @binding(6) var linearFilter:sampler;
@group(0) @binding(7) var heights:texture_2d<f32>;
@group(0) @binding(8) var roads:texture_2d<f32>;
@group(0) @binding(9) var outputImage:texture_storage_2d<rgba16float,write>;
@group(0) @binding(10) var<storage,read_write> stats:array<atomic<u32>>;
@group(0) @binding(11) var<storage,read_write> history:array<vec4f>;

fn unit(v:vec3f) -> vec3f {return v*inverseSqrt(max(dot(v,v),1e-16));}
fn inv(d:vec3f) -> vec3f {return 1./select(d,vec3f(1e-12),abs(d)<vec3f(1e-12));}
fn box(n:Node,o:vec3f,r:vec3f,t:f32) -> bool {
  let a = (n.lo-o)*r; let b = (n.hi-o)*r;
  let l = min(a,b); let h = max(a,b);
  return max(max(l.x,l.y),max(l.z,0.))<=min(min(h.x,h.y),min(h.z,t));
}

fn hash(p:vec2f) -> f32 {
  var q = fract(p.xyx*vec3f(.1031,.1030,.0973));
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}

fn noise(p:vec2f) -> f32 {
  let i = floor(p); let f = smoothstep(vec2f(0),vec2f(1),fract(p));
  return mix(mix(hash(i),hash(i+vec2f(1,0)),f.x),mix(hash(i+vec2f(0,1)),hash(i+1.),f.x),f.y);
}

fn sampleGrid(tex:texture_2d<f32>,p:vec2f) -> vec4f {
  let a = vec2i(floor(p)); let f = fract(p);
  return mix(mix(textureLoad(tex,a,0),textureLoad(tex,a+vec2i(1,0),0),f.x),
  mix(textureLoad(tex,a+vec2i(0,1),0),textureLoad(tex,a+1,0),f.x),f.y);
}

fn elevation(p:vec2f) -> f32 {
  return sampleGrid(heights,(p+u.eye.xz)*.2+256.).x-u.eye.y;
}
// DDA visits cells in order. Substitute ray(t) into each bilinear
// patch and solve the quadratic for the first downward crossing.
fn terrain(o:vec3f,d:vec3f,limit:f32) -> f32 {
  let origin = (o.xz+u.eye.xz)*.2+256.;
  let v = d.xz*.2;
  let delta = 1./max(abs(v),vec2f(1e-12));
  let stepDir = select(vec2i(-1),vec2i(1),v>=vec2f(0));
  var t = .006;
  var cell = vec2i(floor(origin+t*v));
  var edge = (vec2f(cell)+max(vec2f(stepDir),vec2f(0))-origin)*vec2f(stepDir)*delta;
  for (var i = 0;i<304 && t<limit; i++) {
    let a = textureLoad(heights,cell,0).r;
    let b = textureLoad(heights,cell+vec2i(1,0),0).r-a;
    let c = textureLoad(heights,cell+vec2i(0,1),0).r-a;
    let e = textureLoad(heights,cell+1,0).r-a-b-c;
    let p = origin+t*v-vec2f(cell);
    let gap = o.y+u.eye.y+t*d.y-(a+b*p.x+c*p.y+e*p.x*p.y);
    if (gap<=0.) {return t;}
    let slope = d.y-b*v.x-c*v.y-e*dot(p,v.yx);
    let disc = slope*slope+4.*e*v.x*v.y*gap;
    let end = min(edge.x,edge.y);
    if (disc>=0.) {
      let denom = sqrt(disc)-slope;
      if (denom>0.) {
        let hit = t+2.*gap/denom;
        if (hit<=end) {return min(hit,limit);}
      }
    }
    t = end;
    if (edge.x<edge.y) {edge.x+=delta.x; cell.x+=stepDir.x;}
    else {edge.y+=delta.y; cell.y+=stepDir.y;}
  }
  return limit;
}

fn groundHit(t:f32,p:vec2f) -> Hit {
  let x = vec2f(.4,0);
  let n = unit(vec3f(elevation(p-x)-elevation(p+x),.8,elevation(p-x.yx)-elevation(p+x.yx)));
  let q = p+u.eye.xz+vec2f(.61,1.)*(elevation(p)+u.eye.y)*smoothstep(.01,.29,1.-n.y);
  let road = sampleGrid(roads,p+u.eye.xz+512.);
  let grain = noise(q*58.);
  let s = noise(q*1.8);
  if (n.y>.85 && road.y>1. && road.w<road.y) {
    let lateral = abs(road.x);
    let stripe = min(abs(lateral-.12),abs(lateral-road.y+.42));
    let paint = select(vec3f(1,.57,.07),vec3f(.87,.83,.71),lateral>1.);
    let line = (1.-smoothstep(.05,.092+t*.0006,stripe))*(.55+.45*s);
    let asphalt = vec3f(.065,.067,.074)*(.45+.76*grain+.3*s+.18*sin(lateral*3.));
    return Hit(t,n,mix(asphalt,paint,line),6,0.);
  }
  let rock = mix(vec3f(.51,.265,.11),vec3f(.36,.104,.037),smoothstep(.03,.35,1.-n.y));
  let band = (elevation(p)+u.eye.y)+noise(q*.041)*2.2;
  let ridge = mix(.61,1.24,noise(vec2f(band*.55,q.y*.068)))*(.8+.2*noise(q*.51));
  let strata = mix(.95+.08*sin(band*2.8+noise(q*.45)*2.),ridge,smoothstep(.02,.29,1.-n.y));
  return Hit(t,n,rock*strata*(.46+.22*grain+.36*s+.46*noise(q*.14)),7,0.);
}

fn trace(o:vec3f,d:vec3f,limit:f32,shadow:bool) -> Hit {
  var h = Hit(limit,vec3f(0),vec3f(0),-1,0.);
  let r = inv(d);
  var i = 0u;
  while (i<u32(u.info.x)) {
    let n = top[i];
    if (!box(n,o,r,h.t)) {i = u32(n.escape); continue;}
    i++;
    if (n.count.x==0.) {continue;}
    let obj = objects[u32(n.start)];
    let m = mat3x3f(obj.a.xyz,obj.b.xyz,obj.c.xyz);
    let local = (o-vec3f(obj.a.w,obj.b.w,obj.c.w))*m;
    let ray = d*m;
    let rr = inv(ray);
    var j = u32(obj.info.x);
    let end = u32(bottom[j].escape);
    while (j<end) {
      let b = bottom[j];
      if (!box(b,local,rr,h.t)) {j = u32(b.escape); continue;}
      j++;
      for (var k = u32(b.start);k<u32(b.start+b.count.x);k++) {
        let tri = tris[k];
        let e = tri.b.xyz-tri.a.xyz; let f = tri.c.xyz-tri.a.xyz;
        let v = cross(ray,f); let det = dot(e,v);
        if (abs(det)<1e-8) {continue;}
        let s = local-tri.a.xyz; let x = dot(s,v)/det;
        if (x<0.||x>1.) {continue;}
        let w = cross(s,e); let y = dot(ray,w)/det;
        if (y<0.||x+y>1.) {continue;}
        let t = dot(f,w)/det;
        if (t<.003||t>=h.t) {continue;}
        let z = 1.-x-y;
        var color = tri.color.xyz;
        if (tri.tile.z>0.) {
          let uv = vec2f(tri.a.w,tri.na.w)*z+vec2f(tri.b.w,tri.nb.w)*x+vec2f(tri.c.w,tri.nc.w)*y;
          let coord = tri.tile.xy+.5+fract(uv)*(tri.tile.zw-1.);
          let sampleColor = textureSampleLevel(atlas,linearFilter,coord/vec2f(textureDimensions(atlas)),0.);
          if (sampleColor.a<.48) {continue;}
          color = sampleColor.rgb;
        }
        h.t = t;
        if (shadow) {h.mat = 0; return h;}
        let face = unit(m*cross(e,f));
        let shadingNormal = unit(m*(tri.na.xyz*z+tri.nb.xyz*x+tri.nc.xyz*y));
        var normal = select(face,shadingNormal,abs(dot(face,shadingNormal))>.72);
        normal = select(normal,-normal,dot(normal,d)>0.);
        var mat = i32(tri.color.w);
        if (mat==1 && color.b>color.r*1.26 && color.r<.38) {mat = 3;}
        if ((mat==1||mat==4) && min(color.r,color.b)>.57 && abs(color.r-color.b)<.12) {mat = 2;}
        h = Hit(t,normal,color*color,mat,obj.info.y);
      }
    }
  }
  let t = terrain(o,d,h.t);
  if (t<h.t) {
    if (shadow) {h.mat = 7; return h;}
    return groundHit(t,(o+d*t).xz);
  }
  return h;
}

fn sky(d:vec3f) -> vec3f {
  let day = u.sun.w; let cosSun = max(dot(d,u.sun.xyz),0.);
  let horizon = mix(vec3f(.53,.11,.064),vec3f(1.16,.64,.24),day);
  let zenith = mix(vec3f(.021,.039,.15),vec3f(.045,.195,.56),day);
  let uv = d.xz/(max(.01,d.y)+.09)*vec2f(2.,6.);
  let clouds = smoothstep(.45,.79,noise(uv)*.55+noise(uv*2.4)*.3+noise(uv*7.)*.15);
  var color = mix(horizon,zenith,smoothstep(0.,.58,pow(max(0.,d.y),.7)));
  color+=clouds*vec3f(1.,.59,.39)*(.17+day*.43)*smoothstep(.02,.22,d.y);
  let disc = smoothstep(.99968,.99976,cosSun);
  return color+vec3f(1.,.44,.13)*(day+.42)*(pow(cosSun,14.)*.62+pow(cosSun,280.)*1.6+disc*16.);
}

fn direct(h:Hit,d:vec3f,sun:vec3f,visibility:f32) -> vec3f {
  let light = mix(vec3f(.52,.14,.085),vec3f(3.5,2.32,1.37),u.sun.w);
  let halfV = unit(sun-d);
  let shiny = h.mat>=1 && h.mat<=3;
  let shine = pow(max(0.,dot(h.n,halfV)),select(25.,180.,shiny))*select(.026,2.6,shiny);
  let base = select(h.rgb,h.rgb*.15,h.mat==2||h.mat==3);
  let ambient = mix(vec3f(.065,.088,.25),vec3f(.31,.405,.61),u.sun.w)*(.6+.35*h.n.y);
  return base*ambient+(base+shine)*light*visibility*max(0.,dot(h.n,sun))+select(vec3f(0),vec3f(5.,1.2,.2),h.mat==5);
}
// A small spherical emitter, with a cone for headlights. Integrate the
// visible core and halo along both primary and reflected segments.
fn bulbs(o:vec3f,d:vec3f,t:f32) -> vec3f {
  var color = vec3f(0);
  for (var i = 0;i<i32(u.info.y); i++) {
    let l = u.lamps[i]; let v = l.pos.xyz-o;
    let along = dot(d,v); let radius = l.pos.w;
    if (along<0.||along>t+radius) {continue;}
    let q = v-d*along;
    let r2 = dot(q,q)/(radius*radius);
    let facing = mix(.23,1.,1.-u.sun.w)*select(1.,smoothstep(.0,.65,-dot(d,l.axis.xyz)),l.axis.w>0.);
    color+=l.color.rgb*facing*(exp(-r2*1.8)*5.+.15/(1.+r2*.28));
  }
  return color;
}

fn lamps(h:Hit,p:vec3f,d:vec3f,occlude:bool) -> vec3f {
  var result = vec3f(0);
  for (var i = 0;i<i32(u.info.y); i++) {
    let l = u.lamps[i]; let v = l.pos.xyz-p;
    let dir = unit(v); let cosine = max(dot(h.n,dir),0.);
    let cone = select(1.,smoothstep(.32,.94,-dot(dir,l.axis.xyz)),l.axis.w>0.);
    let power = cone*cosine*l.color.w/(.3+dot(v,v));
    if (power<.002) {continue;}
    if (occlude && trace(p+h.n*.012,dir,length(v)-l.pos.w,true).mat>=0) {continue;}
    let spec = pow(max(0.,dot(h.n,unit(dir-d))),36.)*.42;
    result+=(h.rgb+spec)*power*l.color.rgb;
  }
  return result;
}

fn air(c:vec3f,d:vec3f,t:f32) -> vec3f {
  let haze = mix(vec3f(.46,.105,.06),vec3f(.98,.67,.43),u.sun.w);
  return mix(c,haze*(.8+.25*max(0.,dot(d,u.sun.xyz))),1.-exp(-t*.0022));
}

fn radiance(d:vec3f,seed:vec2f) -> vec4f {
  let h = trace(vec3f(0),d,1050.,false);
  let glow = bulbs(vec3f(0),d,h.t);
  if (h.mat<0) {return vec4f(sky(d)+glow,h.t);}
  let p = d*h.t;
  let start = p+h.n*.009;
  let sun = unit(u.sun.xyz+.038*vec3f(seed-.5,hash(seed)-.5));
  var vis = 0.;
  if (dot(h.n,sun)>0. && trace(start,sun,380.,true).mat<0) {vis = 1.;}
  var color = direct(h,d,sun,vis)+lamps(h,p,d,true);
  if (h.t<70.) {
    // Cosine-weighted hemisphere sample for diffuse interreflection.
    let z = seed.x*2.-1.; let phi = seed.y*6.283185;
    let bounce = unit(h.n+vec3f(cos(phi)*sqrt(1.-z*z),z,sin(phi)*sqrt(1.-z*z)));
    let b = trace(start,bounce,13.,false);
    if (b.mat>=0) {
      let q = start+bounce*b.t;
      let indirect = direct(b,bounce,sun,.76)+lamps(b,q,bounce,false);
      color*=.40+.6*smoothstep(.0,2.,b.t);
      color+=h.rgb*min(indirect,vec3f(2.))*.38;
    } else {color+=h.rgb*sky(bounce)*.12;}
  }
  if ((h.mat>=1 && h.mat<=3)||(h.mat==6 && h.t<50.)) {
    let rd = reflect(d,h.n);
    let refl = trace(start,rd,780.,false);
    var reflected = sky(rd);
    if (refl.mat>=0) {
      let q = start+rd*refl.t;
      reflected = air(direct(refl,rd,sun,1.)+lamps(refl,q,rd,false),rd,refl.t);
      if (h.car>0. && refl.car>0. && h.car!=refl.car && u.info.z>0.) {atomicAdd(&stats[0],1u);}
    }
    reflected+=bulbs(start,rd,refl.t);
    let grazing = pow(clamp(1.+dot(d,h.n),0.,1.),4.);
    var f = .135+.68*grazing;
    if (h.mat==2) {f = .61;}
    if (h.mat==3) {f = .32+.53*grazing;}
    if (h.mat==6) {f = (.019+.11*grazing)*(1.-u.sun.w);}
    if (h.mat==6) {reflected = min(reflected,vec3f(2.));}
    color = mix(color,reflected,f);
  }
  return vec4f(air(color,d,h.t)+glow,h.t);
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) gid:vec3u) {
  let size = textureDimensions(outputImage);
  if (any(gid.xy>=size)) {return;}
  let xy = vec2f(gid.xy); let seed = xy+u.eye.w*vec2f(.73,1.91);
  let jitter = select(vec2f(.5),vec2f(hash(seed+.31),hash(seed+.87)),u.info.w>0.);
  let screen = (xy+jitter)/vec2f(size)*2.-1.;
  let dir = unit(u.forward.xyz+u.right.xyz*(screen.x*u.right.w)-u.up.xyz*(screen.y*u.up.w));
  var c = radiance(dir,vec2f(hash(seed),hash(seed+1.23)));
  if (!all(abs(c)<vec4f(65000.))) {atomicAdd(&stats[1],1u);c = vec4f(1,0,1,0);}
  let index = gid.y*size.x+gid.x;
  if (u.info.w>1.) {c = mix(history[index],c,1./u.info.w);}
  if (u.info.w>0.) {history[index] = c;}
  textureStore(outputImage,vec2i(gid.xy),c);
}
`;

const present = /* wgsl */ `
@group(0) @binding(0) var image:texture_2d<f32>;
override WIDTH:f32;override HEIGHT:f32;
@group(0) @binding(1) var filterLinear:sampler;
@vertex fn vs(@builtin(vertex_index) i:u32) -> @builtin(position) vec4f {
  return vec4f(f32((i<<1u)&2u)*2.-1.,f32(i&2u)*2.-1.,0.,1.);
}
@fragment fn fs(@builtin(position) pos:vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(image));
  let uv = pos.xy/vec2f(WIDTH,HEIGHT);
  let c = textureSampleLevel(image,filterLinear,uv,0.);
  var sum = c.rgb*1.6; var weight = 1.6;
  for (var i = -1;i<=1; i++) {for (var j = -1;j<=1; j++) {
      let t = textureSampleLevel(image,filterLinear,uv+vec2f(f32(i),f32(j))/size,0.);
      let delta = t.rgb-c.rgb;
      let w = 1./(1.+abs(t.a-c.a)*75./max(1.,c.a)+dot(delta,delta)*24.);
      sum+=t.rgb*w; weight+=w;
    }}
  let v = max(sum/weight,vec3f(0));
  return vec4f(pow(clamp(v*(2.51*v+.03)/(v*(2.43*v+.59)+.14),vec3f(0),vec3f(1)),vec3f(.4545)),1.);
}
`;

// opts.scale fixes internal resolution. With opts.dynamicResolution, the
// previous frame interval steers scale. opts.accumulate is for a *stationary*
// scene and camera only; render once without it to reset the sample count.
// Await render(..., {diagnostics:true}) to read this frame's hit counter
// and optional GPU timestamps. Normal gameplay never waits for GPU readback.
export function createRaytraceExperimentRenderer({ device, format, canvas }: ExperimentOptions): RaytraceRenderer {
  const context = canvas.getContext('webgpu');
  if (!context) throw Error('No WebGPU canvas context');
  const ctx = context;
  ctx.configure({ device, format, alphaMode: 'opaque' });
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: shader }), entryPoint: 'main' },
  });
  const display = device.createShaderModule({ code: present });
  const filter = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  const buffers = new Map(),
    stats: Record<string, number> = { frame: 0 };
  const B = GPUBufferUsage,
    T = GPUTextureUsage;
  function buffer(name: string, size: number, usage: number) {
    let b = buffers.get(name);
    if (!b || b.size < size) {
      b?.destroy();
      b = device.createBuffer({ label: name, size, usage });
      buffers.set(name, b);
    }
    return b;
  }
  function upload(name: string, data: ArrayLike<number>, min = 48) {
    const a = new Float32Array(data),
      b = buffer(name, Math.max(min, 2 ** Math.ceil(Math.log2(a.byteLength))), B.STORAGE | B.COPY_DST);
    if (a.length) device.queue.writeBuffer(b, 0, a);
    return b;
  }
  const uniform = buffer('frame', 864, B.UNIFORM | B.COPY_DST);
  const counters = buffer('counts', 8, B.STORAGE | B.COPY_SRC | B.COPY_DST);
  const queries = device.features.has('timestamp-query')
    ? device.createQuerySet({ type: 'timestamp', count: 2 })
    : null;
  const read = buffer('results', 24, B.MAP_READ | B.COPY_DST);
  const vfx = createVfx();
  let archive: I76Archive,
    world: RoadWorld | null,
    terrain: ReturnType<typeof ground> | null,
    atlas: GPUTexture | null,
    output: GPUTexture,
    screen: GPURenderPipeline,
    sw: number,
    sh: number,
    busy = false,
    destroyed = false;
  let sample = 0,
    scale = 0.75,
    tx = 0,
    ty = 0,
    row = 0,
    blas: GPUBuffer | null,
    tri: GPUBuffer | null;
  const nodes: number[] = [],
    triangles: number[] = [],
    models = new Map(),
    tiles = new Map();
  function reset() {
    terrain?.height.destroy();
    terrain?.road.destroy();
    terrain = null;
    atlas?.destroy();
    atlas = null;
    models.clear();
    tiles.clear();
    vfx.clear();
    sample = tx = ty = row = nodes.length = triangles.length = 0;
    blas = tri = null;
  }
  function tile(name: string | null) {
    if (!name) return [0, 0, 0, 0];
    if (tiles.has(name)) return tiles.get(name);
    const image = archive.loadTexture?.(name, world?.paletteRgb);
    if (!image?.rgba) return [0, 0, 0, 0];
    const { width: w, height: h, rgba } = image;
    if (tx + w > atlas!.width) {
      tx = 0;
      ty += row;
      row = 0;
    }
    if (ty + h > atlas!.height || w > atlas!.width) return [0, 0, 0, 0];
    device.queue.writeTexture({ texture: atlas, origin: [tx, ty] }, rgba, { bytesPerRow: w * 4 }, [w, h]);
    const rect = [tx, ty, w, h];
    tx += w;
    row = Math.max(row, h);
    tiles.set(name, rect);
    return rect;
  }
  function bind(pipe: GPUComputePipeline, resources: object[]) {
    return device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: resources.map((r, binding) => ({
        binding,
        resource: r instanceof GPUBuffer ? { buffer: r } : r,
      })),
    });
  }
  function render(scene: HdScene, dtSec = 1 / 60, opts: RenderSettings = {}) {
    if (destroyed || !scene?.camera || scene.active3d === false) return;
    const { eye, right, up, forward, fovTanHalf, mode } = scene.camera;
    const { width, height } = canvas;
    if (opts.dynamicResolution && stats.frame % 12 === 0)
      scale = Math.max(0.5, Math.min(1, scale + (dtSec > 0.026 ? -0.0625 : dtSec < 0.019 ? 0.0625 : 0)));
    const res = Math.min(1, Math.max(0.25, opts.scale ?? (opts.dynamicResolution ? scale : 0.75)));
    const w = Math.max(1, Math.round(width * res)),
      h = Math.max(1, Math.round(height * res));
    if (!screen || sw !== width || sh !== height) {
      sw = width;
      sh = height;
      screen = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: display, entryPoint: 'vs' },
        fragment: {
          module: display,
          entryPoint: 'fs',
          constants: { WIDTH: width, HEIGHT: height },
          targets: [{ format }],
        },
      });
    }
    if (output?.width !== w || output.height !== h) {
      output?.destroy();
      sample = 0;
      output = device.createTexture({
        size: [w, h],
        format: 'rgba16float',
        usage: T.STORAGE_BINDING | T.TEXTURE_BINDING,
      });
    }
    if (!terrain || Math.abs(eye[0] - terrain.x) > 160 || Math.abs(eye[2] - terrain.z) > 160) {
      terrain?.height.destroy();
      terrain?.road.destroy();
      terrain = ground(device, world, Math.round(eye[0] / 160) * 160, Math.round(eye[2] / 160) * 160);
    }
    atlas ??= device.createTexture({
      size: [4096, 4096],
      format: 'rgba8unorm',
      usage: T.COPY_DST | T.TEXTURE_BINDING,
    });
    const items = [],
      lights: number[][] = [],
      cars = new Map();
    const flash = vfx.step(scene, dtSec, world?.terrain);
    const before = nodes.length;
    const day = { midnight: 0, sunset: 0.18, golden: 1 }[opts.lightingPreset as 'midnight' | 'sunset' | 'golden'] ?? 1;
    function lamp(p: ArrayLike<number>, r: number, color: number[], power: number, axis = [0, 0, 0, 0]) {
      const rel = axes.map((k) => p[k] - eye[k]);
      if (Math.hypot(...rel) < 100) lights.push([...rel, r, ...color, power, ...axis]);
    }
    if (flash) lamp([flash.x, flash.y, flash.z], 0.21, [3, 0.97, 0.14], 12);
    for (const { points } of scene.flames ?? []) {
      for (let i = 1; i < points.length; i += 2)
        lamp(points[i], Math.min(0.62, 0.23 + 0.038 * i), [2, 0.43, 0.04], 3);
    }
    for (const b of vfx.explosions) lamp([b.x, b.y, b.z], 0.84, [4, 1, 0.08], 42 * Math.exp(-6 * b.age));
    for (const e of scene.entities) {
      if (e.flight === null || (e.isCockpit && mode !== 0)) continue;
      if (
        mode === 0 &&
        e.isPlayerPart &&
        !e.isCockpit &&
        /bdy|roof|hood|door|cab|lgt|mir|[fb]wll|chas/i.test(e.asset)
      )
        continue;
      const t = e.xform;
      if (/fire|flam|_muz[fs]/.test(e.asset)) lamp(t.slice(9), 0.24, [2, 0.55, 0.05], 5);
      if (vfx.cards.has(e)) {
        continue;
      }
      const key = opts.modelFor ? opts.modelFor(e) : e.asset;
      if (!models.has(key)) {
        const mesh = opts.modelFor ? key as GeoModel : archive?.loadGeo(e.asset, world?.paletteRgb);
        models.set(key, mesh ? meshTree(mesh, nodes, triangles, tile) : null);
      }
      const tree = models.get(key);
      if (!tree) continue;
      const id = e.vehicleRootId || 0;
      if (id && !cars.has(id)) cars.set(id, cars.size + 1);
      const obj = instance(tree, t, eye, cars.get(id) || 0);
      if (obj) items.push(obj);
      if (id && /bdy[fb]\.geo/i.test(e.asset)) {
        const front = /bdyf/i.test(e.asset),
          sign = front ? 1 : -1;
        // Stock bodies bake lenses into the paint texture. Approximate the
        // lens centers from the bounds, allowing for the sloped hatch and nose.
        const slopeBack = /^al/i.test(e.asset);
        const lowNose = /^cm/i.test(e.asset);
        const z = front ? tree.hi[2] - (lowNose ? 0.086 : 0) : tree.lo[2] + (slopeBack ? 0.122 : 0);
        const lift = front ? (lowNose ? -0.067 : 0.035) : slopeBack ? -0.133 : -0.127;
        for (const side of [-1, 1]) {
          const p = axes.map(
            (k) =>
              t[k + 9] +
              t[k] * tree.hi[0] * side * (front ? 0.67 : slopeBack ? 0.59 : 0.51) +
              t[k + 6] * (z + sign * 0.021) +
              t[k + 3] * lift,
          );
          lamp(
            p,
            front ? 0.078 : 0.056,
            front ? [1.48, 1.11, 0.61] : [2.9, 0.016, 0.003],
            (front ? 6 : 2.7) * (1.04 - day),
            [sign * t[6], -0.13, sign * t[8], 1],
          );
        }
      }
    }
    const top: number[] = [],
      instances: number[] = [];
    if (items.length) build(items, top, instances, 16);
    if (!blas || before !== nodes.length) {
      blas = upload('BLAS', nodes);
      tri = upload('triangles', triangles, 128);
    }
    const fov = 0.75 * (fovTanHalf || 1);
    const sun = opts.sunDir ?? [-0.77, 0.12 + day * 0.38, 0.61];
    const frame = new Float32Array(216);
    sample = opts.accumulate ? sample + 1 : 0;
    lights.sort((a, b) => dot(a, a) - dot(b, b));
    frame.set([
      ...right,
      (fov * width) / height,
      ...up,
      fov,
      ...forward,
      0,
      eye[0] - terrain.x,
      eye[1],
      eye[2] - terrain.z,
      ++stats.frame,
      ...sun.map((x) => x / (Math.hypot(...sun) || 1)),
      day,
      top.length / 12,
      Math.min(lights.length, 16),
      +!!opts.diagnostics,
      sample,
    ]);
    for (let i = 0; i < Math.min(lights.length, 16); i++) frame.set(lights[i], 24 + 12 * i);
    device.queue.writeBuffer(uniform, 0, frame);
    const view = output.createView();
    const group = bind(pipeline, [
      uniform,
      upload('TLAS', top),
      blas,
      upload('instances', instances, 64),
      tri,
      atlas!.createView(),
      filter,
      terrain.height.createView(),
      terrain.road.createView(),
      view,
      counters,
      buffer('history', opts.accumulate ? w * h * 16 : 16, B.STORAGE),
    ]);
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(counters);
    const capture = opts.diagnostics && !busy;
    const compute = encoder.beginComputePass(
      capture && queries
        ? { timestampWrites: { querySet: queries, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } }
        : {},
    );
    compute.setPipeline(pipeline);
    compute.setBindGroup(0, group);
    compute.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    compute.end();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(screen);
    pass.setBindGroup(0, bind(screen, [view, filter]));
    pass.draw(3);
    pass.end();
    Object.assign(stats, {
      width: w,
      height: h,
      instances: items.length,
      triangles: triangles.length / 32,
      blasNodes: nodes.length / 12,
      tlasNodes: top.length / 12,
      lights: Math.min(lights.length, 16),
      samples: sample,
    });
    if (capture) {
      encoder.copyBufferToBuffer(counters, 0, read, 0, 8);
      if (queries) {
        const q = buffer('timestamps', 16, B.QUERY_RESOLVE | B.COPY_SRC);
        encoder.resolveQuerySet(queries, 0, 2, q, 0);
        encoder.copyBufferToBuffer(q, 0, read, 8, 16);
      }
    }
    device.queue.submit([encoder.finish()]);
    if (capture) {
      busy = true;
      return read
        .mapAsync(GPUMapMode.READ)
        .then(() => {
          const bytes = read.getMappedRange();
          [stats.carReflectionHits, stats.invalidPixels] = new Uint32Array(bytes, 0, 2);
          if (queries) {
            const [a, b] = new BigUint64Array(bytes, 8);
            stats.computeMs = Number(b - a) / 1e6;
          }
          read.unmap();
        })
        .catch((err: unknown) => {
          if (!destroyed) throw err;
        })
        .finally(() => {
          busy = false;
        });
    }
  }
  return {
    render,
    setAssets(a) {
      reset();
      archive = a;
    },
    setWorld(w) {
      reset();
      world = w;
    },
    resize(w, h) {
      canvas.width = Math.max(1, Math.round(w));
      canvas.height = Math.max(1, Math.round(h));
    },
    getStats() {
      return { ...stats };
    },
    destroy() {
      destroyed = true;
      reset();
      output?.destroy();
      queries?.destroy();
      for (const b of buffers.values()) b.destroy();
      ctx.unconfigure();
    },
  };
}
