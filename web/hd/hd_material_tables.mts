import type { I76Archive, MatState, MaterialTables, TmtTable } from '../../types/hd';
// Material names are case-insensitive DOS filenames. Retain spaces in GEO
// slots, including the distinction between LF (left) and RT (right).
const decoder = new TextDecoder();
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const base = (name: string) => name.replace(/^.*[\\/]/, '').trimEnd().toLowerCase();
function field(b: Uint8Array, start: number, size: number) {
  let end = start;
  while (end < start + size && b[end]) end++;
  return decoder.decode(b.subarray(start, end)).trimEnd();
}

export function parseTmtTable(bytes: Uint8Array | null): TmtTable | null {
  if (!bytes || bytes.length < 72) return null;
  const d = view(bytes), kind = d.getUint32(20, true), count = d.getUint32(24, true);
  // Kind 1 is a single sequence. Kind 2 indexes row first, then phase.
  const rows = kind === 2 ? count : 1;
  const cols = kind === 1 ? count : kind === 2 ? d.getUint32(28, true) : 0;
  if (d.getUint32(0, true) !== 1 || 64 + rows * cols * 8 !== bytes.length) return null;
  const frames: string[][] = [];
  let p = 64;
  for (let r = 0; r < rows; r++) {
    const row: string[] = [];
    for (let c = 0; c < cols; c++, p += 8) {
      const tile = field(bytes, p, 8).toLowerCase();
      // Some panels have a NULL wreck entry. Hold the last valid tier.
      if (!tile || tile === 'null') {
        const fallback = row.at(-1) ?? frames[0]?.[c];
        if (!fallback) return null;
        row.push(fallback);
      } else {
        if (!/^[a-z0-9_]+$/.test(tile)) return null;
        row.push(tile + '.map');
      }
    }
    frames.push(row);
  }
  return { kind, rows, cols, frames };
}

// These BWD2 files have a REV chunk followed by a packed configuration.
// The 13-byte filename fields can contain unrelated bytes after the NUL.
function config(bytes: Uint8Array | null, tag: string, size: number) {
  if (!bytes || bytes.length < 28 + size || field(bytes, 0, 4) !== 'BWD2') return null;
  const d = view(bytes);
  for (let p = 8; p + 8 <= bytes.length;) {
    const len = d.getUint32(p + 4, true), id = field(bytes, p, 4);
    if (len < 8 || p + len > bytes.length || id === 'EXIT') break;
    if (id === tag && len >= size + 8) return bytes.subarray(p + 8, p + len);
    p += len;
  }
  return null;
}

export function parseVcfInfo(bytes: Uint8Array | null) {
  const b = config(bytes, 'VCFC', 42);
  if (!b) return null;
  return { variant: field(b, 0, 16), vdfName: base(field(b, 16, 13)),
    vtfName: base(field(b, 29, 13)) };
}

// Three 26-slot blocks (exterior, distant, cockpit), twelve component
// slots and one body colour. The slot ordinal matters even for NULL fields.
const slots: string[] = [];
for (const level of [1, 3, 5]) {
  for (const panel of ['ft', 'md', 'bk', 'tp'])
    for (const side of ['ft', 'bk', 'rt', 'lf', 'tp', 'un'])
      slots.push(`v${level} ${panel} ${side}.map`);
  slots.push(`v${level} fb ft.map`, `v${level} bb bk.map`);
}
for (let i = 1; i <= 12; i++) slots.push(`vc c${i} tp.map`);
slots.push('v1 bo dy.map');

export function parseVtfBindings(bytes: Uint8Array | null, name = '') {
  const b = config(bytes, 'VTFC', 29 + 13 * slots.length);
  if (!b) return null;
  const bindings: Map<string, string> = new Map();
  let scheme = Number(/(\d)(?:\.vtf)?$/i.exec(name)?.[1]) || null;
  for (const [i, slot] of slots.entries()) {
    const target = field(b, 29 + 13 * i, 13).toLowerCase();
    if (!/^[a-z0-9_]{1,8}\.(tmt|map)$/.test(target)) continue;
    bindings.set(slot, target);
    if (!scheme && target.endsWith('.tmt')) scheme = Number(target[0]) || null;
  }
  return { vdfName: base(field(b, 0, 13)), color: field(b, 13, 16), scheme, bindings };
}

