import type { HdScene, Terrain, RoadWorld } from '../../types/hd';
type Feature = { x: number, z: number, nav?: boolean, label?: string }
// The atlas is a north-up view of the player's own mission. No campaign
// coordinates or guest textures are bundled with it.
const ink = '#243532',
  paper = '#faeac4',
  rust = '#ac3923',
  teal = '#007578';
const width = 844,
  height = 646,
  left = 14,
  top = 76,
  side = 556;
const landmarks: Record<string, string> = {
  bflgila: 'Gila Gas',
  bdwgnwl: 'Wagon Wheel',
  bcfirew: 'Fireworks',
  bfgastf: 'Gas station',
  bhbarn: 'Barn',
  bcxwhse: 'Warehouse',
  bdsaloo: 'Saloon',
  awatert: 'Water tower',
  bdzfrez: 'Diner',
};

export function readAtlasFeatures(source: Uint8Array | null) {
  const features: Feature[] = [];
  if (!source?.length) return features;
  const bytes = source;
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u = (i: number) => d.getUint32(i, true),
    f = (i: number) => d.getFloat32(i, true);
  function name(i: number, size: number) {
    let s = '';
    for (let j = i; j < i + size && bytes[j] & 127; j++) s += String.fromCharCode(bytes[j] & 127);
    return s.toLowerCase();
  }
  function chunks(start: number, end: number, visit: (tag: string, start: number, end: number) => void) {
    for (let i = start; i + 8 <= end;) {
      const n = u(i + 4);
      if (n < 8 || i + n > end) break;
      visit(name(i, 4), i + 8, i + n);
      i += n;
    }
  }
  // FSM tables: functions, object bindings, audio, then named paths.
  // Two-point nav boxes are script regions, not necessarily active goals.
  function paths(p: number, end: number) {
    for (const stride of [40, 48, 40]) {
      if (p + 4 > end) return;
      p += 4 + stride * u(p);
    }
    if (p + 4 > end) return;
    const count = u(p);
    p += 4;
    for (let i = 0; i < count && p + 44 <= end; i++) {
      const n = u(p + 40),
        id = name(p, 40);
      p += 44;
      if (p + n * 12 > end) return;
      if (n === 2 && /^(nav\w*|\w*nav|check\w*)$/.test(id)) {
        features.push({ nav: true, x: (f(p) + f(p + 12)) / 2, z: (f(p + 8) + f(p + 20)) / 2 });
      }
      p += n * 12;
    }
  }
  if (name(0, 4) !== 'bwd2') return features;
  chunks(8, bytes.length, (tag, start: number, end: number) => {
    if (tag !== 'odef' && tag !== 'adef') return;
    chunks(start, end, (type, p, limit: number) => {
      if (type === 'fsm') paths(p, limit);
      if (type !== 'obj' || p + 56 > limit) return;
      const id = name(p, 8).replace(/\d$/, '');
      if (/^b|^a(watert|moilpm|hut|shack)/.test(id))
        features.push({ label: landmarks[id], x: f(p + 44), z: f(p + 52) });
    });
  });
  return features.filter((a) => Number.isFinite(a.x + a.z));
}

export function atlasProjection(world: RoadWorld, pos: ArrayLike<number>, zoom = 1) {
  const t = world.terrain;
  let x0 = Infinity,
    z0 = Infinity,
    x1 = -Infinity,
    z1 = -Infinity;
  for (const { points } of world.roads ?? []) {
    for (let i = 0; i < points.length; i += 3) {
      x0 = Math.min(x0, points[i]);
      x1 = Math.max(x1, points[i]);
      z0 = Math.min(z0, points[i + 2]);
      z1 = Math.max(z1, points[i + 2]);
    }
  }
  if (t?.usedCells) {
    x0 = Math.min(x0, t.cellX0 * t.patchSize);
    z0 = Math.min(z0, t.cellZ0 * t.patchSize);
    x1 = Math.max(x1, (t.cellX1 + 1) * t.patchSize);
    z1 = Math.max(z1, (t.cellZ1 + 1) * t.patchSize);
  }
  const span = (Math.max(1000, x1 - x0, z1 - z0) * 1.06) / zoom;
  const cx = zoom > 1 || !Number.isFinite(x0) ? pos[0] : (x0 + x1) / 2;
  const cz = zoom > 1 || !Number.isFinite(z0) ? pos[2] : (z0 + z1) / 2;
  const scale = side / span;
  return {
    scale,
    span,
    cx,
    cz,
    x: (v: number) => left + side / 2 + (v - cx) * scale,
    y: (v: number) => top + side / 2 - (v - cz) * scale,
  };
}

