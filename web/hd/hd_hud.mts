import type { RackItem, HdTelemetry, Camera, HdScene, RoadWorld, HdRenderer, RoadAtlas } from '../../types/hd';
type Badge = { text: string, repeat?: boolean, until: number }
type Target = NonNullable<HdTelemetry["target"]>
type Stats = Partial<ReturnType<HdRenderer["getStats"]>>
type Slot = {x: number, y: number, width: number, height: number}
interface HudFrame {
  width: number, height: number, mode: string, splitRatio?: number, classicCanvas?: HTMLCanvasElement,
  mapWorld?: RoadWorld | null, scene: HdScene | null, getVehicleName?: (key: string) => string | undefined,
  hdStats?: Stats, mirrorSource?: CanvasImageSource | null, packStats?: {models?: number}, hudStyle?: string,
  toast?: { title: string, text?: string, subtitle?: string, alpha?: number, remainingMs?: number } | null,
  gamepad?: import('../../types/worker').GamepadState
}
import { cockpitLayout, drawCockpitOverlay } from './hd_cockpit_view.mts';

const amber = '#ffb54d',
  cream = '#ffe5b0',
  green = '#9eff8a',
  dark = '#151b13';
const pi = Math.PI,
  tau = 2 * pi,
  compass = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const clamp = (n: number) => Math.max(0, Math.min(1, n));

