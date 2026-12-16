import type { GuestFunction, Instruction, Operand, Discovery, Program, WasmWriter } from '../../types/recomp';
type MemoryOperand = Extract<Operand, {kind: 'mem'}>;
type Section = { va: number, data: Uint8Array };
type Helpers = Record<string, number> & { read: number[], write: number[], crt: Imports };
type Imports = Map<number, { index: number, token: number }>;
import { decodeX86 } from './x86_decode.mts';
import { WasmModule, I32, F64, VOID } from './wasm_emit.mts';

export const COMPILER_VERSION = 'x86-wasm-v3';
// Cpu offsets from the wasm32 ABI.
const FIP = 136,
  FOO = 140,
  FCS = 144,
  FOP = 146,
  FOS = 148;
const DEFINED = 4,
  AX = 8,
  CX = 12,
  DX = 16,
  SP = 24,
  BP = 28,
  FLAGS = 40,
  SW = 52,
  CW = 56,
  TOP = 60,
  TAG = 64,
  ST = 72;
const FS = 0x6fe00000;
const EQZ = 0x45,
  EQ = 0x46,
  NE = 0x47,
  LTU = 0x49,
  LEU = 0x4d,
  ADD = 0x6a,
  SUB = 0x6b,
  AND = 0x71,
  OR = 0x72,
  XOR = 0x73,
  SHL = 0x74,
  SAR = 0x75,
  SHR = 0x76,
  DROP = 0x1a;
// Compact ABI signatures: i = i32, f = f64, absent result = void.
const runtime = {
  cr: 'iii:i',
  cw: 'iiii',
  n_call: 'ii',
  n_indirect: 'iii',
  cpu_import: 'iii',
  unlifted_call: 'ii',
  cpu_fail: 'ii',
  adc_sbb: 'iiiii:i',
  shift: 'iiiii:i',
  shld: 'iiiii:i',
  shrd: 'iiiii:i',
  imul: 'iiii:i',
  mul_div: 'iiii',
  bsf: 'iiii:i',
  bt: 'iiiii:i',
  string: 'iiiii',
  sahf: 'i',
  leave: 'i',
  pushad: 'ii',
  popad: 'ii',
  cpuid: 'i',
  rdtsc: 'i',
  cf: 'iii:f',
  cs: 'iifi',
  fild: 'iii:f',
  fist: 'iii',
  fop: 'iffi:f',
  fcmp: 'iff',
  fcomi: 'iff',
  finit: 'i',
  floadcw: 'ii',
  fsw: 'i:i',
  fexam: 'i',
  fldpi: 'i',
  fprem: 'i',
  fprem1: 'i',
  frndint: 'i',
  fscale: 'i',
  ftrans: 'iii',
  fnsave: 'iii',
  frstor: 'ii',
};
// All arithmetic helpers use the same masked result and flag layout as cpu.h.
function resultFlags(w: WasmWriter, v: number, bits: number) {
  w.get(v).i(255).byte(AND).byte(0x69).i(1).byte(AND).byte(EQZ).i(2).byte(SHL).byte(OR);
  w.get(v).byte(EQZ).i(6).byte(SHL).byte(OR);
  w.get(v)
    .i(bits - 8)
    .byte(SHR)
    .i(128)
    .byte(AND)
    .byte(OR)
    .store(FLAGS)
    .get(v);
}
function truncate(w: WasmWriter, bits: number) {
  if (bits < 32) w.i((1 << bits) - 1).byte(AND);
}
function signed(w: WasmWriter, bits: number) {
  if (bits < 32) w.byte(bits === 8 ? 0xc0 : 0xc1);
}
const aluOp = [ADD, SUB, AND, XOR, OR, ADD, SUB];
const shifts: Record<string, number> = { shl: SHL, shr: SHR, sar: SAR };
function integerHelpers(def: (name: string, signature: string, ...locals: number[]) => WasmWriter) {
  const a = 1,
    b = 2,
    v = 3,
    cf = 4;
  for (const bits of [8, 16, 32]) {
    for (const [op, code] of aluOp.entries()) {
      const w = def('alu' + bits + op, 'iii:i', 2);
      const carry = op >= 5,
        sub = code === SUB,
        logic = op >= 2 && !carry;
      w.get(b);
      truncate(w, bits);
      w.set(b).get(a).get(b);
      if (carry) w.get().load(FLAGS).i(1).byte(AND).tee(cf).byte(ADD);
      w.byte(code);
      truncate(w, bits);
      w.set(v);
      w.get().get().load(DEFINED);
      if (logic) w.i(~16).byte(AND);
      w.i(logic ? 0x8c5 : 0x8d5)
        .byte(OR)
        .store(DEFINED);
      w.get().get().load(FLAGS).i(~0x8d5).byte(AND);
      if (!logic) {
        const x = sub ? a : v,
          y = sub ? b : a;
        w.get(x).get(y).byte(LTU);
        if (carry) w.get(x).get(y).byte(EQ).get(cf).byte(AND).byte(OR);
        w.byte(OR).get(a).get(b).byte(XOR);
        if (!sub) w.i(-1).byte(XOR);
        w.get(a)
          .get(v)
          .byte(XOR)
          .byte(AND)
          .i(bits - 1)
          .byte(SHR)
          .i(1)
          .byte(AND)
          .i(11)
          .byte(SHL)
          .byte(OR);
      }
      w.get(a).get(b).byte(XOR).get(v).byte(XOR).i(16).byte(AND).byte(OR);
      resultFlags(w, v, bits);
    }
    for (const [name, code] of Object.entries(shifts)) {
      const w = def(name + bits, 'iii:i', 2);
      w.get(b).i(31).byte(AND).tee(b).byte(EQZ).if().get(a).ret().end();
      if (code === SAR) {
        w.get(a);
        signed(w, bits);
        w.set(a);
      }
      w.get(a).get(b).byte(code);
      truncate(w, bits);
      w.set(v);
      // Shifting by count-1 keeps the last shifted bit even at count == bits.
      w.get(a).get(b).i(1).byte(SUB).byte(code);
      if (code === SHL) w.i(bits - 1).byte(SHR);
      w.i(1).byte(AND).set(cf);
      w.get().get().load(DEFINED).i(~0x8d5).byte(AND).i(0xc4).byte(OR);
      if (code === SAR) w.i(1);
      else w.get(b).i(bits).byte(LTU);
      w.byte(OR).get(b).i(1).byte(EQ).i(11).byte(SHL).byte(OR).store(DEFINED);
      w.get().get().load(FLAGS).i(~0x8d5).byte(AND).get(cf).byte(OR);
      if (code === SHL)
        w.get(v)
          .i(bits - 1)
          .byte(SHR)
          .get(cf)
          .byte(XOR)
          .i(11)
          .byte(SHL)
          .byte(OR);
      if (code === SHR)
        w.get(a)
          .i(bits - 1)
          .byte(SHR)
          .get(b)
          .i(1)
          .byte(EQ)
          .byte(AND)
          .i(11)
          .byte(SHL)
          .byte(OR);
      resultFlags(w, v, bits);
    }
    if (bits === 8) continue;
    const w = def('imul' + bits, 'iii:i', 1, 0, 1);
    w.get().get().load(DEFINED).i(~0x8d5).byte(AND).i(0x801).byte(OR).store(DEFINED);
    w.get().get().load(FLAGS).i(~0x801).byte(AND);
    for (const arg of [a, b]) {
      w.get(arg);
      signed(w, bits);
      w.byte(0xac); // i64.extend_i32_s
    }
    w.byte(0x7e).tee(4).byte(0xa7).tee(v);
    signed(w, bits);
    w.byte(0xac).get(4).byte(0x52).i(0x801).byte(0x6c).byte(OR).store(FLAGS).get(v);
  }
}

const FEQ = 0x61,
  FLT = 0x63,
  FGT = 0x64,
  FABS = 0x99,
  FNEG = 0x9a,
  FSQRT = 0x9f,
  FADD = 0xa0,
  FSUB = 0xa1,
  FMUL = 0xa2,
  FDIV = 0xa3;
const AS_LONG = 0xbd,
  AS_DOUBLE = 0xbf,
  EXTEND = 0xac,
  SELECT = 0x1b;

// playable_x87.c: directed rounding requires the sign of the exact residual.
// For normal x,y and z close to x*y, compute |x*y|-|z| in units of the
// product's least significant bit. The aligned significands have ~106 bits,
// but the difference is only a few ulps (< 2^55 units), so i64 wrap is exact.
// Used for p=a*b, a=q*b and a=sqrt(a)^2. Caller guards exponent extremes.
function productResidual(w: WasmWriter, x: number, y: number, z: number) {
  // Reinterpret the largest subnormal and smallest normal to get the
  // fraction mask (2^52 - 1) and implicit leading bit (2^52).
  const mantissa = (i: number) => {
    w.get(i)
      .byte(AS_LONG)
      .f(Number.MIN_VALUE * (2 ** 52 - 1))
      .byte(AS_LONG)
      .byte(0x83);
    w.f(2 ** -1022)
      .byte(AS_LONG)
      .byte(0x84);
  };
  const exponent = (i: number) => w.get(i).byte(FABS).byte(AS_LONG).i(52).byte(EXTEND).byte(0x88);
  mantissa(x);
  mantissa(y);
  w.byte(0x7e);
  mantissa(z);
  exponent(z);
  w.i(1023 + 52)
    .byte(EXTEND)
    .byte(0x7c);
  exponent(x);
  w.byte(0x7d);
  exponent(y);
  w.byte(0x7d).byte(0x86).byte(0x7d);
}

