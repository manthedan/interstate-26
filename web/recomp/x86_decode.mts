import type { Instruction, Operand } from '../../types/recomp';
// IA-32, flat 32-bit addressing. Operand widths are bytes. A null base/index
// means absent (register zero is EAX). Relative operands hold absolute VAs.
const alu = 'add or adc sbb and sub xor cmp'.split(' ');
const shifts = 'rol ror rcl rcr shl shr shl sar'.split(' ');
const bits = ['bt', 'bts', 'btr', 'btc'];
const segments: Record<number, string> = { 0x26: 'es', 0x2e: 'cs', 0x36: 'ss', 0x3e: 'ds', 0x64: 'fs' };
const reg = (r: number, width: number) => ({ kind: 'reg' as const, r, width });
const imm = (value: number, width: number) => ({ kind: 'imm' as const, value, width });
const st = (i: number) => ({ kind: 'st' as const, i, width: 8 });
const fpMath = 'add mul com comp sub subr div divr'.split(' ');
const fpMemory: Record<number, (string | null)[]> = {
  0xd9: ['fld', null, 'fst', 'fstp', null, 'fldcw', null, 'fnstcw'],
  0xdb: ['fild', null, 'fist', 'fistp', null, 'fld', null, 'fstp'],
  0xdd: ['fld', null, 'fst', 'fstp', 'frstor', null, 'fnsave', 'fnstsw'],
  0xdf: ['fild', null, 'fist', 'fistp', null, 'fild', null, 'fistp'],
};
const fpSpecial: Record<number, string> = {
  0xd0: 'fnop',
  0xe0: 'fchs',
  0xe1: 'fabs',
  0xe4: 'ftst',
  0xe5: 'fxam',
  0xe8: 'fld1',
  0xe9: 'fldl2t',
  0xea: 'fldl2e',
  0xeb: 'fldpi',
  0xec: 'fldlg2',
  0xed: 'fldln2',
  0xee: 'fldz',
  0xf0: 'f2xm1',
  0xf1: 'fyl2x',
  0xf2: 'fptan',
  0xf3: 'fpatan',
  0xf5: 'fprem1',
  0xf6: 'fdecstp',
  0xf7: 'fincstp',
  0xf8: 'fprem',
  0xf9: 'fyl2xp1',
  0xfa: 'fsqrt',
  0xfb: 'fsincos',
  0xfc: 'frndint',
  0xfd: 'fscale',
  0xfe: 'fsin',
  0xff: 'fcos',
};

function x87(op: number, m: number, rm: Operand, finish: (mnemonic: string | null | false | undefined, ...operands: Operand[]) => Instruction) {
  const fn = (m >> 3) & 7,
    i = m & 7,
    mem = m < 0xc0;
  if (mem && op & 1) {
    const name = fpMemory[op][fn];
    if (op === 0xd9) rm.width = fn >= 4 ? 2 : 4;
    if (op === 0xdb) rm.width = fn >= 4 ? 10 : 4;
    if (op === 0xdf) rm.width = fn >= 4 ? 8 : 2;
    if (op === 0xdd) rm.width = fn === 7 ? 2 : fn >= 4 ? 108 : 8;
    return finish(name, rm);
  }
  if (!mem) {
    if (op === 0xd9) return fn < 2 ? finish(fn ? 'fxch' : 'fld', st(i)) : finish(fpSpecial[m]);
    if (op === 0xdd) return finish(['ffree', null, 'fst', 'fstp', 'fucom', 'fucomp'][fn], st(i));
    if (op === 0xdb || op === 0xdf) {
      if (op === 0xdf && m === 0xe0) return finish('fnstsw', reg(0, 2));
      if (fn === 5 || fn === 6) return finish((fn === 5 ? 'fucomi' : 'fcomi') + (op === 0xdf ? 'p' : ''), st(i));
      return finish(op === 0xdb && { 0xe2: 'fnclex', 0xe3: 'fninit' }[m]);
    }
    if (op === 0xda) return finish(m === 0xe9 && 'fucompp', st(1));
    if (op === 0xde && (fn === 2 || fn === 3)) return finish(m === 0xd9 && 'fcompp', st(1));
  }
  const integer = mem && (op & 2) !== 0;
  const other = mem ? rm : st(i);
  if (mem) rm.width = op === 0xdc ? 8 : op === 0xde ? 2 : 4;
  const destI = !mem && op >= 0xdc;
  const name = (integer ? 'fi' : 'f') + fpMath[destI && fn >= 4 ? fn ^ 1 : fn];
  if (fn === 2 || fn === 3) return finish(name, other);
  return destI ? finish(name + (op === 0xde ? 'p' : ''), other, st(0)) : finish(name, st(0), other);
}

