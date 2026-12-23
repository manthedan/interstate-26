import type { I76Archive, GeoModel, MapTile, HdEntity, WheelContact, Camera, MissionLighting, RoadRibbon, RenderMesh, DrawGroup, Terrain, RoadWorld, RoadZones, StyleProcessor, Light, HdPack, HdRenderer } from '../../types/hd';
type Sky = typeof fallbackSky & Partial<MissionLighting>;
type Paint = { roughness?: number, metallic?: number, emissive?: number[] };
type Batch = Paint & {
  vertices: Float32Array, indices?: Uint32Array, rearIndices?: Uint32Array, vertexCount?: number,
  airborne?: boolean, count?: number, instances?: Float32Array, half?: number, route?: number[][], surface?: string,
  alphaTest?: boolean, texName?: string | null, embeddedTexture?: object, isVirtualSlot?: boolean,
  pbr?: Paint, faceColorFallback?: boolean
};
interface Texture { t?: WebGLTexture, view?: GPUTextureView, destroy(): void }
interface TextureSet { textures: Texture[], group?: object, mask?: object }
interface Mesh extends RenderMesh {
  vao?: WebGLVertexArrayObject | null, vb?: GPUBuffer, ids?: GPUBuffer, props?: GPUBuffer | null,
  ib?: GPUBuffer | WebGLBuffer, update(data: Float32Array, n: number): void
}
interface Draw {
  mesh: Mesh, texture: TextureSet, offset: number, rearOffset: number | null, kind: number,
  count: number, rearCount: number, instances: number, casts: boolean | 2, alphaTest: boolean,
  road: boolean, rearVisible: boolean, shadowOnly: boolean, animated: boolean
}
interface Source {
  batch: Batch, kind: number, casts: boolean | 2, mask: number, transforms: ArrayLike<number>[],
  soot: number[], hideRear: boolean[], size: number, material: Float32Array
}
interface Group extends DrawGroup {
  kind: number, casts: boolean | 2, dirty: boolean, images: Texture[], indexCount: number, texture: TextureSet,
  items: {source: Source, start: number, unit: number}[]
}
type Backend = Awaited<ReturnType<typeof webgl>> | Awaited<ReturnType<typeof webgpu>>;

import { buildDrivableExclusionZones, buildDrivableMesh, buildRoadRibbons, createRoadSurfaceQuery,
  isDrivableSurface, surfaceLift as roadLift } from './hd_road_surface.mts';
import { isVirtualSlot } from './hd_material_tables.mts';
import { deriveMissionLighting, missionHorizon } from './hd_mission_sky.mts';
import { computeMirrorCamera } from './hd_cockpit_view.mts';
import { createStockEnhancer, wheelPose, STOCK_WGSL } from './hd_stock_enhance.mts';
import { createVoxelExperimentRenderer } from './hd_exp_voxel.mts';
import { createSplatExperimentRenderer } from './hd_exp_splat.mts';
import { createRaytraceExperimentRenderer } from './hd_exp_raytrace.mts';
import { createStylizedPostProcessor, stylizedCamera, STYLIZED_MODES } from './hd_exp_styles.mts';
import { createVfx, FX } from './hd_vfx.mts';
import { createBiome, skidmarks } from './hd_biome.mts';

const SHADOW_ONLY = 2;
const mirrorWidth = 256, mirrorHeight = 64;
const experiments = new Map([
  ['voxel', createVoxelExperimentRenderer],
  ['splat', createSplatExperimentRenderer],
  ['raytrace', createRaytraceExperimentRenderer],
]);

// Both backends consume the same interleaved ParsedGeo layout and uniform block.
// Dynamic offsets are 256-byte aligned. A draw header is followed by the
// occupied portion of a palette (within WebGL2's guaranteed 16 KiB UBO).
// Each vertex selects a primitive's first record, hardware instance ID
// selects its transform. The sun and camera passes read identical records.
const paletteSize = 160, recordSize = 24, headerSize = 96;
const blockBytes = (headerSize + paletteSize * recordSize) * 4;
// Keep native sampler wrap, filtering and mip chains. A bounded set of
// independent textures avoids atlas seams, padding and image resampling.
const units = Array.from({ length: 12 }, (_, i) => i);
const fields = {
  model: 'mat4x4f',
  eye: 'vec4f',
  right: 'vec4f',
  up: 'vec4f',
  forward: 'vec4f',
  lightX: 'vec4f',
  lightY: 'vec4f',
  lightZ: 'vec4f',
  sun: 'vec4f',
  ambient: 'vec4f',
  zenith: 'vec4f',
  horizon: 'vec4f',
  flash: 'vec4f',
  origin: 'vec4f',
  mat: 'vec4f',
  glow: 'vec4f',
  car: 'vec4f',
  lamps: 'vec4f',
  blast: 'vec4f',
  land: 'vec4f',
  cloud: 'vec4f',
};
const stride = 128,
  shadowSize = 2048,
  shadowRadius = 68,
  shadowStep = 2 * shadowRadius / shadowSize;
const classes = [
  'sky',
  'terrain',
  'road',
  'paint',
  'chrome',
  'rubber',
  'glass',
  'emissive',
  'foliage',
  'matte',
  'particles',
  'skidmarks',
  'contact',
];
const roughness = [1, 0.88, 0.64, 0.30, 0.22, 0.96, 0.17, 0.5, 0.82, 0.78, 1, 1, 1];
const metal = [0, 0, 0, 0.05, 0.88, 0, 0.18, 0, 0, 0.06, 0, 0, 0];