function floatHelpers(def: (name: string, signature: string, ...locals: number[]) => WasmWriter, h: Helpers) {
  // Unordered comparisons also set sticky IE in FAST_X87.
  const cmp = def('compare', 'iff');
  cmp.get().get().load(SW).i(~0x4700).byte(AND);
  cmp.i(0x100).i(0x4000).i(0).i(0x4501);
  cmp.get(1).get(2).byte(FGT).byte(SELECT);
  cmp.get(1).get(2).byte(FEQ).byte(SELECT);
  cmp.get(1).get(2).byte(FLT).byte(SELECT).byte(OR).store(SW);

  // Move one representable step if the nearest value lies on the wrong
  // side. Truncation only steps toward zero. Exact results retain signed zero.
  const adjust = (w: WasmWriter, rc: number, r: number, err: number, single: boolean) => {
    w.get(err).f(0).byte(FLT).get(rc).i(1).byte(EQ).byte(AND);
    w.get(err).f(0).byte(FGT).get(rc).i(2).byte(EQ).byte(AND).byte(OR);
    w.get(r).f(0).byte(FGT).get(err).f(0).byte(FLT).byte(AND);
    w.get(r).f(0).byte(FLT).get(err).f(0).byte(FGT).byte(AND).byte(OR);
    w.get(rc)
      .i(3)
      .byte(EQ)
      .byte(AND)
      .byte(OR)
      .if(single ? I32 : F64);
    if (single) w.get(r).byte(0xb6).byte(0xbc);
    else w.get(r).byte(AS_LONG);
    w.i(1).i(-1).get(r).byte(AS_LONG).i(0).byte(EXTEND).byte(0x53);
    w.get(err).f(0).byte(FLT).byte(EQ).byte(SELECT);
    if (single) w.byte(ADD);
    else w.byte(EXTEND).byte(0x7c).byte(AS_DOUBLE);
    w.else().get(r);
    if (single) w.byte(0xb6).byte(0xbc);
    w.end();
  };
  const cast = def('floatBits', 'if:i', 1, 2);
  cast.get(1).byte(0xb6).byte(0xbb).set(3);
  cast.get().load(CW).i(10).byte(SHR).i(3).byte(AND).tee(2).byte(EQZ);
  cast.get(1).get(3).byte(FEQ).byte(OR).if().get(1).byte(0xb6).byte(0xbc).ret().end();
  cast.get(1).get(3).byte(FSUB).set(4);
  adjust(cast, 2, 3, 4, true);

  for (const op of [0, 1, 2, 3, 8]) {
    const w = def('round' + op, 'iff:f', 1, 3, 1);
    const a = 1,
      b = 2,
      rc = 3,
      r = 4,
      err = 5,
      temp = 6;
    w.get().load(CW).i(10).byte(SHR).i(3).byte(AND).set(rc);
    if (op === 8) w.get(a).byte(FSQRT);
    else w.get(a).get(b).byte([FADD, FSUB, FMUL, FDIV][op]);
    w.set(r);
    if (op <= 1) {
      // Knuth TwoSum, including cancellation.
      if (op === 1) w.get(b).byte(FNEG).set(b);
      w.get(r).get(a).byte(FSUB).set(temp);
      w.get(a).get(r).get(temp).byte(FSUB).byte(FSUB);
      w.get(b).get(temp).byte(FSUB).byte(FADD).set(err);
    } else {
      // An exact zero factor (or zero numerator) needs no adjustment.
      w.get(a).f(0).byte(FEQ);
      if (op === 2) w.get(b).f(0).byte(FEQ).byte(OR);
      w.if().get(r).ret().end();
      // Preserve the runtime's fma underflow and special-value behaviour.
      const x = op === 2 ? a : r,
        y = op === 8 ? r : b,
        z = op === 2 ? r : a;
      w.get(x)
        .byte(FABS)
        .f(2 ** -1022)
        .byte(FLT);
      w.get(y)
        .byte(FABS)
        .f(2 ** -1022)
        .byte(FLT)
        .byte(OR);
      w.get(z)
        .byte(FABS)
        .f(2 ** -900)
        .byte(FLT)
        .byte(OR);
      for (const i of [a, b, r]) w.get(i).byte(FABS).f(Infinity).byte(FLT).byte(EQZ).byte(OR);
      w.if().get().get(a).get(b).i(op).call(h.fop).ret().end();
      // The residual is already in magnitude space. In division and
      // square root its sign is reversed. Adjust the bits directly,
      // avoiding a conversion to f64 and a second floating sign test.
      productResidual(w, x, y, z);
      w.set(7).get(r).byte(AS_LONG);
      w.get(7)
        .i(0)
        .byte(EXTEND)
        .byte(op === 2 ? 0x55 : 0x53);
      w.i(0)
        .get(7)
        .i(0)
        .byte(EXTEND)
        .byte(op === 2 ? 0x53 : 0x55)
        .byte(SUB);
      w.get(rc).i(2).get(r).f(0).byte(FLT).byte(SUB).byte(EQ);
      w.byte(SELECT).byte(EXTEND).byte(0x7c).byte(AS_DOUBLE);
      continue;
    }
    // Exact operations need neither an adjustment nor a sign test.
    w.get(err).f(0).byte(FEQ).if().get(r).ret().end();
    adjust(w, rc, r, err, false);
  }
}

// The table lives for the whole guest session, but a write can populate an
// empty slot. Always reload that slot. Spanning accesses go through the ABI.
function guestMemory(w: WasmWriter, h: Helpers, n: number, store: boolean, options: { table?: number, addr?: number, page?: number, value?: number, constant?: number, format?: string, cache?: string | false } = {}) {
  // Shared helper parameters are (cpu, address, [value], chunks).
  const { table = store ? 3 : 2, addr = 1, page = table + 1, value = 2, constant, format } = options;
  const fp = n === 8;
  if (constant !== undefined)
    w.get(table)
      .load((constant >>> 16) * 4)
      .tee(page);
  else if (options.cache === 'probe') {
    // A single unsigned displacement check covers both a changed chunk
    // and a spanning access. Misses use the ordinary checked helper.
    w.get(addr)
      .get(LAST)
      .byte(SUB)
      .i(65536 - n)
      .byte(LEU);
    w.get(PTR).tee(page).i(0).byte(NE).byte(AND);
  } else {
    if (options.cache) w.get(addr).i(-65536).byte(AND).set(LAST);
    w.get(table).get(addr).i(16).byte(SHR).i(2).byte(SHL).byte(ADD).load();
    if (options.cache) w.tee(PTR);
    w.tee(page);
    if (n > 1)
      w.i(0)
        .byte(NE)
        .get(addr)
        .i(65535)
        .byte(AND)
        .i(65536 - n)
        .byte(LEU)
        .byte(AND);
  }
  w.if(store ? VOID : fp || format === 'f32' ? F64 : I32).get(page);
  if (constant === undefined) w.get(addr).i(65535).byte(AND).byte(ADD);
  const offset = constant === undefined ? 0 : constant & 65535;
  if (format === 'f32') {
    if (store) w.get(value).byte(0xbe).byte(0x38).byte(0).u(0);
    else w.byte(0x2a).byte(0).u(0).byte(0xbb);
  } else if (format === 'i16') w.byte(0x2e).byte(0).u(0);
  else if (fp) {
    if (store) w.get(value);
    w.byte(store ? 0x39 : 0x2b)
      .byte(0)
      .u(offset);
  } else if (store) w.get(value).store(offset, n);
  else w.load(offset, n);
  w.else().get();
  if (constant === undefined) w.get(addr);
  else w.i(constant);
  if (store) w.get(value);
  if (options.cache === 'probe') {
    const read = format === 'i16' ? h.readShort : format === 'f32' ? h.readFloat : h.read[n];
    return w
      .get(table)
      .call(store ? h.write[n] : read)
      .end();
  }
  w.i(n).call(store ? (fp ? h.cs : h.cw) : fp ? h.cf : h.cr);
  if (!store && format === 'f32') w.byte(0xbe).byte(0xbb);
  if (format === 'i16') signed(w, 16);
  return w.end();
}

// REP MOVS/STOS with forward, allocated, single-chunk spans. memory.copy
// has memmove semantics, unlike forward x86 propagation when src < dst.
function stringHelpers(def: (name: string, signature: string, ...locals: number[]) => WasmWriter, h: Helpers) {
  const SI = 32,
    DI = 36,
    len = 2,
    dst = 3,
    src = 4,
    off = 5;
  for (const copy of [true, false])
    for (const n of [1, 2, 4]) {
      const w = def((copy ? 'movs' : 'stos') + n, 'ii', 4);
      w.get().load(CX).byte(EQZ).if().ret().end();
      w.byte(2).byte(VOID);
      const reject = () => w.byte(0x0d).u(0);
      w.get().load(FLAGS).i(1024).byte(AND);
      reject();
      w.i(65536 / n)
        .get()
        .load(CX)
        .byte(LTU);
      reject();
      w.get().load(CX).i(Math.log2(n)).byte(SHL).set(len);
      for (const reg of copy ? [DI, SI] : [DI]) {
        const ptr = reg === DI ? dst : src;
        w.i(65536).get().load(reg).i(65535).byte(AND).tee(off).get(len).byte(ADD).byte(LTU);
        reject();
        w.get(1).get().load(reg).i(16).byte(SHR).i(2).byte(SHL).byte(ADD).load().tee(ptr).byte(EQZ);
        reject();
        w.get(ptr).get(off).byte(ADD).set(ptr);
      }
      if (copy) {
        w.get().load(DI).get().load(SI).byte(SUB).get(len).byte(LTU);
        reject();
        w.get(dst).get(src).get(len).byte(0xfc).u(10).u(0).u(0);
        w.get().get().load(SI).get(len).byte(ADD).store(SI);
      } else {
        if (n > 1) {
          w.get()
            .load(AX, 1)
            .i(n === 2 ? 0x101 : 0x01010101)
            .byte(0x6c)
            .get()
            .load(AX, n)
            .byte(NE)
            .if();
          // Nonuniform patterns require element stores.
          w.get(dst).get(len).byte(ADD).set(off).byte(3).byte(VOID);
          w.get(dst).get().load(AX).store(0, n);
          w.get(dst).i(n).byte(ADD).tee(dst).get(off).byte(NE).byte(0x0d).u(0).end().else();
        }
        w.get(dst).get().load(AX).get(len).byte(0xfc).u(11).u(0);
        if (n > 1) w.end();
      }
      w.get().get().load(DI).get(len).byte(ADD).store(DI).get().i(0).store(CX).ret().end();
      w.get()
        .i(copy ? 0xa4 : 0xaa)
        .i(n)
        .i(0xf3)
        .i(0)
        .call(h.string);
    }
}

