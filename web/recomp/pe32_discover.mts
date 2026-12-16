import type { PeSection, Pe32, Discovery } from '../../types/recomp';
// PE32 file-backed views. Outside the header reader all addresses are VAs.
const ascending = (a: number, b: number) => a - b;
const sortedSet = (values: Iterable<number>) => new Set([...values].sort(ascending));
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function sectionAt(sections: PeSection[], va: number, width = 1) {
  for (const s of sections) {
    if (va >= s.va && va + width <= s.va + s.data.length) return s;
  }
}

function read32(b: Uint8Array, i: number) {
  return (b[i] | b[i+1] << 8 | b[i+2] << 16 | b[i+3] << 24) >>> 0;
}

export function parsePe32(bytes: Uint8Array): Pe32 {
  const file = view(bytes);
  const u16 = (i: number) => file.getUint16(i, true);
  const u32 = (i: number) => file.getUint32(i, true);
  if (bytes.length < 64 || u16(0) !== 0x5a4d) throw Error('Expected DOS header');
  const pe = u32(60);
  if (pe < 64 || pe + 24 > bytes.length || u32(pe) !== 0x4550 || u16(pe+4) !== 0x14c)
    throw Error('Expected i386 PE');
  const n = u16(pe+6), opt = pe+24, size = u16(pe+20);
  if (size < 96 || opt + size + 40*n > bytes.length || u16(opt) !== 0x10b)
    throw Error('Invalid PE32 optional header or section table');
  const imageBase = u32(opt+28), imageSize = u32(opt+56), entry = u32(opt+16);
  if (!imageSize || imageBase + imageSize > 2**32 || entry >= imageSize)
    throw Error('Invalid PE image bounds');
  const entryVa = entry ? imageBase + entry : null;
  const sections: PeSection[] = [];
  for (let i = 0; i < n; i++) {
    const h = opt + size + 40*i;
    let name = '';
    for (let j = h; j < h+8 && bytes[j]; j++) name += String.fromCharCode(bytes[j]);
    const vSize = u32(h+8), rva = u32(h+12), rawSize = u32(h+16), rawOffset = u32(h+20);
    if ((rawSize && rawOffset + rawSize > bytes.length) || rva + (vSize || rawSize) > imageSize)
      throw Error('Invalid PE section bounds');
    const data = bytes.subarray(rawOffset, rawOffset + Math.min(rawSize, vSize || rawSize));
    sections.push({ name, va: imageBase + rva, vSize, rawOffset, rawSize,
                    executable: !!(u32(h+36) & 0x20000000), data });
  }
  const code = sections.filter(s => s.executable && s.data.length);
  const codeRanges = code.map(s => [s.va, s.va + s.data.length]).sort((a,b) => a[0]-b[0]);

  const directories = u32(opt+92);
  if (96 + 8*directories > size) throw Error('Truncated PE data directories');
  function directory(index: number) {
    if (index >= directories) return [0, 0];
    const offset = opt + 96 + index*8;
    const rva = u32(offset), len = u32(offset+4);
    if (!rva && !len) return [0, 0];
    if (!rva || !len) throw Error('Incomplete PE directory');
    if (len > bytes.length || rva + len > imageSize) throw Error('Invalid PE directory');
    return [imageBase+rva, imageBase+rva+len];
  }
  function offsetOf(va: number, width: number) {
    const s = sectionAt(sections, va, width);
    if (!s) throw Error('Unmapped PE directory address');
    return s.rawOffset + (va - s.va);
  }
  const word = (va: number) => u32(offsetOf(va, 4));
  const exports = new Set<number>(), iats = new Set<number>(), relocations = new Set<number>();
  const [exp, expEnd] = directory(0);
  if (exp) {
    if (expEnd-exp < 40) throw Error('Truncated PE export directory');
    const count = word(exp+20), table = imageBase + word(exp+28);
    if (count > bytes.length/4) throw Error('Invalid export count');
    for (let i = 0; i < count; i++) {
      const rva = word(table + i*4), va = imageBase + rva;
      if (rva && (va < exp || va >= expEnd) && sectionAt(code, va)) exports.add(va);
    }
  }
  const [iat, iatEnd] = directory(12);
  if (iat) {
    if ((iatEnd-iat) % 4) throw Error('Truncated PE IAT');
    offsetOf(iat, iatEnd-iat);
    for (let va = iat; va < iatEnd; va += 4) iats.add(va);
  }
  const [imports, importEnd] = directory(1);
  if (imports) {
    for (let desc = imports; ; desc += 20) {
      if (desc+20 > importEnd) throw Error('Truncated PE import descriptors');
      offsetOf(desc, 20);
      const thunk = word(desc+16);
      if (!thunk) {
        if (word(desc) || word(desc+4) || word(desc+8) || word(desc+12))
          throw Error('Invalid PE import descriptor');
        break;
      }
      if (iat && !iats.has(imageBase+thunk)) throw Error('Import outside PE IAT');
      for (let va = imageBase+thunk; !iats.has(va) && word(va); va += 4) iats.add(va);
    }
  }
  const [reloc, end] = directory(5);
  for (let pos = reloc; pos < end;) {
    if (pos+8 > end) throw Error('Truncated relocation block');
    const page = word(pos), length = word(pos+4);
    if (!page && !length) break;
    if (length < 8 || length % 2 || pos + length > end) throw Error('Invalid relocation block');
    for (let i = pos+8; i < pos+length; i += 2) {
      const fix = u16(offsetOf(i, 2));
      if (fix >>> 12 === 3) {
        const site = page + (fix & 4095);
        if (site+4 > imageSize) throw Error('Invalid relocation target');
        relocations.add(imageBase + site);
      }
    }
    pos += length;
  }
  return { imageBase, imageSize, entryVa, sections, codeRanges,
           iats: sortedSet(iats), exports: sortedSet(exports), relocations };
}