function text(c: CanvasRenderingContext2D, value: string, x: number, y: number, size: number, color = ink, family = 'Arial', align: CanvasTextAlign = 'left') {
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillStyle = color;
  c.font = 'bold ' + size + 'px ' + family;
  c.fillText(value, x, y);
}

function symbol(c: CanvasRenderingContext2D, kind: string, x: number, y: number, angle = 0) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.fillStyle = { player: ink, enemy: '#d22f18', ally: teal, neutral: '#87785c', nav: '#845299' }[kind]!;
  c.strokeStyle = '#fff7df';
  c.lineWidth = 2;
  c.beginPath();
  if (kind === 'player') {
    c.moveTo(0, -14);
    c.lineTo(10, 11);
    c.lineTo(0, 6);
    c.lineTo(-10, 11);
  } else if (kind === 'enemy') {
    c.moveTo(0, -8);
    c.lineTo(8, 0);
    c.lineTo(0, 8);
    c.lineTo(-8, 0);
  } else if (kind === 'nav' || kind === 'neutral') c.rect(-4, -4, 8, 8);
  else c.arc(0, 0, 6, 0, Math.PI * 2);
  c.closePath();
  c.fill();
  c.stroke();
  c.restore();
}

// Sample once at survey resolution. Shading follows the local slope;
// successive ten-metre bands share a dark edge at the contour crossing.
function relief(c: CanvasRenderingContext2D, t: Terrain, p: ReturnType<typeof atlasProjection>) {
  if (!t) return;
  const image = c.createImageData(side, side),
    row = new Float32Array(side);
  const step = 1 / p.scale;
  for (let y = 0; y < side; y++) {
    let prev = 0;
    for (let x = 0; x < side; x++) {
      const h = t.heightAt(p.cx + (x - side / 2) * step, p.cz + (side / 2 - y) * step);
      const band = Math.floor(h / 10),
        above = row[x];
      const edge = (x && Math.floor(prev / 10) !== band) || (y && Math.floor(above / 10) !== band);
      const shade =
        Math.min(66, band * 4) +
        (edge ? 27 : 0) +
        Math.max(-15, Math.min(22, ((prev + above - 2 * h) * 35) / step)) +
        ((x * 13 + y * 17) % 5);
      const i = (y * side + x) * 4;
      image.data[i] = 246 - shade;
      image.data[i + 1] = 225 - shade * 1.12;
      image.data[i + 2] = 177 - shade * 0.86;
      image.data[i + 3] = 255;
      prev = row[x] = h;
    }
  }
  const tile = document.createElement('canvas');
  tile.width = tile.height = side;
  tile.getContext('2d')?.putImageData(image, 0, 0);
  c.drawImage(tile, left, top);
}

function clip(c: CanvasRenderingContext2D) {
  c.beginPath();
  c.rect(left, top, side, side);
  c.clip();
}