function helpers(mod: WasmModule) {
  const type = (s: string) => {
    const [args, ret] = s.split(':');
    return mod.type(
      [...args].map((t) => (t === 'i' ? I32 : F64)),
      ret ? (ret === 'i' ? I32 : F64) : VOID,
    );
  };
  const h = {} as Helpers;
  for (const [name, s] of Object.entries(runtime)) h[name] = mod.import('rt_' + name, type(s));
  const def = (name: string, s: string, ...locals: number[]) => mod.body((h[name] = mod.declare(type(s))), ...locals);
  h.read = [];
  h.write = [];
  for (const n of [1, 2, 4, 8])
    for (const store of [false, true]) {
      const fp = n === 8;
      const name = (store ? 'mem_w' : 'mem_r') + n * 8;
      const w = def(name, store ? (fp ? 'iifi' : 'iiii') : fp ? 'iii:f' : 'iii:i', 1);
      (store ? h.write : h.read)[n] = h[name];
      guestMemory(w, h, n, store);
    }
  guestMemory(def('readFloat', 'iii:f', 1), h, 4, false, { format: 'f32' });
  guestMemory(def('writeFloat', 'iiii', 1), h, 4, true, { format: 'f32' });
  guestMemory(def('readShort', 'iii:i', 1), h, 2, false, { format: 'i16' });
  integerHelpers(def);
  floatHelpers(def, h);
  stringHelpers(def, h);
  for (const n of [2, 4]) {
    const push = def('push' + n, 'iii', 1);
    push.get().get().load(SP).i(n).byte(SUB).tee(3).store(SP).get().get(3).get(1).get(2).call(h.write[n]);
    def('pop' + n, 'ii:i')
      .get()
      .get()
      .load(SP)
      .get(1)
      .call(h.read[n])
      .get()
      .get()
      .load(SP)
      .i(n)
      .byte(ADD)
      .store(SP);
  }
  // Out-of-line stack operations for FFREE, FINCSTP/FDECSTP and CRT calls.
  const slot = def('slot', 'ii:i');
  slot.get().load(TOP).get(1).byte(ADD).i(7).byte(AND);
  const free = def('ffree', 'ii');
  free.get().get().load(TAG).i(1).get().get(1).call(h.slot).byte(SHL).i(-1).byte(XOR).byte(AND).store(TAG);
  const pop = def('fpop', 'i', 1);
  pop.get().get().load(TAG).i(1).get().load(TOP).tee(1).byte(SHL).i(-1).byte(XOR).byte(AND).store(TAG);
  pop.get().get(1).i(1).byte(ADD).i(7).byte(AND).store(TOP);
  return h;
}
function clearC1(w: WasmWriter) {
  w.get().get().load(SW).i(~512).byte(AND).store(SW);
}

function condition(w: WasmWriter, cc: number) {
  if (cc < 12)
    w.get()
      .load(FLAGS)
      .i([2048, 1, 64, 65, 128, 4][cc >> 1])
      .byte(AND);
  else {
    w.get().load(FLAGS).i(4).byte(SHR).get().load(FLAGS).byte(XOR).i(128).byte(AND);
    if (cc >= 14) w.get().load(FLAGS).i(64).byte(AND).byte(OR);
  }
  if (cc & 1) w.byte(EQZ);
  else w.i(0).byte(NE);
}

const arithmetic: Record<string, number> = { add: 0, sub: 1, cmp: 1, and: 2, test: 2, xor: 3, or: 4, inc: 0, dec: 1, neg: 1 };
const shiftKind: Record<string, number> = { rol: 0, ror: 1, rcl: 2, rcr: 3 };
const bitKind: Record<string, number> = { bt: 0, bts: 1, btr: 2, btc: 3 };
const fpConstants: Record<string, number> = {
  fld1: 1,
  fldz: 0,
  fldl2t: Math.log2(10),
  fldl2e: Math.LOG2E,
  fldlg2: Math.LOG10E * Math.LN2,
  fldln2: Math.LN2,
};
const trans: Record<string, number> = { fsin: 0, fcos: 1, fsincos: 2, fptan: 3, fpatan: 4, fyl2x: 5, fyl2xp1: 6, f2xm1: 7 };
const regOffset = (a: Extract<Operand, {kind: 'reg'}>) => AX + 4 * (a.width === 1 ? a.r & 3 : a.r) + (a.width === 1 && a.r >= 4 ? 1 : 0);
// Local 0 = Cpu*, 1 = dispatch index (parameter for shared bodies).
const BLOCK = 1,
  TMP = 2,
  OLD = 3,
  ADDR = 4,
  CHUNKS = 5,
  REG = 6,
  LINEAR = REG + 8,
  PAGE = LINEAR + 1,
  LAST = PAGE + 1,
  PTR = LAST + 1,
  FIRST = PTR + 1,
  SECOND = FIRST + 1,
  SLOTS = SECOND + 1,
  WIDE = SLOTS + 8,
  QUOTIENT = WIDE + 1;
function inIntegerRange(w: WasmWriter, result: number, n: number) {
  const limit = 2 ** (8 * n - 1);
  return w.get(result).f(-limit).byte(0x66).get(result).f(limit).byte(FLT).byte(AND);
}
function roundingStatus(w: WasmWriter, input: number, result: number) {
  w.get().get().load(SW).i(~512).byte(AND);
  w.get(result).get(input).byte(FEQ).if(I32).i(0).else();
  w.i(0x220).i(0x20).get(result).byte(FABS).get(input).byte(FABS).byte(FGT).byte(SELECT);
  w.end().byte(OR).store(SW);
}
class Body {
  declare w: WasmWriter;
  declare h: Helpers;
  declare entries: Map<number, number>;
  declare iats: Set<number>;
  declare blocks: Map<number, number>;
  declare lastBase: number | null | undefined;
  declare inline: boolean;
  declare cache: boolean;
  declare dirty: number;
  declare current: number;
  declare localLoop: number;
  declare top: number;
  declare known: number;
  declare single: number;
  declare changed: number;
  declare empty: number;
  declare occupied: number;

