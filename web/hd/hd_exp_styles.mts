import type { Camera, ExperimentOptions, StyleProcessor } from '../../types/hd';
// Inputs are cinema's resolved linear rgba16float sceneView and the stored
// 4x depth24plus cameraDepth. Output is the same unorm target as cinema.
export const STYLIZED_MODES = Object.freeze(['dither', 'vector', 'diorama', 'clay']);

// hd_renderer projects with dot products instead of a matrix. Use the final
// chase/VFX camera (absolute eye, before the renderer's 64 m origin shift).
export function stylizedCamera({ eye, right, up, forward, fovTanHalf }: Camera, width: number, height: number) {
  const sy = 1 / (0.75 * (fovTanHalf > 0 ? fovTanHalf : 1));
  const sx = sy * height / width, a = 3000 / 2999.94;
  const row = (axis: number[], scale: number) => [...axis, -axis.reduce((d, x, i) => d + x * eye[i], 0)].map(x => scale * x);
  const z = row(forward, a);
  z[3] -= 0.06 * a;
  const rows = [row(right, sx), row(up, sy), z, row(forward, 1)];
  const viewProj = rows.flatMap((_, i) => rows.map(r => r[i]));
  const invViewProj = Array.from(new DOMMatrix(viewProj).inverse().toFloat64Array());
  return { viewProj, invViewProj, cameraPos: eye };
}

// Progressive, periodic blue noise. Place each successive dot in the
// emptiest Gaussian neighbourhood, with a fixed tie breaker.
function inkTile(device: GPUDevice) {
  const n = 32, ranks = new Uint8Array(n*n), density = new Float32Array(n*n);
  for (let i = 0; i < density.length; ++i) density[i] = ((i * 2654435761) >>> 0) * 1e-14;
  for (let rank = 0; rank < ranks.length; ++rank) {
    let k = 0;
    for (let i = 1; i < density.length; ++i) if (density[i] < density[k]) k = i;
    ranks[k] = rank >> 2;
    density[k] = Infinity;
    for (let y = -4; y <= 4; ++y) for (let x = -4; x <= 4; ++x) {
      const j = ((k + x) & 31) + (((k >> 5) + y) & 31) * n;
      density[j] += Math.exp(-(x*x + y*y) / 4);
    }
  }
  const texture = device.createTexture({ size: [n,n], format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture }, ranks, { bytesPerRow: n }, [n,n]);
  return texture;
}