export function createHdHudOverlay(canvas: HTMLCanvasElement, atlas: RoadAtlas) {
  const context = canvas.getContext('2d');
  if (!context) throw Error('No HUD canvas context');
  const c = context;
  const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let anchors: {s: number, W: number, H: number, top: number} | null, shift: Badge | undefined, rack: Badge | undefined, lastGear: string | undefined;
  // Paint directly into the existing overlay even when the GPU is busy.
  // These acknowledge input only. Selection and gear still come from telemetry.
  function badge({ text, repeat }: Badge, x: number, y: number) {
    c.fillStyle = repeat ? cream : '#99f4ed';
    c.fillRect(x - 39, y - 11, 78, 22);
    label(text, x, y + 1, dark, 15);
  }
  function confirmInput(text: string) {
    if (!anchors || canvas.hidden) return;
    const { s, W, H, top } = anchors;
    const now = performance.now(), until = now + 185;
    const gear = text === 'SHIFT';
    const previous = gear ? shift : rack;
    const repeat = previous?.text === text && previous.until > now && !previous.repeat;
    if (gear) shift = { text, until, repeat };
    else rack = { text, until, repeat };
    c.save();
    c.scale(s, s);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    if (gear) badge(shift!, W / 2 + 167, H - 32);
    else if (top < H) badge(rack!, W - 337, H - 36);
    c.restore();
  }
  function arc(x: number, y: number, r: number, start: number, end: number, color: string | CanvasGradient, width = 1) {
    c.beginPath();
    c.arc(x, y, r, start, end);
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke();
  }
  function disc(x: number, y: number, r: number, color: string | CanvasGradient) {
    c.beginPath();
    c.arc(x, y, r, 0, tau);
    c.fillStyle = color;
    c.fill();
  }
  function line(x: number, y: number, a: number, b: number, color: string, width = 1) {
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(a, b);
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke();
  }
  function label(text: number | string, x: number, y: number, color = cream, size = 12, maxWidth?: number) {
    c.fillStyle = color;
    c.font = 'bold ' + size + 'px monospace';
    c.fillText(String(text), x, y, maxWidth);
  }
  function panel(x: number, y: number, w: number, h: number, r = 6) {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fillStyle = 'rgba(19,22,16,.89)';
    c.fill();
    c.strokeStyle = '#ccb58188';
    c.lineWidth = 1;
    c.stroke();
  }
  function banner(toast: HudFrame["toast"], w: number, slot: Slot | undefined) {
    const title = toast?.title || toast?.text;
    if (!title) return;
    const fade = clamp((toast.remainingMs ?? 350) / 350);
    const alpha = clamp(toast.alpha ?? fade * fade * (3 - 2 * fade));
    if (!alpha) return;
    c.save();
    c.globalAlpha = alpha;
    c.translate(w / 2, slot ? slot.y + slot.height / 2 : 134);
    const subtitle = toast.subtitle;
    const width = Math.min(slot?.width ?? w - 490, 100 + Math.max(180, title.length * 10, (subtitle?.length || 0) * 7));
    const radius = subtitle ? 23 : 17;
    c.beginPath();
    c.roundRect(-width / 2, -radius, width, radius * 2, radius);
    c.fillStyle = amber;
    c.fill();
    c.clip();
    for (const side of [-1, 1]) {
      c.save();
      c.scale(side, 1);
      c.translate(width / 2 - 44, 0);
      c.rotate(0.32);
      for (const color of ['#842e25', '#d74924', '#ff782d']) {
        c.fillStyle = color;
        c.fillRect(0, -32, 7, 64);
        c.translate(9, 0);
      }
      c.restore();
    }
    // Keep long preset names inside the stripes.
    c.font = 'bold 16px monospace';
    c.fillStyle = dark;
    c.fillText(title, 0, subtitle ? -7 : 1, width - 104);
    if (subtitle) {
      c.font = 'bold 11px monospace';
      c.fillText(subtitle, 0, 10, width - 104);
    }
    c.restore();
  }
  function status(w: number, stats: Stats, pack: {models?: number}, gamepad: HudFrame["gamepad"], slot: Slot | undefined) {
    if (!stats.backend && !stats.fps && !gamepad?.connected) return;
    const parts = [
      ('HD ' + (stats.backend ?? '')).trim().toUpperCase(),
      Math.round(stats.fps || 0) + ' FPS',
      (stats.glbOverrides ?? pack.models ?? 0) + ' GLB',
    ];
    if (comic) parts.push('COMIC');
    if (stats.lightingPreset && stats.lightingPreset !== 'mission')
      parts.push(stats.lightingPreset.toUpperCase());
    const text = parts.join(' · ');
    const pad = gamepad?.connected;
    const width = Math.ceil(text.length * 8) + 28 + (pad ? 44 : 0);
    c.save();
    c.translate(slot ? slot.x + slot.width / 2 : w / 2, 0);
    if (slot && width > slot.width) c.scale(slot.width / width, 1);
    const right = width / 2;
    panel(right - width, 67, width, 32, 16);
    label(text, right - width / 2 - (pad ? 22 : 0), 84, amber, 13);
    if (pad) {
      line(right - 48, 75, right - 48, 91, '#ccb58188');
      label('PAD', right - 25, 84, green, 12);
    }
    c.restore();
  }
  function speedLines(w: number, h: number, speed: number, time: number) {
    const amount = clamp((speed - 65) / 60);
    if (!amount) return;
    c.save();
    c.translate(w / 2, h / 2);
    c.globalAlpha = 0.55 * amount;
    // Radial tapered strokes, confined to the edge even at full speed.
    for (let i = 0; i < 48; i++) {
      const x = ((i & 1 ? -1 : 1) * w) / 2;
      const y = ((i & 2 ? -1 : 1) * h) / 2;
      const offset = ((i * 5) % 49) / 100;
      const a = i & 4 ? x * (1 - offset) : x;
      const b = i & 4 ? y : y * (1 - offset);
      const length = amount * (0.15 + 0.09 * Math.sin(time * 0.012 + i * 7));
      c.beginPath();
      c.moveTo(a, b);
      c.lineTo(a * (1 - length), b * (1 - length));
      c.lineTo(a + (i & 4 ? 3 : 0), b + (i & 4 ? 0 : 3));
      c.closePath();
      c.fillStyle = i % 3 ? cream : amber;
      c.fill();
    }
    c.restore();
  }
  let comic = false;
  function steel(x: number, y: number, w: number, h: number) {
    const finish = c.createLinearGradient(0, y, 0, y + h);
    for (const [t, color] of ([
      [0, '#b9b792'],
      [0.06, '#807f5e'],
      [0.44, '#5c6046'],
      [0.95, '#363d2e'],
      [1, '#161912'],
    ] as const))
      finish.addColorStop(t, color);
    c.beginPath();
    c.roundRect(x, y, w, h, 9);
    c.fillStyle = comic ? '#787951' : finish;
    c.fill();
    c.strokeStyle = '#10140f';
    c.lineWidth = comic ? 4 : 2;
    c.stroke();
    line(x + 9, y + 3, x + w - 9, y + 3, '#fff0a998', comic ? 3 : 1);
    if (!comic) {
      for (let i = 6; i < h - 4; i += 3) line(x + 3, y + i, x + w - 3, y + i, '#fffad810');
    }
    for (const a of [x + 9, x + w - 9])
      for (const b of [y + 9, y + h - 9]) {
        disc(a, b + 1, 5, '#1b1f16');
        c.beginPath();
        for (let i = 0; i < 6; i++) c.lineTo(a + 4 * Math.cos((i * pi) / 3), b + 4 * Math.sin((i * pi) / 3));
        c.fillStyle = '#c3bea3';
        c.fill();
        line(a - 2, b + 1, a + 2, b - 1, dark, 1.6);
      }
  }
  function lamp(x: number, y: number, color: string, r = 5) {
    disc(x, y, r + 2, '#14160f');
    c.save();
    if (!comic) {
      c.shadowColor = color;
      c.shadowBlur = 7;
    }
    disc(x, y, r, color);
    c.restore();
    disc(x - 1, y - 1, 1, '#ffffff80');
  }
  function weaponRack(t: HdTelemetry, equipment: HdScene["equipment"], w: number, h: number) {
    const rows = [];
    const { linkedSlots = [], dropSlot, specials = [] } = equipment ?? {};
    function add(item: RackItem, slot: number) {
      const selected = item.active || item.selected;
      const linked = linkedSlots.length > 1 && linkedSlots.includes(slot);
      const shortcut = slot === dropSlot && slot < 5 ? ' Q' : selected ? ' SPC' : linked ? ' LNK' : '';
      rows.push({ item, badge: String(slot + 1) + shortcut, selected, linked });
    }
    if (t.primaryWeapon) add(t.primaryWeapon, 0);
    t.weapons?.forEach((item: RackItem, i) => add(item, item.slot ?? i + 1));
    for (const item of specials) {
      const key = 6 + item.slot;
      rows.push({ item, badge: key === 6 && dropSlot == null ? '6 Q' : String(key), selected: item.active, linked: false });
    }
    if (!rows.length) return h;
    const step = 34, height = rows.length * step + 18, top = h - 16 - height;
    c.save();
    c.translate(w - 290, top);
    steel(0, 0, 274, height);
    panel(9, 8, 256, height - 16, 4);
    for (const [i, { item, badge, selected, linked }] of rows.entries()) {
      const y = 25 + i * step;
      const accent = item.firing ? '#fff9b9' : selected ? amber : linked ? green : '#bbb99d';
      if (i) line(15, y - 17, 259, y - 17, '#ccb58155');
      c.fillStyle = accent;
      c.fillRect(16, y - 10, 48, 20);
      label(badge, 40, y + 1, dark, 14);
      if (linked) line(12, y - 11, 12, y + 11, green, 3);
      c.textAlign = 'left';
      label(item.name, 72, y, item.broken ? '#ff6845' : selected || item.firing ? accent : cream, 15, 130);
      const fraction = item.maxAmmo! > 0 ? clamp(item.ammo! / item.maxAmmo!) : null;
      const warn = item.broken || item.ammo === 0 || (fraction != null && fraction <= .1)
        ? '#ff6845' : fraction != null && fraction <= .25 ? amber : null;
      c.textAlign = 'right';
      label(item.broken ? '—' : String(item.ammo ?? '—'), 257, y, warn ?? '#fffdf2', 19, 51);
      c.textAlign = 'center';
      if (fraction != null) {
        line(72, y + 11, 257, y + 11, '#595c48', 3);
        line(72, y + 11, 72 + 185 * fraction, y + 11, warn ?? accent, 3);
      }
    }
    c.restore();
    return top;
  }
  function damage(t: HdTelemetry, w: number, now: number) {
    c.save();
    c.translate(w - 226, 16);
    steel(0, 0, 210, 193);
    panel(16, 7, 178, 23, 2);
    label('MR. DAMAGE', 69, 19, cream, 16);
    c.font = 'italic bold 13px serif';
    c.fillStyle = amber;
    c.fillText('by Rammo', 154, 19);
    panel(10, 35, 190, 143, 5);
    const color = (pct: number | undefined) =>
      pct == null
        ? '#777c70'
        : pct <= 0
          ? '#362b25'
          : pct < 0.2
            ? now % 500 < 300
              ? '#ff3827'
              : '#83251b'
            : pct < 0.4
              ? '#ff7024'
              : pct < 0.7
                ? '#ffcb39'
                : green;
    const armor = t.armor;
    // Separate hood, roof, deck and rocker panels around the chassis rails.
    c.save();
    c.translate(105, 42);
    function zone(name: string, points: number[][]) {
      const ink = color(armor?.[name]?.pct);
      c.beginPath();
      for (const [x, y] of points) c.lineTo(x, y);
      c.closePath();
      c.fillStyle = ink + '48';
      c.fill();
      c.strokeStyle = ink;
      c.lineWidth = comic ? 2.5 : 1.6;
      c.stroke();
    }
    zone('chassis', [
      [-25, 2],
      [25, 2],
      [29, 10],
      [29, 120],
      [24, 128],
      [-24, 128],
      [-29, 120],
      [-29, 10],
    ]);
    zone('front', [
      [-23, 6],
      [23, 6],
      [24, 30],
      [18, 37],
      [-18, 37],
      [-24, 30],
    ]);
    zone('rear', [
      [-21, 100],
      [21, 100],
      [24, 122],
      [-24, 122],
    ]);
    zone('top', [
      [-15, 54],
      [15, 54],
      [16, 83],
      [-16, 83],
    ]);
    for (const side of [-1, 1]) {
      c.save();
      c.scale(side, 1);
      zone(side === 1 ? 'right' : 'left', [
        [25, 35],
        [25, 97],
        [18, 87],
        [18, 50],
      ]);
      line(6, 12, 8, 30, cream);
      line(10, 118, 21, 118, '#ff794a', 3);
      line(9, 9, 21, 9, cream, 2);
      line(17, 40, 14, 50, cream);
      line(15, 87, 20, 97, cream);
      c.restore();
    }
    label('TOP', 0, 69, cream, 11);
    c.restore();
    for (const [i, name] of ['FL', 'FR', 'RL', 'RR'].entries()) {
      const x = i % 2 ? 172 : 38,
        y = i < 2 ? 64 : 149;
      const tire = t.wheels?.find((w) => w.name === name);
      const ink = color(tire?.intact === false ? 0 : tire?.pct);
      lamp(x, y, ink, 6);
      label(name, x, y + 16, cream, 12);
      c.fillStyle = ink;
      c.fillRect(i % 2 ? 138 : 64, y - 12, 8, 25);
      for (let j = -9; j <= 10; j += 5) line(i % 2 ? 138 : 64, y + j, i % 2 ? 146 : 72, y + j, dark);
    }
    label('WHEEL', 38, 106, cream, 12);
    label('WHEEL', 172, 106, cream, 12);
    label(
      'CHASSIS  ' + (armor?.chassis ? Math.round(100 * armor.chassis.pct) + '%' : '—'),
      105,
      186,
      color(armor?.chassis?.pct),
      12,
    );
    c.restore();
  }
  function drum(heading: number, h: number) {
    c.save();
    c.translate(144, h - 51);
    steel(-128, -35, 256, 70);
    panel(-113, -22, 226, 44);
    c.clip();
    const g = c.createLinearGradient(-113, 0, 113, 0);
    for (const [stop, color] of ([
      [0, '#070805'],
      [0.5, '#464331'],
      [1, '#070805'],
    ] as const))
      g.addColorStop(stop, color);
    c.fillStyle = g;
    c.fillRect(-113, -22, 226, 44);
    const center = Math.round(heading / 15);
    for (let i = center - 8; i <= center + 8; i++) {
      const angle = ((i * 15 - heading) * pi) / 250,
        x = Math.sin(angle) * 115;
      if (Math.abs(angle) > pi / 2) continue;
      line(x, 11, x, 19, cream, 1.5);
      if (!(i % 3)) label(compass[(((i / 3) % 8) + 8) % 8], x, -3, cream, 18);
    }
    line(0, -22, 0, -11, '#ff7228', 3);
    line(0, 6, 0, 22, '#ff7228', 3);
    c.restore();
  }
  function radar(t: HdTelemetry, time: number) {
    steel(16, 16, 216, 174);
    for (const y of [83, 147]) {
      disc(207, y, 17, dark);
      disc(207, y, 13, '#8d896d');
      disc(207, y, 11, '#32362c');
      line(207, y, 213, y - 10, cream, 3);
    }
    lamp(207, 40, green);
    label('GAIN', 207, 109, cream, 11);
    label('RNG', 207, 172, cream, 11);
    c.save();
    c.translate(103, 103);
    disc(0, 0, 79, '#262a1c');
    arc(0, 0, 76, 0, tau, '#807e54', 4);
    disc(0, 0, 70, '#0e271a');
    for (let r = 22; r <= 66; r += 22) arc(0, 0, r, 0, tau, '#488353');
    for (let i = 0; i < 36; i++) {
      c.rotate(tau / 36);
      line(0, -69, 0, i % 3 ? -66 : -62, '#86b878');
    }
    line(-66, 0, 66, 0, '#407b48');
    line(0, -66, 0, 66, '#407b48');
    const angle = time * 0.0018;
    const sweep = c.createConicGradient(angle, 0, 0);
    sweep.addColorStop(0, '#80ff8400');
    sweep.addColorStop(0.78, '#80ff8400');
    sweep.addColorStop(1, '#80ff8466');
    disc(0, 0, 66, sweep);
    line(0, 0, 66 * Math.cos(angle), 66 * Math.sin(angle), green);
    const a = ((t.headingDeg || 0) * pi) / 180,
      cs = Math.cos(a),
      sn = Math.sin(a);
    c.shadowBlur = comic ? 0 : 7;
    c.shadowColor = green;
    for (const contact of t.radarBlips ?? t.radarContacts ?? []) {
      const scale = t.radarBlips ? 0.103 : 0.32;
      const x = (contact.dx * cs - contact.dz * sn) * scale,
        y = -(contact.dz * cs + contact.dx * sn) * scale;
      if (x * x + y * y > 3900) continue;
      const ink =
        contact.kind === 'enemy'
          ? '#ff6047'
          : contact.kind === 'ally'
            ? '#66e6ff'
            : contact.kind === 'neutral'
              ? cream
              : contact.kind === 'projectile'
                ? amber
                : green;
      c.shadowColor = ink;
      disc(x, y, 3.5, ink);
      if (contact.locked) {
        c.strokeStyle = amber;
        c.lineWidth = 2;
        c.strokeRect(x - 7, y - 7, 14, 14);
      }
    }
    line(-5, 5, 0, -5, cream, 2);
    line(0, -5, 5, 5, cream, 2);
    c.shadowColor = green;
    label('N', 57 * sn, -57 * cs, green, 11);
    c.restore();
  }
  // These are independent totals over the four sides, not a prediction of
  // time to destruction. A breach or component hit can wreck a car early.
  function protectionBars(target: Target, x: number, y: number, width: number, compact: boolean) {
    const left = x + (compact ? 21 : 60), span = width - (compact ? 21 : 100);
    function row(name: string, pct: number | undefined, ink: string, top: number) {
      label(compact ? name[0] : name, x + (compact ? 9 : 29), top+3, ink, 12);
      c.fillStyle = '#563828';
      c.fillRect(left, top, span, 6);
      const valid = Number.isFinite(pct);
      if (valid) {
        c.fillStyle = ink;
        c.fillRect(left, top, span * clamp(pct!), 6);
        for (let i = 1; i < 10; i++)
          line(left + i*span/10, top, left + i*span/10, top+6, '#1c130caa');
      }
      if (!compact) label(valid ? Math.round(clamp(pct!)*100)+'%' : '—', x+width-18, top+3, cream, 13);
    }
    row('ARMOR', target.armorPct, '#62e6ff', y);
    row('CHASSIS', target.chassisPct, '#ff794e', y+(compact ? 12 : 16));
  }

  function displayTarget(scene: HdScene, getVehicleName: HudFrame["getVehicleName"]) {
    const target = scene?.telemetry?.target;
    if (!target) return;
    // Replay telemetry contains a mesh key, never a display label.
    const state = scene.entities?.find(e => e.vehicleRootId === target.id && e.matState)?.matState;
    const family = /^([a-z]{2})\d\dbdy/i.exec(target.name as string)?.[1];
    const name = getVehicleName?.(state?.vdfName!) || getVehicleName?.(state?.vcfName!) || getVehicleName?.(state?.family!) ||
      getVehicleName?.(family!) || (target.kind === 'ally' ? 'ALLY' : target.kind === 'enemy' ? 'RAIDER' : 'TARGET');
    return { ...target, name };
  }

  function lockCard(target: Target) {
    if (!Number.isFinite(target?.distanceM)) return;
    const text = (target.name || 'TARGET').toUpperCase() + '  ' + Math.round(target.distanceM) + ' M';
    const color = target.kind === 'ally' ? green : amber;
    panel(16, 196, 216, 62);
    label(text, 124, 209, color, 14, 200);
    protectionBars(target, 24, 223, 200, false);
  }

  function lockWorld(target: Target, camera: Camera | null, w: number, h: number, rackTop: number, left: number) {
    if (!Number.isFinite(target?.distanceM) || !target.worldPos || !camera) return;
    const text = (target.name || 'TARGET').toUpperCase() + '  ' + Math.round(target.distanceM) + ' M';
    const pct = target.armorPct;
    const color = target.kind === 'ally' ? green : amber;

    // Match cameraBlock and project() in the world shader, in HUD units.
    const d = target.worldPos.map((v, i) => v - camera.eye[i]);
    d[1] += 1.1;
    const dot = (axis: number[]) => d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2];
    const depth = dot(camera.forward);
    const scale = h / (1.5 * (camera.fovTanHalf || 1) * Math.max(0.06, depth));
    const dx = dot(camera.right), dy = -dot(camera.up);
    const x = w / 2 + dx * scale, y = h / 2 + dy * scale;
    c.save();
    c.shadowColor = '#180c04';
    c.shadowBlur = 3;
    if (depth <= 0.06 || x < left + 20 || x > w - 20 || y < 20 || y > h - 20) {
      const vx = dx, vy = depth <= 0 ? Math.max(Math.abs(dy), -depth * 0.45) : dy;
      // Stay above the tachometer when the enemy is directly behind us.
      const inset = vy > 0 ? 207 : 130;
      const k = 1 / Math.max(0.001, Math.abs(vx) / (w / 2 - 35), Math.abs(vy) / (h / 2 - inset));
      const ax = Math.max(left + 24, w / 2 + vx * k);
      let ay = h / 2 + vy * k;
      if (ax > w - 310) ay = Math.min(ay, rackTop - 24);
      if (left) {
        c.save();
        c.translate(w - 264, rackTop - 282);
        lockCard(target!);
        c.restore();
        if (ax > w - 264) ay = Math.min(ay, rackTop - 110);
      }
      c.translate(ax, ay);
      c.rotate(Math.atan2(vy, vx));
      for (const side of [-1, 1]) {
        line(-10, side * 12, 6, 0, dark, 8);
        line(-10, side * 12, 6, 0, color, 4);
      }
    } else {
      const rx = Math.max(28, Math.min(h * 0.34, scale * (target.radius ?? 2.6)));
      const ry = rx * 0.62;
      const len = Math.min(22, rx * 0.4);
      for (const a of [-1, 1]) for (const b of [-1, 1]) {
        const u = x + a * rx, v = y + b * ry;
        for (const width of [5, 2.5]) {
          const ink = width === 5 ? '#1b0f08d0' : pct! < 0.3 ? '#ff5534' : color;
          line(u, v, u - a * len, v, ink, width);
          line(u, v, u, v - b * len, ink, width);
        }
      }
      const half = Math.min(132, Math.max(left ? 108 : 80, text.length * 4.3 + 10));
      const height = left ? 58 : 48;
      const cx = Math.max(left + half + 8, Math.min(w - half - 8, x));
      let top = y - ry > height + 12 ? y - ry - height - 8 : y + ry + 8;
      const minY = !left && cx - half < 240 ? 266 : !left && cx + half > w - 234 ? 218 : 12;
      const bottom = Math.min(cx + half > w - 298 ? rackTop - 8 : h - 12,
        Math.abs(cx - w / 2) < half + 124 ? h - 188 : h);
      top = Math.max(minY, Math.min(bottom - height, top));
      panel(cx - half, top, half * 2, height, 3);
      label(text, cx, top + 11, color, 14, half * 2 - 12);
      protectionBars(target, cx - half + 6, top + 22, 2 * half - 12, !left);
    }
    c.restore();
  }

  let mission: string | undefined, generation: number | undefined, hit: {delta: number, until: number} | null, destroyedUntil = 0;
  function combatFeedback(scene: HdScene, events: NonNullable<Stats["combat"]>, w: number, h: number, now: number) {
    if (mission !== scene.missionPath || generation !== scene.missionGen) {
      mission = scene.missionPath;
      generation = scene.missionGen;
      hit = null;
      destroyedUntil = 0;
    }
    if (events.hit) hit = { delta: events.hit.delta, until: now + 400 };
    if (events.destroyed) destroyedUntil = now + 1450;
    if (hit && hit.until > now) {
      c.save();
      c.translate(w / 2, h / 2);
      const pulse = motion?.matches ? 0 : clamp((hit.until - now - 305) / 95);
      c.globalAlpha = motion?.matches ? 1 : clamp((hit.until - now) / 170);
      if (pulse) arc(0, 0, 22 + 4 * pulse, 0, tau, '#fff5ce99', 2 * pulse);
      for (const a of [-1, 1]) for (const b of [-1, 1]) {
        line(a * 6, b * 6, a * 16, b * 16, dark, 5);
        line(a * 6, b * 6, a * 16, b * 16, '#fff5ce', 2.5);
      }
      panel(36, -54, 86, 23, 3);
      label('−' + (hit.delta * 100).toFixed(1) + '%', 79, -42, amber, 16);
      c.restore();
    }
    if (destroyedUntil > now) {
      panel(w / 2 - 132, h * 0.23, 264, 37);
      label('TARGET DESTROYED', w / 2, h * 0.23 + 19, !motion?.matches && destroyedUntil - now > 1330 ? cream : amber, 21);
    }
  }

  function instruments(t: HdTelemetry, w: number, h: number, cockpit = false) {
    c.save();
    c.translate(w / 2, h - (cockpit ? 48 : 62));
    c.scale(cockpit ? 0.68 : 0.8, cockpit ? 0.68 : 0.8);
    const speed = Math.max(0, t.speedMph || 0);
    steel(-146, -145, 292, 205);
    panel(-133, -134, 266, 166, 18);
    const start = pi * 1.04,
      end = pi * 1.96;
    arc(0, 0, 113, start, end, '#121610', 33);
    arc(0, 0, 124, start, end, '#b69b68', 2);
    arc(0, 0, 117, start, end, '#785734', 4);
    if (speed > 85) {
      c.save();
      c.globalAlpha = clamp((speed - 85) / 40);
      const heat = c.createRadialGradient(0, 0, 99, 0, 0, 133);
      heat.addColorStop(0, '#ffb54d00');
      heat.addColorStop(0.5, '#ff973ddd');
      heat.addColorStop(0.7, '#ff3829bb');
      heat.addColorStop(1, '#ff382900');
      arc(0, 0, 116, start + (end - start) * 0.77, end, heat, 34);
      c.restore();
    }
    const rpm = t.rpm ?? 0;
    arc(0, 0, 117, start, start + (end - start) * Math.min(1, rpm / 8400), rpm > 5500 ? '#ff6440' : amber, 4);
    if (t.rpm != null) {
      const tach = start + (end - start) * clamp(rpm / 8400);
      line(111 * Math.cos(tach), 111 * Math.sin(tach), 126 * Math.cos(tach), 126 * Math.sin(tach), cream, 4);
    }
    for (let i = 0; i <= 30; i++) {
      const a = start + ((end - start) * i) / 30,
        x = Math.cos(a),
        y = Math.sin(a),
        r = i % 5 ? 103 : 96;
      line(111 * x, 111 * y, r * x, r * y, i >= 25 ? '#ff7444' : amber, i % 5 ? 1.5 : 3);
      if (i % 5 === 0) label(i * 5, x * 84, y * 84, cream, 13);
    }
    const a = start + (end - start) * Math.min(1, speed / 150);
    line(0, 0, 73 * Math.cos(a), 73 * Math.sin(a), '#ff6536', 3);
    disc(0, -12, 28, dark);
    label(Math.round(speed), 0, -17, amber, 30);
    label('MPH', 0, 3);
    label(t.rpm == null ? '— RPM' : Math.round(rpm) + ' RPM', 0, 21, cream, 13);
    for (const [i, g] of [...'PRND21'].entries()) {
      const selected = t.gear === g || (g === 'D' && ['3', '4'].includes(t.gear!));
      const x = (i - 2.5) * 33;
      c.fillStyle = selected ? amber : dark;
      c.fillRect(x - 14, 35, 28, 21);
      label(g, x, 46, selected ? dark : cream, 18);
    }
    c.restore();
  }
  return {
    confirmInput,
    render({
      width: w,
      height: h,
      mode,
      splitRatio = 0.5,
      classicCanvas,
      mapWorld,
      scene,
      getVehicleName,
      hdStats = {},
      mirrorSource = hdStats.mirrorSource,
      packStats = {},
      hudStyle = 'hd',
      toast,
      gamepad,
    }: HudFrame) {
      anchors = null;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      c.clearRect(0, 0, w, h);
      c.save();
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const s = Math.min(w / 1280, h / 720),
        x = Math.round(w * Math.max(0, Math.min(1, splitRatio)));
      if (mapWorld && atlas) {
        const left = mode === 'split' ? x : 0;
        if (left && classicCanvas) {
          c.fillStyle = '#110f0b';
          c.fillRect(0, 0, left, h);
          const width = Math.min(left, h * 4 / 3);
          c.drawImage(classicCanvas, (left - width) / 2, (h - width * .75) / 2, width, width * .75);
        }
        c.translate(left, 0);
        atlas.draw(c, w - left, h, mapWorld, scene!, hdStats.renderStyle === 'comic');
        c.restore();
        return;
      }
      if (mode === 'split' && classicCanvas) {
        c.save();
        c.beginPath();
        c.rect(0, 0, x, h);
        c.clip();
        c.fillStyle = '#08080a';
        c.fillRect(0, 0, x, h);
        c.imageSmoothingEnabled = false;
        c.drawImage(classicCanvas, 0, 0, w, h);
        c.restore();
        if (hudStyle !== 'off') {
          line(x, 0, x, h, amber, 3 * s);
          c.save();
          // Place the caption on the HD side, clear of the Classic gauges.
          c.translate(Math.min(w - 144 * s, x + 144 * s), scene?.camera?.mode === 0 ? 132 * s : 32 * s);
          c.scale(s, s);
          panel(-136, -16, 272, 32);
          label('CLASSIC 1997 ◀  │  ▶ HD REMASTER', 0, 1, amber, 13);
          c.restore();
        }
      }
      // Keep the rear-view mirror in the HD portion even when the
      // supplemental HUD is disabled or replaced by Classic corner cards.
      if (scene?.camera?.mode === 0 && (mode === 'split' || hudStyle !== 'hd') &&
          scene.entities?.some(e => e.isPlayerPart && e.isCockpit)) {
        c.save();
        if (mode === 'split') {
          c.beginPath();
          c.rect(x + 2 * s, 0, w - x, h);
          c.clip();
        }
        drawCockpitOverlay({
          ctx: c, width: w, height: h, scene, mirrorSource, style: hdStats.style!,
        });
        c.restore();
      }
      if (hudStyle === 'classic' && classicCanvas) {
        for (const left of mode === 'split' ? [484] : [0, 484])
          c.drawImage(
            classicCanvas,
            left,
            360,
            156,
            120,
            left ? w - 234 * s : 0,
            h - 180 * s,
            234 * s,
            180 * s,
          );
      } else if (hudStyle !== 'off') {
        c.scale(s, s);
        const t = scene?.telemetry ?? {} as HdTelemetry,
          now = performance.now(),
          W = w / s,
          H = h / s;
        comic = (hdStats.renderStyle ?? hdStats.style) === 'comic';
        const cockpit = mode !== 'split' && hudStyle === 'hd' && scene?.camera?.mode === 0;
        const layout = cockpit ? cockpitLayout(W, H, scene) : null;
        if (layout) {
          // World-space target labels and speed streaks can cross any
          // screen coordinate. Reserve the mirror bezel.
          const r = layout.mirror;
          c.save();
          c.beginPath();
          c.rect(0, 0, W, H);
          c.rect(r.x, 0, r.width, r.y + r.height + 3);
          c.clip('evenodd');
        }
        const reduced = motion?.matches;
        if (!reduced && mode !== 'split' && comic && t.speedMph >= 65) speedLines(W, H, t.speedMph, now);
        const target = displayTarget(scene!, getVehicleName);
        const left = mode === 'split' ? x / s : 0;
        if (W - left >= 300) {
          const rackTop = weaponRack(t, scene?.equipment, W, H);
          anchors = { s, W, H, top: rackTop };
          c.save();
          c.beginPath();
          c.rect(left, 0, W - left, H);
          c.rect(W - 298, rackTop - 8, 298, H - rackTop + 8);
          c.clip('evenodd');
          lockWorld(target!, hdStats.lastCamera ?? scene?.camera!, W, H, rackTop, left);
          c.restore();
        }
        if (mode !== 'split' && hudStyle === 'hd') {
          radar(t, reduced ? 0 : now);
          lockCard(target!);
          damage(t, W, reduced ? 0 : now);
          drum(t.headingDeg || 0, H);
          status(W, hdStats, packStats, gamepad, layout?.badges);
          banner(toast, W, layout?.toast);
        }
        if (layout) {
          c.restore();
          drawCockpitOverlay({
            ctx: c, width: W, height: H, scene: scene!, mirrorSource, style: hdStats.style!, layout,
          });
        }
        instruments(t, W, H, scene?.camera?.mode === 0);
        if (lastGear && t.gear && lastGear !== t.gear)
          shift = { text: 'GEAR ' + t.gear, until: now + 250 };
        lastGear = t.gear;
        if (shift?.until! > now) badge(shift!, W / 2 + 167, H - 32);
        if (rack?.until! > now && anchors?.top! < H) badge(rack!, W - 337, H - 36);
        // An authored cockpit sight replaces the resting reticle. Keep
        // the outward kick visible around that sight during a burst.
        if (
          scene?.camera?.mode === 0 &&
          (t.firing || !scene.entities?.some((e) => e.isPlayerPart && /51rtc6/.test(e.asset)))
        ) {
          c.save();
          c.translate(W / 2, H / 2);
          const kick = t.firing && !reduced ? 6 + 2 * Math.sin(now * 0.04) : 0;
          if (kick) {
            c.shadowColor = amber;
            c.shadowBlur = 10 * s;
            arc(0, 0, 12 + kick, 0, tau, '#ffad4655', 2);
          }
          for (let i = 0; i < 4; i++) {
            c.rotate(pi / 2);
            line(8 + kick, 0, 19 + kick, 0, t.firing ? amber : '#ffedbfce', kick ? 2.5 : 1.6);
          }
          disc(0, 0, 1.6 + kick / 6, amber);
          c.restore();
        }
        if (mode !== 'split' && hudStyle === 'hd' && scene)
          combatFeedback(scene, hdStats.combat ?? {}, W, H, now);
      }
      c.restore();
    },
  };
}