// Legacy x86 length tables. Low bits encode trailing bytes or variable widths.
const MODRM = 16, OPERAND = 5, ADDRESS = 6, FAR = 7;
const one = new Uint8Array(256), two = new Uint8Array(256).fill(MODRM);
for (let i = 0; i < 0x40; i += 8) one.set([MODRM, MODRM, MODRM, MODRM, 1, OPERAND], i);
one.set([MODRM, MODRM], 0x62);
one.set([OPERAND, MODRM|OPERAND, 1, MODRM|1], 0x68);
one.fill(1, 0x70, 0x80);
one.fill(MODRM, 0x80, 0x90);
one.set([MODRM|1, MODRM|OPERAND, MODRM|1, MODRM|1], 0x80);
one[0x9a] = one[0xea] = FAR;
one.fill(ADDRESS, 0xa0, 0xa4);
one.set([1, OPERAND], 0xa8);
one.fill(1, 0xb0, 0xb8);
one.fill(OPERAND, 0xb8, 0xc0);
one.set([MODRM|1, MODRM|1, 2, 0, MODRM, MODRM, MODRM|1, MODRM|OPERAND,
         3, 0, 2, 0, 0, 1], 0xc0);
one.fill(MODRM, 0xd0, 0xd4);
one[0xd4] = one[0xd5] = 1;
one.fill(MODRM, 0xd8, 0xe0);
one.fill(1, 0xe0, 0xe8);
one[0xe8] = one[0xe9] = OPERAND;
one[0xeb] = 1;
one[0xf6] = one[0xf7] = one[0xfe] = one[0xff] = MODRM;
for (const op of [5,6,7,8,9,0x0b,0x0e,0x30,0x31,0x32,0x33,0x34,0x35,0x37,
                  0x77,0xa0,0xa1,0xa2,0xa8,0xa9,0xaa]) two[op] = 0;
two.fill(OPERAND, 0x80, 0x90);
two.fill(0, 0xc8, 0xd0);
for (const op of [0x0f,0x70,0x71,0x72,0x73,0xa4,0xac,0xba,0xc2,0xc4,0xc5,0xc6])
  two[op] |= 1;