// Small common shader dialect. Only function headers, typed locals and vector
// spellings differ here. Entry points and texture operations are native below.
const vertex = `
fn transform(p:vec3f,a:vec4f,b:vec4f,c:vec4f) -> vec3f {
  return a.xyz*p.x+b.xyz*p.y+c.xyz*p.z;
}
fn orient(p:vec3f,spin:vec4f) -> vec3f {
  return vec3f(p.x*spin.x-p.z*spin.y,p.y,p.z*spin.x+p.x*spin.y);
}
fn roll(p:vec3f,spin:vec4f) -> vec3f {
  return vec3f(p.x*spin.z-p.y*spin.w,p.x*spin.w+p.y*spin.z,p.z);
}
fn instanceNormal(n:vec3f,spin:vec4f) -> vec3f {
  if(u.origin.y==2.0){return orient(roll(n,spin),spin);}
  return orient(n/vec3f(1.0,spin.z,1.0),spin);
}
fn instancePoint(p:vec3f,place:vec4f,spin:vec4f) -> vec3f {
  if(u.origin.y==2.0){return place.xyz+orient(roll(p,spin)*place.w,spin);}
  return place.xyz+orient(p*vec3f(1.0,spin.z,1.0),spin)*place.w;
}
fn lightPos(p:vec3f) -> vec3f {
  let q:vec4f = vec4f(p,1.0);
  return vec3f(dot(q,u.lightX),dot(q,u.lightY),dot(q,u.lightZ));
}
// Stretch streaks in world space, with their narrow axis facing the viewer.
fn billboard(p:vec3f,velocity:vec3f,corner:vec2f,data:vec4f) -> vec3f {
  let age:f32 = data.x;
  let tag:f32 = round(data.w);
  var radius:f32 = data.y;
  if(tag==${FX.spark}.0 || tag==${FX.tracer}.0){
    let axis:vec3f = cross(velocity,p-u.eye.xyz);
    let side:vec3f = normalize(axis+u.right.xyz*0.0001);
    var along:f32 = corner.y;
    if(tag==${FX.tracer}.0){along = (along-1.0)*0.5;}
    return p+velocity*along*0.017+side*corner.x*radius;
  }
  if(tag==${FX.ring}.0){
    return p+vec3f(corner.x,0.0,corner.y)*radius*(0.08+age*(1.8-0.9*age));
  }
  if(tag==${FX.fire}.0){radius = radius*(0.31+0.76*smoothstep(0.0,0.21,age)+age*0.55);}
  if(tag<${FX.fire}.0){radius = radius*(0.19+0.81*age);}
  return p+(corner.x*u.right.xyz+corner.y*u.up.xyz)*radius;
}
fn project(p:vec3f) -> vec4f {
  let d:vec3f = p-u.eye.xyz;
  let z:f32 = dot(d,u.forward.xyz);
  return vec4f(dot(d,u.right.xyz)*u.right.w,dot(d,u.up.xyz)*u.up.w,
               (z-0.06)*(3000.0/2999.94),z);
}`;
const film = `fn poster(c:vec3f,xy:vec2f) -> vec3f {
  let luma:f32 = dot(c,vec3f(0.27,0.61,0.12));
  let ink:vec3f = vec3f(0.105,0.062,0.083);
  let dye:vec3f = (mix(vec3f(luma),c,1.29)-vec3f(0.45))*1.11+vec3f(0.49,0.45,0.435);
  let grid:vec2f = fract(vec2f(xy.x+xy.y,xy.x-xy.y)/8.0)-vec2f(0.5);
  let dots:f32 = (1.0-smoothstep(0.09,0.26,length(grid)))*(1.0-smoothstep(0.34,0.83,luma));
  return mix(max(ink*0.67,dye),ink,dots*0.12);
}
fn film(x:vec3f) -> vec3f {
  let v:vec3f = max(x,vec3f(0.0));
  return pow(clamp((v*(2.51*v+vec3f(0.03)))/(v*(2.43*v+vec3f(0.59))+vec3f(0.14)),
                   vec3f(0.0),vec3f(1.0)),vec3f(1.0/2.2));
}
`;
const fragment = `
fn hash(p:vec2f) -> f32 {
  var q:vec3f = fract(p.xyx*0.1031);
  q = q+vec3f(dot(q,q.yzx+vec3f(33.33)));
  return fract((q.x+q.y)*q.z);
}
fn noise(p:vec2f) -> f32 {
  let i:vec2f = floor(p);
  let f:vec2f = fract(p);
  let a:vec2f = f*f*(vec2f(3.0)-2.0*f);
  return mix(mix(hash(i),hash(i+vec2f(1.0,0.0)),a.x),
             mix(hash(i+vec2f(0.0,1.0)),hash(i+vec2f(1.0)),a.x),a.y);
}
fn sky(d:vec3f) -> vec3f {
  let h:f32 = max(d.y,0.0);
  let s:f32 = clamp(dot(d,normalize(-u.lightZ.xyz)),0.0,1.0);
  let gold:vec3f = mix(vec3f(1.0,0.49,0.14),vec3f(1.0,0.205,0.044),u.lamps.w);
  var c:vec3f = mix(u.zenith.rgb,u.horizon.rgb,exp2(-10.0*h));
  if(u.lamps.z>0.5){
    let stars:vec2f = d.xz/(1.0+h)*390.0;
    let seed:f32 = hash(floor(stars));
    let star:f32 = smoothstep(0.974,1.0,seed)*(1.0-smoothstep(0.06,0.29,length(fract(stars)-vec2f(0.5))));
    c = c+vec3f(0.76,0.87,1.0)*star*smoothstep(0.025,0.22,h);
    let cloudUv:vec2f = d.xz/(h+0.12)*2.0+vec2f(u.eye.w*0.012,0.0);
    let cover:f32 = smoothstep(0.42,0.8,noise(cloudUv)*0.7+noise(cloudUv*3.0)*0.3);
    c = mix(c+u.horizon.rgb*cover*0.35,u.cloud.rgb,cover*smoothstep(0.02,0.16,h)*0.85*u.cloud.w);
    let moon:f32 = smoothstep(0.99945,0.99956,s);
    return c+vec3f(0.68,0.82,1.0)*(moon*(1.6+0.54*noise(stars*0.27))+0.19*pow(s,760.0)+0.055*pow(s,82.0));
  }
  c = c+gold*(0.13*exp2(-15.0*h)+0.33*pow(s,22.0)+1.8*pow(s,260.0));
  if(h>0.01){
    let p:vec2f = d.xz/(h+0.09)*vec2f(1.8,2.2)+vec2f(u.eye.w*0.018,0.0);
    let cloud:f32 = noise(p)*0.56+noise(p*2.13)*0.27+noise(p*5.1)*0.12+noise(p*12.0)*0.05;
    let silver:f32 = smoothstep(0.45,0.66,noise(p+vec2f(0.22)));
    let underside:vec3f = mix(vec3f(0.54,0.4,0.36),vec3f(0.95,0.11,0.034),u.lamps.w);
    let styled:vec3f = mix(underside,mix(vec3f(1.6,1.14,0.8),vec3f(0.19,0.054,0.092),u.lamps.w),silver);
    let cloudColor:vec3f = mix(styled,u.cloud.rgb*(0.9+1.1*silver),u.cloud.w);
    c = mix(c,cloudColor+gold*pow(s,18.0),smoothstep(0.54,0.73,cloud)*smoothstep(0.025,0.21,h)*0.8);
    let radial:vec2f = vec2f(dot(d,u.lightX.xyz),dot(d,u.lightY.xyz));
    let shafts:f32 = noise(radial/max(length(radial),0.0001)*8.0+vec2f(u.eye.w*0.015));
    c = c+gold*shafts*pow(s,14.0)*0.085;
  }
  return c+vec3f(9.0,5.2,1.6)*smoothstep(0.99972,0.99983,s);
}
// The color of far land. By moonlight it stays darker than the sky behind it.
fn farRgb() -> vec3f {
  return u.horizon.rgb*(1.0-0.75*step(0.9,u.lamps.z)*u.cloud.w);
}
// The authored ring of distant hills: 6000 m away, one tile per 22.5 degrees,
// with its foot where the ground ends. Land.w is its brightness.
fn hills(d:vec3f,c:vec3f) -> vec3f {
  let v:f32 = (d.y/max(length(d.xz),0.0001)+max(u.eye.y,0.0)/2370.0)*5.126;
  if(u.land.w<=0.0 || v<=0.0 || v>=1.0){return c;}
  let t:vec4f = panorama(vec2f(atan2(d.x,d.z)/6.2831853,v));
  let haze:f32 = 0.16+0.84*exp2(-9.0*v);
  return mix(c,mix(pow(t.rgb,vec3f(2.2))*u.land.w,farRgb(),haze),smoothstep(0.3,0.7,t.a));
}
// Night palettes store the ground almost black. The game brightens it around
// the car, so give moonlight and headlights something to show.
fn nightLift() -> f32 {
  if(u.lamps.z<0.9){return 1.0;}
  return max(1.0,0.024/max(dot(u.land.rgb,vec3f(0.2126,0.7152,0.0722)),0.001));
}
fn visibility(lp:vec3f,n:vec3f,nl:f32) -> f32 {
  let edge:f32 = max(abs(lp.x),abs(lp.y));
  if(edge>=1.0 || lp.z<=0.0 || lp.z>=1.0){return 1.0;}
  // Offset each tap along the receiver plane. A constant bias alone
  // produces dark parallel bands on flat asphalt at low solar elevations.
  let slope:vec2f = vec2f(dot(n,u.lightX.xyz),dot(n,u.lightY.xyz))*${shadowRadius}.0/max(nl,0.055);
  let st:vec2f = (lp.xy*0.5+vec2f(0.5))*${shadowSize}.0;
  let delta:vec2f = vec2f(0.5)-fract(st);
  var total:f32 = 0.0;
  var sum:f32 = 0.0;
  for(var x:i32 = -1;x<=1;x++){
    for(var y:i32 = -1;y<=1;y++){
      let offset:vec2f = delta+vec2f(f32(x),f32(y));
      let tent:vec2f = vec2f(1.5)-abs(offset);
      let weight:f32 = tent.x*tent.y;
      total += weight;
      sum += weight*compareDepth((st+offset)/${shadowSize}.0,
                          lp.z+(dot(slope,offset)*(${shadowStep})-0.025)/720.0);
    }
  }
  return mix(sum/total,1.0,smoothstep(0.88,1.0,edge));
}
fn ggx(r:f32,nh:f32,nl:f32,nv:f32) -> f32 {
  let a:f32 = r*r*r*r;
  let t:f32 = nh*nh*(a-1.0)+1.0;
  let k:f32 = (r+1.0)*(r+1.0)*0.125;
  return a/(12.56637*t*t*mix(nl,1.0,k)*mix(nv,1.0,k));
}
fn shade(p:vec3f,normal:vec3f,uv:vec2f,tint:vec4f,lp:vec3f,texel:vec4f,aa:vec2f,face:vec3f,surface:vec4f,glow:vec4f) -> vec4f {
  let kind:f32 = surface.x;
  if(kind==0.0){
    let ray:vec3f = normalize(u.forward.xyz+p.x*u.right.xyz/u.right.w+p.y*u.up.xyz/u.up.w);
    return vec4f(hills(ray,sky(ray)),1.0);
  }
  if(kind==12.0){
    return vec4f(vec3f(0.003),0.48*(1.0-smoothstep(0.04,1.0,dot(uv,uv))));
  }
  if(kind==11.0){
    let edge:f32 = smoothstep(0.0,0.12,min(uv.x,1.0-uv.x));
    let tread:f32 = noise(uv*vec2f(14.0,28.0));
    return vec4f(tint.rgb,edge*tint.a*(0.68+0.45*tread));
  }
  if(kind==10.0){
    let age:f32 = tint.x;
    let tag:f32 = round(tint.w);
    let r:f32 = length(uv);
    let fade:f32 = 1.0-age;
    let falloff:f32 = max(0.0,1.0-r*r);
    if(tag==${FX.spark}.0 || tag==${FX.tracer}.0){
      let streak:f32 = falloff*falloff;
      return vec4f(vec3f(21.0,6.2,0.38)*streak,streak*sqrt(fade));
    }
    if(tag==${FX.ring}.0){
      let edge:f32 = abs(r-0.91);
      return vec4f(vec3f(5.5,1.18,0.055),(1.0-smoothstep(0.0,0.05,edge))*fade*fade);
    }
    if(tag>=${FX.core}.0 && tag<=${FX.muzzle}.0){
      var hot:f32 = falloff*falloff;
      if(tag==${FX.muzzle}.0){
        let rays:f32 = min(abs(uv.x*uv.y),abs(uv.x*uv.x-uv.y*uv.y));
        hot = falloff*(0.20*falloff+0.80*exp2(-48.0*rays));
        return vec4f(vec3f(3.8,1.75,0.42)*hot,hot*fade*0.85);
      }
      return vec4f(vec3f(15.0,5.8,1.37)*hot,hot*fade);
    }
    let swirl:vec2f = uv*2.2+vec2f(age*1.8,tint.z);
    let billow:f32 = noise(swirl)*0.63+noise(swirl*2.9)*0.26+noise(swirl*7.1)*0.11;
    let density:f32 = (1.0-r)*1.24+0.79*(billow-0.62);
    let comic:bool = u.forward.w>0.5;
    let nearFade:f32 = smoothstep(0.85,2.5,length(p-u.eye.xyz));
    var alpha:f32 = smoothstep(0.08,0.69,density);
    if(comic){alpha = smoothstep(0.23,0.27,density);}
    if(tag==${FX.jet}.0){
      let heat:f32 = smoothstep(0.25,1.05,density+0.2*billow-0.36*age);
      let blue:f32 = (1.0-smoothstep(0.01,0.14,age))*smoothstep(0.48,0.84,heat);
      let fuel:vec3f = mix(vec3f(3.3,0.21,0.012),vec3f(7.5,4.3,0.32),heat*heat);
      return vec4f(mix(fuel,vec3f(0.4,2.6,6.5),blue),alpha*nearFade*(0.78-0.48*age));
    }
    let backlit:f32 = max(0.0,dot(normalize(p-u.eye.xyz),normalize(-u.lightZ.xyz)));
    let light:vec3f = u.ambient.rgb+u.sun.rgb*(0.4+pow(backlit,7.0));
    if(tag==${FX.fire}.0 || tag==${FX.diesel}.0){
      var heat:f32 = clamp(0.91-1.74*age+0.96*(billow-0.5)+0.43*(density-0.5),0.0,1.0);
      if(tag==${FX.diesel}.0){heat = 0.0;}
      var soot:f32 = 0.009+0.063*billow*billow*(1.0+uv.y);
      if(comic){
        heat = floor(heat*5.0+0.25)*0.2;
        soot = floor(soot*38.0)*0.029;
        if(density<0.32){soot = 0.002; heat = 0.0;}
      }
      let smoke:vec3f = vec3f(1.0,0.85,0.82)*soot;
      let flame:vec3f = vec3f(5.6*heat*heat,1.79*pow(heat,5.2),0.28*pow(heat,9.0));
      return vec4f(smoke+flame,alpha*(1.0-smoothstep(0.54,1.0,age))*nearFade);
    }
    if(tag==${FX.trail}.0){
      return vec4f(vec3f(0.37,0.32,0.29)+light*(0.15+0.37*billow),alpha*fade*0.71*nearFade);
    }
    if(tag==${FX.dirt}.0){return vec4f(light*vec3f(0.54,0.19,0.064),alpha*fade*0.75*nearFade);}
    let dust:vec3f = mix(vec3f(0.55,0.33,0.16),vec3f(0.21,0.19,0.17),tag);
    let soft:f32 = smoothstep(-0.31,0.28,uv.y+0.13*billow);
    let ember:vec3f = vec3f(1.2,0.26,0.025)*tag*exp2(-7.0*age);
    return vec4f(light*dust+ember,falloff*falloff*fade*soft*smoothstep(0.02,0.21,age)*(0.085+0.22*billow)*nearFade);
  }
  if(u.glow.w>0.0 && texel.a*tint.a<0.3){discard;}
  let l:vec3f = normalize(-u.lightZ.xyz);
  let v:vec3f = normalize(u.eye.xyz-p);
  var n:vec3f = normalize(normal);
  if(dot(n,v)<0.0){n = -n;}
  let ground:vec2f = p.xz+u.origin.xz;
  let rock:f32 = smoothstep(0.14,0.55,1.0-min(n.y,abs(face.y)));
  var strata:f32 = 0.0;
  var erosion:f32 = 0.0;
  let nearby:f32 = 1.0-smoothstep(14.0,55.0,length(u.eye.xyz-p));
  if(kind==1.0){
    let y:f32 = p.y+noise(ground*0.081)*1.7;
    let w:vec3f = n*n*n*n;
    let weights:vec3f = w/(w.x+w.y+w.z);
    let scale:vec2f = vec2f(0.72,0.145);
    let faults:vec3f = vec3f(noise(vec2f(ground.y,y)*scale),noise(ground*0.53),noise(vec2f(ground.x,y)*scale));
    erosion = dot(weights,faults);
    strata = noise(vec2f(y*0.61,erosion))+0.2*sin(y*4.8+erosion*2.0)+0.08*sin(y*17.0);
    let seam:f32 = 1.0-smoothstep(0.01,0.073,abs(erosion-0.47));
    strata = strata-0.42*seam;
    let cliff:vec3f = vec3f(faults.z-0.5,strata-0.5,faults.x-0.5)*(0.27+seam*0.34);
    let wind:f32 = sin(dot(ground,vec2f(9.0,21.0))+noise(ground*1.7)*4.0);
    let ripple:vec3f = vec3f(wind,0.0,wind*0.53+noise(ground*11.0)-0.5)*0.055*nearby;
    n = normalize(n+mix(ripple,cliff,rock));
  }
  if(kind==2.0){
    let gritNormal:vec2f = vec2f(noise(ground*27.0),noise(ground*32.0))-vec2f(0.5);
    n = normalize(n+vec3f(gritNormal.x,0.0,gritNormal.y)*0.19*nearby);
  }
  let halfway:vec3f = normalize(v+l);
  let nl:f32 = max(dot(n,l),0.0);
  let nv:f32 = max(dot(n,v),0.001);
  let nh:f32 = max(dot(n,halfway),0.0);
  let facing:f32 = dot(face,l);
  let vis:f32 = visibility(lp,face*sign(facing),abs(facing));
  var base:vec3f = pow(max(tint.rgb*texel.rgb,vec3f(0.0)),vec3f(2.2));
  var coverage:f32 = 1.0;
  if(kind==1.0){
    let grain:f32 = noise(ground*6.0)*0.17+noise(ground*0.54)*0.26+noise(ground*0.043)*0.4;

    base = base*mix(vec3f(0.53,0.27,0.105),vec3f(0.36,0.118,0.052)*(0.62+strata*0.67),rock)*(0.59+grain);
    if(surface.w>0.0){
      let sand:vec3f = pow(texel.rgb,vec3f(2.2));
      let dust:f32 = dot(sand,vec3f(0.32,0.54,0.14));
      base = mix(sand,vec3f(dust),0.41)*tint.rgb*(0.46+grain);
      // Replace vertically stretched sand on near-vertical cliffs with
      // sediment bands broken up by world-space erosion.

      let stone:vec3f = u.land.rgb*(0.45+strata*0.54+erosion*0.40);
      base = mix(base*vec3f(0.94,0.89,0.85),stone*tint.rgb,rock);
    }
    base = base*nightLift();
  }
  if(kind==9.0 && u.origin.y==3.0 && (u.origin.w>0.0 || surface.w==3.0)){
    // Loose-surface ribbons carry rut intensity and shoulder fade in tint.
    let grain:f32 = noise(ground*14.0)*0.48+noise(ground*1.6)*0.42;
    let soil:vec3f = pow(texel.rgb,vec3f(2.2));
    base = mix(soil,vec3f(dot(soil,vec3f(0.2126,0.7152,0.0722))),0.2)*1.35*(0.62+grain)*nightLift();
    if(surface.w!=3.0){
      base = base*tint.rgb;
      coverage = tint.a;
    }
  }
  if(kind==9.0 && u.origin.y==1.0){
    let grain:f32 = noise(ground*vec2f(36.0,29.0)+vec2f(p.y*0.45));
    base = base*(0.67+0.59*grain);
  }
  if(kind==2.0){
    let grit:f32 = noise(ground*22.0)*0.54+noise(ground*1.2)*0.32+noise(ground*0.14)*0.45;
    let dist:f32 = abs(uv.x);
    let track:f32 = abs(dist-u.origin.w*0.5);
    base = vec3f(0.055,0.056,0.061)*(0.42+grit-0.16*exp2(-12.0*(track-0.79)*(track-0.79)));
    if(surface.w>0.0){base = base*(vec3f(0.45)+texel.rgb);}
    base = base*(1.0-0.15*exp2(-2.3*track*track));
    let fissure:f32 = abs(noise(ground*0.55+vec2f(noise(ground*4.0)*0.06))-0.47);
    base = base*(1.0-0.69*(1.0-smoothstep(0.003,0.016,fissure))*smoothstep(0.35,0.74,grit)*nearby);
    // Junction tiles use the same asphalt without lane markings or shoulders.
    if(u.origin.w>0.0){
      let dash:f32 = 1.0-smoothstep(2.0-aa.y,2.0+aa.y,abs(fract(uv.y/10.0)*10.0-5.0));
      let chip:f32 = smoothstep(0.15,0.48,noise(ground*24.0));
      let yellow:f32 = (1.0-smoothstep(0.105-aa.x,0.105+aa.x,abs(dist-0.155)))*dash*(0.64+0.36*chip);
      let white:f32 = 1.0-smoothstep(0.08-aa.x,0.08+aa.x,abs(dist-u.origin.w+0.66));
      base = mix(base,vec3f(1.0,0.61,0.012),tint.a*yellow*(0.76+0.22*grit));
      base = mix(base,vec3f(0.45,0.41,0.33),tint.a*white*(0.48+0.17*grit));
      let shoulder:f32 = u.origin.w-dist+0.36*(grit-0.65)-1.4*smoothstep(0.51,0.92,noise(ground*vec2f(0.17,0.44)));
      base = mix(vec3f(0.24,0.135,0.072)*(0.55+grit),base,smoothstep(0.0,0.86,shoulder));
      coverage = smoothstep(0.04,0.58,shoulder);
    }
  }
  let m:f32 = surface.z;
  let f0:vec3f = mix(vec3f(0.04),base,m);
  let fresnel:vec3f = mix(f0,vec3f(1.0),pow(1.0-max(0.0,min(1.0,dot(v,halfway))),5.0));
  var spec:vec3f = fresnel*ggx(surface.y,nh,nl,nv);
  if(kind==1.0){spec = spec*0.18;}
  if(kind==2.0){spec = spec*0.21;}
  let reflection:vec3f = reflect(-v,n);
  let env:vec3f = mix(vec3f(0.14,0.072,0.036),vec3f(0.24,0.30,0.38),
                       smoothstep(-0.25,0.42,reflection.y));
  var shine:vec3f = vec3f(0.0);
  let grazing:f32 = pow(max(0.0,1.0-nv),5.0);
  if(kind==3.0){
    spec = spec+vec3f(0.06*ggx(0.16,nh,nl,nv));
    let flakes:f32 = noise(ground*86.0+vec2f(p.y*70.0));
    spec = spec*(0.8+0.4*flakes)+base*ggx(0.4,nh,nl,nv)*0.08*flakes;
    shine = env*(0.02+0.24*grazing)+mix(vec3f(0.052,0.017,0.004),vec3f(0.02,0.047,0.09),
            smoothstep(-0.35,0.52,n.y))*(0.32+grazing);
  }
  if(kind==4.0){
    shine = env*(vec3f(0.18)+0.76*f0)+vec3f(0.13*exp2(-24.0*abs(reflection.y)));
    spec = min(spec,vec3f(1.2));
  }
  if(kind==6.0){
    base = base*vec3f(0.10,0.16,0.18);
    shine = env*(0.08+0.36*grazing);
  }
  if(kind==5.0){
    var rim:f32 = 0.0;
    if(surface.w==2.0){rim = smoothstep(0.11,0.44,base.g);}
    spec = spec*(0.14+rim);
    shine = env*rim*0.65;
    base = base*(0.48+0.34*rim);
  }
  shine = shine*(1.0-0.82*u.lamps.z-0.36*u.lamps.w);
  var color:vec3f = base*u.ambient.rgb*(0.58+0.42*n.y)*(0.68+0.32*vis)+shine+
      (base*(1.0-m)*0.31831+spec)*u.sun.rgb*(nl*vis*4.2);
  // Preserve the two specular lobes while stepping diffuse illumination.
  if(u.forward.w>0.5){
    let key:f32 = nl*vis;
    let cel:f32 = 0.04+0.29*smoothstep(0.13,0.18,key)+0.38*smoothstep(0.42,0.48,key)+0.34*smoothstep(0.78,0.84,key);
    color = color+base*(1.0-m)*u.sun.rgb*((cel-key)*1.15);
    if(kind==3.0 || kind==8.0 || kind==6.0){
      let rim:f32 = (1.0-smoothstep(0.15,0.26,nv))*(0.42+0.58*max(0.0,n.y));
      color = color+rim*u.sun.rgb*vec3f(0.61,0.42,0.18);
    }
  }
  if(kind==8.0){color = color+base*u.sun.rgb*vec3f(1.0,0.83,0.3)*max(0.0,-dot(n,l))*vis;}
  let offset:vec3f = u.flash.xyz-p;
  color = color+(base+vec3f(0.12))*vec3f(1.0,0.34,0.048)*u.flash.w*
                (0.22+max(dot(n,normalize(offset)),0.0))/(1.0+12.0*dot(offset,offset));
  if(u.blast.w>0.0){
    let delta:vec3f = u.blast.xyz-p;
    let d2:f32 = dot(delta,delta);
    let diffuse:f32 = max(0.0,dot(n,delta)/sqrt(0.01+d2));
    color = color+(base+vec3f(0.14))*vec3f(1.0,0.235,0.022)*u.blast.w*
            (0.23+diffuse)/(1.0+0.17*d2);
  }
  if(u.car.w>0.0 && (kind==1.0 || kind==2.0 || kind==8.0 || kind==9.0)){
    let delta:vec3f = p-u.car.xyz;
    let along:f32 = dot(delta.xz,u.lamps.xy);
    let across:f32 = dot(delta.xz,vec2f(u.lamps.y,-u.lamps.x));
    let ahead:f32 = max(0.0,along-1.94);
    let width:f32 = 0.43+ahead*0.075;
    let height:f32 = (delta.y+ahead*0.047)/(0.73+ahead*0.073);
    let spread:f32 = 0.76+ahead*0.069;
    let left:f32 = (across-spread)/width;
    let right:f32 = (across+spread)/width;
    // The game lights the whole width of the road by moonlight.
    let moonlit:f32 = step(0.9,u.lamps.z);
    let spill:f32 = across/(1.15+ahead*0.27+moonlit*(4.0+ahead*0.4));
    let beams:f32 = (exp2(-left*left)+exp2(-right*right)+(0.19+0.08*moonlit)*exp2(-spill*spill))*exp2(-height*height*1.6)*
      smoothstep(0.0,1.7,ahead)/(1.0+ahead*ahead*0.003);
    let tail:vec2f = vec2f(abs(across)-0.72,along+2.65);
    let bounce:f32 = exp2(-dot(tail,tail)*1.15-abs(delta.y))*smoothstep(2.4,2.95,-along)*smoothstep(0.24,0.7,-delta.y);
    color = color+u.car.w*((base+vec3f(0.035))*vec3f(1.0,0.695,0.36)*beams+
                        vec3f(0.056,0.001,0.0004)*bounce);
  }
  // Some native body atlases bake both lenses into a single paint batch.
  // Restrict emission to rear-facing red texels near the paired lamp centers.
  if(kind==3.0 && surface.w==2.0 && u.car.w>0.0){
    let delta:vec3f = p-u.car.xyz;
    let side:f32 = abs(dot(delta.xz,vec2f(u.lamps.y,-u.lamps.x)));
    let lamp:vec2f = vec2f((side-0.72)*4.6,delta.y*9.0);
    let rear:f32 = smoothstep(1.55,2.05,-dot(delta.xz,u.lamps.xy))*
      smoothstep(0.72,0.92,-dot(n.xz,u.lamps.xy))*(1.0-smoothstep(2.7,3.0,length(delta)));
    color = color+vec3f(4.4,0.023,0.003)*rear*exp2(-dot(lamp,lamp))*
      smoothstep(0.1,0.32,base.r-max(base.g,base.b));
  }
  if(kind==7.0){color = base*5.0;}
  color = color+glow.rgb;
  let range:f32 = max(1.0,u.horizon.w-u.zenith.w);
  var fog:f32 = max(0.0,length(p-u.eye.xyz)-u.zenith.w)/range;
  if(u.origin.y==2.0 && u.origin.w>0.0){fog = fog*0.29;}
  let haze:f32 = exp2(-fog*fog*4.2*exp2(-max(p.y-u.eye.y,0.0)*0.006));
  return vec4f(mix(farRgb(),color,haze),coverage);
}`;