const shader = /* wgsl */ `
struct Camera {
  inverse: mat4x4f, // inverse VP translated to eye-relative space on CPU
  eye: vec3f,
  height: f32,
  pixel: vec2f,
}
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var scene: texture_2d<f32>;
@group(0) @binding(2) var depth: texture_depth_multisampled_2d;
@group(0) @binding(3) var linear: sampler;
@group(0) @binding(4) var noise: texture_2d<f32>;

@vertex fn screen(@builtin(vertex_index) i:u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i<<1u)&2u),f32(i&2u))*2.-1.,0.,1.);
}
fn tap(uv:vec2f) -> vec3f { return textureSampleLevel(scene,linear,uv,0.).rgb; }
fn lum(c:vec3f) -> f32 { return dot(c,vec3f(.25,.65,.10)); }
fn film(c:vec3f) -> vec3f {
  let v = max(c,vec3f(0.));
  return sqrt(saturate(v*(2.51*v+.03)/(v*(2.43*v+.59)+.14)));
}
fn raw(p:vec2i) -> f32 {
  return textureLoad(depth,clamp(p,vec2i(0),vec2i(textureDimensions(depth))-1),0);
}
fn local(uv:vec2f,z:f32) -> vec3f {
  let q = cam.inverse * vec4f(uv*vec2f(2.,-2.)+vec2f(-1.,1.),z,1.);
  return q.xyz / max(q.w,1e-6);
}
const dx = vec2i(1,0);
const dy = vec2i(0,1);
fn signal(p:vec2i) -> vec2f {
  let xy = clamp(p,vec2i(0),vec2i(textureDimensions(scene))-1);
  let l = lum(textureLoad(scene,xy,0).rgb);
  return vec2f(l/(l+.24),1.00002-raw(xy));
}
fn sobel(p:vec2i,mid:vec2f) -> vec2f {
  let nw = signal(p-dx-dy); let ne = signal(p+dx-dy);
  let sw = signal(p-dx+dy); let se = signal(p+dx+dy);
  let x = ne+se-nw-sw+2.*(signal(p+dx)-signal(p-dx));
  let y = sw+se-ne-nw+2.*(signal(p+dy)-signal(p-dy));
  return .25*sqrt(x*x+y*y)/vec2f(1.,mid.y);
}
@fragment fn dither(@builtin(position) pos:vec4f) -> @location(0) vec4f {
  let p = vec2i(pos.xy);
  let mid = signal(p);
  let gradient = sobel(p,mid);
  let ink = max(smoothstep(.12,.36,gradient.x),smoothstep(.045,.16,gradient.y));
  // Longitude wraps after an integral number of tiles. Ray direction only,
  // so neither translation nor steering drags the pattern across the sky.
  let r = normalize(local(pos.xy*cam.pixel,0.));
  let sphere = vec2f(atan2(r.x,r.z),asin(clamp(r.y,-1.,1.)));
  let cell = vec2i(floor(sphere*(round(cam.height*.06/length(cam.inverse[1].xyz))*32./6.2831853)));
  let bayer = array<f32,16>(0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5);
  let rank = bayer[(cell.x&3)+4*(cell.y&3)];
  let blue = textureLoad(noise,cell & vec2i(31),0).r;
  let threshold = mix((rank+.5)/16.,blue,.36);
  // Reserve a thin paper rim on near, ink-dark silhouettes.
  let close = smoothstep(.003,.006,mid.y);
  let rim = smoothstep(.045,.18,gradient.y)*close;
  let tone = mix(smoothstep(.036,.67,mid.x),sqrt(saturate(mid.x*1.68)),close*.67);
  let paper = mix(tone, (1.-.92*tone)*rim, ink);
  return vec4f(select(vec3f(25,20,18),vec3f(242,230,200),paper>threshold)/255.,1.);
}

// A second difference rejects sloped planar surfaces while retaining folds.
fn bend(p:vec2i,z:f32,d:i32) -> f32 {
  let x = raw(p+dx*d)+raw(p-dx*d)-2.*z;
  let y = raw(p+dy*d)+raw(p-dy*d)-2.*z;
  return max(abs(x),abs(y))/(1.00002-z);
}
@fragment fn vector(@builtin(position) pos:vec4f) -> @location(0) vec4f {
  let q = pos.xy*cam.pixel-.5;
  let uv = q*(.97+.11*dot(q,q))+.5;
  let p = vec2i(uv/cam.pixel);
  let z = raw(p);
  let v = local(uv,z);
  let dist = length(v);
  let level = (v.y+cam.eye.y)*.45;
  let footprint = fwidth(level);
  let lines = 1.-smoothstep(.25,1.25,abs(fract(level+.5)-.5)/max(footprint,.0001));
  let topo = lines*smoothstep(.001,.012,footprint)*(1.-smoothstep(.24,.85,footprint))
             *smoothstep(11.,22.,dist)*(1.-smoothstep(140.,350.,dist));
  let edge = smoothstep(.009,.06,bend(p,z,1));
  let glow = smoothstep(.025,.16,bend(p,z,4));
  let gx = signal(p+dx).x-signal(p-dx).x;
  let gy = signal(p+dy).x-signal(p-dy).x;
  let detail = smoothstep(.034,.24,length(vec2f(gx,gy)));
  let beam = max(edge,detail*.91)+.19*glow+.065*smoothstep(.05,.25,bend(p,z,8));
  // Faint survey grid on flat ground between isoheights. Fade where
  // projected cells collapse below a few pixels or cross silhouettes.
  let grid = (v.xz+cam.eye.xz)*.25;
  let fw = fwidth(grid);
  let gridD = abs(fract(grid+.5)-.5)/max(fw,vec2f(.00001));
  let floorLine = (1.-smoothstep(.25,1.2,min(gridD.x,gridD.y)))*
    (1.-smoothstep(.055,.22,max(fw.x,fw.y)))*
    (1.-smoothstep(.001,.004,footprint))*smoothstep(2.,4.,-v.y);
  let amber = vec3f(255,179,44)/255.;
  let green = vec3f(76,255,136)/255.;
  let hue = mix(amber,green,smoothstep(9.,23.,dist));
  let scan = .93+.07*sin(pos.y*2.3);
  let glass = 1.-smoothstep(.48,.515,max(abs(uv.x-.5),abs(uv.y-.5)));
  let base = vec3f(.012,.026,.039)+green*.045*exp(-abs(q.y+.12)*11.);
  return vec4f((base+hue*beam*1.16+green*(topo*.88+.22*floorLine))*scan*glass,1.);
}

@fragment fn diorama(@builtin(position) pos:vec4f) -> @location(0) vec4f {
  let uv = pos.xy*cam.pixel;
  let dist = length(local(uv,raw(vec2i(pos.xy))));
  let tilt = abs(uv.y-.565+.045*(uv.x-.5));
  let defocus = max(smoothstep(.142,.39,tilt),.78*smoothstep(12.,65.,dist));
  let center = tap(uv);
  var c = center;
  if (defocus>.04) {
    // Golden-angle disc, bilinear taps in HDR preserve glints.
    // Rotate the disc per pixel to break up repeated silhouettes.
    let angle = 6.2831853*fract(52.982*fract(dot(pos.xy,vec2f(.06711,.00584))));
    var d = vec2f(cos(angle),sin(angle));
    let radius = cam.pixel * (.0084 * cam.height * defocus);
    for (var i=1; i<=12; i++) {
      d = mat2x2f(-.73737,.67549,-.67549,-.73737)*d;
      c += tap(uv+radius*d*sqrt(f32(i)/12.));
    }
    c /= 13.;
  } else {
    let d = cam.pixel*1.4;
    let e = vec2f(d.x,-d.y);
    c += .38*(center-.25*(tap(uv+d)+tap(uv-d)+tap(uv+e)+tap(uv-e)));
  }
  let g = film(c*1.29);
  let enamel = mix(vec3f(lum(g)),g,1.48);
  let r = uv-.5;
  return vec4f((enamel*1.1-.052)*vec3f(1.04,1.,.96)*(1.-.68*dot(r,r)),1.);
}

fn occlusion(p:vec2i,z:f32) -> f32 {
  let delta = (z-raw(p))/(1.00002-z);
  return smoothstep(.004,.075,delta)*(1.-smoothstep(.32,1.5,delta));
}
@fragment fn clay(@builtin(position) pos:vec4f) -> @location(0) vec4f {
  let uv = pos.xy*cam.pixel;
  let p = vec2i(pos.xy);
  let z = raw(p);
  let v = local(uv,z);
  let n = cross(dpdx(v),dpdy(v));
  let normal = n*inverseSqrt(max(dot(n,n),1e-14))*sign(-dot(v,n));
  let d = cam.pixel*1.3;
  let e = vec2f(d.x,-d.y);
  let diffuse = .48*tap(uv)+.13*(tap(uv+d)+tap(uv-d)+tap(uv+e)+tap(uv-e));
  let g = film(diffuse*1.24);
  let l = lum(g);
  let bands = mix(l,floor(l*8.+.5)/8.,.55);
  var pigment = vec3f(bands)+(g-l)*1.24;
  pigment = pigment*vec3f(.93,.84,.79)+vec3f(.115,.073,.09);
  let point = v+cam.eye;
  let plane = vec2f(point.x+.73*point.y,point.z-.58*point.y);
  let stamp = fract(plane*.86+.08*sin(plane.yx*4.))-.5;
  let radius = length(stamp*vec2f(1.,.72));
  let ridge = sin(radius*145.+sin(plane.x*6.)*1.3)*(1.-smoothstep(.22,.48,radius));
  let relief = ridge*.042*(1.-smoothstep(6.,20.,length(v)));
  let ao = occlusion(p+dx*6,z)+occlusion(p-dx*6,z)+occlusion(p+dy*6,z)+occlusion(p-dy*6,z)
         +occlusion(p+vec2i(3,3),z)+occlusion(p-vec2i(3,3),z)
         +occlusion(p+vec2i(3,-3),z)+occlusion(p-vec2i(3,-3),z);
  let wrap = dot(normal,vec3f(-.43,.81,.39));
  let rim = pow(saturate(1.-abs(dot(normal,normalize(v)))),3.);
  let studio = .88+.19*wrap+relief-.073*ao;
  let scatter = vec3f(.098,.037,.02)*(1.-abs(wrap))
              + vec3f(.16,.108,.066)*rim*(1.-smoothstep(9.,25.,length(v)));
  let sky = mix(vec3f(.28,.68,.76),vec3f(1.,.81,.63),smoothstep(-.3,.04,-normalize(v).y));
  return vec4f(select(pigment*studio+scatter,mix(sky,g,.25),z>=1.),1.);
}
`;