const NEXT = 0, CALL = 1, BRANCH = 2, JUMP = 3, STOP = 4, SWITCH = 5;
function decode(s: PeSection, start: number) {
  const b = s.data;
  let i = start, width = 4, address = 4, op;
  do {
    if (i >= b.length || i-start >= 15) return null;
    op = b[i++];
    if (op === 0x66) width = 2;
    else if (op === 0x67) address = 2;
    else if (op !== 0x64 && op !== 0x65 && op !== 0xf0 && op !== 0xf2 &&
             op !== 0xf3 && (op & 0xe7) !== 0x26) break;
  } while (true);

  let flags = one[op], kind = NEXT, target = -1, index = -1;
  if (op === 0x0f) {
    const ext = b[i++];
    flags = two[ext];
    if (ext === 0x38 || ext === 0x3a) {
      i++;
      flags = MODRM | (ext === 0x3a ? 1 : 0);
    } else if (ext >= 0x80 && ext <= 0x8f) kind = BRANCH;
    else if (ext === 0x0b) kind = STOP;
  } else if (op === 0xe8) kind = CALL;
  else if (op === 0xe9 || op === 0xeb) kind = JUMP;
  else if ((op >= 0x70 && op <= 0x7f) || (op >= 0xe0 && op <= 0xe3)) kind = BRANCH;
  else if (op === 0xc2 || op === 0xc3 || op === 0xca || op === 0xcb ||
           op === 0xcc || op === 0xcf || op === 0xea || op === 0xf4) kind = STOP;

  let imm = flags & 15;
  if (imm === OPERAND) imm = width;
  else if (imm === ADDRESS) imm = address;
  else if (imm === FAR) imm = width+2;
  if (flags & MODRM) {
    const m = b[i++], mod = m >>> 6, reg = (m >>> 3) & 7, rm = m & 7;
    if ((op === 0xf6 || op === 0xf7) && reg <= 1) imm = op === 0xf6 ? 1 : width;
    if (op === 0xff) {
      if (reg === 2 || reg === 3) kind = CALL;
      if (reg === 4 || reg === 5) kind = JUMP;
    }
    if (mod !== 3) {
      if (address === 2) {
        i += mod === 1 ? 1 : mod === 2 || rm === 6 ? 2 : 0;
      } else {
        let base = rm;
        if (rm === 4) {
          const sib = b[i++];
          base = sib & 7;
          if (op === 0xff && m === 0x24 && width === 4 && (sib & 0xc7) === 0x85 &&
              ((sib >> 3) & 7) !== 4) {
            kind = SWITCH;
            target = read32(b, i);
            index = (sib >> 3) & 7;
          }
        }
        i += mod === 1 ? 1 : mod === 2 || base === 5 ? 4 : 0;
      }
    }
  }
  const end = i + imm;
  if (end > b.length || end-start > 15) return null;
  if (kind === BRANCH || ((kind === CALL || kind === JUMP) && op !== 0xff)) {
    const delta = imm === 1 ? b[i] << 24 >> 24 :
                  imm === 2 ? b[i] | b[i+1] << 8 : read32(b, i);
    target = (s.va + end + delta) >>> 0;
    if (imm === 2) target &= 0xffff;
  }
  return { end, kind, target, index, op };
}

function prologue(b: Uint8Array, i: number) {
  const op = b[i], m = b[i+1];
  if (op === 0x55 || op === 0x56 || op === 0x57 || op === 0x53) return true;
  if ((op === 0x81 || op === 0x83) && m === 0xec) return true;
  if (op === 0x8b) {
    // Stack argument load or initialization of ECX.
    return (m < 0xc0 && (m & 7) === 4 && b[i+2] === 0x24) || (m & 0x38) === 8;
  }
  if (op === 0x64 && m === 0xa1 && i+6 <= b.length && !read32(b, i+2)) return true;
  if (op === 0x6a && m === 0xff && b[i+2] === 0x68) return true;
  return (op === 0x31 || op === 0x33) && m === 0xc0 &&
         (b[i+2] === 0xc3 || b[i+2] === 0xc2);
}

// Only accept compares on decoded boundaries, followed immediately by JA/JAE.
function switchLimit(s: PeSection, pc: number, index: number, seen: Set<number>) {
  const b = s.data;
  for (let va = pc-1; va >= Math.max(s.va, pc-32); va--) {
    if (!seen.has(va)) continue;
    let i = va-s.va, bound;
    if (index === 0 && b[i] === 0x3d) {
      bound = read32(b, i+1);
      i += 5;
    } else if ((b[i] === 0x81 || b[i] === 0x83) && b[i+1] === 0xf8+index) {
      if (b[i] === 0x83) {
        bound = (b[i+2] << 24 >> 24) >>> 0;
        i += 3;
      } else {
        bound = read32(b, i+2);
        i += 6;
      }
    } else continue;
    if (!seen.has(s.va+i)) break;
    const guard = b[i] === 0x0f ? b[i+1]-0x10 : b[i];
    if (guard === 0x77 || guard === 0x73) return Math.min(1024, bound + (guard === 0x77 ? 1 : 0));
    break;
  }
  return 1024;
}

function mergeBlocks(blocks: number[][]) {
  blocks.sort((a,b) => a[0]-b[0]);
  const ranges = [];
  for (const block of blocks) {
    const prev = ranges[ranges.length-1];
    if (prev && block[0] < prev[1]) return null; // edge into an instruction
    if (prev && block[0] === prev[1]) prev[1] = block[1];
    else ranges.push(block);
  }
  return ranges;
}