function glsl(src: string) {
  return src
    .replace(
      /fn (\w+)\(([^)]*)\) -> (\w+)/g,
      (_, name: string, args: string, type: string) => type + ' ' + name + '(' + args.replace(/(\w+):(\w+)/g, '$2 $1') + ')',
    )
    .replace(/(?:let|var) (\w+):(\w+)/g, '$2 $1')
    .replaceAll('atan2(', 'atan(')
    .replaceAll('vec4f', 'vec4')
    .replaceAll('vec3f', 'vec3')
    .replaceAll('vec2f', 'vec2')
    .replaceAll('f32', 'float')
    .replaceAll('i32', 'int')
    .replaceAll('mat4x4f', 'mat4');
}

async function webgl(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgl2', { alpha: false, antialias: true });
  if (!context) throw Error('HD rendering requires WebGPU or WebGL2');
  // After a loss the canvas keeps its context, which the browser restores later.
  if (context.isContextLost()) await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('WebGL context was not restored')), 5000);
    canvas.addEventListener('webglcontextrestored', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
  const gl = context;
  const header = `#version 300 es
precision highp float;
struct Instance { vec4 x, y, z, color, mat, glow; };
layout(std140) uniform Draw {
${Object.entries(fields)
  .map(([k, v]) => glsl(v) + ' ' + k + ';')
  .join('\n')}
Instance records[${paletteSize}];
} u;
`;
  const varying = 'struct Vary {vec3 p; vec3 n; vec2 uv; vec4 tint; vec3 lp;};';
  const vs =
    header +
    `
layout(location=0) in vec3 pos;
layout(location=1) in vec3 normal;
layout(location=2) in vec2 uv;
layout(location=3) in vec4 tint;
layout(location=4) in vec4 place;
layout(location=5) in vec4 spin;
layout(location=6) in float slot;
flat out vec4 surface, glow;
${varying} out Vary o;
${glsl(vertex)}
void main(){
  o.p = (u.model*vec4(instancePoint(pos,place,spin),1.0)).xyz;
  if(u.mat.x==10.0) o.p = billboard(o.p,normal,uv,tint);
  o.lp = lightPos(o.p);
  o.n = mat3(u.model)*instanceNormal(normal,spin);
  o.uv = uv;
  o.tint = tint*vec4(vec3(spin.w),1.0);
  if(u.origin.y==2.0) o.tint = tint;
  surface = u.mat;
  glow = u.glow;
  if(u.origin.y==3.0){
    Instance rec = u.records[int(slot)+gl_InstanceID];
    o.p = transform(pos,rec.x,rec.y,rec.z)+vec3(rec.x.w,rec.y.w,rec.z.w);
    o.lp = lightPos(o.p);
    o.n = transform(normal,rec.x,rec.y,rec.z);
    // Native face RGB is a fallback. Keep the instance soot multiplier.
    o.tint = (rec.mat.w==2.0 ? vec4(1.,1.,1.,tint.a) : tint)*rec.color;
    surface = rec.mat;
    glow = rec.glow;
  }
#ifdef SHADOW
  gl_Position = vec4(o.lp,1.0);
#else
  gl_Position = u.mat.x==0.0 ? vec4(pos,1.0) : project(o.p);
#endif
  gl_Position.z = gl_Position.z*2.0-gl_Position.w;
}`;
  // WebGL2 requires constant sampler indices. Derivatives must be taken
  // before branching on the primitive's flat texture selector.
  const sample = `
uniform sampler2D albedo[${units.length}];
vec4 sampleColor(vec2 uv,float slot){
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  switch(int(slot)){
    ${units.map(i => 'case '+i+': return textureGrad(albedo['+i+'],uv,dx,dy);').join('\n')}
    default: return vec4(1.0);
  }
}
vec4 panorama(vec2 uv){return textureLod(albedo[0],uv,0.0);}`;
  const fs =
    header +
    `
${varying} in Vary o;
flat in vec4 surface, glow;
uniform highp sampler2DShadow depthMap;
${sample}
out vec4 pixel;
float compareDepth(vec2 st,float z){return texture(depthMap,vec3(st,z));}
${glsl(film + fragment)}
void main(){
  vec2 uv = o.uv*(u.mat.x==2.0?0.125:1.0);
  if(u.glow.w==2.0){
    vec2 edge = 0.5/vec2(textureSize(albedo[0],0));
    uv = clamp(uv,edge,1.0-edge);
  }
  vec4 texel = sampleColor(uv,glow.w);
  pixel = shade(o.p,o.n,o.uv,o.tint,o.lp,texel,max(fwidth(o.uv)*0.55,vec2(0.001)),normalize(cross(dFdx(o.p),dFdy(o.p))),surface,glow);
  pixel.rgb = film(pixel.rgb);
  if(u.forward.w>0.5) pixel.rgb = poster(pixel.rgb,gl_FragCoord.xy);
}`;
  function program(v: string, f: string) {
    const p = gl.createProgram();
    for (const [type, code] of [
      [gl.VERTEX_SHADER, v],
      [gl.FRAGMENT_SHADER, f],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, code);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s)!);
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p)!);
    gl.uniformBlockBinding(p, gl.getUniformBlockIndex(p, 'Draw'), 0);
    return p;
  }
  const main = program(vs, fs);
  const shadow = program(vs.replace('precision', '#define SHADOW\nprecision'), header + `
${varying} in Vary o;
flat in vec4 glow;
${sample}
void main(){
  if(u.glow.w>0.0 && sampleColor(o.uv,glow.w).a*o.tint.a<0.3) discard;
}`);
  for (const p of [shadow, main]) {
    gl.useProgram(p);
    gl.uniform1iv(gl.getUniformLocation(p, 'albedo[0]'), units);
  }
  gl.uniform1i(gl.getUniformLocation(main, 'depthMap'), units.length);
  const ubo = gl.createBuffer(),
    fbo = gl.createFramebuffer(),
    depth = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + units.length);
  gl.bindTexture(gl.TEXTURE_2D, depth);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, shadowSize, shadowSize);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw Error('Incomplete HD shadow target');
  gl.enable(gl.DEPTH_TEST);
  gl.polygonOffset(-1, -1);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.vertexAttrib4f(4, 0, 0, 0, 1);
  gl.vertexAttrib4f(5, 1, 0, 1, 1);
  let capacity = 0;
  return {
    backend: 'webgl2' as const,
    mesh(data: Float32Array, indices?: Uint32Array, instances?: Float32Array | null, slots?: Float32Array) {
      const vao = gl.createVertexArray(),
        vb = gl.createBuffer(),
        ib = indices && gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      [3, 3, 2, 4].forEach((n, i) => {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, n, gl.FLOAT, false, 48, [0, 12, 24, 32][i]);
      });
      const ids = slots && gl.createBuffer();
      if (ids) {
        gl.bindBuffer(gl.ARRAY_BUFFER, ids);
        gl.bufferData(gl.ARRAY_BUFFER, slots, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(6);
        gl.vertexAttribPointer(6, 1, gl.FLOAT, false, 4, 0);
      }
      const props = instances && gl.createBuffer();
      if (props) {
        gl.bindBuffer(gl.ARRAY_BUFFER, props!);
        gl.bufferData(gl.ARRAY_BUFFER, instances, gl.STATIC_DRAW);
        for (let i = 0; i < 2; i++) {
          gl.enableVertexAttribArray(4 + i);
          gl.vertexAttribPointer(4 + i, 4, gl.FLOAT, false, 32, 16 * i);
          gl.vertexAttribDivisor(4 + i, 1);
        }
      }
      if (ib) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      }
      return {
        vao,
        ib,
        animate(data: Float32Array, n: number) {
          gl.bindBuffer(gl.ARRAY_BUFFER, props!);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n);
        },
        update(a: Float32Array, size: number) {
          gl.bindBuffer(gl.ARRAY_BUFFER, vb);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, a, 0, size);
        },
        destroy() {
          gl.deleteVertexArray(vao);
          gl.deleteBuffer(vb);
          if (props) gl.deleteBuffer(props);
          if (ids) gl.deleteBuffer(ids);
          if (ib) gl.deleteBuffer(ib);
        },
      };
    },
    texture(src: ImageBitmap | MapTile) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      if ('rgba' in src)
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          src.width,
          src.height,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          src.rgba,
        );
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.generateMipmap(gl.TEXTURE_2D);
      return {
        t,
        destroy() {
          gl.deleteTexture(t);
        },
      };
    },
    textureSet(textures: Texture[]) {
      return { textures: textures.slice() };
    },
    frame(data: Float32Array, list: Draw[], count: number, used: number) {
      gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
      if (capacity < data.byteLength)
        gl.bufferData(gl.UNIFORM_BUFFER, (capacity = data.byteLength), gl.DYNAMIC_DRAW);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data, 0, used);
      for (let pass = 0; pass < 2; pass++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, pass ? null : fbo);
        gl.viewport(0, 0, pass ? canvas.width : shadowSize, pass ? canvas.height : shadowSize);
        gl.useProgram(pass ? main : shadow);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        let bound;
        for (let i = 0; i < count; i++) {
          const d = list[i];
          if (pass ? d.shadowOnly : !d.casts) continue;
          gl.bindBufferRange(gl.UNIFORM_BUFFER, 0, ubo, d.offset * 4, blockBytes);
          gl.bindVertexArray(d.mesh.vao!);
          if ((pass || d.alphaTest) && bound !== d.texture) {
            bound = d.texture;
            for (let j = 0; j < bound.textures.length; j++) {
              gl.activeTexture(gl.TEXTURE0 + j);
              gl.bindTexture(gl.TEXTURE_2D, bound.textures[j].t!);
            }
          }
          if (pass) {
            if (d.road) gl.enable(gl.POLYGON_OFFSET_FILL);
            if (d.kind === 0 || d.kind >= 10) gl.depthMask(false);
            if (d.kind >= 10 || d.road) gl.enable(gl.BLEND);
          }
          if (d.mesh.ib) gl.drawElementsInstanced(gl.TRIANGLES, d.count, gl.UNSIGNED_INT, 0, d.instances);
          else gl.drawArraysInstanced(gl.TRIANGLES, 0, d.count, d.instances);
          if (pass && d.road) gl.disable(gl.POLYGON_OFFSET_FILL);
          if (pass && (d.kind === 0 || d.kind >= 10)) gl.depthMask(true);
          if (pass && (d.kind >= 10 || d.road)) gl.disable(gl.BLEND);
        }
      }
      gl.activeTexture(gl.TEXTURE0);
    },
    destroy() {
      gl.deleteProgram(main);
      gl.deleteProgram(shadow);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(depth);
      gl.deleteBuffer(ubo);
    },
  };
}