export const isVirtualSlot = (name: string | null): name is string => /^v[135c] \w\w \w\w\.map$/i.test(name!);
const index = (value: number | undefined, size: number) => Number.isFinite(value) ? Math.max(0, Math.min(size - 1, Math.trunc(value!))) : 0;

// matState accepts vtfName or vcfName, optional numeric scheme for a
// family fallback, and zero-based row, frame or damageTier per panel.
// Never retain the selected frame on shared mesh or descriptor objects.
export function resolveMaterialFrame(archive: Pick<I76Archive, 'getTmtTable' | 'getVtfBindings' | 'getVcfInfo'>, geoName: string, rawTexName: string | null, matState: MatState = {}) {
  const raw = rawTexName ? base(rawTexName) : null;
  let target: string | null | undefined = raw;
  if (isVirtualSlot(raw)) {
    const vtfName = matState.vtfName || (matState.vcfName && archive.getVcfInfo(matState.vcfName)?.vtfName);
    const vtf = vtfName ? archive.getVtfBindings(vtfName) : null;
    target = vtf?.bindings?.get(raw);
    if (!target && geoName && raw[1] !== 'c') {
      const panel = raw.slice(3, 5) + raw.slice(6, 8).replace(/^lf$/, 'lt');
      target = (matState.scheme || 1) + base(geoName).slice(0, 2) + raw[1] + panel + '.tmt';
    }
  }
  const tmtName = target?.endsWith('.tmt') ? target : null;
  const table = tmtName && archive.getTmtTable(tmtName);
  const panel = /^\d\w\w[135]/.test(tmtName!);
  const row = table ? index(matState.row, table.rows) : 0;
  const frame = table ? index(matState.frame ?? (panel ? matState.damageTier : 0), table.cols) : 0;
  const texName = table ? table.frames[row][frame] : tmtName ? raw : target || raw;
  // Texture-level hints complement the per-face alphaTest/materialClass.
  return { texName, tmtName, row, frame, isAnimated: !!table && !panel && table.rows * table.cols > 1,
    isEmissive: /^cp\d\dlb[fb][12]/.test(texName!),
    isTransparent: /^(blade|wa..l[sfv]|zswl|zretc_|hl)/.test(texName!) };
}

export function createMaterialTables(getBytes: (name: string) => Uint8Array | null): MaterialTables {
  const cache = new Map();
  function reader(ext: string, parse: (bytes: Uint8Array | null, name: string) => unknown) {
    return (name: string) => {
      if (!name) return null;
      const key = base(name);
      const path = key.endsWith(ext) ? key : key + ext;
      if (!cache.has(path)) cache.set(path, parse(getBytes(path), path));
      return cache.get(path);
    };
  }
  const tables = {
    getTmtTable: reader('.tmt', parseTmtTable),
    getVtfBindings: reader('.vtf', parseVtfBindings),
    getVcfInfo: reader('.vcf', parseVcfInfo),
    resolveMaterialFrame: (geo: string, raw: string | null, state: MatState | undefined) => resolveMaterialFrame(tables, geo, raw, state),
    clear: () => cache.clear(),
  };
  return tables;
}

export function classifyRoadSurface(texName: string | null) {
  const name = base(texName || '');
  if (/lot|forecourt|_\dlt_/.test(name)) return 'lot';
  if (/^[ri]\d+d|^i.\d+[_a]d|dirt/.test(name)) return 'dirt';
  // W is the loose riverbed surface. Keep it off the painted asphalt path.
  if (/^[ri]\d+[gw]|^i.\d+[_a][gw]|gravel/.test(name)) return 'gravel';
  return 'asphalt';
}

export function drivableSurface(name: string) {
  if (/^i[cgjlmtxy]\d[_a][adw]\d{3}$/.test(name)) return 'junction';
  if (/^..\d[_a]lot\d$/.test(name)) return 'lot';
  return null;
}