  constructor(w: WasmWriter, h: Helpers, entries: Map<number, number>, iats: Set<number>, blocks: Map<number, number>) {
    this.w = w;
    this.h = h;
    this.entries = entries;
    this.iats = iats;
    this.blocks = blocks;
    this.dirty = 0;
    this.inline = this.cache = false;
    this.current = this.localLoop = 0;
    this.top = this.known = this.single = this.changed = this.empty = this.occupied = 0;
  }
  // Cache physical x87 values relative to the stack top at the start
  // of a straight-line region. Even empty slots must retain their last
  // payload for FNSAVE, so popping invalidates reads but keeps dirty bits.
  resetStack() {
    this.top = this.known = this.single = this.changed = this.empty = this.occupied = 0;
  }
  flushStack() {
    if (!(this.changed | this.occupied | this.empty | this.top)) return this.resetStack();
    for (let mask = this.changed; mask; mask &= mask - 1) {
      const slot = 31 - Math.clz32(mask & -mask);
      this.stackAddress((slot - this.top) & 7)
        .get(SLOTS + slot)
        .byte(0x39)
        .u(3)
        .u(ST);
    }
    const w = this.w;
    // The masks use logical slots relative to the incoming physical TOP.
    // Rotate a repeated byte to apply the whole sequence in one update.
    const mask = (bits: number) =>
      w
        .i(bits * 0x01010101)
        .get()
        .load(TOP)
        .byte(0x77)
        .i(255)
        .byte(AND);
    if (this.occupied || this.empty) {
      w.get().get().load(TAG);
      if (this.empty) mask(this.empty).i(-1).byte(XOR).byte(AND);
      if (this.occupied) mask(this.occupied).byte(OR);
      w.store(TAG);
    }
    if (this.top) w.get().get().load(TOP).i(this.top).byte(ADD).i(7).byte(AND).store(TOP);
    this.resetStack();
  }
  setStack(i: number, single: boolean | number = false) {
    const slot = (this.top + i) & 7,
      bit = 1 << slot;
    this.known |= bit;
    this.empty &= ~bit;
    this.changed |= bit;
    this.single = (this.single & ~bit) | (single ? bit : 0);
    return this.w.set(SLOTS + slot);
  }
  isSingle(a: Operand) {
    return a.kind === 'mem' ? a.width === 4 : this.single & (1 << ((this.top + (a as Extract<Operand, {kind: 'st'}>).i) & 7));
  }
  // Coalesce full register writes within straight-line sequences. Flush
  // before any implicit register access, call, or control edge.
  flush() {
    for (let mask = this.dirty; mask; mask &= mask - 1) {
      const i = 31 - Math.clz32(mask & -mask);
      this.w
        .get()
        .get(REG + i)
        .store(AX + 4 * i);
    }
    this.dirty = 0;
  }
  reg(i: number) {
    return this.dirty & (1 << i) ? this.w.get(REG + i) : this.w.get().load(AX + 4 * i);
  }
  address(a: MemoryOperand, linear = false) {
    const w = this.w;
    let has = false;
    if (a.base !== null) {
      this.reg(a.base);
      has = true;
    }
    if (a.index !== null) {
      this.reg(a.index);
      if (a.scale !== 1) w.i(Math.log2(a.scale)).byte(SHL);
      if (has) w.byte(ADD);
      has = true;
    }
    const disp = a.disp + (linear && a.seg === 'fs' ? FS : 0);
    if (disp || !has) {
      w.i(disp);
      if (has) w.byte(ADD);
    }
  }
  // Reuse a successful translation within a straight-line region. A zero
  // pointer is never a hit, including after a lazy allocating slow write.
  pageCache(a: MemoryOperand) {
    if (!this.inline || a.index !== null || a.base === null) return false;
    const hit = this.lastBase === a.base;
    this.lastBase = a.base;
    return hit ? 'probe' : 'seed';
  }
  mem(a: MemoryOperand, store: boolean) {
    const { w, h } = this;
    const direct = a.base === null && a.index === null && (a.disp & 65535) <= 65536 - a.width;
    if (!direct) {
      this.address(a, true);
      w.set(LINEAR);
    }
    return guestMemory(w, h, a.width, store, {
      table: CHUNKS,
      addr: LINEAR,
      page: PAGE,
      value: TMP,
      constant: direct ? (a.disp + (a.seg === 'fs' ? FS : 0)) >>> 0 : undefined,
      cache: !direct && this.pageCache(a as MemoryOperand),
    });
  }
  read(a: Operand) {
    const { w, h } = this;
    switch (a.kind) {
      case 'imm':
        return w.i(a.value);
      case 'reg':
        if (a.width === 4) return this.reg(a.r);
        const r = a.width === 1 ? a.r & 3 : a.r;
        if (!(this.dirty & (1 << r))) return w.get().load(regOffset(a), a.width);
        this.reg(r);
        if (a.r !== r) w.i(8).byte(SHR);
        truncate(w, a.width * 8);
        return w;
      case 'st':
        return this.stackValue((a as Extract<Operand, {kind: 'st'}>).i);
      case 'mem':
        if (this.inline || a.seg === 'fs') return this.mem(a, false);
        w.get();
        this.address(a as MemoryOperand);
        return w.get(CHUNKS).call(h.read[a.width]);
    }
    throw Error('invalid operand');
  }
  // Consume a value. Re-evaluate address only before modifying the register
  // file. POP [esp+...] intentionally sees the post-pop stack pointer.
  write(a: Operand) {
    const { w, h } = this;
    if (this.cache && a.kind === 'reg') {
      const r = a.width === 1 ? a.r & 3 : a.r;
      if (a.width !== 4) {
        const offset = r !== a.r ? 8 : 0;
        truncate(w, a.width * 8);
        if (offset) w.i(offset).byte(SHL);
        this.reg(r)
          .i(~(((1 << (a.width * 8)) - 1) << offset))
          .byte(AND)
          .byte(OR);
      }
      this.dirty |= 1 << r;
      return w.set(REG + r);
    }
    w.set(TMP);
    if (a.kind === 'es') return;
    if (a.kind === 'mem' && (this.inline || a.seg === 'fs')) return this.mem(a, true);
    w.get();
    if (a.kind === 'reg') return w.get(TMP).store(regOffset(a), a.width);
    this.address(a as MemoryOperand);
    return w.get(TMP).get(CHUNKS).call(h.write[a.width]);
  }
  direct(pc: number) {
    const { w, entries, h } = this;
    w.get();
    if (entries.has(pc)) w.call(entries.get(pc)!);
    else w.i(pc).call(h.n_call);
  }
  jump(pc: number, depth: number) {
    const target = this.blocks.get(pc)!;
    // Forward labels already have an enclosing block. Only back edges
    // need to re-enter the dispatch loop.
    if (target === this.current && this.localLoop) this.w.br(depth - this.localLoop);
    else if (target > this.current) this.w.br(depth - (this.blocks.size - target));
    else if (target !== undefined) this.w.i(target).set(BLOCK).br(depth);
    else {
      this.direct(pc);
      this.w.ret();
    }
  }
  transfer(ins: Instruction, depth: number) {
    const { w, h } = this,
      a = ins.operands[0],
      call = ins.mnemonic === 'call';
    if (a.kind !== 'rel') this.read(a).set(OLD);
    if (call)
      w.get()
        .i(ins.va + ins.size)
        .get(CHUNKS)
        .call(h.push4);
    if (a.kind === 'rel') {
      if (call) this.direct(a.target);
      else this.jump(a.target, depth);
      return;
    }
    if (a.kind === 'mem' && a.seg !== 'fs' && a.base === null && a.index === null && this.iats.has(a.disp)) {
      const fast = h.crt.get(a.disp);
      if (fast) w.get().get(OLD).call(fast.index);
      else w.get().i(a.disp).get(OLD).call(h.cpu_import);
    } else {
      if (!call) {
        for (const [pc, id] of this.blocks) {
          w.get(OLD)
            .i(pc)
            .byte(EQ)
            .if()
            .i(id)
            .set(BLOCK)
            .br(depth + 1)
            .end();
        }
      }
      w.get(OLD).call(h.lookup).tee(TMP).i(-1).byte(EQ).if();
      w.get().i(ins.va).get(OLD).call(h.n_indirect);
      w.else().get().get(TMP).byte(17).u(h.entryType).byte(0).end();
    }
    if (!call) w.ret();
  }
  mulDiv32(a: Operand, fn: number) {
    const { w, h } = this;
    const signed = fn & 1,
      extend = signed ? EXTEND : 0xad;
    this.read(a).set(TMP);
    if (fn < 6) {
      w.get().load(AX).byte(extend).get(TMP).byte(extend).byte(0x7e).set(WIDE);
      w.get().get(WIDE).byte(0xa7).tee(OLD).store(AX);
      w.get().get(WIDE).i(32).byte(EXTEND).byte(0x88).byte(0xa7).store(DX);
      w.get().get().load(FLAGS).i(~0x801).byte(AND);
      w.get(OLD).byte(extend).get(WIDE).byte(0x52).i(0x801).byte(0x6c).byte(OR).store(FLAGS);
      return w.get().get().load(DEFINED).i(~ALL).byte(AND).i(0x801).byte(OR).store(DEFINED);
    }
    // Avoid wasm traps, including INT64_MIN / -1. Delegate x86 divide
    // errors with the original EDX:EAX and flags still intact.
    w.get().load(DX).byte(0xad).i(32).byte(EXTEND).byte(0x86);
    w.get().load(AX).byte(0xad).byte(0x84).set(WIDE);
    w.get(TMP).byte(EQZ);
    if (signed) {
      w.get(TMP).i(-1).byte(EQ).get().load(DX).i(-2147483648).byte(EQ).byte(AND);
      w.get().load(AX).byte(EQZ).byte(AND).byte(OR);
    }
    w.if(I32).i(1).else();
    w.get(WIDE)
      .get(TMP)
      .byte(extend)
      .byte(signed ? 0x7f : 0x80)
      .tee(QUOTIENT);
    w.byte(0xa7).byte(extend).get(QUOTIENT).byte(0x52).end().if();
    w.get().i(4).get(TMP).i(fn).call(h.mul_div).else();
    w.get().get(QUOTIENT).byte(0xa7).store(AX);
    w.get()
      .get(WIDE)
      .get(TMP)
      .byte(extend)
      .byte(signed ? 0x81 : 0x82)
      .byte(0xa7)
      .store(DX);
    w.get().get().load(DEFINED).i(~ALL).byte(AND).store(DEFINED).end();
  }
  instruction(ins: Instruction, depth: number) {
    const { w, h } = this,
      {
        mnemonic: m,
        operands: [a, b, d],
        opSize: n,
        opcode: o,
      } = ins;
    const width = a?.width,
      bits = width * 8;
    if (o >= 0xd8 && o <= 0xdf) return this.fp(ins);
    if (m in arithmetic) {
      if (
        ins.deadFlags &&
        ins.branch === undefined &&
        (m === 'cmp' || m === 'test') &&
        a.kind !== 'mem' &&
        b.kind !== 'mem'
      )
        return;
      const preserve = m === 'inc' || m === 'dec';
      if (preserve && !ins.deadFlags)
        w.get().load(FLAGS).i(1).byte(AND).set(OLD).get().load(DEFINED).i(1).byte(AND).set(ADDR);
      if (!ins.deadFlags) w.get();
      if (m === 'neg') w.i(0);
      else this.read(a);
      if (preserve) w.i(1);
      else this.read(m === 'neg' ? a : b);
      if (ins.branch !== undefined) {
        const cc = ins.branch;
        if (m === 'cmp') {
          truncate(w, bits);
          if (cc >= 12 && bits < 32) {
            w.set(TMP);
            signed(w, bits);
            w.get(TMP);
            signed(w, bits);
          }
          w.byte(compareOps[cc]).set(OLD);
        } else {
          w.byte(aluOp[arithmetic[m]]);
          truncate(w, bits);
          if (m !== 'test') w.tee(TMP);
          if (cc < 8) w.i(0).byte(compareOps[cc]);
          else
            w.i(1 << (bits - 1))
              .byte(AND)
              .i(0)
              .byte(cc === 8 ? NE : EQ);
          w.set(OLD);
          if (m !== 'test') {
            w.get(TMP);
            this.write(a);
          }
        }
        return;
      }
      if (ins.deadFlags) w.byte(aluOp[arithmetic[m]]);
      else w.call(h['alu' + bits + arithmetic[m]]);
      if (m === 'test' || m === 'cmp') w.byte(DROP);
      else this.write(a);
      if (preserve && !ins.deadFlags)
        for (const off of [FLAGS, DEFINED])
          w.get()
            .get()
            .load(off)
            .i(-2)
            .byte(AND)
            .get(off === FLAGS ? OLD : ADDR)
            .byte(OR)
            .store(off);
      return;
    }
    if (m in shifts) {
      if (!ins.deadFlags) w.get();
      this.read(a);
      if (ins.deadFlags && m === 'sar') signed(w, bits);
      this.read(b);
      if (ins.deadFlags) w.byte(shifts[m]);
      else w.call(h[m + bits]);
      return this.write(a);
    }
    if (m === 'rol' || m === 'ror') {
      const right = m === 'ror';
      this.read(a);
      // Replicate narrow operands so native rotate wraps at their width.
      if (bits < 32) w.i(bits === 8 ? 0x01010101 : 0x10001).byte(0x6c);
      this.read(b);
      if (!ins.deadFlags) w.i(31).byte(AND).tee(OLD);
      w.byte(right ? 0x78 : 0x77);
      truncate(w, bits);
      if (!ins.deadFlags) {
        w.tee(TMP).get(OLD).if();
        w.get().get().load(FLAGS).i(~0x801).byte(AND);
        if (right)
          w.get(TMP)
            .i(bits - 1)
            .byte(SHR);
        else w.get(TMP).i(1).byte(AND);
        w.tee(ADDR)
          .byte(OR)
          .get(TMP)
          .i(right ? bits - 2 : bits - 1)
          .byte(SHR);
        w.get(ADDR).byte(XOR).i(1).byte(AND).i(11).byte(SHL).byte(OR).store(FLAGS);
        w.get().get().load(DEFINED).i(~0x801).byte(AND).i(1).byte(OR);
        w.get(OLD).i(1).byte(EQ).i(11).byte(SHL).byte(OR).store(DEFINED).end();
      }
      return this.write(a);
    }
    if (m in shiftKind || m === 'adc' || m === 'sbb' || m === 'shld' || m === 'shrd') {
      w.get();
      this.read(a);
      this.read(b);
      if (d) this.read(d).i(bits).call(h[m]);
      else if (m in shiftKind) w.i(bits).i(shiftKind[m]).call(h.shift);
      else w.call(h['alu' + bits + (m === 'sbb' ? 6 : 5)]);
      return this.write(a);
    }
    if (m in bitKind) {
      // A register bit index selects a signed word offset for memory operands.
      if (a.kind === 'mem' && b.kind === 'reg') {
        this.address(a, true);
        this.read(b);
        if (width === 2) w.i(16).byte(SHL).i(16).byte(SAR);
        w.i(width === 2 ? 4 : 5)
          .byte(SAR)
          .i(width === 2 ? 1 : 2)
          .byte(SHL)
          .byte(ADD)
          .set(ADDR);
        w.get().get().get(ADDR).get(CHUNKS).call(h.read[width]);
      } else {
        w.get();
        this.read(a);
      }
      this.read(b).i(bits).i(bitKind[m]).call(h.bt);
      if (m === 'bt') w.byte(DROP);
      else if (a.kind === 'mem' && b.kind === 'reg')
        w.set(TMP).get().get(ADDR).get(TMP).get(CHUNKS).call(h.write[width]);
      else this.write(a);
      return;
    }
    switch (m) {
      case 'nop':
      case 'wait':
        return;
      case 'call':
      case 'jmp':
        return this.transfer(ins, depth);
      case 'ret':
        return w
          .get()
          .get()
          .load(SP)
          .i(4 + (a as Extract<Operand, {kind: 'imm'}>).value)
          .byte(ADD)
          .store(SP)
          .ret();
      case 'loop':
      case 'loopz':
      case 'loopnz':
      case 'jecxz':
      case 'jcc':
        if (ins.fused) w.get(OLD);
        else if (m === 'jcc') condition(w, ins.cc!);
        else if (m === 'jecxz') w.get().load(CX).byte(EQZ);
        else {
          w.get().get().load(CX).i(1).byte(SUB).tee(TMP).store(CX).get(TMP).i(0).byte(NE);
          if (m !== 'loop') {
            condition(w, m === 'loopz' ? 4 : 5);
            w.byte(AND);
          }
        }
        w.if();
        this.jump((a as Extract<Operand, {kind: 'rel'}>).target, depth + 1);
        return w.end();
      case 'mov':
      case 'movzx':
      case 'movsx':
        this.read(b);
        if (m === 'movsx') {
          const s = 32 - b.width * 8;
          w.i(s).byte(SHL).i(s).byte(SAR);
        }
        return this.write(a);
      case 'lea':
        this.address(b as MemoryOperand);
        return this.write(a);
      case 'xchg':
        this.read(a).set(OLD);
        this.read(b);
        this.write(a);
        w.get(OLD);
        return this.write(b);
      case 'setcc':
        condition(w, ins.cc!);
        return this.write(a);
      case 'cmovcc':
        this.read(b).set(OLD);
        condition(w, ins.cc!);
        w.if().get(OLD);
        this.write(a);
        return w.end();
      case 'not':
        this.read(a).i(-1).byte(XOR);
        return this.write(a);
      case 'push':
        w.get();
        return this.read(a)
          .get(CHUNKS)
          .call(h['push' + n]);
      case 'pop':
        w.get()
          .get(CHUNKS)
          .call(h['pop' + n]);
        return this.write(a);
      case 'pushfd':
        return w
          .get()
          .get()
          .load(FLAGS)
          .i(2)
          .byte(OR)
          .get(CHUNKS)
          .call(h['push' + n]);
      case 'popfd':
        return w
          .get()
          .get()
          .get(CHUNKS)
          .call(h['pop' + n])
          .i(2)
          .byte(OR)
          .store(FLAGS, n)
          .get()
          .get()
          .load(DEFINED)
          .i(0xcd5)
          .byte(OR)
          .store(DEFINED);
      case 'pushad':
      case 'popad':
        return w.get().i(n).call(h[m]);
      case 'leave':
        if (n === 2)
          return w.get().get().load(BP).store(SP).get().get().get(CHUNKS).call(h.pop2).store(BP, 2);
        return w.get().call(h.leave);
      case 'cpuid':
      case 'rdtsc':
      case 'sahf':
        return w.get().call(h[m]);
      case 'lahf':
        return w
          .get()
          .get()
          .load(FLAGS)
          .i(0xd5)
          .byte(AND)
          .i(2)
          .byte(OR)
          .store(AX + 1, 1);
      case 'clc':
      case 'stc':
      case 'cmc':
      case 'std':
      case 'cld': {
        const flag = m.endsWith('d') ? 1024 : 1,
          clear = m.startsWith('cl');
        return w
          .get()
          .get()
          .load(FLAGS)
          .i(clear ? ~flag : flag)
          .byte(clear ? AND : m === 'cmc' ? XOR : OR)
          .store(FLAGS)
          .get()
          .get()
          .load(DEFINED)
          .i(flag)
          .byte(OR)
          .store(DEFINED);
      }
      case 'cbw':
      case 'cwde':
      case 'cwd':
      case 'cdq': {
        const s = 32 - (o === 0x98 ? 4 : 8) * n;
        return w
          .get()
          .get()
          .load(AX)
          .i(s)
          .byte(SHL)
          .i(o === 0x98 ? s : 31)
          .byte(SAR)
          .store(o === 0x98 ? AX : DX, n);
      }
      case 'imul':
      case 'mul':
      case 'idiv':
      case 'div':
        if (!b) {
          if (width === 4) return this.mulDiv32(a, (ins.modrm! >> 3) & 7);
          w.get().i(width);
          return this.read(a)
            .i((ins.modrm! >> 3) & 7)
            .call(h.mul_div);
        }
        w.get();
        this.read(d ? b : a);
        this.read(d || b).call(h['imul' + bits]);
        return this.write(a);
      case 'bsf':
      case 'bsr':
        w.get();
        this.read(b)
          .i(bits)
          .i(+(m === 'bsr'))
          .call(h.bsf)
          .tee(OLD)
          .i(-1)
          .byte(NE)
          .if()
          .get(OLD);
        this.write(a);
        return w.end();
      case 'movs':
      case 'cmps':
      case 'stos':
      case 'lods':
      case 'scas':
        if (ins.rep === 0xf3 && ins.seg !== 'fs' && (m === 'movs' || m === 'stos'))
          return w
            .get()
            .get(CHUNKS)
            .call(h[m + (o & 1 ? n : 1)]);
        return w
          .get()
          .i(o & 254)
          .i(o & 1 ? n : 1)
          .i(ins.rep)
          .i(ins.seg === 'fs' ? FS : 0)
          .call(h.string);
      case 'xlat':
        w.get().get().get().load(20).get().load(AX, 1).byte(ADD);
        if (ins.seg === 'fs') w.i(FS).byte(ADD);
        w.get(CHUNKS).call(h.read[1]);
        return w.store(AX, 1);
      default:
        throw Error('unhandled ' + m);
    }
  }
  stackAddress(i: number, check = false) {
    const { w, h } = this;
    i = (i + this.top) & 7;
    w.get().get().load(TOP);
    if (i) w.i(i).byte(ADD).i(7).byte(AND);
    if (check) {
      w.tee(TMP).get().load(TAG).i(1).get(TMP).byte(SHL).byte(AND).byte(EQZ);
      w.if().i(1).i(0).call(h.cpu_fail).end();
    }
    return w.i(3).byte(SHL).byte(ADD);
  }
  stackValue(i: number) {
    const slot = (this.top + i) & 7,
      bit = 1 << slot;
    if (this.known & bit) return this.w.get(SLOTS + slot);
    if (this.empty & bit) this.w.i(1).i(0).call(this.h.cpu_fail);
    this.known |= bit;
    return this.stackAddress(i, true)
      .byte(0x2b)
      .byte(3)
      .u(ST)
      .tee(SLOTS + slot);
  }
  // Keep the ordinary nearest-mode arithmetic in the caller. Both operands
  // are evaluated exactly once, including guest memory and tag checks.
  round(kind: number) {
    const { w, h } = this;
    if (kind !== 8) w.set(SECOND);
    w.set(FIRST).get().load(CW).i(0xc00).byte(AND).if(F64);
    w.get().get(FIRST);
    if (kind === 8) w.f(0);
    else w.get(SECOND);
    w.call(h['round' + kind])
      .else()
      .get(FIRST);
    if (kind === 8) w.byte(FSQRT);
    else w.get(SECOND).byte(FADD + kind);
    return w.end();
  }
  fp(ins: Instruction) {
    const { w, h } = this,
      {
        mnemonic: m,
        operands: [a, b],
      } = ins;
    const mem = a?.kind === 'mem' ? a : b?.kind === 'mem' ? b : null;
    if (mem) {
      this.address(mem, true);
      w.set(ADDR);
    }
    // Preserve the last non-control instruction for a subsequent FNSAVE.
    if (ins.saveFp) {
      w.get().i(ins.va).store(FIP).get();
      if (mem) w.get(ADDR);
      else w.i(0);
      w.store(FOO)
        .get()
        .i(0x33)
        .store(FCS, 2)
        .get()
        .i(((ins.opcode & 7) << 8) | ins.modrm!)
        .store(FOP, 2);
      w.get()
        .i(mem && (mem.base === 4 || mem.base === 5) ? 0x2b : 0)
        .store(FOS, 2);
    }
    const st0 = () => this.stackValue(0);
    const value = (x: Operand) => {
      if (x.kind === 'st') return this.read(x);
      if (x.width === 8 && m.startsWith('fi')) {
        w.get(CHUNKS).get(ADDR).i(16).byte(SHR).i(2).byte(SHL).byte(ADD).load().tee(PAGE);
        w.i(0).byte(NE).get(ADDR).i(65535).byte(AND).i(65528).byte(LEU).byte(AND).if(F64);
        w.get(PAGE).get(ADDR).i(65535).byte(AND).byte(ADD).byte(0x29).u(0).u(0).byte(0xb9);
        return w.else().get().get(ADDR).i(8).call(h.fild).end();
      }
      if (this.inline && (x.width === 4 || x.width === 8 || x.width === 2)) {
        const integer = m.startsWith('fi');
        guestMemory(w, h, x.width, false, {
          table: CHUNKS,
          addr: ADDR,
          page: PAGE,
          cache: this.pageCache(x as MemoryOperand),
          format: integer ? (x.width === 2 ? 'i16' : undefined) : x.width === 4 ? 'f32' : undefined,
        });
        if (integer) w.byte(0xb7);
        return w;
      }
      w.get().get(ADDR);
      if (m.startsWith('fi')) {
        return w
          .get(CHUNKS)
          .call(x.width === 2 ? h.readShort : h.read[4])
          .byte(0xb7);
      }
      if (x.width === 8) return w.get(CHUNKS).call(h.read[8]);
      if (x.width === 4) return w.get(CHUNKS).call(h.readFloat);
      return w.i(x.width).call(h.cf);
    };
    const pop = () => {
      const bit = 1 << this.top;
      this.empty |= bit;
      this.occupied &= ~bit;
      this.known &= ~bit;
      this.single &= ~bit;
      this.top = (this.top + 1) & 7;
    };
    const push = (single: boolean | number = false) => {
      this.top = (this.top - 1) & 7;
      const bit = 1 << this.top;
      if (this.known & bit) w.i(2).i(0).call(h.cpu_fail);
      else if (!(this.empty & bit))
        w.get()
          .load(TAG)
          .i(1)
          .get()
          .load(TOP)
          .i(this.top)
          .byte(ADD)
          .i(7)
          .byte(AND)
          .byte(SHL)
          .byte(AND)
          .if()
          .i(2)
          .i(0)
          .call(h.cpu_fail)
          .end();
      this.occupied |= bit;
      this.setStack(0, single);
      clearC1(w);
    };
    if (m in fpConstants) {
      w.f(fpConstants[m]);
      return push();
    }
    if (m in trans) return w.get().i(trans[m]).i(ins.va).call(h.ftrans);
    switch (m) {
      case 'fnop':
        return;
      case 'fninit':
        return w.get().call(h.finit);
      case 'fnclex':
        return w.get().get().load(SW).i(~0x80ff).byte(AND).store(SW);
      case 'fldcw':
        w.get();
        return this.read(a).i(0x1f00).byte(AND).i(0x7f).byte(OR).store(CW);
      case 'fnstcw':
        w.get().load(CW);
        return this.write(a);
      case 'fnstsw':
        w.get().load(SW).i(~0x3800).byte(AND).get().load(TOP).i(7).byte(AND).i(11).byte(SHL).byte(OR);
        return this.write(a);
      case 'fnsave':
        return w.get().get(ADDR).i(+!!ins.wait).call(h.fnsave);
      case 'frstor':
        return w.get().get(ADDR).call(h.frstor);
      case 'fld':
      case 'fild':
        value(a);
        return push(m === 'fld' && this.isSingle(a));
      case 'fist':
      case 'fistp':
        {
          st0().set(FIRST);
          // nearest, down, up, truncate. Preserve sticky precision and C1.
          w.get().load(CW).i(0xc00).byte(AND).tee(TMP).byte(EQZ).if(F64).get(FIRST).byte(0x9e);
          w.else().get(TMP).i(0xc00).byte(EQ).if(F64).get(FIRST).byte(0x9d);
          w.else().get(TMP).i(0x400).byte(EQ).if(F64).get(FIRST).byte(0x9c);
          w.else().get(FIRST).byte(0x9b).end().end().end().set(SECOND);
          inIntegerRange(w, SECOND, a.width);
          if (a.width === 8) {
            w.get(CHUNKS).get(ADDR).i(16).byte(SHR).i(2).byte(SHL).byte(ADD).load().tee(PAGE);
            w.i(0).byte(NE).byte(AND).get(ADDR).i(65535).byte(AND).i(65528).byte(LEU).byte(AND);
          }
          w.if();
          roundingStatus(w, FIRST, SECOND);
          if (a.width === 8)
            w.get(PAGE).get(ADDR).i(65535).byte(AND).byte(ADD).get(SECOND).byte(0xb0).byte(0x37).u(0).u(0);
          else w.get().get(ADDR).get(SECOND).byte(0xfc).u(2).get(CHUNKS).call(h.write[a.width]);
          w.else().get().get(ADDR).i(a.width).call(h.fist).end();
        }
        if (m === 'fistp') pop();
        return;
      case 'fst':
      case 'fstp':
        if (!mem) {
          st0();
          this.setStack((a as Extract<Operand, {kind: 'st'}>).i, this.single & (1 << this.top));
          this.occupied |= 1 << ((this.top + (a as Extract<Operand, {kind: 'st'}>).i) & 7);
          clearC1(w);
        } else if (this.inline && (a.width === 4 || a.width === 8)) {
          if (a.width === 4) w.get();
          st0();
          if (a.width === 4) w.call(h.floatBits).set(TMP);
          else w.set(FIRST);
          guestMemory(w, h, a.width, true, {
            table: CHUNKS,
            addr: ADDR,
            page: PAGE,
            value: a.width === 4 ? TMP : FIRST,
            cache: this.pageCache(a as MemoryOperand),
          });
          clearC1(w);
        } else if (a.width === 8) {
          w.get().get(ADDR);
          st0().get(CHUNKS).call(h.write[8]);
          clearC1(w);
        } else {
          w.get().get(ADDR);
          if (a.width === 4) {
            w.get();
            st0().call(h.floatBits).get(CHUNKS).call(h.writeFloat);
            clearC1(w);
          } else st0().i(a.width).call(h.cs);
        }
        if (m === 'fstp') pop();
        return;
      case 'fxch': {
        const single = this.single & (1 << this.top);
        st0();
        value(a);
        this.setStack(0, this.isSingle(a));
        this.setStack((a as Extract<Operand, {kind: 'st'}>).i, single);
        return clearC1(w);
      }
      case 'ffree':
        return w.get().i((a as Extract<Operand, {kind: 'st'}>).i).call(h.ffree);
      case 'fchs':
      case 'fabs':
        st0().byte(m === 'fchs' ? FNEG : FABS);
        this.setStack(0, this.single & (1 << this.top));
        return clearC1(w);
      case 'ftst':
        w.get();
        return st0().f(0).call(h.compare);
      case 'fxam':
        return w.get().call(h.fexam);
      case 'fldpi':
      case 'fprem':
      case 'fprem1':
      case 'frndint':
      case 'fscale':
        return w.get().call(h[m]);
      case 'fdecstp':
      case 'fincstp':
        return w
          .get()
          .get()
          .i(m === 'fdecstp' ? -1 : 1)
          .call(h.slot)
          .store(TOP);
      case 'fsqrt':
        st0();
        this.round(8);
        this.setStack(0);
        return clearC1(w);
    }
    if (m.includes('com')) {
      w.get();
      st0();
      value(a).call(m.includes('comi') ? h.fcomi : h.compare);
      if (m.endsWith('p')) pop();
      if (m.endsWith('pp')) pop();
      return;
    }
    const kind = m.includes('add') ? 0 : m.includes('sub') ? 1 : m.includes('mul') ? 2 : 3;
    const reverse = m.includes('r');
    // The destination was checked as an input, so its tag is already set.
    value(reverse ? b : a);
    value(reverse ? a : b);
    // Two binary32 significands multiply exactly in binary64 (48 bits).
    if (kind === 2 && !m.startsWith('fi') && this.isSingle(a) && this.isSingle(b)) w.byte(FMUL);
    else this.round(kind);
    this.setStack((a as Extract<Operand, {kind: 'st'}>).i);
    clearC1(w);
    if (m.endsWith('p')) pop();
  }
}