// Keep bright sources linear through MSAA resolve, extraction and both blur
// axes. Filtering at fractional offsets combines adjacent Gaussian samples.
async function cinema(device: GPUDevice, format: string, target: (width: number, height: number, format: string, samples?: number) => GPUTexture) {
  const module = device.createShaderModule({
    code: `
@group(0) @binding(0) var source:texture_2d<f32>;
@group(0) @binding(1) var filtering:sampler;
@group(0) @binding(2) var halo:texture_2d<f32>;
struct Grade { params:vec4f, comic:f32 }
@group(0) @binding(3) var<uniform> grade:Grade;
@group(0) @binding(4) var depth:texture_depth_multisampled_2d;
struct Screen { @builtin(position) clip:vec4f, @location(0) uv:vec2f }
@vertex fn screen(@builtin(vertex_index) i:u32) -> Screen {
  let p = vec2f(f32((i<<1u)&2u),f32(i&2u));
  return Screen(vec4f(p*2.0-1.0,0.0,1.0),vec2f(p.x,1.0-p.y));
}
fn tap(uv:vec2f) -> vec3f { return textureSampleLevel(source,filtering,uv,0.0).rgb; }
fn bright(c:vec3f) -> vec3f {
  let peak = max(max(c.r,c.g),c.b);
  return min(c,vec3f(20.0))*smoothstep(1.15,2.4,peak)*vec3f(1.0,0.82,0.64);
}
@fragment fn extract(o:Screen) -> @location(0) vec4f {
  let d = 0.5/vec2f(textureDimensions(source));
  let e = vec2f(d.x,-d.y);
  return vec4f((bright(tap(o.uv+d))+bright(tap(o.uv-d))+
                bright(tap(o.uv+e))+bright(tap(o.uv-e)))*0.25,1.0);
}
fn blur(uv:vec2f,axis:vec2f) -> vec4f {
  let d = axis/vec2f(textureDimensions(source));
  var c = tap(uv)*0.133;
  for(var i=0;i<5;i++){
    let x = 1.46+1.95*f32(i);
    c += (tap(uv+d*x)+tap(uv-d*x))*(0.26*exp(-x*x/18.0));
  }
  return vec4f(c,1.0);
}
@fragment fn horizontal(o:Screen) -> @location(0) vec4f { return blur(o.uv,vec2f(1.0,0.0)); }
@fragment fn vertical(o:Screen) -> @location(0) vec4f { return blur(o.uv,vec2f(0.0,1.0)); }
${film}
@fragment fn composite(o:Screen) -> @location(0) vec4f {
  let pixel = 1.0/vec2f(textureDimensions(source));
  let settings = grade.params;
  let t = settings.x;
  let z = textureLoad(depth,vec2i(o.clip.xy),0);
  let distance = 0.06/(1.00002-z);
  let heat = settings.z*smoothstep(34.0,125.0,distance)*
             (1.0-smoothstep(0.02,0.16,abs(o.uv.y-settings.w)));
  let wave = sin(o.uv.x*177.0+t*3.2)*sin(o.uv.y*275.0+t*4.0);
  let uv = o.uv+vec2f(0.0,heat*wave*pixel.y*1.35);
  // Particles attenuate contours behind them without writing depth.
  let surface = textureSampleLevel(source,filtering,uv,0.0);
  var c = surface.rgb;
  if(settings.y>0.0){
    var glow = textureSampleLevel(halo,filtering,uv,0.0).rgb;
    for(var i=1;i<=6;i++){
      let d = vec2f(pixel.x*6.0*f32(i),0.0);
      glow += (textureSampleLevel(halo,filtering,uv+d,0.0).rgb+
               textureSampleLevel(halo,filtering,uv-d,0.0).rgb)*(0.036-0.005*f32(i));
    }
    c += glow*0.24;
  }
  let edge = uv-0.5;
  let grain = fract(52.982*fract(dot(o.clip.xy,vec2f(0.06711,0.00584))+fract(t*11.7)))-0.5;
  let graded = film(c*vec3f(1.035,1.0,0.975)*(1.0-0.5*dot(edge,edge)));
  if(grade.comic>0.5){
    // The second difference of reciprocal depth vanishes on sloped planes.
    // Normalize by the nearest depth and fade remote contours into the haze.
    let p = vec2i(o.clip.xy);
    let hi = vec2i(textureDimensions(depth))-1;
    let dx = vec2i(1,0);
    let dy = vec2i(0,1);
    let a = textureLoad(depth,max(p-dx,vec2i(0)),0);
    let b = textureLoad(depth,min(p+dx,hi),0);
    let d = textureLoad(depth,max(p-dy,vec2i(0)),0);
    let e = textureLoad(depth,min(p+dy,hi),0);
    let near = 1.00002-min(z,min(min(a,b),min(d,e)));
    let bend = max(abs((a-z)+(b-z)),abs((d-z)+(e-z)))/near;
    let line = smoothstep(0.019,0.085,bend)*(0.91-0.75*smoothstep(25.0,210.0,0.06/near));
    return vec4f(mix(poster(graded,o.clip.xy),vec3f(0.082,0.044,0.066),line*surface.a),1.0);
  }
  return vec4f(graded+grain*0.009,1.0);
}`,
  });
  const pipelines = await Promise.all(
    ['extract', 'horizontal', 'vertical', 'composite'].map((entryPoint) =>
      device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module, entryPoint: 'screen' },
        fragment: {
          module,
          entryPoint,
          targets: [{ format: entryPoint === 'composite' ? format : 'rgba16float' }],
        },
      }),
    ),
  );
  const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  const settings = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  let hdr: GPUTexture, ping: GPUTexture, pong: GPUTexture, passes: {pipe: GPURenderPipeline, output: GPUTextureView, group: object}[];
  return {
    resize(w: number, h: number, depth: GPUTexture) {
      for (const texture of [hdr, ping, pong]) texture?.destroy();
      hdr = target(w, h, 'rgba16float', 1);
      const half = () => target(Math.ceil(w / 2), Math.ceil(h / 2), 'rgba16float', 1);
      ping = half();
      pong = half();
      const scene = hdr.createView(),
        a = ping.createView(),
        b = pong.createView();
      passes = pipelines.map((pipe, i) => {
        const resources = [
          [scene, sampler],
          [a, sampler],
          [b, sampler],
          [scene, sampler, a, { buffer: settings }, depth.createView()],
        ][i];
        return {
          pipe,
          output: [a, b, a][i],
          group: device.createBindGroup({
            layout: pipe.getBindGroupLayout(0),
            entries: resources.map((resource, binding) => ({ resource, binding })),
          }),
        };
      });
      return scene;
    },
    finish(encoder: GPUCommandEncoder, screen: GPUTextureView, params: Float32Array, ubo: GPUBuffer) {
      encoder.copyBufferToBuffer(ubo, headerSize * 4, settings, 0, params.byteLength);
      for (let i = params[1] ? 0 : 3; i < passes.length; i++) {
        const { pipe, output, group } = passes[i];
        const pass = encoder.beginRenderPass({
          colorAttachments: [{ view: output ?? screen, loadOp: 'clear', storeOp: 'store' }],
        });
        pass.setPipeline(pipe);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
      }
    },
  };
}