function bake(c: CanvasRenderingContext2D, world: RoadWorld, p: ReturnType<typeof atlasProjection>, features: Feature[], comic: boolean, zoom: number) {
  c.fillStyle = paper;
  c.fillRect(0, 0, width, height);
  c.fillStyle = comic ? '#21232a' : ink;
  c.fillRect(0, 0, width, 62);
  for (const [i, color] of ['#ac3923', '#ec7725', '#efb739'].entries()) {
    c.fillStyle = color;
    c.fillRect(0, 60 + 3 * i, width, 3);
  }
  c.fillStyle = rust;
  c.beginPath();
  c.arc(41, 30, 25, 0, Math.PI * 2);
  c.fill();
  text(c, '76', 41, 32, 28, paper, 'Georgia', 'center');
  text(c, 'SOUTHWEST', 82, 31, 30, paper);
  text(c, 'ROAD ATLAS', 293, 31, 30, '#f8ba53');
  const sheet = world.missionPath.split(/[\\/]/).pop()!.split('.')[0].toUpperCase();
  text(c, '1976   /   SHEET ' + sheet, width - 20, 32, 17, paper, 'monospace', 'right');
  c.save();
  clip(c);
  relief(c, world.terrain!, p);
  for (let i = 1; i < 8; i++) {
    c.fillStyle = '#53432340';
    c.fillRect(left + (i * side) / 8, top, 1, side);
    c.fillRect(left, top + (i * side) / 8, side, 1);
  }
  c.lineJoin = c.lineCap = 'round';
  c.beginPath();
  for (const { points } of world.roads ?? []) {
    c.moveTo(p.x(points[0]), p.y(points[2]));
    for (let i = 3; i < points.length; i += 3) c.lineTo(p.x(points[i]), p.y(points[i + 2]));
  }
  for (const [weight, color] of [
    [7, paper],
    [4.5, comic ? '#801d12' : rust],
    [1.5, '#ffba4d'],
  ] as const) {
    c.lineWidth = weight;
    c.strokeStyle = color;
    c.stroke();
  }
  // Reserve label space for named destinations before generic amenities.
  const priority = (a: Feature) => (['Wagon Wheel', 'Gila Gas', 'Fireworks'].includes(a.label!) ? 0 : 1);
  features.sort((a, b) => priority(a) - priority(b));
  const labels: {tx: number, y: number}[] = [];
  for (const a of features) {
    const x = p.x(a.x),
      y = p.y(a.z);
    if (a.nav) {
      symbol(c, 'nav', x, y);
      continue;
    }
    c.fillStyle = ink;
    c.fillRect(x - 2, y - 2, 5, 5);
    if (!a.label || x < left || x > left + side || y < top + 12 || y > top + side - 12) continue;
    const tx = x > left + side - 110 ? x - 9 : x + 9;
    if (labels.some((b) => Math.abs(tx - b.tx) < 108 && Math.abs(y - b.y) < 18)) continue;
    labels.push({ tx, y });
    c.font = 'bold 15px Georgia';
    c.textBaseline = 'middle';
    c.textAlign = tx < x ? 'right' : 'left';
    c.strokeStyle = paper;
    c.lineWidth = 4;
    c.strokeText(a.label, tx, y);
    c.fillText(a.label, tx, y);
  }
  c.restore();
  c.strokeStyle = ink;
  c.lineWidth = 2;
  c.strokeRect(left, top, side, side);
  text(c, 'N', left + 27, top + 22, 16, ink, 'Georgia', 'center');
  symbol(c, 'player', left + 27, top + 49);
  const meters = p.span > 5000 ? 1000 : p.span > 2000 ? 500 : 100;
  const bar = meters * p.scale;
  c.fillStyle = paper;
  c.fillRect(left + 8, top + side - 40, bar + 16, 33);
  c.fillStyle = ink;
  c.fillRect(left + 16, top + side - 15, bar, 4);
  text(c, meters + ' m', left + 16, top + side - 28, 12);
  const x = 591;
  text(c, 'FIELD KEY', x, 100, 21, rust);
  for (const [i, [kind, label]] of [
    ['player', 'Your vehicle'],
    ['ally', 'Ally / escort'],
    ['enemy', 'Hostile'],
    ['neutral', 'Neutral'],
    ['nav', 'Nav region'],
  ].entries()) {
    symbol(c, kind, x + 12, 140 + i * 34);
    text(c, label, x + 37, 140 + i * 34, 17);
  }
  c.fillStyle = ink;
  c.fillRect(x, 305, 231, 2);
  text(c, 'POSITION', x, 334, 18, rust);
  text(c, 'SPEED', x, 425, 18, rust);
  c.fillStyle = ink;
  c.fillRect(x, 493, 231, 2);
  text(c, 'WHEEL   Zoom  ×' + zoom, x, 526, 17);
  c.fillStyle = rust;
  c.fillRect(x, 559, 231, 54);
  text(c, 'M   CLOSE MAP', x + 115, 587, 20, paper, 'Arial', 'center');
}