const neutral = new Set(['mov', 'movsx', 'movzx', 'lea', 'nop', 'not', 'xchg', 'push', 'pop']);
const compareOps: Record<string, number> = { 2: LTU, 3: 0x4f, 4: EQ, 5: NE, 6: LEU, 7: 0x4b, 12: 0x48, 13: 0x4e, 14: 0x4c, 15: 0x4a };
const ALL = 0x8d5;
function flagWrites(ins: Instruction) {
  const m = ins.mnemonic;
  if (m in arithmetic) return m === 'inc' || m === 'dec' ? ALL & ~1 : ALL;
  if (m in shifts) return ALL;
  if (m === 'rol' || m === 'ror') return 0x801;
  return 0;
}

// Only fuse where both successor paths provably overwrite every flag
// before any observer. Unresolved edges and variable shifts are barriers.
function fuseBranches(instructions: Instruction[], blocks: Map<number, number>) {
  // Resolve a target lazily. Many leaf functions have no branches.
  let index: Map<number, number> | undefined;
  function overwritten(pc: number) {
    if (!index) {
      index = new Map<number, number>();
      for (let i = 0; i < instructions.length; i++) index.set(instructions[i].va, i);
    }
    for (let i = index.get(pc)!; i < instructions.length; i++) {
      const ins = instructions[i];
      if (ins.va !== pc) return false;
      if (!neutral.has(ins.mnemonic)) return ins.mnemonic in arithmetic && flagWrites(ins) === ALL;
      pc += ins.size;
    }
    return false;
  }
  for (let i = 1; i < instructions.length; i++) {
    const j = instructions[i],
      prev = instructions[i - 1],
      m = prev.mnemonic;
    if (j.mnemonic !== 'jcc' || blocks.has(j.va) || prev.va + prev.size !== j.va) continue;
    if (m === 'cmp' ? !(j.cc! in compareOps) : !(m in arithmetic && [4, 5, 8, 9].includes(j.cc!))) continue;
    if (overwritten((j.operands[0] as Extract<Operand, {kind: 'rel'}>).target) && overwritten(j.va + j.size)) {
      prev.deadFlags = true;
      prev.branch = j.cc!;
      j.fused = true;
    }
  }
}
function decodeBody(fn: GuestFunction, sections: Section[]) {
  const labels = new Set(fn.entries),
    instructions = [];
  let lastEnd = 0;
  for (const [lo, hi] of fn.ranges) {
    const section = sections.find((s) => lo >= s.va && hi <= s.va + s.data.length);
    if (!section || lo >= hi || lo < lastEnd) throw new RangeError('range');
    lastEnd = hi;
    labels.add(lo);
    for (let pc = lo; pc < hi; ) {
      const ins = decodeX86(section.data, pc - section.va, pc);
      const next = pc + ins.size;
      if (next > hi) throw new RangeError('truncated');
      const m = ins.mnemonic,
        a = ins.operands[0];
      if (a?.kind === 'rel' && m !== 'call') labels.add(a.target);
      if ((m === 'jmp' || m === 'ret') && next < hi) labels.add(next);
      const previous = instructions.at(-1);
      if (
        m === 'fnsave' &&
        previous?.mnemonic === 'wait' &&
        previous.va + previous.size === pc
      )
        ins.wait = true;
      instructions.push(ins);
      pc = next;
    }
  }
  const blocks = new Map<number, number>();
  for (const { va } of instructions) if (labels.has(va)) blocks.set(va, blocks.size);
  if (!fn.entries.length || fn.entries.some((pc) => !blocks.has(pc))) throw new RangeError('entry');
  for (const pc of labels)
    if (!blocks.has(pc) && fn.ranges.some(([lo, hi]) => pc >= lo && pc < hi))
      throw new RangeError('misaligned branch');
  fuseBranches(instructions, blocks);
  let live = ALL,
    deadFp = false;
  for (let i = instructions.length - 1; i >= 0; --i) {
    const ins = instructions[i],
      m = ins.mnemonic,
      writes = flagWrites(ins);
    if (writes) {
      if (!(live & writes)) ins.deadFlags = true;
      const count = ins.operands[1];
      if (m in arithmetic || (count.kind === 'imm' && count.value & 31)) live &= ~writes;
    } else if (
      !neutral.has(m) &&
      !(ins.opcode >= 0xd8 && ins.opcode <= 0xdf && !m.includes('comi') && !fpBarrier.has(m) && !(m in trans))
    )
      live = ALL;
    if (ins.opcode >= 0xd8 && ins.opcode <= 0xdf) {
      if (m === 'fnsave' || m === 'frstor' || m === 'fninit') deadFp = false;
      else if (!['fnclex', 'fnstsw', 'fnstcw', 'fldcw'].includes(m)) {
        if (!deadFp) ins.saveFp = true;
        deadFp = true;
      }
    } else if (!neutral.has(m) && !(m in arithmetic) && !(m in shifts)) deadFp = false;
    if (blocks.has(ins.va) || instructions[i - 1]?.va + instructions[i - 1]?.size !== ins.va) {
      live = ALL;
      deadFp = false;
    }
  }
  return { instructions, blocks, pcs: fn.entries, index: 0 };
}