const simple: Record<number, string> = {
  0x60: 'pushad',
  0x61: 'popad',
  0x90: 'nop',
  0x9b: 'wait',
  0x9c: 'pushfd',
  0x9d: 'popfd',
  0x9e: 'sahf',
  0x9f: 'lahf',
  0xc9: 'leave',
  0xf5: 'cmc',
  0xf8: 'clc',
  0xf9: 'stc',
  0xfc: 'cld',
  0xfd: 'std',
};
export function decodeX86(bytes: Uint8Array, offset = 0, va = offset): Instruction {
  let p = offset,
    opSize = 4,
    seg: string | null = null,
    rep = 0,
    lock = false,
    opcode: number,
    modrm: number | null = null;
  function fail(): never {
    throw new RangeError(
      'invalid or unsupported x86 opcode 0x' + opcode?.toString(16) + ' at 0x' + va.toString(16),
    );
  }
  function byte() {
    if (p >= bytes.length || p - offset >= 15 || p < 0) fail();
    return bytes[p++];
  }
  function uint(n: number) {
    let x = byte();
    if (n > 1) x |= byte() << 8;
    if (n === 4) x |= (byte() << 16) | (byte() << 24);
    return x >>> 0;
  }
  const signed = (n: number) => (uint(n) << (32 - n * 8)) >> (32 - n * 8);
  const immediate = (n: number) => imm(uint(n), n);
  const relative = (n: number) => {
    const d = signed(n);
    return { kind: 'rel' as const, target: ((va + (p - offset) + d) & (n === 2 ? 0xffff : -1)) >>> 0, width: n };
  };
  function finish(mnemonic: string | null | false | undefined, ...operands: Operand[]) {
    if (!mnemonic) fail();
    return {
      va,
      opcode,
      mnemonic,
      size: p - offset,
      opSize,
      seg,
      rep,
      lock,
      operands,
      modrm,
      cc: mnemonic.endsWith('cc') ? opcode & 15 : null,
    };
  }
  function rm(n: number) {
    const m = (modrm = byte()),
      mode = m >> 6;
    let base: number | null = m & 7,
      index = null,
      scale = 1,
      disp = 0;
    if (mode === 3) return reg(base, n);
    if (base === 4) {
      const sib = byte();
      scale = 1 << (sib >> 6);
      index = (sib >> 3) & 7;
      base = sib & 7;
      if (index === 4) index = null;
    }
    if (!mode && base === 5) {
      base = null;
      disp = uint(4);
    } else if (mode) disp = signed(mode === 1 ? 1 : 4);
    return { kind: 'mem' as const, base, index, scale, disp, seg, width: n };
  }
  const group = () => (modrm! >> 3) & 7;
  const pair = (name: string, n: number, reverse = false, destWidth = n) => {
    const a = rm(n),
      b = reg(group(), destWidth);
    if (name === 'lea' && a.kind !== 'mem') fail();
    return reverse ? finish(name, b, a) : finish(name, a, b);
  };
  for (;;) {
    opcode = byte();
    if (opcode === 0x66) opSize = 2;
    else if (segments[opcode]) seg = segments[opcode];
    else if (opcode === 0xf2 || opcode === 0xf3) rep = opcode;
    else if (opcode === 0xf0) lock = true;
    else break;
  }
  const o = opcode,
    w = opSize,
    n = o & 1 ? w : 1,
    r = o & 7;
  if (simple[o]) return finish(simple[o]);
  if (o < 0x40 && r <= 5)
    return r < 4 ? pair(alu[o >> 3], n, !!(o & 2)) : finish(alu[o >> 3], reg(0, n), immediate(n));
  if (o === 0x6 || o === 0x1e) return finish('push', imm(0x23, w));
  if (o === 0x7) return finish('pop', { kind: 'es', width: w });
  if (o === 0xf) {
    const t = byte();
    opcode = 0xf00 + t;
    if (t === 0x1f) {
      const a = rm(w);
      return finish(!group() && 'nop', a);
    }
    if (t === 0x31 || t === 0xa2) return finish(t === 0x31 ? 'rdtsc' : 'cpuid');
    if (t >> 4 === 4) return pair('cmovcc', w, true);
    if (t >> 4 === 8) return finish('jcc', relative(w));
    if (t >> 4 === 9) return finish('setcc', rm(1));
    if ((t & 0xf6) === 0xb6) return pair(t & 8 ? 'movsx' : 'movzx', 1 + (t & 1), true, w);
    if (t === 0xaf || t === 0xbc || t === 0xbd) return pair(t === 0xaf ? 'imul' : t & 1 ? 'bsr' : 'bsf', w, true);
    if ((t & 0xe7) === 0xa3) return pair(bits[(t >> 3) & 3], w);
    if (t === 0xba) {
      const a = rm(w);
      return finish(bits[group() - 4], a, immediate(1));
    }
    if ((t & 0xf6) === 0xa4)
      return finish(t & 8 ? 'shrd' : 'shld', rm(w), reg(group(), w), t & 1 ? reg(1, 1) : immediate(1));
    fail();
  }
  if (o >= 0x40 && o < 0x60) return finish(['inc', 'dec', 'push', 'pop'][(o - 0x40) >> 3], reg(r, w));
  if (o >= 0x68 && o <= 0x6b) {
    const a = o & 1 ? rm(w) : null,
      b = o & 2 ? imm(signed(1), w) : immediate(w);
    return a ? finish('imul', reg(group(), w), a, b) : finish('push', b);
  }
  if (o >= 0x70 && o < 0x80) return finish('jcc', relative(1));
  if (o === 0x80 || o === 0x81 || o === 0x83) {
    const a = rm(n);
    return finish(alu[group()], a, o === 0x83 ? imm(signed(1), n) : immediate(n));
  }
  if (o >= 0x84 && o <= 0x8b) return pair(o < 0x86 ? 'test' : o < 0x88 ? 'xchg' : 'mov', n, o >= 0x8a);
  if (o === 0x8d) return pair('lea', w, true);
  if (o === 0x8f) {
    const a = rm(w);
    return finish(!group() && 'pop', a);
  }
  if (o >= 0x91 && o <= 0x97) return finish('xchg', reg(0, w), reg(r, w));
  if (o === 0x98 || o === 0x99) return finish(o === 0x98 ? (w === 4 ? 'cwde' : 'cbw') : w === 4 ? 'cdq' : 'cwd');
  if (o >= 0xa0 && o <= 0xa3) {
    const a = reg(0, n),
      b = { kind: 'mem' as const, base: null, index: null, scale: 1, disp: uint(4), seg, width: n };
    return o & 2 ? finish('mov', b, a) : finish('mov', a, b);
  }
  if (o === 0xa8 || o === 0xa9) return finish('test', reg(0, n), immediate(n));
  if (o >= 0xa4 && o <= 0xaf) return finish(['movs', 'cmps', null, 'stos', 'lods', 'scas'][(o - 0xa4) >> 1]);
  if (o >= 0xb0 && o <= 0xbf) {
    const size = o < 0xb8 ? 1 : w;
    return finish('mov', reg(r, size), immediate(size));
  }
  if (o === 0xc0 || o === 0xc1 || (o >= 0xd0 && o <= 0xd3)) {
    const a = rm(n);
    return finish(shifts[group()], a, o < 0xd0 ? immediate(1) : o & 2 ? reg(1, 1) : imm(1, 1));
  }
  if (o === 0xc2 || o === 0xc3) return finish('ret', o === 0xc2 ? immediate(2) : imm(0, 2));
  if (o === 0xc6 || o === 0xc7) {
    const a = rm(n);
    return finish(!group() && 'mov', a, immediate(n));
  }
  if (o === 0xd7) return finish('xlat');
  if (o >= 0xd8 && o < 0xe0) {
    const a = rm(w);
    return x87(o, modrm!, a, finish);
  }
  if (o >= 0xe0 && o <= 0xe3) return finish(['loopnz', 'loopz', 'loop', 'jecxz'][r], relative(1));
  if (o === 0xe8 || o === 0xe9 || o === 0xeb)
    return finish(o === 0xe8 ? 'call' : 'jmp', relative(o === 0xeb ? 1 : w));
  if (o === 0xf6 || o === 0xf7) {
    const a = rm(n);
    return group() === 0
      ? finish('test', a, immediate(n))
      : finish([null, null, 'not', 'neg', 'mul', 'imul', 'div', 'idiv'][group()], a);
  }
  if (o >= 0xfe) {
    const a = rm(n);
    return finish((o === 0xff || group() < 2) && ['inc', 'dec', 'call', null, 'jmp', null, 'push'][group()], a);
  }
  fail();
}
