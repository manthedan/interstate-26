import type { Camera, HdScene } from '../../types/hd';
// F1 rear camera and Canvas2D mirror. Guest transforms store +X right,
// +Y up, +Z forward, then translation in metres.
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = ([x, y, z]: number[], [a, b, c]: number[]) => [y * c - z * b, z * a - x * c, x * b - y * a];
function unit(v: number[] | Float64Array | undefined, fallback: number[]): number[] {
  const length = v ? Math.hypot(...v) : 0;
  return v && Number.isFinite(length) && length > 1e-6 ? Array.from(v, (x) => x / length) : fallback;
}

// Render an ordinary rear-facing view with the player chain excluded.
// The compositor reverses X once. Aim for a 4:1 render target.
export function computeMirrorCamera(scene: Partial<HdScene> = {}): Camera {
  const camera = scene.camera ?? {} as Partial<Camera>,
    t = scene.telemetry ?? {} as Partial<HdScene["telemetry"]>;
  const root = scene.vehicleRoots?.find((r) => r.isPlayer)?.xform;
  const heading = ((t.headingDeg || 0) * Math.PI) / 180;
  const front = unit(root?.slice(6, 9), unit(camera.forward, [Math.sin(heading), 0, Math.cos(heading)]));
  const forward = front.map((v) => -v);
  const vertical = unit(root?.slice(3, 6), camera.up ?? [0, 1, 0]);
  const right = unit(cross(vertical, forward), [-1, 0, 0]);
  const up = cross(forward, right);
  const origin = root?.slice(9, 12) ?? t.playerPos ?? [0, 0, 0];
  const eye = camera.eye ? Array.from(camera.eye) : Array.from(origin, (v, i) => v + 1.45 * up[i]);
  return { eye, right, up, forward, fovTanHalf: 0.34, mode: 1, usable: true };
}

export function cockpitLayout(width: number, height: number, scene: HdScene) {
  const s = Math.min(width / 1280, height / 720);
  const part = scene?.entities?.find((e) => e.isPlayerPart && /51bdyt/i.test(e.asset));
  const family = part?.asset.slice(0, 2).toLowerCase();
  const offset = family === 'js' ? 12 : family === 'cm' ? 22 : 32;
  const x = width / 2 + offset * s;
  const left = 244 * s,
    space = x - left - 14 * s;
  return {
    mirror: { x, y: 14 * s, width: 316 * s, height: 88 * s },
    badges: { x: left, y: 16 * s, width: space, height: 84 * s },
    toast: { x: 245 * s, y: 111 * s, width: width - 490 * s, height: 46 * s },
  };
}

function box(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number, color: string) {
  c.beginPath();
  c.roundRect(x, y, w, h, radius);
  c.fillStyle = color;
  c.fill();
}

function rearScope(c: CanvasRenderingContext2D, scene: HdScene) {
  const { up, right, forward } = computeMirrorCamera(scene);
  const t = scene.telemetry ?? {} as Partial<HdScene["telemetry"]>;
  c.fillStyle = '#193942';
  c.fillRect(-152, -38, 304, 76);
  c.save();
  c.rotate(Math.atan2(-right[1], up[1]));
  c.translate(0, clamp(forward[1] * 145, -26, 26));
  c.fillStyle = '#13231e';
  c.fillRect(-180, 0, 360, 200);
  c.fillStyle = '#8bcba0';
  c.fillRect(-180, 0, 360, 1);
  for (let i = -4; i <= 4; i++) c.fillRect(32 * i, -4, 1, 9);
  c.restore();
  c.font = 'bold 11px monospace';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = '#c5ffce';
  c.fillText('REAR', 0, -25);
  let nearest = Infinity;
  for (const contact of t.radarBlips ?? t.radarContacts ?? []) {
    if (contact.kind === 'structure') continue;
    const delta = [contact.dx, 0, contact.dz],
      depth = dot(delta, forward);
    if (!(depth > 0)) continue;
    const distance = Math.hypot(...delta);
    const x = -Math.atan2(dot(delta, right), depth) * 90;
    const r = clamp(10 - distance / 24, 4, 9);
    const color = contact.kind === 'ally' ? '#5ad9ff' : contact.kind === 'enemy' ? '#ff6046' : '#ffca63';
    box(c, x - r, -r / 2, 2 * r, r, 2, color);
    if (contact.kind !== 'ally') nearest = Math.min(nearest, distance);
  }
  if (nearest < Infinity) {
    c.fillStyle = '#ffcc81';
    c.fillText(Math.round(nearest) + ' M', 0, 25);
  }
}

function mirror(c: CanvasRenderingContext2D, rect: ReturnType<typeof cockpitLayout>["mirror"], scene: HdScene, source: CanvasImageSource | null | undefined, style: string) {
  c.save();
  c.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
  c.scale(rect.width / 316, rect.height / 88);
  box(c, -7, -64, 14, 24, 3, '#35312a');
  box(c, -158, -44, 316, 88, 14, '#171717');
  box(c, -156, -42, 312, 84, 12, style === 'comic' ? '#ffdfac' : '#d8d4bd');
  box(c, -155, -39, 310, 80, 11, '#716f65');
  c.save();
  box(c, -152, -38, 304, 76, 9, '#10171a');
  c.clip();
  // A GPUTexture must be presented to a canvas by the renderer first.
  const image = ((source as {canvas?: CanvasImageSource})?.canvas ?? source) as (CanvasImageSource & { width: number, height: number, createView?: unknown }) | null;
  if (image?.width && image.height && !image.createView) {
    c.save();
    c.scale(-1, 1);
    c.drawImage(image, -152, -38, 304, 76);
    c.restore();
  } else rearScope(c, scene);
  c.fillStyle = '#e3f8ff12';
  c.rotate(0.34);
  c.fillRect(-118, -110, 32, 220);
  c.fillRect(-80, -110, 6, 220);
  c.restore();
  c.restore();
}

export function drawCockpitOverlay({
  ctx,
  width,
  height,
  scene,
  mirrorSource,
  style,
  layout = cockpitLayout(width, height, scene),
}: {ctx: CanvasRenderingContext2D, width: number, height: number, scene: HdScene, mirrorSource?: CanvasImageSource | null, style: string, layout?: ReturnType<typeof cockpitLayout>}) {
  if (scene?.camera?.mode !== 0) return;
  mirror(ctx, layout.mirror, scene, mirrorSource, style);
  return layout;
}