const fpBarrier = new Set([
  'fnstsw',
  'fninit',
  'fnsave',
  'frstor',
  'fldpi',
  'ffree',
  'fist',
  'fistp',
  'fprem',
  'fprem1',
  'frndint',
  'fscale',
  'fdecstp',
  'fincstp',
  'fxam',
]);
function emitBody(mod: WasmModule, h: Helpers, entries: Map<number, number>, iats: Set<number>, body: ReturnType<typeof decodeBody> & {index: number}) {
  const { instructions, blocks, pcs, index } = body,
    shared = pcs.length > 1;
  const w = mod.body(index, FIRST - (shared ? 2 : 1), 10, 2),
    gen = new Body(w, h, entries, iats, blocks);
  // g_init allocates the chunk table once. Individual slots remain lazy.
  w.get().load().load().load().set(CHUNKS);
  const count = blocks.size;
  // Inline checked accesses in small leaf-sized bodies and loop regions,
  // including overlapping and nested loops.
  const loops = new Map<number, number>(),
    localLoops = new Set<number>();
  let label;
  for (const ins of instructions) {
    if (blocks.has(ins.va)) label = ins.va;
    const operand = ins.operands[0];
    const target = operand?.kind === 'rel' ? operand.target : undefined;
    if (target !== undefined && target < ins.va && ins.mnemonic !== 'call' && blocks.has(target)) {
      loops.set(target, ins.va);
      if (target === label && count > 1) localLoops.add(target);
    }
  }
  let loopEnd = -1;
  if (!shared && blocks.get(pcs[0]) !== 0) w.i(blocks.get(pcs[0])!).set(BLOCK);
  w.byte(3).byte(VOID); // loops can target even a single block
  if (count > 1) {
    // Nested blocks let br_table select an entry, innermost first.
    for (let i = 0; i < count; i++) w.byte(2).byte(VOID);
    w.get(BLOCK).byte(14).u(count);
    for (let i = 0; i < count; i++) w.u(i);
    w.u(0);
  }
  let depth = count;
  for (let i = 0; i < instructions.length; i++) {
    const ins = instructions[i],
      next = ins.va + ins.size;
    if (blocks.has(ins.va)) {
      gen.flush();
      gen.flushStack();
      if (gen.localLoop) {
        w.end();
        depth--;
        gen.localLoop = 0;
      }
      gen.lastBase = null;
      gen.current = blocks.get(ins.va)!;
      loopEnd = Math.max(loopEnd, loops.get(ins.va) ?? -1);
      depth--;
      if (count > 1) w.end();
      // A back edge to this same block needs no dispatch-table lookup.
      if (localLoops.has(ins.va)) {
        w.byte(3).byte(VOID);
        gen.localLoop = ++depth;
      }
    }
    const m = ins.mnemonic;
    gen.inline = ins.va <= loopEnd || (instructions.length <= 96 && !shared);
    const barrier = m in trans || fpBarrier.has(m);
    if (
      barrier ||
      m === 'call' ||
      m === 'ret' ||
      m === 'jmp' ||
      m === 'jcc' ||
      m === 'jecxz' ||
      m.startsWith('loop')
    )
      gen.flushStack();
    gen.cache =
      m in arithmetic ||
      m in shifts ||
      m === 'rol' ||
      m === 'ror' ||
      m === 'mov' ||
      m === 'lea' ||
      m === 'not' ||
      m === 'nop';
    if (!gen.cache) gen.flush();
    gen.instruction(ins, depth);
    if (m === 'call') gen.lastBase = null;
    if (barrier) gen.flushStack();
    if (next !== instructions[i + 1]?.va) {
      gen.flush();
      gen.flushStack();
    }
    if (next !== instructions[i + 1]?.va && ins.mnemonic !== 'jmp' && ins.mnemonic !== 'ret')
      gen.jump(next, depth);
  }
  if (gen.localLoop) w.end();
  w.end();
}

