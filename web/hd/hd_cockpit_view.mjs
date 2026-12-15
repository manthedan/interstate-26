// F1 camera and Canvas2D instruments. Guest transforms store +X right,
// +Y up, +Z forward, then translation in metres.
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
function unit(v, fallback) {
  const length = v && Math.hypot(...v);
  return Number.isFinite(length) && length > 1e-6 ? Array.from(v, (x) => x / length) : fallback;
}

// Render an ordinary rear-facing view with the player chain excluded.
// The compositor reverses X once. Aim for a 4:1 render target.
export function computeMirrorCamera(scene = {}) {
  const camera = scene.camera ?? {},
    t = scene.telemetry ?? {};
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

export function cockpitTelemetry(t = {}) {
  // 24 intervals on the sculpted dial, with the centre tick at twelve.
  const angle = (n) => (Number.isFinite(n) ? (2 * clamp(n, 0, 1) - 1) * 12 * 0.192 : null);
  return {
    speedAngle: angle(t.speedMph / 150),
    rpmAngle: angle(t.rpm / 8400),
    throttleAngle: angle(Math.abs(t.throttle)),
    chassisAngle: angle(t.armor?.chassis?.pct),
    steeringAngle: Number.isFinite(t.steeringNorm) ? clamp(t.steeringNorm, -1, 1) * 1.04 : null,
  };
}

export function cockpitLayout(width, height, scene) {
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

function box(c, x, y, w, h, radius, color) {
  c.beginPath();
  c.roundRect(x, y, w, h, radius);
  c.fillStyle = color;
  c.fill();
}

function rearScope(c, scene) {
  const { up, right, forward } = computeMirrorCamera(scene);
  const t = scene.telemetry ?? {};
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

function mirror(c, rect, scene, source, style) {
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
  const image = source?.canvas ?? source;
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
  for (const side of [-1, 1]) {
    c.save();
    c.translate(182 + side * 10, 23 + side * 10);
    c.fillStyle = '#dbc896';
    c.fillRect(0, -90, 1.5, 90);
    c.rotate(0.26 * side);
    box(c, -10, -10, 20, 20, 4, '#771e1a');
    box(c, -9, -9, 18, 16, 4, '#ca4334');
    for (let i = -1; i <= 1; i++) box(c, 4 * i - 1.5, 4 * i - 2, 3, 3, 1.5, '#fff4cb');
    c.restore();
  }
  c.restore();
}

// Project the live pointer endpoints through the same cameraBlock as the
// mesh. The wheel can fall below the crop, so retain a visible rim cue.
function needles(c, scene, camera, width, height, state) {
  const m = scene.entities?.find((e) => e.isPlayerPart && /51dash/i.test(e.asset))?.xform;
  if (!m || !camera?.eye || !camera.forward) return;
  function project(x, y) {
    const d = [0, 1, 2].map((i) => m[9 + i] - camera.eye[i] + m[i] * x + m[3 + i] * y + m[6 + i] * 0.026);
    const depth = dot(d, camera.forward);
    if (depth < 0.06) return null;
    const scale = height / (1.5 * (camera.fovTanHalf || 1) * depth);
    return [width / 2 + dot(d, camera.right) * scale, height / 2 - dot(d, camera.up) * scale];
  }
  for (const [x, radius, angle] of [
    [-0.606, 0.039, state.speedAngle],
    [-0.208, 0.039, state.rpmAngle],
    [-0.685, 0.03, state.throttleAngle],
    [-0.129, 0.03, state.chassisAngle],
  ]) {
    if (angle == null) continue;
    const point = (r) => project(x + r * Math.sin(angle), 0.105 + r * Math.cos(angle));
    const a = point(-0.15 * radius),
      b = point(0.8 * radius);
    if (!a || !b) continue;
    c.beginPath();
    c.moveTo(...a);
    c.lineTo(...b);
    c.strokeStyle = '#ff882f';
    c.lineWidth = Math.max(1.5, 0.085 * Math.hypot(a[0] - b[0], a[1] - b[1]));
    c.stroke();
  }
}

export function drawCockpitOverlay({
  ctx,
  width,
  height,
  scene,
  mirrorSource,
  style,
  camera = scene?.camera,
  layout = cockpitLayout(width, height, scene),
}) {
  if (scene?.camera?.mode !== 0) return;
  const state = cockpitTelemetry(scene.telemetry);
  ctx.save();
  needles(ctx, scene, camera, width, height, state);
  if (state.steeringAngle != null) {
    const s = Math.min(width / 1280, height / 720);
    ctx.save();
    ctx.translate(width / 2, height + 5 * s);
    ctx.scale(s, s);
    for (const [color, thickness] of [
      ['#1b100a', 14],
      ['#834329', 10],
      ['#be8051', 3],
    ]) {
      ctx.beginPath();
      ctx.arc(0, 0, 164, -2.85, -0.29);
      ctx.lineWidth = thickness;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    ctx.rotate(state.steeringAngle);
    box(ctx, -5, -171, 10, 14, 2, '#ffe598');
    ctx.restore();
  }
  mirror(ctx, layout.mirror, scene, mirrorSource, style);
  ctx.restore();
  return layout;
}