export function discoverPe32(bytes: Uint8Array): Discovery {
  const begin = performance.now();
  const { relocations, ...pe } = parsePe32(bytes);
  const { sections, iats, entryVa } = pe;
  const code = sections.filter(s => s.executable);
  const roots = new Set(pe.exports);
  if (entryVa !== null) roots.add(entryVa);

  // A relocation may reference a switch case whose first instruction also
  // looks like a prologue. Calls, alignment and PE metadata take precedence.
  const pointerOnly = new Set<number>(), cases = new Set<number>();
  function addRoot(pc: number, pointer = false) {
    if (!pointer) pointerOnly.delete(pc);
    const s = sectionAt(code, pc);
    if (!s || roots.has(pc)) return;
    const b = s.data, i = pc-s.va;
    if (b[i] === 0xff && b[i+1] === 0x25 && i+6 <= b.length && iats.has(read32(b, i+2))) return;
    if (pointer && !prologue(b, i)) return;
    if (pointer) pointerOnly.add(pc);
    roots.add(pc);
  }

  for (const s of code) {
    const b = s.data;
    for (let i = 0; i < b.length;) {
      const ins = decode(s, i);
      if (!ins) { i++; continue; }
      i = ins.end;
      if (ins.kind === CALL && ins.target !== -1) addRoot(ins.target);
      if ((ins.kind === JUMP || ins.kind === SWITCH || ins.op === 0xc2 ||
           ins.op === 0xc3 || ins.op === 0xca || ins.op === 0xcb ||
           ins.op === 0xea || ins.op === 0xcc || ins.op === 0x90) &&
          !((s.va+i) & 15) && i < b.length && b[i] !== 0x90 && b[i] !== 0xcc &&
          (b[i] || b[i+1])) addRoot(s.va+i);
    }
  }
  for (const s of sections) {
    if (s.name !== '.data' && s.name !== '.rdata') continue;
    for (let i = -s.va & 3; i+4 <= s.data.length; i += 4) addRoot(read32(s.data, i), true);
  }
  for (const site of relocations) {
    const s = sectionAt(sections, site, 4);
    if (s) addRoot(read32(s.data, site-s.va), true);
  }

  // Linear decode can lose synchronization at embedded tables. Decode afresh
  // at every reachable edge and track contiguous runs instead of sorting PCs.
  const jumps: {start: number, target: number, tail: boolean}[] = [];
  function body(start: number) {
    const pending = [start], seen = new Set<number>(), entries = new Set([start]), blocks = [];
    while (pending.length) {
      const lo = pending.pop()!;
      if (seen.has(lo)) continue;
      const s = sectionAt(code, lo);
      if (!s) return null;
      let pc = lo;
      while (!seen.has(pc)) {
        const ins = decode(s, pc-s.va);
        if (!ins) return null;
        seen.add(pc);
        const { kind, target } = ins;
        const next = s.va + ins.end;
        if (kind === CALL && target !== -1) addRoot(target);
        if (kind === BRANCH) pending.push(target);
        if (kind === JUMP && target !== -1) {
          const tail = roots.has(target);
          jumps.push({ start, target, tail });
          if (!tail) pending.push(target);
        }
        if (kind === SWITCH) {
          const limit = switchLimit(s, pc, ins.index, seen);
          for (let j = 0; j < limit; j++) {
            const va = target + 4*j, table = sectionAt(sections, va, 4);
            if (!table) break;
            const dest = read32(table.data, va-table.va);
            if (!sectionAt(code, dest)) break;
            if (!entries.has(dest)) pending.push(dest);
            cases.add(dest);
            entries.add(dest);
          }
        }
        pc = next;
        if (kind === STOP || kind === JUMP || kind === SWITCH) break;
        if (ins.end === s.data.length) { pending.push(pc); break; }
      }
      blocks.push([lo, pc]);
    }
    const ranges = mergeBlocks(blocks);
    return ranges && { pc: start, entries: [...entries].sort(ascending), ranges };
  }

  // Set iteration visits newly added calls. Revisit bodies that crossed a
  // tail-call boundary before the corresponding root was known.
  const bodies = new Map<number, ReturnType<typeof body>>();
  for (const pc of roots) bodies.set(pc, body(pc));
  for (const pc of pointerOnly) {
    if (cases.has(pc)) {
      roots.delete(pc);
      bodies.delete(pc);
    }
  }
  const revisit = new Set<number>();
  for (const { start, target, tail } of jumps) {
    if (tail !== roots.has(target) && roots.has(start)) revisit.add(start);
  }
  for (const pc of revisit) bodies.set(pc, body(pc));
  const functions = [...bodies.values()].filter(value => !!value).sort((a,b) => a.pc-b.pc);
  const stats = { roots: roots.size, discovered: functions.length,
                  rejected: roots.size-functions.length, ms: performance.now()-begin };
  return { ...pe, functions, stats };
}