// The lookup contains constants only. No allocation or initialization in
// runtime-owned memory, even when two guest modules share the same Cpu.
function dispatch(mod: WasmModule, entries: Map<number, number>, entryType: number, h: Helpers) {
  const pcs = [...entries.keys()].sort((a, b) => a - b);
  mod.table = pcs.map((pc) => entries.get(pc)!);
  h.entryType = entryType;
  const lookup = mod.declare(mod.type([I32], I32)),
    w = mod.body(lookup);
  h.lookup = lookup;
  function search(lo: number, hi: number) {
    if (lo === hi) {
      w.i(-1);
      return;
    }
    const mid = (lo + hi) >> 1;
    w.get().i(pcs[mid]).byte(EQ).if().i(mid).ret().end();
    if (hi - lo === 1) {
      w.i(-1);
      return;
    }
    w.get().i(pcs[mid]).byte(LTU).if(I32);
    search(lo, mid);
    w.else();
    search(mid + 1, hi);
    w.end();
  }
  search(0, pcs.length);
  mod
    .body(mod.declare(mod.type([I32], I32), 'has_target'))
    .get()
    .call(lookup)
    .i(-1)
    .byte(NE);
  const call = mod.body(mod.declare(mod.type([I32, I32]), 'call_pc'), 1);
  if (h.crt.size) {
    // The loader has bound the IAT before the first guest entry. Retain
    // these per-instance tokens so subsequent rebinding takes the ABI path.
    call.byte(0x23).u(0).byte(EQZ).if();
    for (const [iat, { token }] of h.crt)
      call.get().i(iat).get().load().load().load().call(h.read[4]).byte(0x24).u(token);
    call.i(1).byte(0x24).u(0).end();
  }
  call
    .get(1)
    .call(lookup)
    .tee(2)
    .i(-1)
    .byte(EQ)
    .if()
    .get()
    .get(1)
    .call(h.unlifted_call)
    .else()
    .get()
    .get(2)
    .byte(17)
    .u(entryType)
    .byte(0)
    .end();
}