async function webgpu(canvas: HTMLCanvasElement, device: GPUDevice, onLog: (message: string) => void) {
  if (!navigator.gpu) throw Error('WebGPU unavailable');
  const format = navigator.gpu.getPreferredCanvasFormat();
  const module = device.createShaderModule({
    code: `
struct Instance { x:vec4f, y:vec4f, z:vec4f, color:vec4f, mat:vec4f, glow:vec4f }
struct Draw {
${Object.entries(fields)
  .map(([k, v]) => k + ':' + v + ',')
  .join('\n')}
records:array<Instance,${paletteSize}>,
}
@group(0) @binding(0) var<uniform> u:Draw;
@group(1) @binding(0) var depthMap:texture_depth_2d;
@group(1) @binding(1) var comparison:sampler_comparison;
@group(1) @binding(2) var linearSampler:sampler;
${units.map(i => '@group(1) @binding('+(3+i)+') var albedo'+i+':texture_2d<f32>;').join('\n')}
fn sampleColor(uv:vec2f,slot:f32) -> vec4f {
  switch u32(slot) {
    ${units.map(i => 'case '+i+'u: {return textureSampleLevel(albedo'+i+',linearSampler,uv,0.0);}').join('\n')}
    default: {return vec4f(1.0);}
  }
}
fn panorama(uv:vec2f) -> vec4f {return textureSampleLevel(albedo0,linearSampler,uv,0.0);}
struct Vary {
  @builtin(position) clip:vec4f,
  @location(0) p:vec3f, @location(1) n:vec3f, @location(2) uv:vec2f,
  @location(3) tint:vec4f, @location(4) lp:vec3f,
  @location(5) @interpolate(flat) surface:vec4f, @location(6) @interpolate(flat) glow:vec4f
}
${vertex}
fn position(pos:vec3f,place:vec4f,spin:vec4f,slot:f32,id:u32) -> vec3f {
  if(u.origin.y==3.0){
    let rec = u.records[u32(slot)+id];
    return transform(pos,rec.x,rec.y,rec.z)+vec3f(rec.x.w,rec.y.w,rec.z.w);
  }
  return (u.model*vec4f(instancePoint(pos,place,spin),1.0)).xyz;
}
@vertex fn depth(@location(0) pos:vec3f,@location(4) place:vec4f,@location(5) spin:vec4f,
              @location(6) slot:f32,@builtin(instance_index) id:u32) -> @builtin(position) vec4f {
  return vec4f(lightPos(position(pos,place,spin,slot,id)),1.0);
}
struct Mask {
  @builtin(position) clip:vec4f,
  @location(0) uv:vec2f,
  @location(1) alpha:f32, @location(2) @interpolate(flat) tex:f32,
}
@vertex fn maskVS(@location(0) pos:vec3f,@location(2) uv:vec2f,@location(3) tint:vec4f,
                  @location(4) place:vec4f,@location(5) spin:vec4f,
              @location(6) slot:f32,@builtin(instance_index) id:u32) -> Mask {
  var alpha = tint.a;
  var tex = 0.0;
  if(u.origin.y==3.0){
    let rec = u.records[u32(slot)+id];
    alpha *= rec.color.a;
    tex = rec.glow.w;
  }
  return Mask(vec4f(lightPos(position(pos,place,spin,slot,id)),1.0),uv,alpha,tex);
}
@fragment fn maskFS(o:Mask) {
  if(sampleColor(o.uv,o.tex).a*o.alpha<0.3){discard;}
}
@vertex fn vs(@location(0) pos:vec3f,@location(1) normal:vec3f,
              @location(2) uv:vec2f,@location(3) tint:vec4f,
              @location(4) place:vec4f,@location(5) spin:vec4f,
              @location(6) slot:f32,@builtin(instance_index) id:u32) -> Vary {
  var o:Vary;
  o.p = position(pos,place,spin,slot,id);
  if(u.mat.x==10.0){o.p = billboard(o.p,normal,uv,tint);}
  o.lp = lightPos(o.p);
  o.n = (u.model*vec4f(instanceNormal(normal,spin),0.0)).xyz;
  o.uv = uv;
  o.tint = tint*vec4f(vec3f(spin.w),1.0);
  if(u.origin.y==2.0){o.tint = tint;}
  o.surface = u.mat;
  o.glow = u.glow;
  if(u.origin.y==3.0){
    let rec = u.records[u32(slot)+id];
    o.n = transform(normal,rec.x,rec.y,rec.z);
    // Packed lenses use the native color to distinguish red and warm lamps.
    let lens = rec.mat.x==7.0 && rec.mat.z>=2.0;
    o.tint = select(tint,vec4f(1.,1.,1.,tint.a),rec.mat.w==2.0 && !lens)*rec.color;
    o.surface = rec.mat;
    o.glow = rec.glow;
  }
  // The single-pipeline mirror writes depth even for its sky triangle.
  o.clip = select(project(o.p),vec4f(pos.xy,0.999999,1.0),u.mat.x==0.0);
  return o;
}
fn compareDepth(st:vec2f,z:f32) -> f32 {
  return textureSampleCompareLevel(depthMap,comparison,vec2f(st.x,1.0-st.y),z);
}
${fragment}
${film}
// Single-sample rear view. Use the same albedo and per-instance transforms,
// skipping shadow filtering, material relief, bloom and full-screen grading.
@fragment fn rear(o:Vary) -> @location(0) vec4f {
  if(u.mat.x==0.0){
    let d = normalize(u.forward.xyz+o.p.x*u.right.xyz/u.right.w+o.p.y*u.up.xyz/u.up.w);
    return vec4f(film(hills(d,mix(u.horizon.rgb,u.zenith.rgb,smoothstep(0.,.3,d.y)))),1.);
  }
  var uv = o.uv*select(1.,.125,o.surface.x==2.);
  if(o.surface.z>=2.){uv = clamp(select(uv,fract(uv),o.surface.z==3.),vec2f(.004),vec2f(.996))*vec2f(1.,2./3.);}
  let texel = sampleColor(uv,o.glow.w);
  if(u.glow.w>0. && texel.a*o.tint.a<.3){discard;}
  let base = texel.rgb*o.tint.rgb;
  let light = u.ambient.rgb+u.sun.rgb*abs(dot(normalize(o.n),normalize(u.lightZ.xyz)));
  let color = pow(base,vec3f(2.2))*select(light,vec3f(4.),o.surface.x==7.)+o.glow.rgb;
  return vec4f(film(mix(color,farRgb(),smoothstep(40.,500.,length(o.p-u.eye.xyz)))),1.);
}
@fragment fn fs(o:Vary) -> @location(0) vec4f {
  var uv = o.uv*select(1.0,0.125,u.mat.x==2.0);
  if(u.glow.w==2.0){
    let edge = vec2f(0.5)/vec2f(textureDimensions(albedo0,0));
    uv = clamp(uv,edge,vec2f(1.0)-edge);
  }
  ${STOCK_WGSL}
  let texel = sampleColor(uv,o.glow.w);
  return shade(o.p,o.n,o.uv,o.tint,o.lp,texel,max((abs(du)+abs(dv))*0.55,vec2f(0.001)),geom,o.surface,o.glow);
}`,
  });
  const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error');
  if (errors.length) throw Error(errors.map((m) => m.lineNum + ' ' + m.message).join('\n'));
  const uniforms = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: 3, buffer: { hasDynamicOffset: true } }],
  });
  // Never bind the shadow map as a texture while writing its depth.
  const albedos = [
    { binding: 2, visibility: 2, sampler: {} },
    ...units.map(i => ({ binding: 3 + i, visibility: 2, texture: {} })),
  ];
  const cutouts = device.createBindGroupLayout({ entries: albedos });
  const textures = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: 2, texture: { sampleType: 'depth' } },
      { binding: 1, visibility: 2, sampler: { type: 'comparison' } },
      ...albedos,
    ],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [uniforms, textures] });
  const buffers = [
    {
      arrayStride: 48,
      attributes: [3, 3, 2, 4].map((n, i) => ({
        shaderLocation: i,
        format: 'float32x' + n,
        offset: [0, 12, 24, 32][i],
      })),
    },
    {
      arrayStride: 32, stepMode: 'instance',
      attributes: [4, 5].map((shaderLocation, i) => ({ shaderLocation, format: 'float32x4', offset: 16*i })),
    },
    { arrayStride: 4, attributes: [{ shaderLocation: 6, format: 'float32', offset: 0 }] },
  ];
  const blend = {
    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
  };
  const particleBlend = {
    color: blend.color,
    alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha' },
  };
  function pipeline(type: string) {
    const rear = type === 'rear', mask = type === 'mask', sun = type === 'sun' || mask;
    return device.createRenderPipelineAsync({
      layout: sun ? device.createPipelineLayout({ bindGroupLayouts: mask ? [uniforms, cutouts] : [uniforms] }) : layout,
      vertex: { module, entryPoint: mask ? 'maskVS' : sun ? 'depth' : 'vs', buffers },
      fragment: sun
        ? mask ? { module, entryPoint: 'maskFS', targets: [] } : undefined
        : rear ? { module, entryPoint: 'rear', targets: [{ format: 'rgba8unorm' }] }
        : { module, entryPoint: 'fs', targets: [{ format: 'rgba16float', blend: type === 'dust' ? particleBlend : type === 'road' ? blend : undefined }] },
      depthStencil: {
        format: 'depth24plus',
        depthWriteEnabled: type !== 'sky' && type !== 'dust',
        depthCompare: rear ? 'less-equal' : 'less',
        depthBias: type === 'road' ? -1 : 0,
        depthBiasSlopeScale: type === 'road' ? -1 : 0,
      },
      multisample: { count: sun || rear ? 1 : 4 },
    });
  }
  const [shadow, maskedShadow, sky, solid, road, dust, rear] = await Promise.all(
    ['sun', 'mask', 'sky', 'solid', 'road', 'dust', 'rear'].map(pipeline),
  );
  const target = (width: number, height: number, format: string, sampleCount = 4) =>
    device.createTexture({
      size: [width, height],
      format,
      sampleCount,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | (sampleCount === 1 || format === 'depth24plus' ? GPUTextureUsage.TEXTURE_BINDING : 0),
    });
  const map = target(shadowSize, shadowSize, 'depth24plus', 1);
  const depthView = map.createView();
  const comparison = device.createSampler({ compare: 'less-equal' });
  const linear = device.createSampler({
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    minFilter: 'linear',
    magFilter: 'linear',
  });
  function buffer(a: Float32Array | Uint32Array, usage: number) {
    const b = device.createBuffer({ size: a.byteLength, usage, mappedAtCreation: true });
    new (a.constructor as Float32ArrayConstructor | Uint32ArrayConstructor)(b.getMappedRange()).set(a);
    b.unmap();
    return b;
  }
  const defaults = new Float32Array(paletteSize * 8);
  for (let i = 0; i < defaults.length; i += 8) defaults.set([0,0,0,1,1,0,1,1], i);
  const unit = buffer(defaults, GPUBufferUsage.VERTEX);
  const post = await cinema(device, format, target);
  // Claim the canvas only after shader and pipeline creation can no longer
  // fail, leaving it available for the WebGL fallback on older devices.
  const context = canvas.getContext('webgpu');
  if (!context) throw Error('No WebGPU canvas');
  context.configure({ device, format, alphaMode: 'opaque' });
  // Only one readback may be in flight. The HUD keeps the last complete
  // canvas while the GPU is busy, without a synchronous canvas read.
  let mirror: ReturnType<typeof createMirror> & {token?: number | null};
  function createMirror() {
    const width = mirrorWidth, height = mirrorHeight;
    const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d');
    if (!ctx) throw Error('No readback context');
    const image = ctx.createImageData(width, height);
    const color = device.createTexture({ size: [width, height], format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const pixels = device.createBuffer({ size: width * height * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    return {
      view: color.createView(), depth: target(width, height, 'depth24plus', 1).createView(),
      busy: false, source: (null as OffscreenCanvas | null),
      copy(encoder: GPUCommandEncoder) {
        encoder.copyTextureToBuffer({ texture: color }, { buffer: pixels, bytesPerRow: width * 4 }, [width, height]);
      },
      async present(this: {token?: number | null, busy: boolean, source: OffscreenCanvas | null}, token: number) {
        this.busy = true;
        try {
          await pixels.mapAsync(GPUMapMode.READ);
          image.data.set(new Uint8Array(pixels.getMappedRange()));
          pixels.unmap();
          if (this.token === token) {
            ctx.putImageData(image, 0, 0);
            this.source = canvas;
          }
        } catch (error) {
          if (this.token === token) onLog(`Rear view unavailable: ${error}`);
        } finally {
          this.busy = false;
        }
      },
    };
  }
  let stylized: StyleProcessor;
  function trackSubmission() {
    inFlight++;
    const done = () => { inFlight--; };
    device.queue.onSubmittedWorkDone().then(done, done);
  }
  let color: GPUTexture, depth: GPUTexture, colorView: GPUTextureView, cameraDepth: GPUTextureView, sceneView: GPUTextureView, ubo: GPUBuffer, group: object, inFlight = 0;
  const offsets = new Uint32Array(1);
  return {
    backend: 'webgpu' as const, format, trackSubmission,
    isBusy: () => inFlight >= 2,
    mesh(a: Float32Array, indices?: Uint32Array, instances?: Float32Array | null, slots?: Float32Array) {
      const ids = slots && buffer(slots, GPUBufferUsage.VERTEX);
      const props = instances && buffer(instances, GPUBufferUsage.VERTEX);
      const vb = buffer(a, GPUBufferUsage.VERTEX),
        ib = indices && buffer(indices, GPUBufferUsage.INDEX);
      return {
        vb,
        ids,
        props,
        ib,
        update(this: RenderMesh, data: Float32Array, n: number) {
          this.stream = data;
          this.length = n;
        },
        destroy() {
          vb.destroy();
          props?.destroy();
          ids?.destroy();
          ib?.destroy();
        },
      };
    },
    texture(src: ImageBitmap | MapTile) {
      const size = [src.width, src.height];
      const t = device.createTexture({
        size,
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      if ('rgba' in src) device.queue.writeTexture({ texture: t }, src.rgba, { bytesPerRow: src.width * 4 }, size);
      else device.queue.copyExternalImageToTexture({ source: src }, { texture: t }, size);
      return { view: t.createView(), destroy() { t.destroy(); } };
    },
    textureSet(images: Texture[]) {
      const entries = [depthView, comparison, linear, ...units.map(i => (images[i] ?? images[0]).view)]
        .map((resource, binding) => ({ resource, binding }));
      return {
        textures: images.slice(),
        group: device.createBindGroup({ layout: textures, entries }),
        mask: device.createBindGroup({ layout: cutouts, entries: entries.slice(2) }),
      };
    },
    mirrorReady(token: number) {
      mirror ??= createMirror();
      if (mirror.token !== token) {
        mirror.token = token;
        mirror.source = null;
      }
      return !mirror.busy;
    },
    mirrorSource: () => mirror?.source,
    frame(data: Float32Array, list: Draw[], count: number, used: number, params: Float32Array, mode: string, camera: Camera, rearPass: boolean) {
      if (color?.width !== canvas.width || color?.height !== canvas.height) {
        color?.destroy();
        depth?.destroy();
        color = target(canvas.width, canvas.height, 'rgba16float');
        depth = target(canvas.width, canvas.height, 'depth24plus');
        colorView = color.createView();
        cameraDepth = depth.createView();
        sceneView = post.resize(canvas.width, canvas.height, depth);
      }
      if (!ubo || ubo.size < data.byteLength) {
        ubo?.destroy();
        ubo = device.createBuffer({
          size: data.byteLength,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
        });
        group = device.createBindGroup({
          layout: uniforms,
          entries: [{ binding: 0, resource: { buffer: ubo, size: blockBytes } }],
        });
      }
      device.queue.writeBuffer(ubo, 0, data, 0, used);
      const encoder = device.createCommandEncoder();
      for (let pass = 0; pass < (rearPass ? 3 : 2); pass++) {
        const reflecting = pass === 2;
        const render = encoder.beginRenderPass({
          colorAttachments: reflecting ? [{ view: mirror.view, loadOp: 'clear', storeOp: 'store' }] : pass
            ? [
                {
                  view: colorView,
                  resolveTarget: sceneView,
                  loadOp: 'clear',
                  storeOp: 'discard',
                },
              ]
            : [],
          depthStencilAttachment: {
            view: reflecting ? mirror.depth : pass ? cameraDepth : depthView,
            depthClearValue: 1,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
        let last, bound;
        for (let i = 0; i < count; i++) {
          const d = list[i];
          if (pass ? d.shadowOnly : !d.casts) continue;
          if (reflecting && d.rearOffset == null) continue;
          const pipe = reflecting ? rear : !pass
            ? d.alphaTest ? maskedShadow : shadow
            : d.kind === 0
              ? sky
              : d.road
                ? road
                : d.kind >= 10
                  ? dust
                  : solid;
          if (last !== pipe) {
            render.setPipeline((last = pipe));
            bound = null;
          }
          offsets[0] = (reflecting ? d.rearOffset! : d.offset) * 4;
          render.setBindGroup(0, group, offsets, 0, 1);
          if ((pass || d.alphaTest) && bound !== d.texture) {
            bound = d.texture;
            render.setBindGroup(1, pass ? bound.group! : bound.mask!);
          }
          if (d.mesh.stream) render.setVertexBuffer(0, ubo, (d.offset + headerSize) * 4);
          else render.setVertexBuffer(0, d.mesh.vb!);
          if (d.animated) render.setVertexBuffer(1, ubo, (d.offset + headerSize) * 4);
          else render.setVertexBuffer(1, d.mesh.props ?? unit);
          // Non-palette shaders ignore slot, reuse the vertex buffer for it.
          render.setVertexBuffer(2, d.mesh.ids ?? d.mesh.vb!);
          if (d.mesh.ib) {
            render.setIndexBuffer(d.mesh.ib as GPUBuffer, 'uint32');
            if (reflecting && d.rearCount !== d.count) render.drawIndexed(d.rearCount, d.instances, d.count);
            else render.drawIndexed(d.count, d.instances);
          } else render.draw(d.count, d.instances);
        }
        render.end();
      }
      if (rearPass) mirror.copy(encoder);
      const outView = context.getCurrentTexture().createView();
      if (STYLIZED_MODES.includes(mode)) {
        stylized ??= createStylizedPostProcessor({ device, format });
        const { width, height } = canvas;
        stylized.render({ encoder, mode, width, height, outView, colorView: sceneView,
          depthView: cameraDepth, timeSec: params[0], stopMotion: true,
          ...stylizedCamera(camera, width, height) });
      } else {
        post.finish(encoder, outView, params, ubo);
      }
      device.queue.submit([encoder.finish()]);
      if (rearPass) mirror.present(mirror.token!);
      trackSubmission();
    },
    destroy() {
      if (mirror) mirror.token = null;
      stylized?.destroy();
      context.unconfigure();
      device.destroy();
    },
  };
}

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const fallbackSky = {
  zenithRgb: [0.055, 0.23, 0.51],
  horizonRgb: [1, 0.51, 0.22],
  sunDir: [-0.6, 0.42, 0.68],
  sunRgb: [1, 0.78, 0.56],
  ambientRgb: [0.36, 0.35, 0.41],
  fogStart: 90,
  fogEnd: 1700,
};

const skies = {
  golden: {
    sunDir: [-0.38, 0.309, 0.872],
    sunRgb: [1.46, 0.91, 0.44],
    ambientRgb: [0.34, 0.26, 0.27],
    zenithRgb: [0.025, 0.135, 0.34],
    horizonRgb: [1.2, 0.56, 0.155],
  },
  sunset: {
    sunDir: [-0.14, 0.113, 0.984],
    sunRgb: [1.36, 0.35, 0.089],
    ambientRgb: [0.17, 0.105, 0.165],
    zenithRgb: [0.06, 0.022, 0.14],
    horizonRgb: [1.05, 0.153, 0.033],
  },
  midnight: {
    sunDir: [-0.036, 0.26, 0.965],
    sunRgb: [0.073, 0.114, 0.218],
    ambientRgb: [0.036, 0.057, 0.115],
    zenithRgb: [0.001, 0.003, 0.017],
    horizonRgb: [0.027, 0.045, 0.105],
  },
};

function grid(cols: number, rows: number, step = 1) {
  const indices = new Uint32Array(6 * Math.ceil(cols / step) * Math.ceil(rows / step));
  let k = 0;
  for (let j = 0; j < rows; j += step)
    for (let i = 0; i < cols; i += step) {
      const a = j * (cols + 1) + i,
        b = Math.min(j + step, rows) * (cols + 1) + i,
        width = Math.min(step, cols - i);
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = a + width;
      indices[k++] = a + width;
      indices[k++] = b;
      indices[k++] = b + width;
    }
  return indices;
}

function patch(t: Terrain, cx: number, cz: number) {
  const { patchDim: n, sampleStep: s, patchSize: size, gridDim: g, zone } = t;
  const ox = cx * size,
    oz = cz * size;
  const present = (x: number, z: number) => x >= 0 && z >= 0 && x < g && z < g && zone[z * g + x] !== 255;
  const cols = present(cx + 1, cz) ? n : n - 1,
    rows = present(cx, cz + 1) ? n : n - 1;
  const vertices = new Float32Array((cols + 1) * (rows + 1) * 12);
  let k = 0;
  for (let j = 0; j <= rows; j++)
    for (let i = 0; i <= cols; i++) {
      const x = ox + i * s,
        z = oz + j * s,
        y = t.heightAt(x, z);
      const a = t.heightAt(x - s, z),
        b = t.heightAt(x + s, z),
        c = t.heightAt(x, z - s),
        d = t.heightAt(x, z + s);
      const dx = a - b,
        dz = c - d,
        inv = 1 / Math.hypot(dx, 2 * s, dz);
      const ao = Math.max(0.56, 1 - Math.max(0, a + b + c + d - 4 * y) * 0.025);
      vertices[k++] = i * s;
      vertices[k++] = y;
      vertices[k++] = j * s;
      vertices[k++] = dx * inv;
      vertices[k++] = 2 * s * inv;
      vertices[k++] = dz * inv;
      vertices[k++] = x / 32;
      vertices[k++] = z / 32;
      vertices[k++] = ao;
      vertices[k++] = ao;
      vertices[k++] = ao;
      vertices[k++] = 1;
    }
  const indices = grid(cols, rows);
  const missingCorner = cols === n && rows === n && !present(cx + 1, cz + 1);
  return {
    vertices,
    rearIndices: grid(cols, rows, 4),
    indices: missingCorner ? indices.subarray(0, -6) : indices,
    xform: [1, 0, 0, 0, 1, 0, 0, 0, 1, ox, 0, oz],
  };
}

// The road ribbon rides above the heightfield. Keep ground effects clear
// of both surfaces without changing the guest pose or snapping airborne drops.
function groundPose(t: number[] | Float64Array, terrain: Terrain | null | undefined) {
  if (!terrain) return t;
  const x = t[9], z = t[11], floor = terrain.heightAt(x, z);
  if (!Number.isFinite(floor) || t[10] > floor + 0.2) return t;
  const pose = t.slice();
  pose[10] = Math.max(t[10], floor + roadLift + 0.045);
  // Follow the local grade along the object's own horizontal axes.
  for (const i of [0, 6]) {
    const dx = t[i], dz = t[i+2];
    const slope = (terrain.heightAt(x+dx,z+dz) - terrain.heightAt(x-dx,z-dz)) / 2;
    if (Number.isFinite(slope)) pose[i+1] = slope;
  }
  return pose;
}

// Scatter low-relief custom caltrops across the attachment footprint.
// Leave full-height custom replacements alone.
function caltropField(t: number[] | Float64Array, bounds: GeoModel["bounds"], terrain: Terrain | null | undefined) {
  // A zero-height stock GEO already depicts the whole field.
  const relief = bounds && bounds.max[1] - bounds.min[1];
  if (!(relief > 0 && relief <= 0.002)) return null;
  const poses = [];
  for (let i = 0; i < 13; i++) {
    const a = i * 2.4, radius = Math.sqrt(i) * 0.49;
    const c = Math.cos(a), s = Math.sin(a), pose = t.slice();
    for (let j = 0; j < 3; j++) {
      const x = c*t[j] + s*t[j+6], z = c*t[j+6] - s*t[j];
      pose[9+j] += radius*x;
      pose[j] = x * 0.095;
      pose[j+6] = z * 0.095;
      pose[j+3] *= 0.2 / relief;
    }
    const floor = terrain?.heightAt(pose[9], pose[11]);
    pose[10] = (Number.isFinite(floor) ? floor! + roadLift : pose[10]) + 0.105;
    poses.push(pose);
  }
  return poses;
}

// In full HD, gently lower the steep F2 camera around its subject to reveal
// the horizon and rear tires, smoothly clamping above terrain with zero snap.
function chaseView(camera: Camera, player: ArrayLike<number> | null, terrain: Terrain | null | undefined, dt = 0.016, state: {chasePitch: number} | null = null) {
  if (camera.mode !== 7 || !player) {
    if (state) state.chasePitch = 0;
    return camera;
  }
  const { eye, forward, up } = camera;
  const rawPitch = Math.max(0, Math.min(0.24, Math.asin(Math.min(1, Math.max(-1, -forward[1]))) - 0.22));
  const alpha = 1 - Math.exp(-Math.min(0.1, Math.max(0.001, dt)) * 10);
  const prev = state ? state.chasePitch : rawPitch;
  const pitch = prev + (rawPitch - prev) * alpha;
  if (state) state.chasePitch = pitch;
  if (pitch < 0.002) return camera;
  const c = Math.cos(pitch), s = Math.sin(pitch);
  const f = forward.map((v, i) => c * v + s * up[i]);
  const u = up.map((v, i) => c * v - s * forward[i]);
  const delta = eye.map((v, i) => v - player[i]);
  const dot = (axis: number[]) => axis.reduce((sum, v, i) => sum + v * delta[i], 0);
  const depth = dot(forward), height = dot(up);
  const pos = eye.map((v, i) => v + depth * (f[i] - forward[i]) + height * (u[i] - up[i]));
  if (terrain) {
    const floor = terrain.heightAt(pos[0], pos[2]) + 1.15;
    if (pos[1] < floor) {
      pos[1] = floor;
      // Re-aim smoothly toward the car instead of snapping back to the raw high eye.
      const tx = player[0] - pos[0], ty = player[1] + 1.1 - pos[1], tz = player[2] - pos[2];
      const len = Math.hypot(tx, ty, tz) || 1;
      const nf = [tx / len, ty / len, tz / len];
      // Orthonormalize up against new forward via Gram-Schmidt (preserves handedness & roll).
      const duf = u[0] * nf[0] + u[1] * nf[1] + u[2] * nf[2];
      const ux = u[0] - duf * nf[0], uy = u[1] - duf * nf[1], uz = u[2] - duf * nf[2];
      const ulen = Math.hypot(ux, uy, uz) || 1;
      return { ...camera, eye: pos, forward: nf, up: [ux / ulen, uy / ulen, uz / ulen] };
    }
  }
  return { ...camera, eye: pos, forward: f, up: u };
}

// Offsets are in floats, in fields order above. The fourth component of
// each camera axis holds its focal scale, and sky colors carry fog distances.
// Light X/Y are orthographic clip coordinates, Z is depth in [0, 1].
function cameraBlock(a: Float32Array, camera: Camera, sky: Sky, time: number, w: number, h: number, ox: number, oz: number, muzzle?: Light | null) {
  const { eye: e, right, up, forward, fovTanHalf } = camera;
  const b = 1 / (0.75 * (fovTanHalf > 0 ? fovTanHalf : 1));
  a[16] = e[0] - ox;
  a[17] = e[1];
  a[18] = e[2] - oz;
  a[19] = time;
  a.set(right, 20);
  a[23] = (b * h) / w;
  a.set(up, 24);
  a[27] = b;
  a.set(forward, 28);
  const [x, y, z] = sky.sunDir,
    length = Math.hypot(x, y, z) || 1,
    horizontal = Math.hypot(x, z);
  const rx = horizontal ? z / horizontal : 1,
    rz = horizontal ? -x / horizontal : 0;
  // Snap in absolute light space before subtracting the floating origin.
  function axis(k: number, i: number, j: number, l: number) {
    const center = Math.round((e[0] * i + e[1] * j + e[2] * l) / shadowStep) * shadowStep;
    a[k] = i / shadowRadius;
    a[k + 1] = j / shadowRadius;
    a[k + 2] = l / shadowRadius;
    a[k + 3] = (ox * i + oz * l - center) / shadowRadius;
  }
  axis(32, rx, 0, rz);
  axis(36, (y * rz) / length, horizontal / length, (-y * rx) / length);
  a[40] = -x / length / 720;
  a[41] = -y / length / 720;
  a[42] = -z / length / 720;
  a[43] = 0.5 - a[40] * a[16] - a[41] * a[17] - a[42] * a[18];
  a.set(sky.sunRgb, 44);
  a.set(sky.ambientRgb, 48);
  a.set(sky.zenithRgb, 52);
  a[55] = sky.fogStart;
  a.set(sky.horizonRgb, 56);
  a[59] = sky.fogEnd;
  a[63] = 0;
  if (muzzle) {
    const cockpit = camera.mode === 0;
    a[60] = muzzle.x - ox;
    a[61] = muzzle.y;
    a[62] = muzzle.z - oz;
    a[63] = cockpit ? 0.55 + 0.18 * Math.sin(time * 86) : 3 + Math.sin(time * 86);
  }
  a[64] = ox;
  a[66] = oz;
}

export async function createHdRenderer(canvas: HTMLCanvasElement, { preferWebGpu = true, onLog = () => {} }: {preferWebGpu?: boolean, onLog?(message: string): void} = {}): Promise<HdRenderer> {
  let backend: Backend | undefined, device: GPUDevice | undefined;
  if (preferWebGpu && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        device = await adapter.requestDevice();
        backend = await webgpu(canvas, device, onLog);
      }
    } catch (error) {
      device?.destroy();
      onLog(`WebGPU unavailable, trying WebGL2: ${error}`);
    }
  }
  const api = backend ?? await webgl(canvas);
  // Settles when this renderer can no longer draw, including after destroy().
  const lost = backend
    ? device!.lost.then(info => info.message || info.reason)
    : new Promise<string>(resolve => canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault(); // Without this the browser never restores the context.
      resolve('WebGL context lost');
    }, { once: true }));
  const white = api.texture({ width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]) });
  const plain = api.textureSet([white]);
  const triangle = new Float32Array(36);
  triangle[0] = -1;
  triangle[1] = -1;
  triangle[12] = 3;
  triangle[13] = -1;
  triangle[24] = -1;
  triangle[25] = 3;
  const skyMesh = api.mesh(triangle),
    vfx = createVfx(),
    marks = skidmarks(),
    markMesh = api.mesh(marks.vertices),
    contacts = new Float32Array(72 * 64),
    contactMesh = api.mesh(contacts),
    particleMesh = api.mesh(vfx.vertices);
  const enhancer = createStockEnhancer({ packed: api.backend === 'webgpu' });
  const enhanced = new Map(), renderers = new Map();
  const models = new Map(),
    images = new Map(),
    textures = new Map(),
    meshes = new Map(),
    vegetation = new Map(),
    patches = new Map();
  let biome: ReturnType<typeof createBiome> | null, zones: RoadZones | null, surfaceQuery: ReturnType<typeof createRoadSurfaceQuery> | null, cameraMode = 'modern';
  const drivable = new Map(), bindings = new Map();
  const stats = {
    backend: api.backend,
    width: canvas.width,
    height: canvas.height,
    lightingPreset: 'mission',
    style: 'cinema',
    livingProps: 0,
    biomeProps: 0,
    skidSegments: 0,
    activeExplosions: 0,
    vfxParticles: 0,
    bloomEnabled: api.backend === 'webgpu',
    drawCalls: 0,
    shadowDrawCalls: 0,
    instancedDraws: 0,
    instances: 0,
    triangles: 0,
    entities: 0,
    cachedMeshes: 0,
    glbOverrides: 0,
    fps: 0,
  } as ReturnType<HdRenderer['getStats']> & {
    livingProps: number, biomeProps: number, skidSegments: number, bloomEnabled: boolean, shadowDrawCalls: number,
    instancedDraws: number, instances: number, cachedMeshes: number, lastCameraEye: number[], cameraMode: number,
    playerWheels: number, fleetMode: string, enhancedParts: number, customModels: number, enhancedMeshes: number,
    nightFactor: number, headlightBoost: number, glbOverrides: number
  };
  const draws: Draw[] = [],
    params = new Float32Array(5),
    origin = identity.slice(),
    sources = new Map(),
    groups = new Map(),
    ribbons = new Map(),
    active: Source[] = [],
    buckets: Group[] = [],
    embedded = new Map(),
    frame = new Float32Array(stride),
    chaseState = { chasePitch: 0 };
  let uniforms = new Float32Array(stride * 256),
    count = 0, used = 0, serial = 0,
    ox = 0,
    oz = 0,
    previous: number;
  const frameTimes: number[] = [];
  let hills: MapTile | null = null, hillSet: TextureSet | undefined;
  let archive: I76Archive,
    pack: (HdPack & {modelTags?(entities: HdEntity[]): Map<number, string>}) | undefined,
    world: RoadWorld | null,
    sky: Sky = fallbackSky,
    lighting: Record<string, Sky> = {},
    roads: RoadRibbon[] = [],
    generation = 0;
  function clearAssets() {
    generation++;
    chaseState.chasePitch = 0;
    for (const m of meshes.values()) m.destroy();
    for (const t of textures.values()) t?.destroy();
    drivable.clear();
    bindings.clear();
    meshes.clear();
    textures.clear();
    models.clear();
    enhanced.clear();
    images.clear();
    vegetation.clear();
    patches.clear();
    draws.length = active.length = buckets.length = 0;
    sources.clear();
    groups.clear();
    ribbons.clear();
    embedded.clear();
  }
  function stockModel(asset: string) {
    if (!models.has(asset)) models.set(asset, archive?.loadGeo(asset, world?.paletteRgb));
    return models.get(asset);
  }

  // Register split panels in a single vehicle's coordinate system. A second
  // instance, a new damage panel or a fleet toggle can reuse every known part.
  function prepareVehicles(entities: HdEntity[]) {
    const vehicles = new Map();
    for (const e of entities) {
      if (!e.vehicleRootId || e.isCockpit || e.flight !== undefined || enhanced.has(e.asset)) continue;
      let parts = vehicles.get(e.vehicleRootId);
      if (!parts) vehicles.set(e.vehicleRootId, parts = []);
      parts.push(e);
    }
    for (const parts of vehicles.values()) {
      const raw = new Map();
      for (const { asset } of parts) {
        if (enhanced.has(asset) || raw.has(asset)) continue;
        const model = stockModel(asset);
        if (!model) continue;
        raw.set(asset, model);
      }
      if (!raw.size) continue;
      for (const [key, model] of enhancer.enhanceVehicle(raw, null, parts)) enhanced.set(key, model);
    }
  }

  function imageFor(name: string | null | undefined) {
    if (!images.has(name)) images.set(name, archive?.loadTexture?.(name!, world?.paletteRgb));
    return images.get(name);
  }

  function material(e: HdEntity, b: GeoModel["batches"][number] & Batch, enhance: boolean) {
    const raw = b.rawTexName ?? b.texName;
    if (!raw || b.embeddedTexture) return b;
    const state = e.matState;
    const slot = state?.slots?.[raw];
    const frame = (b.tmtName || b.isVirtualSlot || isVirtualSlot(raw) || /\.tmt$/i.test(raw)) ?
      archive?.resolveMaterialFrame?.(e.asset, raw, {
        vcfName: state?.vcfName, vtfName: state?.vtfName, scheme: state?.scheme,
        row: slot?.tmtRow ?? state?.tmtRow, frame: slot?.tmtFrame ?? state?.tmtFrame,
        damageTier: state?.damageTier,
      }) : undefined;
    if (!frame && !enhance) return b;
    const texName = frame?.texName ?? b.texName;
    let variants = bindings.get(b);
    if (!variants) bindings.set(b, variants = new Map());
    if (variants.has(texName)) return variants.get(texName);
    let view = { ...b, texName, alphaTest: b.alphaTest || !!frame?.isTransparent };
    // Animated lamps use their authored two-sided RGB, not the procedural
    // warm/red lens shader. Keep the unlit phase non-emissive.
    if (/^cp\d\dlb[fb]/i.test(texName!)) view.materialClass = frame?.isEmissive ? 'emissive' : 'matte';
    else if (enhance && !pack?.getTextureOverride?.(texName!))
      view = enhancer.bindTexture(view, imageFor(texName));
    variants.set(texName, view);
    return view;
  }

  function texture(name: string | null | undefined, source?: object) {
    let image = name && pack?.getTextureOverride?.(name);
    if (!image) image = source;
    if (!image && name) image = imageFor(name);
    if (!image) return white;
    image = images.get(image) ?? image;
    if (textures.has(image)) return textures.get(image) || white;
    const bytes =
      image.bytes ?? image.data ?? (ArrayBuffer.isView(image) || image instanceof ArrayBuffer ? image : null);
    if (bytes && !image.rgba) {
      // External GLBs embed the same finishes independently. Verify every
      // byte before sharing a decoded texture (and hence a draw bucket).
      const data = new Uint8Array(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength);
      let variants = embedded.get(data.length);
      if (!variants) embedded.set(data.length, variants = []);
      for (const v of variants) {
        if (v.image === image) break;
        if (data.every((b, i) => b === v.data[i])) {
          images.set(image, v.image);
          return textures.get(v.image) || white;
        }
      }
      variants.push({ data, image });
      const token = generation;
      textures.set(image, null);
      createImageBitmap(new Blob([bytes], { type: image.mimeType || '' }))
        .then((bitmap) => {
          if (token === generation) textures.set(image, api.texture(bitmap));
          bitmap.close();
        })
        .catch((error: unknown) => onLog(`Cannot decode HD texture ${name}: ${error}`));
      return white;
    }
    const resource = api.texture(image.bitmap ?? image);
    textures.set(image, resource);
    return resource;
  }
  function draw(batch: Batch | null, kind: number, t: number[], casts: boolean | 2 = true, mesh: Mesh | null = null, n = 0, group: Group | null = null) {
    const animated = !group && !!batch?.instances && batch.count != null;
    if (!mesh) {
      mesh = meshes.get(batch);
      if (!mesh) {
        if (!batch!.vertices.length) return;
        const props = animated && api.backend === 'webgpu' ? null : batch!.instances;
        meshes.set(batch, (mesh = api.mesh(batch!.vertices, batch!.indices, props)));
      }
      n = batch!.indices?.length ?? batch!.vertexCount ?? batch!.vertices.length / 12;
    }
    if (!mesh) return;
    const d = (draws[count++] ??= {} as Draw);
    d.kind = kind;
    d.road = kind === 2 || !!group?.half;
    d.rearOffset = null;
    // Only the sky and groups containing rear-visible records participate.
    d.rearVisible = kind === 0;
    d.casts = casts;
    d.shadowOnly = casts === SHADOW_ONLY;
    d.mesh = mesh;
    d.count = n;
    d.rearCount = group?.rearCount || n;
    d.animated = animated;
    d.instances = group ? group.instances : animated ? batch.count! : batch?.instances ? batch.instances.length / 8 : 1;
    d.texture = group ? group.texture : plain;
    d.alphaTest = group ? group.alphaTest : batch?.alphaTest ?? (kind === 8);
    const k = used;
    d.offset = k;
    const extra = group ? group.size * d.instances * recordSize : animated ? batch.instances!.length : mesh.length ?? 0;
    used += Math.max(stride, (headerSize + extra + 63) & ~63);
    if (used + blockBytes / 4 > uniforms.length) {
      const old = uniforms;
      uniforms = new Float32Array(Math.max(old.length * 2, used + blockBytes / 4));
      uniforms.set(old);
    }
    const a = uniforms;
    a.set(frame, k);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) a[k + j * 4 + i] = t[j * 3 + i];
    a[k + 12] = t[9] - (kind === 0 || kind >= 10 ? 0 : ox);
    a[k + 13] = t[10];
    a[k + 14] = t[11] - (kind === 0 || kind >= 10 ? 0 : oz);
    a[k + 15] = 1;
    a[k + 65] = group ? 3 : animated ? 2 : batch && batch === biome?.roadside ? 1 : 0;
    a[k + 67] = batch?.airborne ? 1 : (group?.half ?? batch?.half) || 0;
    a[k + 68] = kind;
    a[k + 69] = roughness[kind];
    a[k + 70] = metal[kind];
    a[k + 71] = 0;
    if (batch?.emissive) a.set(batch.emissive, k + 72);
    if (mesh.stream && mesh.length) {
      for (let i = 0; i < mesh.length; i++) a[k + headerSize + i] = mesh.stream[i];
    }
    if (animated) {
      if (mesh.animate) mesh.animate(batch.instances!, d.instances * 8);
      else a.set(batch.instances!, k + headerSize);
    }
    if (group) {
      a[k + 75] = group.mask;
      let p = k + headerSize;
      for (let i = 0; i < group.size; i++) {
        const item = group.items[i], source = item.source;
        for (let j = 0; j < d.instances; j++, p += recordSize) {
          const m = source.transforms[item.start + j];
          // Subtract in JS double precision before writing the float lanes.
          for (let col = 0; col < 3; col++)
            for (let row = 0; row < 3; row++) a[p + col * 4 + row] = m[col * 3 + row];
          a[p + 3] = m[9] - ox;
          a[p + 7] = m[10];
          a[p + 11] = m[11] - oz;
          if (source.hideRear[item.start + j]) hiddenRecords.push(p);
          else d.rearVisible = true;
          a.set(source.material, p + 12);
          const soot = source.soot[item.start + j];
          if (soot) {
            a[p + 12] *= 1 - soot * 0.31;
            a[p + 13] *= 1 - soot * 0.41;
            a[p + 14] *= 1 - soot * 0.47;
          }
          a[p + 23] = item.unit;
        }
      }
    }
    const passes = casts && !d.shadowOnly ? 2 : 1;
    stats.drawCalls += passes;
    if (casts) stats.shadowDrawCalls++;
    // Count hardware instances in both passes, excluding singleton draws.
    if (d.instances > 1) {
      stats.instancedDraws += passes;
      stats.instances += d.instances * passes;
    }
    stats.triangles += d.instances * (n / 3) * passes;
  }

  // Collect equal meshes first. Pack different primitives with equal
  // multiplicity into one indexed mesh, preserving each local coordinate
  // system (including terrain and ribbon origins) until the vertex shader.
  const hiddenRecords: number[] = [];
  function collect(batch: Batch, kind: number, t: ArrayLike<number>, casts: boolean | 2, soot = 0, hideRear = false) {
    if (!batch.vertices.length) return;
    let pair = sources.get(batch);
    if (!pair) sources.set(batch, (pair = []));
    let source = pair[+casts];
    if (!source) {
      const mat = batch.pbr ?? batch, glow = mat.emissive;
      const mask = (batch.alphaTest ?? (kind === 8)) ? (/^z(swl|retc_)/.test(batch.texName!) ? 2 : 1) : 0;
      source = pair[+casts] = {
        batch, kind, casts, mask, transforms: [], soot: [], hideRear: [], size: 0,
        material: new Float32Array([1, 1, 1, 1, kind,
          Math.max(0.08, mat.roughness ?? roughness[kind]), mat.metallic ?? metal[kind], 0,
          glow?.[0] ?? 0, glow?.[1] ?? 0, glow?.[2] ?? 0, mask]),
      };
    }
    if (!source.size) active.push(source);
    source.hideRear[source.size] = hideRear;
    source.soot[source.size] = soot;
    source.transforms[source.size++] = t;
  }
  function rebuild(g: Group) {
    meshes.get(g)?.destroy();
    meshes.delete(g);
    let vertices = 0, indices = 0, rearCount = 0;
    const coarse = api.backend === 'webgpu' && !!g.items[0].source.batch.rearIndices;
    for (let i = 0; i < g.size; i++) {
      const b = g.items[i].source.batch;
      vertices += b.vertices.length / 12;
      if (coarse) rearCount += b.rearIndices!.length;
      indices += b.indices?.length ?? b.vertexCount ?? b.vertices.length / 12;
    }
    // Release staging arrays after upload. Tile sources remain independently
    // evictable and a visibility change only invalidates affected groups.
    const data = new Float32Array(vertices * 12);
    // Terrain and ribbon buckets are homogeneous grids. Append a sparse
    // index range for the 64-pixel-high rear view, sharing all vertex data.
    const elements = new Uint32Array(indices + rearCount);
    let rear = indices;
    const slots = new Float32Array(vertices);
    let v = 0, k = 0;
    for (let i = 0; i < g.size; i++) {
      const b = g.items[i].source.batch, n = b.vertices.length / 12;
      data.set(b.vertices, v * 12);
      if (rearCount) for (const index of b.rearIndices!) elements[rear++] = v + index;
      slots.fill(i * g.instances, v, v + n);
      if (b.indices) {
        for (let j = 0; j < b.indices.length; j++) elements[k++] = v + b.indices[j];
      } else {
        for (let j = 0; j < (b.vertexCount ?? n); j++) elements[k++] = v + j;
      }
      v += n;
    }
    meshes.set(g, api.mesh(data, elements, null, slots));
    g.indexCount = indices;
    g.rearCount = rearCount;
    g.items.length = g.size;
    g.dirty = false;
  }
  function newGroup(instances: number, casts: boolean | 2, mask: number) {
    return { items: [], images: [], instances, casts, mask, alphaTest: !!mask };
  }
  function flush() {
    for (const source of active) {
      const { batch, kind, casts, mask } = source;
      const tex = casts === SHADOW_ONLY && !mask ? white : texture(batch.texName, batch.embeddedTexture);
      // Dirt junctions have authored UVs and no ribbon coordinates. Match
      // the connecting material without applying OEG fallback face color.
      const looseTile = batch.half === 0 && (batch.surface === 'dirt' || batch.surface === 'gravel');
      source.material[7] = looseTile ? 3 : tex === white ? 0 : batch.faceColorFallback ? 2 : 1;
      let cache = groups;
      if (kind === 2 || batch.route) {
        cache = ribbons.get(batch.half);
        if (!cache) ribbons.set(batch.half, cache = new Map());
      }
      // Wheel/reticle sprites clamp to their own half-texel inset.
      const key = mask === 2 ? tex : white;
      let byState = cache.get(key);
      if (!byState) cache.set(key, byState = new Map());
      // Share instance counts across the many small, uneven vehicle groups.
      // For example six wheels can join the four- and two-instance draws.
      for (let start = 0; start < source.size;) {
        const remaining = source.size - start;
        const instances = remaining < 16 ? 1 << (31 - Math.clz32(remaining)) : Math.min(paletteSize, remaining);
        const state = instances * 64 + mask * 16 + (+casts * 4) + (kind <= 2 ? kind : 3);
        let g = byState.get(state);
        if (!g) byState.set(state, (g = newGroup(instances, casts, mask)));
        while (g.serial === serial && ((g.size + 1) * instances > paletteSize ||
          (g.images.length === units.length && !g.images.includes(tex))))
          g = g.next ??= newGroup(instances, casts, mask);
        if (g.serial !== serial) {
          g.serial = serial;
          g.size = g.images.length = 0;
          g.kind = kind;
          g.half = batch.half;
          buckets.push(g);
        }
        const item = g.items[g.size++] ??= {};
        // A selector change only swaps a sampler. The vertex/index streams
        // and palette offsets remain valid across animation frames.
        if (item.source?.batch.vertices !== batch.vertices || item.source?.batch.indices !== batch.indices)
          g.dirty = true;
        item.source = source;
        item.start = start;
        start += instances;
        item.unit = g.images.indexOf(tex);
        if (item.unit < 0) item.unit = g.images.push(tex) - 1;
      }
      source.size = 0;
    }
    for (const g of buckets) {
      if (g.dirty || g.items.length !== g.size) rebuild(g);
      const old = g.texture?.textures;
      let changed = old?.length !== g.images.length;
      for (let i = 0; !changed && i < old.length; i++) changed = old[i] !== g.images[i];
      if (changed) g.texture = api.textureSet(g.images);
      draw(null, g.kind, identity, g.casts, meshes.get(g), g.indexCount, g);
    }
    active.length = buckets.length = 0;
    serial++;
  }
  function terrain(eye: ArrayLike<number>, scatter: Terrain | false | null | undefined) {
    const t = world?.terrain;
    if (!t) return;
    const size = t.patchSize,
      g = t.gridDim;
    for (const [key, groups] of vegetation) {
      const t = groups[0].xform;
      if (Math.hypot(t[9] + size/2 - eye[0], t[11] + size/2 - eye[2]) <= 1800) continue;
      for (const batch of groups) {
        sources.delete(batch);
        meshes.get(batch)?.destroy();
        meshes.delete(batch);
      }
      vegetation.delete(key);
    }
    for (const b of patches.values()) {
      if (Math.hypot(b.xform[9] + size / 2 - eye[0], b.xform[11] + size / 2 - eye[2]) > 2600) {
        sources.delete(b);
        patches.delete(b.key);
      }
    }
    for (let z = Math.max(0, Math.floor((eye[2] - 1800) / size)); z < g && z * size <= eye[2] + 1800; z++)
      for (let x = Math.max(0, Math.floor((eye[0] - 1800) / size)); x < g && x * size <= eye[0] + 1800; x++) {
        const key = z * g + x;
        if (t.zone[key] === 255) continue;
        const dx = Math.max(0, Math.abs((x + 0.5) * size - eye[0]) - size / 2);
        const dz = Math.max(0, Math.abs((z + 0.5) * size - eye[2]) - size / 2);
        const distance = Math.hypot(dx, dz);
        if (distance > 1800) continue;
        let b = patches.get(key);
        if (!b) {
          patches.set(key, (b = patch(t, x, z)));
          b.key = key;
          b.texName = world!.terrainTexName;
          b.embeddedTexture = world!.terrainTexRgba;
        }
        collect(b, 1, b.xform, distance < 450, 0, distance >= 450);
        // Trees are part of a forest's skyline. Low cover fades out sooner.
        if (scatter && distance < (world!.forest ? 700 : 275)) {
          if (!vegetation.has(key)) vegetation.set(key, biome!.patch(x,z));
          for (const batch of vegetation.get(key)) {
            if (batch.instances?.length === 0 || (distance >= 275 && !batch.far)) continue;
            stats.biomeProps += batch.instances ? batch.instances.length / 8 : 1;
            if (batch.instances) draw(batch, 9, batch.xform, distance < 105);
            else collect(batch, 9, batch.xform, distance < 105, 0, true);
          }
        }
      }
  }
  // Small, terrain-following contact shadows complement the directional
  // silhouette. Do not project airborne wheels or infer them from the eye.
  function drawContacts(wheels: WheelContact[] | undefined, eye: ArrayLike<number>) {
    if (!wheels?.length || !world?.terrain) return;
    let k = 0;
    for (const { pos, grounded, dir } of wheels) {
      if (!grounded || !pos || !dir || Math.hypot(pos[0]-eye[0], pos[2]-eye[2]) > 80) continue;
      for (const corner of [0,1,2,2,1,3]) {
        const u = (corner & 1) * 2 - 1, v = (corner >> 1) * 2 - 1;
        const x = pos[0] + 0.32*u*dir[2] + 0.47*v*dir[0];
        const z = pos[2] - 0.32*u*dir[0] + 0.47*v*dir[2];
        const y = world.terrain.heightAt(x,z) + roadLift + 0.015;
        contacts.set([x-ox,y,z-oz, 0,1,0, u,v, 1,1,1,1], k);
        k += 12;
      }
      if (k === contacts.length) break;
    }
    if (k) {
      contactMesh.update(contacts, k);
      draw(null, 12, identity, false, contactMesh, k / 12);
    }
  }

  function prepareMirror(rear: Camera, light: Sky) {
    cameraBlock(frame, rear, light, frame[19], mirrorWidth, mirrorHeight, ox, oz);
    // Duplicate only the occupied uniform prefix, never geometry or textures.
    const base = used;
    const required = base * 2 + blockBytes / 4;
    if (uniforms.length < required) {
      const larger = new Float32Array(required);
      larger.set(uniforms);
      uniforms = larger;
    }
    uniforms.copyWithin(base, 0, base);
    for (const p of hiddenRecords) uniforms.fill(0, base + p, base + p + 12);
    for (let i = 0; i < count; i++) {
      const d = draws[i];
      if (!d.rearVisible || d.shadowOnly) continue;
      stats.drawCalls++;
      stats.triangles += d.instances * (d.rearCount / 3);
      if (d.instances > 1) {
        stats.instancedDraws++;
        stats.instances += d.instances;
      }
      d.rearOffset = base + d.offset;
      uniforms.set(frame.subarray(16, 31), d.rearOffset + 16);
    }
    used += base;
  }

  function prepareWorld() {
    sky = { ...fallbackSky, ...world?.sky, ...(world?.missionPath && deriveMissionLighting(world, archive)) } as Sky;
    lighting = {};
    hills = world?.missionPath ? missionHorizon(world, archive) : null;
    zones = world && buildDrivableExclusionZones(world, archive);
    roads = buildRoadRibbons(world!, zones!);
    if (api.backend === 'webgpu') for (const r of roads) {
      const cols = r.vertexCount / r.route.length - 1;
      r.rearIndices = grid(cols, r.route.length - 1, 3);
    }
    surfaceQuery = world && createRoadSurfaceQuery(world, { zones: zones! });
    biome = null;
  }
  return {
    backend: api.backend,
    // Labs pipelines are created lazily during the first draw. WebGPU
    // reports shader validation failures asynchronously, after submission.
    async validateStyle(this: HdRenderer, scene, now, options) {
      if (api.backend !== 'webgpu') return this.render(scene, now, options);
      const style = options?.style;
      device!.pushErrorScope('validation');
      let error, created;
      try {
        this.render(scene, now, options);
        created = style && renderers.get(style);
      } finally { error = await device!.popErrorScope(); }
      if (error) {
        if (created && renderers.get(style) === created) {
          renderers.delete(style);
          created.renderer.destroy?.();
        }
        throw error;
      }
    },
    setCameraMode(mode) {
      cameraMode = mode === 'classic' ? 'classic' : 'modern';
      chaseState.chasePitch = 0;
    },
    setWorld(value) {
      clearAssets();
      world = value;
      for (const { renderer } of renderers.values()) renderer.setWorld(world);
      prepareWorld();
      marks.clear();
      vfx.clear();
      stats.activeExplosions = stats.vfxParticles = 0;
    },
    setAssets(a, p) {
      clearAssets();
      const changed = archive !== a;
      archive = a;
      if (changed && world) prepareWorld();
      pack = p;
      for (const { renderer } of renderers.values()) renderer.setAssets(archive);
    },
    resize(w, h, dpr = 1) {
      const scale = Math.min(dpr, 2560 / w, 1440 / h);
      const width = Math.max(1, Math.round(w * scale)),
        height = Math.max(1, Math.round(h * scale));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      stats.width = width;
      stats.height = height;
    },
    render(scene, wallMs = performance.now(), options = {}) {
      if (!scene?.camera || scene.active3d === false) return;
      const elapsed = previous === undefined ? 0 : wallMs - previous;
      previous = wallMs;
      if (elapsed > 2000) frameTimes.length = 0;
      frameTimes.push(wallMs);
      while (frameTimes.length > 2 && wallMs - frameTimes[0] > 1000) frameTimes.shift();
      if (frameTimes.length >= 2) {
        const span = frameTimes[frameTimes.length - 1] - frameTimes[0];
        if (span > 0) stats.fps = ((frameTimes.length - 1) * 1000) / span;
      } else if (elapsed > 0) {
        stats.fps = 1000 / elapsed;
      }
      stats.shadowDrawCalls = stats.instances = stats.instancedDraws = used = 0;
      stats.drawCalls = stats.triangles = stats.entities = stats.glbOverrides = count = 0;
      hiddenRecords.length = 0;
      stats.mirrorSource = null;
      // Structured clones carry the additive channels separately from the
      // replay-hashed telemetry object until the interpolator merges them.
      if (scene.materialTelemetry && !scene.telemetry?.wheelContacts)
        scene = { ...scene, telemetry: { ...scene.telemetry, ...scene.materialTelemetry } };
      const { telemetry } = scene;
      const split = options.split || options.mode === 'split';
      const dtSec = Math.max(0, Math.min(0.1, elapsed * 0.001));
      const faithful = split || cameraMode === 'classic';
      const view = faithful ? scene.camera! : chaseView(scene.camera!, telemetry?.playerPos, world?.terrain, dtSec, chaseState);
      ox = Math.floor(view.eye[0] / 64) * 64;
      oz = Math.floor(view.eye[2] / 64) * 64;
      const scatter = options.biome !== false && world?.terrain;
      const markLength = scatter ? marks.step(scene, scatter, null, ox, oz, surfaceQuery!, dtSec) : 0;
      if (!scatter) marks.clear();
      const muzzle = vfx.step(scene, dtSec, world?.terrain, { tireEvents: marks.dustEvents });
      const camera = vfx.view(view, faithful);
      stats.lastCamera = camera;
      stats.lastCameraEye = camera.eye;
      stats.combat = vfx.combat;
      const eye = camera.eye;
      stats.cameraMode = camera.mode;
      stats.playerWheels = 0;
      const preset = options.lightingPreset && Object.hasOwn(skies, options.lightingPreset) ? options.lightingPreset : 'mission';
      stats.lightingPreset = preset;
      const light = preset === 'mission' ? sky : (lighting[preset] ??= { ...sky, ...skies[preset as keyof typeof skies] });
      cameraBlock(
        frame,
        camera,
        light,
        wallMs * 0.001,
        canvas.width,
        canvas.height,
        ox,
        oz,
        muzzle,
      );
      const pos = telemetry?.playerPos;
      const heading = ((telemetry?.chassisHeadingDeg ?? telemetry?.headingDeg ?? 0) * Math.PI) / 180;
      const style = options.style ?? 'cinema';
      const gpu = api.backend === 'webgpu';
      stats.style = style === 'comic' || (gpu && (experiments.has(style) || STYLIZED_MODES.includes(style)))
        ? style : 'cinema';
      stats.fleetMode = options.fleetMode ?? 'enhanced';
      stats.enhancedParts = stats.customModels = 0;
      stats.livingProps = stats.biomeProps = stats.skidSegments = stats.vfxParticles = 0;
      stats.activeExplosions = vfx.explosions.length;
      stats.experiment = null;
      if (stats.fleetMode === 'enhanced') prepareVehicles(scene.entities);
      const tags = pack?.modelTags?.(scene.entities);
      // All paths resolve the same root-local model. The conversion caches
      // key by its identity so changing fleets never reuses a stale mesh.
      function modelFor(e: HdEntity) {
        let model = pack?.getModelOverride?.(e.asset, tags?.get(e.vehicleRootId || e.rootId!));
        if (model) {
          // Kick off every decode together. Retain the native sign until
          // the whole replacement can be drawn without white placeholders.
          let pending = false;
          for (const b of model.batches)
            if (b.embeddedTexture && texture(b.texName, b.embeddedTexture) === white) pending = true;
          if (pending && stockModel(e.asset)) model = null;
        }
        if (model) {
          stats.customModels++;
          stats.glbOverrides++;
        } else {
          if (vfx.cards.has(e)) return null;
          model = stockModel(e.asset);
          if (model && stats.fleetMode === 'enhanced') {
            // F1 interiors and world objects have independent local pivots.
            // Reuse the assembled version for split vehicle panels.
            if (!enhanced.has(e.asset)) enhanced.set(e.asset, enhancer.geometry(model));
            model = enhanced.get(e.asset);
          }
        }
        if (model?.shadowMesh) stats.enhancedParts++;
        if (model && e.isPlayerPart && e.classId === 62 && /[lr]wl/.test(e.asset)) stats.playerWheels++;
        return model;
      }
      const experiment = experiments.get(stats.style);
      if (experiment && device && api.backend === "webgpu") {
        let entry = renderers.get(style);
        if (!entry) {
          const renderer = experiment({ device, canvas, format: api.format });
          renderer.setAssets(archive);
          renderer.setWorld(world);
          renderers.set(style, entry = { renderer });
        }
        // Some backends recreate depth attachments even for a same-size call.
        if (entry.width !== canvas.width || entry.height !== canvas.height) {
          entry.renderer.resize(canvas.width, canvas.height);
          entry.width = canvas.width;
          entry.height = canvas.height;
        }
        entry.renderer.render({ ...scene, camera }, dtSec, { lightingPreset: preset, dynamicResolution: true, modelFor });
        api.trackSubmission();
        const info = entry.renderer.getStats();
        stats.experiment = info;
        stats.enhancedMeshes = enhanced.size;
        stats.drawCalls = info.drawCalls ?? (style === 'splat' ? 2 : 1);
        stats.entities = info.entities ?? info.instances;
        stats.triangles = info.triangles ?? 0;
        stats.cachedMeshes = info.cachedMeshes ?? info.cachedModels ?? 0;
        stats.vfxParticles = info.particles ?? info.fxCount ?? 0;
        stats.bloomEnabled = false;
        return;
      }
      frame[31] = +(stats.style === 'comic');
      frame[76] = pos ? pos[0] - ox : 0;
      frame[77] = pos ? (world?.terrain?.heightAt(pos[0], pos[2]) ?? pos[1]) + 0.83 : 0;
      frame[78] = pos ? pos[2] - oz : 0;
      stats.nightFactor = preset === 'mission' ? light.nightFactor ?? 0 : +(preset === 'midnight');
      stats.headlightBoost = preset === 'mission' ? light.headlightBoost ?? 1 : 1;
      frame[79] = pos ? { mission: 0.18 * stats.headlightBoost, golden: 0.32, sunset: 3.2, midnight: 6.5 }[preset]! : 0;
      frame[80] = Math.sin(heading);
      frame[81] = Math.cos(heading);
      frame[82] = stats.nightFactor;
      frame[83] = preset === 'sunset' ? 1 : 0;
      // Identical decay curves make the newest blast the strongest.
      const blast = vfx.explosions.at(-1);
      frame[87] = 0;
      if (blast) {
        frame[84] = blast.x - ox;
        frame[85] = blast.y;
        frame[86] = blast.z - oz;
        frame[87] = 37 * Math.exp(-6 * blast.age);
      }
      const cockpit = gpu && camera.mode === 0;
      const rearPass = cockpit && api.mirrorReady(generation);
      const rear = rearPass && computeMirrorCamera(scene);
      frame.set(light.groundRgb ?? [0.32, 0.103, 0.044], 88);
      frame.set(light.cloudRgb ?? [0, 0, 0], 92);
      frame[95] = +(preset === 'mission' && !!light.cloudRgb);
      frame[91] = hills ? { mission: 1, golden: 0.8, sunset: 0.3, midnight: 0.05 }[preset]! : 0;
      draw(null, 0, identity, false, skyMesh, 3);
      if (hills) {
        const image = texture(null, hills);
        if (hillSet?.textures[0] !== image) hillSet = api.textureSet([image]);
        draws[count - 1].texture = hillSet!;
      }
      if (scatter) {
        biome ??= createBiome(scatter, roads, { world: world!, archive, exclusionZones: zones });
        stats.biomeProps = biome.roadside.props;
        draw(biome.roadside, 9, identity);
        draw(biome.roadside.lights, 7, identity, false);
        stats.livingProps = biome.life.step(camera, wallMs * 0.001, ox, oz);
        origin[9] = ox;
        origin[11] = oz;
        for (const batch of biome.life.batches)
          if (batch.count) draw(batch, 9, origin);
      }
      terrain(eye, scatter);
      for (const r of roads) collect(r, r.kind, r.xform, false);
      const damage = new Map();
      for (const e of telemetry?.enemies ?? [])
        damage.set(e.id, Math.max(0, 1 - e.armorPct!, 1 - (e.chassisPct ?? 1)));
      for (const id of telemetry?.wrecks ?? []) damage.set(id, 1);
      for (const e of scene.entities) {
        if (e.isCockpit && camera.mode !== 0) continue;
        let t = e.flight?.ground ? groundPose(e.xform, world?.terrain) : e.xform;
        const distance = Math.hypot(t[9] - eye[0], t[10] - eye[1], t[11] - eye[2]);
        if (distance > 3000) continue;
        // F1 has its own 51 hood, trim and header. Damage can republish
        // exterior panels (including 14bdym) while the eye is still inside.
        if (camera.mode === 0 && e.isPlayerPart && !e.isCockpit) {
          if (/bdy|roof|hood|door|cab|lgt|mir|[fb]wll|chas/i.test(e.asset)) continue;
          if (/^g.*gn/i.test(e.asset) && distance < 0.8) continue;
        }
        const authoredDamage = e.matState?.damageTier != null || e.matState?.slots || /^..[c1]4/.test(e.asset);
        const soot = authoredDamage ? 0 : damage.get(e.vehicleRootId || e.id) ?? 0;
        if (e.flight === null) continue;
        if (vfx.cards.has(e) && (/_muz[fs]/i.test(e.asset) || e.isPlayerPart || distance < 4.5)) continue;
        const model = modelFor(e);
        if (!model) continue;
        stats.entities++;
        if (world?.terrain && isDrivableSurface(e)) {
          const key = e.asset + ':' + t.join(',');
          if (!drivable.has(key)) drivable.set(key, buildDrivableMesh(e, model, world.terrain));
          const tile = drivable.get(key);
          if (tile) {
            for (const b of tile.batches) collect(b, b.kind, tile.xform, false);
            continue;
          }
        }
        if (e.classId === 62)
          t = wheelPose(t, model, e.matState?.wheelSpinRad);
        const field = e.flight?.ground && e.asset === 'mcaltrop.geo' && distance < 120 &&
          caltropField(t, model.bounds, world?.terrain);
        // State 2 is a depth-only bucket. Never mix it with visible raw
        // instances, even if the player switches fleets on adjacent frames.
        if (model.shadowMesh) {
          if (!e.isCockpit && distance < 450) for (const original of model.shadowMesh.batches) {
            const batch = material(e, original, false);
            const kind = classes.indexOf(batch.materialClass);
            if (kind !== 7) collect(batch, kind < 3 ? 9 : kind, t, SHADOW_ONLY);
          }
        }
        // Cull whole groups where possible. Mixed groups still use the
        // original palette indices, with only the hidden records collapsed.
        const hideRear = rear && (e.isPlayerPart || e.isCockpit || distance > 500 ||
          (t[9]-rear.eye[0])*rear.forward[0] + (t[10]-rear.eye[1])*rear.forward[1] +
          (t[11]-rear.eye[2])*rear.forward[2] < -(model.bounds?.radius ?? 5));
        let painted = false;
        for (const original of model.batches) {
          const batch = material(e, original, !!model.shadowMesh);
          const kind = classes.indexOf(batch.materialClass);
          if (field) {
            for (const pose of field) collect(batch, kind < 3 ? 9 : kind, pose, false);
            continue;
          }
          if (kind === 2 && batch.faceColorFallback) {
            collect(batch, kind, t, false, soot);
            continue;
          }
          if (kind === 3) painted = true;
          collect(batch, kind < 3 ? 9 : kind, t, !model.shadowMesh && !e.isCockpit && kind !== 7 && distance < 450,
            soot, hideRear);
        }
        if (painted && !e.isPlayerPart && !e.parentId && distance < 120) vfx.vehicle(e.id, t, wallMs);
      }
      flush();
      if (markLength) {
        stats.skidSegments = markLength / 72;
        markMesh.update(marks.vertices, markLength);
        draw(null, 11, identity, false, markMesh, markLength / 12);
      }
      drawContacts(telemetry?.wheelContacts, eye);
      const n = vfx.upload(ox, oz);
      stats.vfxParticles = n / 72;
      if (n) {
        particleMesh.update(vfx.vertices, n);
        draw(null, 10, identity, false, particleMesh, n / 12);
      }
      stats.bloomEnabled = gpu && !STYLIZED_MODES.includes(stats.style) && options.bloom !== false;
      if (api.backend === 'webgpu') {
        const passes = stats.bloomEnabled ? 4 : 1;
        stats.drawCalls += passes;
        stats.triangles += passes;
      }
      const horizon = 0.5 + (0.5 * camera.forward[1] * frame[27]) / Math.max(0.1, camera.up[1]);
      params[0] = frame[19];
      params[1] = +stats.bloomEnabled;
      params[2] = split || stats.nightFactor > 0.5 ? 0 : 1;
      params[3] = horizon;
      params[4] = frame[31];
      // The sky has no instances, so its spare header space holds the grade.
      uniforms.set(params, headerSize);
      if (rear) prepareMirror(rear, light);
      api.frame(uniforms, draws, count, used, params, stats.style, camera, rearPass);
      if (cockpit) stats.mirrorSource = api.mirrorSource();
      stats.enhancedMeshes = enhanced.size;
      stats.cachedMeshes = meshes.size;
    },
    getStats() {
      return { ...stats };
    },
    lost,
    isBusy() {
      return api.backend === 'webgpu' && api.isBusy();
    },
    destroy() {
      clearAssets();
      for (const { renderer } of renderers.values()) renderer.destroy();
      white.destroy();
      skyMesh.destroy();
      markMesh.destroy();
      contactMesh.destroy();
      particleMesh.destroy();
      api.destroy();
    },
  };
}