// One render per queue submission. Matrices are column-major, WebGPU z in
// [0,1]. Keep absolute matrices in doubles until removing the eye translation.
// Set stopMotion=true to hold whole clay frames, including camera motion.
export function createStylizedPostProcessor({ device, format }: Pick<ExperimentOptions, 'device' | 'format'>): StyleProcessor {
  const module = device.createShaderModule({ label: 'HD experimental styles', code: shader });
  const layout = device.createBindGroupLayout({
    entries: [
      { buffer: {} }, { texture: {} },
      { texture: { sampleType: 'depth', multisampled: true } },
      { sampler: {} }, { texture: {} },
    ].map((entry, binding) => ({ binding, visibility: GPUShaderStage.FRAGMENT, ...entry })),
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const pipelines = new Map();
  const data = new Float32Array(24);
  const uniform = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  const tile = inkTile(device), tileView = tile.createView();
  let group: object | null, color: GPUTextureView | null, depth: GPUTextureView | null, held: GPUTexture | null, heldView: GPUTextureView | null, tick: number | undefined, copy: GPURenderPipeline | null, copyGroup: object | null;

  function draw(encoder: GPUCommandEncoder, view: GPUTextureView, pipeline: GPURenderPipeline, bindings: object, timestampWrites?: object) {
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }], timestampWrites,
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindings);
    pass.draw(3);
    pass.end();
  }

  function render({ encoder, colorView, depthView, outView, width, height, mode,
    invViewProj, viewProj, cameraPos, timeSec = 0, stopMotion = false, timestampWrites }: Parameters<StyleProcessor["render"]>[0]) {
    if (!STYLIZED_MODES.includes(mode)) throw RangeError('Unknown stylized mode ' + mode);
    if (!pipelines.has(mode)) pipelines.set(mode, device.createRenderPipeline({
      label: mode, layout: pipelineLayout, vertex: { module, entryPoint: 'screen' },
      fragment: { module, entryPoint: mode, targets: [{ format }] },
    }));
    const pipeline = pipelines.get(mode);
    const stepped = mode === 'clay' && stopMotion;
    const frame = Math.floor(timeSec * 12);
    if (stepped && (held?.width !== width || held.height !== height)) {
      held?.destroy();
      held = device.createTexture({ format, size: [width, height],
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      heldView = held.createView();
      const blit = device.createShaderModule({ code: `
        @group(0) @binding(0) var image: texture_2d<f32>;
        @fragment fn copy(@builtin(position) p:vec4f) -> @location(0) vec4f {
          return textureLoad(image,vec2i(p.xy),0);
        }` });
      copy ??= device.createRenderPipeline({ layout: 'auto', vertex: { module, entryPoint: 'screen' },
        fragment: { module: blit, entryPoint: 'copy', targets: [{ format }] } });
      copyGroup = device.createBindGroup({ layout: copy.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: heldView }] });
      tick = undefined;
    }
    if (!stepped || frame !== tick) {
      if (color !== colorView || depth !== depthView) {
        color = colorView;
        depth = depthView;
        group = device.createBindGroup({ layout, entries: [{ buffer: uniform }, color, depth, sampler, tileView]
          .map((resource, binding) => ({ binding, resource })) });
      }
      const inverse = invViewProj ?? new DOMMatrix(Array.from(viewProj)).inverse().toFloat64Array();
      for (let j = 0; j < 16; j += 4) {
        for (let i = 0; i < 3; ++i) data[j+i] = inverse[j+i] - cameraPos[i]*inverse[j+3];
        data[j+3] = inverse[j+3];
      }
      data.set(cameraPos, 16);
      data[19] = height;
      data[20] = 1 / width;
      data[21] = 1 / height;
      device.queue.writeBuffer(uniform, 0, data);
      draw(encoder, stepped ? heldView! : outView, pipeline, group!, timestampWrites);
      tick = stepped ? frame : undefined;
    }
    if (stepped) draw(encoder, outView, copy!, copyGroup!);
  }
  return {
    render,
    destroy() {
      uniform.destroy();
      tile.destroy();
      held?.destroy();
      group = color = depth = held = heldView = copyGroup = copy = null;
      pipelines.clear();
    },
  };
}