export function createRoadAtlas(getBytes: (path: string) => Uint8Array | null) {
  let cache: {world: RoadWorld, key: string, canvas: HTMLCanvasElement, p: ReturnType<typeof atlasProjection>} | null | undefined,
    level = 0;
  return {
    close() {
      level = 0;
    },
    reset() {
      level = 0;
      cache = null;
    },
    zoom(delta: number) {
      level = Math.max(0, Math.min(3, level + delta));
    },
    draw(c: CanvasRenderingContext2D, w: number, h: number, world: RoadWorld, scene: HdScene, comic: boolean) {
      const t = scene.telemetry,
        pos = t.playerPos!;
      const s = Math.min(w / width, h / height) * 0.94;
      const key = [scene.missionGen, level, comic, Math.round(width * s)].join('/');
      if (cache?.world !== world || cache.key !== key) {
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(width * s);
        canvas.height = Math.ceil(height * s);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.scale(s, s);
        const p = atlasProjection(world, pos, 2 ** level);
        bake(ctx, world, p, readAtlasFeatures(getBytes(world.missionPath)), comic, 2 ** level);
        cache = { world, key, canvas, p };
      }
      const { p, canvas } = cache;
      c.fillStyle = '#120e08a8';
      c.fillRect(0, 0, w, h);
      c.translate(Math.round((w - width * s) / 2), Math.round((h - height * s) / 2));
      c.drawImage(canvas, 0, 0);
      c.scale(s, s);
      const x = p.x(pos[0]),
        y = p.y(pos[2]);
      c.save();
      clip(c);
      // Dense escorts can share a pixel with the player at sheet scale.
      // Offset crowded pins only, retaining a leader to the true location.
      const pins: {x: number, y: number}[] = [];
      for (const b of t.radarBlips ?? []) {
        const ax = x + b.dx * p.scale,
          ay = y - b.dz * p.scale;
        let bx = ax,
          by = ay;
        for (let i = 0; i < 12; i++) {
          if (Math.hypot(bx - x, by - y) >= 21 && !pins.some((q) => Math.hypot(bx - q.x, by - q.y) < 14)) break;
          const a = Math.atan2(-b.dz, b.dx) + (i * Math.PI) / 6;
          bx = ax + 22 * Math.cos(a);
          by = ay + 22 * Math.sin(a);
        }
        pins.push({ x: bx, y: by });
        if (bx !== ax || by !== ay) {
          c.beginPath();
          c.moveTo(ax, ay);
          c.lineTo(bx, by);
          c.strokeStyle = ink;
          c.lineWidth = 1;
          c.stroke();
        }
        if (b.locked) {
          c.save();
          c.translate(bx, by);
          c.rotate(Math.PI / 4);
          const r = 10 + 2 * Math.sin(performance.now() / 150);
          c.strokeStyle = rust;
          c.lineWidth = 3;
          c.strokeRect(-r, -r, r * 2, r * 2);
          c.restore();
        }
        symbol(c, b.kind, bx, by);
      }
      const car = scene.vehicleRoots?.find((v) => v.isPlayer)?.xform;
      const angle = car ? Math.atan2(car[6], car[8]) : (t.headingDeg * Math.PI) / 180;
      symbol(c, 'player', x, y, angle);
      c.restore();
      text(c, 'X ' + Math.round(pos[0]) + '  Z ' + Math.round(pos[2]), 591, 375, 19, ink, 'monospace');
      text(c, Math.round(t.speedMph) + ' MPH', 591, 463, 29);
    },
  };
}