// Read import names via the PE32 original thunk table, never from guest
// instruction addresses. Missing/truncated metadata disables specialization.
function crtHelpers(mod: WasmModule, h: Helpers, bytes: Uint8Array, discovery: Discovery, sections: Section[]) {
  const map = new Map<number, { index: number, token: number }>(),
    base = discovery.imageBase;
  if (!base || bytes.length < 64) return map;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pe = view.getUint32(60, true);
  if (
    pe + 136 > bytes.length ||
    view.getUint32(pe, true) !== 0x4550 ||
    view.getUint16(pe + 24, true) !== 0x10b ||
    view.getUint16(pe + 22, true) & 0x2000
  )
    return map;
  const locate = (rva: number, size: number) => {
    const s = sections.find((s) => base + rva >= s.va && base + rva + size <= s.va + s.data.length);
    return s?.data.subarray(base + rva - s.va, base + rva - s.va + size);
  };
  const word = (rva: number) => {
    const b = locate(rva, 4);
    return b ? (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0 : 0;
  };
  const matches = (rva: number, name: string, fold = false) => {
    const b = locate(rva, name.length + 1);
    if (!b || b[name.length]) return false;
    const value = String.fromCharCode(...b.subarray(0, -1));
    return (fold ? value.toLowerCase() : value) === name;
  };
  // IMAGE_OPTIONAL_HEADER32.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT]
  const imports = view.getUint32(pe + 128, true);
  const size = Math.min(view.getUint32(pe + 132, true), bytes.length);
  let remaining = discovery.iats.size;
  for (let desc = imports; imports && desc + 20 <= imports + size; desc += 20) {
    const dll = word(desc + 12),
      first = word(desc + 16);
    if (!dll || !first) break;
    if (!matches(dll, 'msvcrt.dll', true)) continue;
    const lookup = word(desc) || first;
    for (let i = 0; remaining > 0; i += 4) {
      const name = word(lookup + i),
        iat = base + first + i;
      if (!name) break;
      remaining--;
      if (name >= 0x80000000 || !discovery.iats.has(iat) || map.has(iat)) continue;
      const ftol = matches(name + 2, '_ftol');
      if (!ftol && !matches(name + 2, 'memmove') && !matches(name + 2, 'memcpy')) continue;
      const index = mod.declare(mod.type([I32, I32])),
        token = map.size + 1;
      map.set(iat, { index, token });
      const w = mod.body(index, 6, 2, 1);
      w.byte(2).byte(VOID);
      const reject = () => w.byte(0x0d).u(0);
      w.get(1).byte(0x23).u(token).byte(NE);
      reject();
      w.get(1)
        .i(0x7f000000)
        .byte(SUB)
        .i(1 << 20)
        .byte(LTU)
        .byte(EQZ);
      reject();
      if (ftol) {
        w.get().load(TAG).i(1).get().load(TOP).tee(2).byte(SHL).byte(AND).byte(EQZ);
        reject();
        w.get().get(2).i(3).byte(SHL).byte(ADD).byte(0x2b).byte(3).u(ST).tee(8).byte(0x9d).set(9);
        inIntegerRange(w, 9, 8).byte(EQZ);
        reject();
        roundingStatus(w, 8, 9);
        w.get().get(9).byte(0xb0).tee(10).byte(0xa7).store(AX);
        w.get().get(10).i(32).byte(EXTEND).byte(0x88).byte(0xa7).store(DX);
        w.get().call(h.fpop);
      } else {
        const table = 2,
          dst = 3,
          src = 4,
          len = 5,
          addr = 6,
          offset = 7;
        w.get().load().load().load().set(table);
        const arg = (n: number) =>
          w
            .get()
            .get()
            .load(SP)
            .i(4 * n)
            .byte(ADD)
            .get(table)
            .call(h.read[4]);
        arg(3).set(len).i(65536).get(len).byte(LTU);
        reject();
        for (const ptr of [src, dst]) {
          arg(ptr === src ? 2 : 1)
            .tee(addr)
            .i(65535)
            .byte(AND)
            .set(offset);
          w.i(65536).get(offset).get(len).byte(ADD).byte(LTU);
          reject();
          w.get(table).get(addr).i(16).byte(SHR).i(2).byte(SHL).byte(ADD).load().tee(ptr).byte(EQZ);
          reject();
          w.get(ptr).get(offset).byte(ADD).set(ptr);
        }
        w.get(dst).get(src).get(len).byte(0xfc).u(10).u(0).u(0);
        w.get().get(addr).store(AX);
      }
      w.get().get().load(SP).i(4).byte(ADD).store(SP).ret().end();
      w.get().i(iat).get(1).call(h.cpu_import);
    }
  }
  if (map.size) mod.mutableInts = map.size + 1;
  return map;
}

export function compilePe32ToWasm(peBytes: Uint8Array, discovery: Discovery, options: {onSkip?(pc: number, message: string): void} = {}): Program {
  const start = performance.now();
  const mod = new WasmModule(),
    h = helpers(mod),
    entries = new Map<number, number>(),
    bodies = [];
  const entryType = mod.type([I32]),
    bodyType = mod.type([I32, I32]);
  const sections = discovery.sections.map((s) => ({
    va: s.va,
    data: s.data ?? peBytes.subarray(s.rawOffset, s.rawOffset + s.rawSize),
  }));
  const stats = { compiledFunctions: 0, skippedFunctions: 0, skippedOpcodes: {} as Record<string, number>, instructions: 0 };
  for (const fn of discovery.functions) {
    let body;
    try {
      body = decodeBody(fn, sections);
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      stats.skippedFunctions++;
      const key = e.message.split(' at ')[0];
      stats.skippedOpcodes[key] = (stats.skippedOpcodes[key] || 0) + 1;
      options.onSkip?.(fn.pc, e.message);
      continue;
    }
    stats.compiledFunctions++;
    stats.instructions += body.instructions.length;
    const shared = body.pcs.length > 1;
    body.index = mod.declare(shared ? bodyType : entryType);
    for (const pc of body.pcs) {
      if (entries.has(pc) && pc !== fn.pc) continue;
      const wrapper = shared ? mod.declare(entryType) : body.index;
      if (shared) mod.body(wrapper).get().i(body.blocks.get(pc)!).call(body.index);
      entries.set(pc, wrapper);
    }
    bodies.push(body);
  }
  h.crt = crtHelpers(mod, h, peBytes, discovery, sections);
  // Discovery deliberately omits standalone JMP [IAT] thunks. Compile
  // referenced thunks so direct calls need no interpreter dispatch.
  for (const { instructions } of bodies) {
    for (const ins of instructions) {
      const operand = ins.operands[0];
      const target = operand?.kind === 'rel' ? operand.target : undefined;
      if (target === undefined || entries.has(target) || ins.mnemonic !== 'call') continue;
      const section = sections.find((s) => target >= s.va && target + 6 <= s.va + s.data.length);
      if (!section) continue;
      const pos = target - section.va,
        data = section.data;
      if (data[pos] !== 0xff || data[pos + 1] !== 0x25) continue;
      const thunkOperand = decodeX86(data, pos, target).operands[0];
      if (thunkOperand.kind !== 'mem') continue;
      const iat = thunkOperand.disp;
      if (!discovery.iats.has(iat)) continue;
      const index = mod.declare(entryType);
      entries.set(target, index);
      const thunk = mod.body(index).get(),
        fast = h.crt.get(iat);
      if (!fast) thunk.i(iat);
      thunk
        .get()
        .i(iat)
        .get()
        .load()
        .load()
        .load()
        .call(h.read[4])
        .call(fast?.index ?? h.cpu_import);
    }
  }
  dispatch(mod, entries, entryType, h);
  for (const body of bodies) emitBody(mod, h, entries, discovery.iats, body);
  const wasmBytes = mod.finish();
  return { wasmBytes, stats: { ...stats, entries: entries.size, ms: performance.now() - start } };
}
