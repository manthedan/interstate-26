// Run with node tools/lift/test_playable_runtime_wasm.mjs path/to/playable_runtime.mjs
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { default: factory } = await import(pathToFileURL(process.argv[2]));
const mod = await factory();
const rt = mod.wasmExports;
const eq = assert.equal;
assert(mod.wasmMemory instanceof WebAssembly.Memory);
assert(mod.wasmTable instanceof WebAssembly.Table);
eq(mod.wasmMemory.buffer.byteLength, 134217728);
eq(mod.HEAPU8.buffer, mod.wasmMemory.buffer);
eq(rt.rt_abi_version(), 1);
for (const name of `init run last_error set_time_ms push_key push_char push_mouse_move
    push_mouse_button release_all_keys copy_frame mix_audio audio_stats add_tombstone
    set_music_tracks music_ended media_stats`.split(/\s+/)) {
    eq(typeof rt['playable_' + name], 'function', name);
}

// Instantiate a typed importer to catch even same-arity ABI drift (i=i32, d=f64).
function leb(n) {
    return n < 128 ? [n] : [128 | (n & 127), ...leb(n >>> 7)];
}
const sized = bytes => [...leb(bytes.length), ...bytes];
const name = s => sized([...Buffer.from(s)]);
const vec = rows => [...leb(rows.length), ...rows.flat()];
const section = (id, bytes) => [id, ...sized(bytes)];
const header = [0, 97, 115, 109, 1, 0, 0, 0];
const types = s => sized([...s].map(t => t === 'i' ? 0x7f : 0x7c));
function signature(spec) {
    const [args, result] = spec.split('>');
    return [0x60, ...types(args), ...types(result)];
}
const abi = {
    '>i': 'abi_version test_harness_init',
    '>': 'unregister_guest_modules',
    'iii>i': 'cr cpu_fs_load',
    'iiii>': 'cw cpu_fs_store mul_div',
    'ii>': 'n_call unlifted_call cpu_fail pushad popad floadcw frstor',
    'iii>': 'register_guest_module n_indirect cpu_import fist ftrans fnsave',
    'iiiii>i': 'alu adc_sbb shift shld shrd bt',
    'ii>i': 'cond',
    'iiii>i': 'imul bsf',
    'iiiii>': 'string',
    'i>': 'sahf leave cpuid rdtsc finit fexam fldpi fprem fprem1 frndint fscale cpu_ftol',
    'iii>d': 'cf fild',
    'iidi>': 'cs',
    'iddi>d': 'fop',
    'idiii>d': 'fmem',
    'idd>': 'fcmp fcomi',
    'idii>': 'fcmpmem',
    'i>i': 'fsw',
};
const imports = Object.values(abi).flatMap((names, index) => names.split(' ').map(key => {
    eq(typeof mod['_rt_' + key], 'function', key);
    return [...name('env'), ...name('rt_' + key), 0, index];
}));
await WebAssembly.instantiate(Uint8Array.from([
    ...header, ...section(1, vec(Object.keys(abi).map(signature))), ...section(2, vec(imports)),
]), {env: rt});

const c = rt.rt_test_harness_init();
assert(c);
const cpu = new Uint32Array(mod.wasmMemory.buffer, c, 38);
const regs = cpu.subarray(2, 10);
const st = new Float64Array(mod.wasmMemory.buffer, c + 72, 8);
const [AX, CX, DX, BX, SP, BP, SI, DI] = [0, 1, 2, 3, 4, 5, 6, 7];
const DEF = 1, F = 10, SW = 13, TOP = 15, TAG = 16;
const read = (a, n = 4) => rt.rt_cr(c, a, n) >>> 0;
const write = (a, v, n = 4) => rt.rt_cw(c, a, v, n);
for (const width of [1, 2, 4]) {
    const value = 2 ** (8 * width) - 1;
    write(0x1ffff, value, width);
    eq(read(0x1ffff, width), value);
    rt.rt_cpu_fs_store(c, 12, width, value);
    eq(rt.rt_cpu_fs_load(c, 12, width) >>> 0, value);
    eq(read(0x6fe0000c, width), value);
}

const narrow = (x, bits) => x >>> 0 << (32 - bits) >>> (32 - bits);
const signed = (x, bits) => x << (32 - bits) >> (32 - bits);
function szp(v, bits) {
    let parity = 1;
    for (let i = 0; i < 8; i++) parity ^= (v >>> i) & 1;
    return (v === 0 ? 64 : 0) | (v >= 2 ** (bits - 1) ? 128 : 0) | parity << 2;
}
function samples(bits) {
    const sign = 2 ** (bits - 1);
    return [0, 1, 2, 15, 16, 17, 85, sign - 1, sign, sign + 1, sign * 2 - 2, sign * 2 - 1];
}
const bytes = Array.from({length: 256}, (_, i) => i);
for (const bits of [8, 16, 32]) {
    const values = bits === 8 ? bytes : samples(bits);
    const limit = 2 ** bits;
    for (const a of values) for (const b of values) {
        for (let op = 0; op < 9; op++) {
            const sub = op === 1 || op >= 7;
            const carry = +(op === 6 || op === 8);
            const logic = op >= 2 && op <= 4;
            cpu[F] = 0xcd4 | carry;
            cpu[DEF] = 0x400;
            const got = op < 5 ? rt.rt_alu(c, a, b, bits, op)
                               : rt.rt_adc_sbb(c, a, b, bits, +sub);
            const raw = op === 2 ? a & b : op === 3 ? a ^ b : op === 4 ? a | b :
                a + (sub ? -1 : 1) * (b + carry);
            const v = narrow(raw, bits);
            eq(got >>> 0, v);
            let flags = 0x400 | szp(v, bits);
            if (!logic) {
                const exact = signed(a, bits) + (sub ? -1 : 1) * (signed(b, bits) + carry);
                if (exact !== signed(v, bits)) flags |= 0x800;
                if (raw < 0 || raw >= limit) flags |= 1;
                if (sub ? (a & 15) < (b & 15) + carry : (a & 15) + (b & 15) + carry >= 16)
                    flags |= 16;
            }
            eq(cpu[DEF], logic ? 0xcc5 : 0xcd5);
            eq(cpu[F] & cpu[DEF], flags);
        }
    }
    // Independent one-bit-at-a-time model for every masked count, both input carries.
    for (const x of values) for (const kind of [0, 1, 2, 3, 4, 5, 7]) {
        for (let count = 0; count <= 33; count++) for (let carry = 0; carry <= 1; carry++) {
            const k = count & 31;
            const initial = 0xcd4 | carry;
            cpu[F] = initial;
            cpu[DEF] = 0xcd5;
            regs[AX] = 12345;
            const got = rt.rt_shift(c, x, count, bits, kind) >>> 0;
            eq(regs[AX], 12345);
            if (!k || ((kind === 2 || kind === 3) && k % (bits + 1) === 0)) {
                eq(got, x);
                eq(cpu[F], initial);
                eq(cpu[DEF], 0xcd5);
                continue;
            }
            let v = x, cf = carry;
            for (let i = 0; i < k; i++) {
                const high = v >>> (bits - 1), low = v & 1;
                if (kind & 1) {
                    const input = kind === 1 ? low : kind === 3 ? cf : kind === 7 ? high : 0;
                    v = (v >>> 1) + input * limit / 2;
                    cf = low;
                } else {
                    v = narrow(2 * v + (kind === 0 ? high : kind === 2 ? cf : 0), bits);
                    cf = high;
                }
            }
            eq(got, v);
            const high = v >>> (bits - 1);
            const of = kind === 7 ? 0 : kind === 5 ? (k === 1 ? x >>> (bits - 1) : 0) :
                high ^ (kind & 1 ? (v >>> (bits - 2)) & 1 : cf);
            eq(cpu[F], (kind < 4 ? 0x4d4 : 0x400 | szp(v, bits)) | cf | of << 11);
            const cfDefined = kind < 4 || kind === 7 || k < bits;
            eq(cpu[DEF], (kind < 4 ? 0x4d4 : 0x4c4) | +cfDefined | (k === 1 ? 0x800 : 0));
        }
    }
}

for (const bits of [16, 32]) {
    for (const a of samples(bits)) for (const b of samples(bits)) {
        for (let count = 0; count <= 33; count++) for (const right of [false, true]) {
            cpu[F] = cpu[DEF] = 0xcd5;
            const got = (right ? rt.rt_shrd : rt.rt_shld)(c, a, b, count, bits);
            const k = count & 31;
            let v = a, s = b, cf = 0;
            for (let i = 0; i < k; i++) {
                cf = right ? v & 1 : v >>> (bits - 1);
                const step = (x, y) => narrow(right ? (x >>> 1) | (y << (bits - 1))
                                                    : (x << 1) | (y >>> (bits - 1)), bits);
                [v, s] = [step(v, s), step(s, v)];
            }
            eq(got >>> 0, v);
            const defined = !k ? 0xcd5 : k > bits ? 0x400 : k === 1 ? 0xcc5 : 0x4c5;
            eq(cpu[DEF], defined);
            const of = (a ^ v) >>> (bits - 1);
            eq(cpu[F] & defined, k ? (0x400 | szp(v, bits) | cf | of << 11) & defined : defined);
        }
        const product = BigInt(signed(a, bits)) * BigInt(signed(b, bits));
        eq(rt.rt_imul(c, a, b, bits) >>> 0, Number(BigInt.asUintN(bits, product)));
        eq(cpu[F] & 0x801, product === BigInt.asIntN(bits, product) ? 0 : 0x801);
    }
    for (let i = 0; i < bits; i++) {
        const x = 2 ** i;
        eq(rt.rt_bsf(c, x | (1 << (bits - 1)), bits, 0), i);
        eq(rt.rt_bsf(c, x | 1, bits, 1), i);
        eq(cpu[F] & 64, 0);
        for (const v of [0, x]) for (let kind = 0; kind < 4; kind++) {
            eq(rt.rt_bt(c, v, i + bits, bits, kind) >>> 0, [v, x, 0, v ? 0 : x][kind]);
            eq(cpu[F] & 1, +!!v);
        }
    }
    for (const reverse of [0, 1]) {
        eq(rt.rt_bsf(c, 0, bits, reverse), -1);
        eq(cpu[F] & 64, 64);
    }
}

for (const bits of [8, 16, 32]) {
    const shift = BigInt(bits);
    const part = x => Number(BigInt.asUintN(bits, x));
    const merge = (reg, v) => ((reg & ~(2 ** bits - 1)) | v) >>> 0;
    for (const a of samples(bits)) for (const b of samples(bits)) {
        for (const fn of [4, 5, 6, 7]) {
            const convert = x => BigInt(fn & 1 ? signed(x, bits) : x);
            const x = convert(a), y = convert(b);
            if (fn >= 6 && !y) continue;
            // Construct a double-width dividend with a representable quotient.
            const rem = fn < 6 ? 0n : (x < 0n ? -1n : 1n) * (3n % y);
            const dividend = x * y + rem;
            const input = fn < 6 ? x : dividend;
            const ax = regs[AX] = bits === 8 ? (0x12340000 | Number(BigInt.asUintN(16, input)))
                                              : merge(0x12340000, part(input));
            const dx = regs[DX] = merge(0x56780000, part(input >> shift));
            cpu[DEF] = 0xcd5;
            rt.rt_mul_div(c, bits / 8, b, fn);
            const lo = part(fn < 6 ? x * y : dividend / y);
            const hi = part(fn < 6 ? (x * y) >> shift : dividend % y);
            eq(regs[AX], bits === 8 ? 0x12340000 + (hi << 8) + lo : merge(ax, lo));
            eq(regs[DX], bits === 8 ? dx : merge(dx, hi));
            eq(cpu[DEF], fn < 6 ? 0xc01 : 0x400);
            if (fn < 6) eq(cpu[F] & 0x801, convert(lo) === x * y ? 0 : 0x801);
        }
    }
}

for (let i = 0; i < 32; i++) {
    const [cf, pf, zf, sf, of] = [0, 1, 2, 3, 4].map(j => (i >>> j) & 1);
    cpu[F] = cf | pf << 2 | zf << 6 | sf << 7 | of << 11;
    const conditions = [of, cf, zf, cf | zf, sf, pf, sf ^ of, zf | (sf ^ of)];
    for (let cc = 0; cc < 16; cc++) eq(rt.rt_cond(c, cc), conditions[cc >> 1] ^ (cc & 1));
}
cpu[F] = 0x800;
regs[AX] = 0x5500;
rt.rt_sahf(c);
eq(cpu[F], 0x855);
const sp = regs[SP];
for (const width of [2, 4]) {
    for (let i = 0; i < 8; i++) if (i !== SP) regs[i] = 0x12340011 + i;
    const saved = [...regs];
    rt.rt_pushad(c, width);
    eq(regs[SP], sp - width * 8);
    for (let i = 0; i < 8; i++) {
        eq(read(sp - width * (i + 1), width), narrow(saved[i], width * 8));
        if (i !== SP) regs[i] = 0;
    }
    write(sp - width * 5, 0, width);
    rt.rt_popad(c, width);
    assert.deepEqual([...regs], saved.map((v, i) => i === SP ? v : narrow(v, width * 8)));
}
regs[BP] = sp - 4;
write(sp - 4, 1234);
rt.rt_leave(c);
eq(regs[BP], 1234);
eq(regs[SP], sp);
regs[AX] = 0;
rt.rt_cpuid(c);
assert.deepEqual([regs[AX], regs[BX], regs[DX], regs[CX]], [1, 0x756e6547, 0x49656e69, 0x6c65746e]);
rt.rt_cpuid(c);
eq(regs[DX] & 0x11, 0x11);
function ticks() {
    rt.rt_rdtsc(c);
    return BigInt(regs[DX]) << 32n | BigInt(regs[AX]);
}
assert(ticks() < ticks());

for (const width of [1, 2, 4]) for (const direction of [1, -1]) {
    const step = direction * width;
    const src = 0x2100, dst = 0x3100, segment = 0x50000;
    function run(op, rep, count = 4) {
        cpu[F] = direction < 0 ? 0x400 : 0;
        regs[SI] = src;
        regs[DI] = dst;
        regs[CX] = count;
        rt.rt_string(c, op, width, rep, segment);
    }
    for (let i = 0; i < 4; i++) write(segment + src + i * step, i + 1, width);
    run(0xa4, 0xf3);
    for (let i = 0; i < 4; i++) eq(read(dst + i * step, width), i + 1);
    eq(regs[SI], src + 4 * step);
    eq(regs[DI], dst + 4 * step);
    eq(regs[CX], 0);
    regs[AX] = 3;
    run(0xae, 0xf2);
    eq(regs[CX], 1);
    eq(regs[DI], dst + 3 * step);
    eq(cpu[F] & 64, 64);
    write(dst + step, 9, width);
    run(0xa6, 0xf3);
    eq(regs[CX], 2);
    eq(regs[SI], src + 2 * step);
    eq(cpu[F] & 65, 1);
    regs[AX] = 0xaabbccdd;
    run(0xaa, 0xf3);
    for (let i = 0; i < 4; i++) eq(read(dst + i * step, width), narrow(0xaabbccdd, width * 8));
    run(0xac, 0xf3);
    eq(regs[AX], [0, 0xaabbcc04, 0xaabb0004, 0, 4][width]);
    eq(regs[SI], src + 4 * step);
    eq(regs[DI], dst);
    run(0xa4, 0xf3, 0);
    eq(regs[DI], dst);
    run(0xa4, 0);
    eq(regs[CX], 4);
    eq(regs[DI], dst + step);
}

const addr = 0x3ffff;
function stack(...values) {
    rt.rt_finit(c);
    st.set(values);
    cpu[TAG] = (1 << values.length) - 1;
}
const near = (a, b) => assert(Math.abs(a - b) < 1e-14, `${a} != ${b}`);
for (const width of [4, 8, 10]) {
    for (const x of [0, -1.5, 65536, 2 ** -20]) {
        rt.rt_cs(c, addr, x, width);
        eq(rt.rt_cf(c, addr, width), x);
        eq(rt.rt_fmem(c, 1, addr, width, 6), x - 1);
        rt.rt_fcmpmem(c, x, addr, width);
        eq(cpu[SW] & 0x4500, 0x4000);
    }
}
for (let rc = 0; rc < 4; rc++) {
    const cw = 0x37f | rc << 10;
    rt.rt_floadcw(c, cw);
    for (const sign of [1, -1]) {
        const away = rc === (sign > 0 ? 2 : 1);
        eq(rt.rt_fop(c, sign, sign * 2 ** -54, 0), sign * (1 + (away ? 2 ** -52 : 0)));
        rt.rt_cs(c, addr, sign * (1 + 2 ** -25), 4);
        eq(rt.rt_cf(c, addr, 4), sign * (1 + (away ? 2 ** -23 : 0)));
    }
    eq(rt.rt_fop(c, 1, 2 ** -55, 1), rc === 1 || rc === 3 ? 1 - 2 ** -53 : 1);
    for (const width of [2, 4, 8]) {
        const base = width === 8 ? 2 ** 35 : width === 4 ? 65536 : 0;
        stack(-base - 2.75);
        rt.rt_floadcw(c, cw);
        rt.rt_fist(c, addr, width);
        eq(cpu[TAG], 1);
        eq(rt.rt_fild(c, addr, width), -base - (rc < 2 ? 3 : 2));
    }
}
stack();
for (const [op, expected] of [[0, 6], [1, 2], [2, 8], [3, 2], [4, Math.atan2(4, 2)],
                              [5, Math.sin(4)], [8, 2]]) near(rt.rt_fop(c, 4, 2, op), expected);
for (const [x, sw, flags] of [[1, 0x100, 1], [2, 0x4000, 64], [3, 0, 0], [NaN, 0x4500, 69]]) {
    rt.rt_fcmp(c, x, 2);
    eq(rt.rt_fsw(c) & 0x4500, sw);
    cpu[F] = 0xcd5;
    rt.rt_fcomi(c, x, 2);
    eq(cpu[F], 0x400 | flags);
}
const x = 0.5, y = 3;
const trans = [[Math.sin(x)], [Math.cos(x)], [Math.cos(x), Math.sin(x)], [1, Math.tan(x)],
    [Math.atan2(y, x)], [y * Math.log2(x)], [y * Math.log2(1 + x)], [2 ** x - 1]];
for (const [op, expected] of trans.entries()) {
    stack(x, y);
    rt.rt_ftrans(c, op, 0);
    eq(cpu[TOP], expected.length === 2 ? 7 : op >= 4 && op <= 6 ? 1 : 0);
    expected.forEach((v, i) => near(st[(cpu[TOP] + i) & 7], v));
}
stack(-4294967298.875);
rt.rt_cpu_ftol(c);
eq(regs[AX], 0xfffffffe);
eq(regs[DX], 0xfffffffe);
eq(cpu[TAG], 0);
eq(cpu[TOP], 1);
for (const [fn, expected] of [['fprem', 2], ['fprem1', -1], ['fscale', 64]]) {
    stack(8, 3);
    rt['rt_' + fn](c);
    eq(st[0], expected);
}
stack(2.5);
rt.rt_frndint(c);
eq(st[0], 2);
rt.rt_fldpi(c);
near(st[7], Math.PI);
rt.rt_fexam(c);
eq(rt.rt_fsw(c) & 0x7d00, 0x3c00);
rt.rt_fnsave(c, addr, 0);
eq(cpu[TAG], 0);
rt.rt_frstor(c, addr);
eq(cpu[TOP], 7);
near(st[7], Math.PI);

// One imported function (index 0), two defined functions, memory min=1 with
// no maximum, and no active segments. Each instance accepts a different PC.
async function guest(pc) {
    const has = [0, 0x20, 0, 0x41, pc, 0x46, 0x0b]; // local.get 0, const pc, eq
    const call = [
        0, // no locals
        0x20, 0,                                  // address for EBX store
        0x20, 0, 0x20, 0, 0x28, 2, 8, 0x20, 1,    // c, EAX, pc
        0x41, 32, 0x41, 0, 0x10, 0,                // rt_alu(c, eax, pc, 32, ADD)
        0x36, 2, 20,                               // EBX = result
        0x20, 0, 0x20, 0, 0x28, 2, 24,
        0x41, 4, 0x6a, 0x36, 2, 24,                // ESP += 4 (ret)
        0x0b,
    ];
    const bytes = Uint8Array.from([
        ...header,
        ...section(1, vec(['iiiii>i', 'i>i', 'ii>'].map(signature))),
        ...section(2, vec([
            [...name('env'), ...name('memory'), 2, 0, 1],
            [...name('env'), ...name('rt_alu'), 0, 0],
        ])),
        ...section(3, [2, 1, 2]),
        ...section(7, vec([[...name('has_target'), 0, 1], [...name('call_pc'), 0, 2]])),
        ...section(10, vec([sized(has), sized(call)])),
    ]);
    const {instance} = await WebAssembly.instantiate(bytes, {
        env: {memory: mod.wasmMemory, rt_alu: rt.rt_alu},
    });
    return instance.exports;
}
const slots = [];
for (const slot of [0, 1]) {
    const pc = 42 + slot;
    const {has_target, call_pc} = await guest(pc);
    const index = mod.wasmTable.grow(2);
    slots.push(index);
    mod.wasmTable.set(index, has_target);
    mod.wasmTable.set(index + 1, call_pc);
    mod._rt_register_guest_module(slot, index, index + 1);
    regs[AX] = 2 ** 32 - pc;
    regs[BX] = 999;
    regs[SP] = sp - 4;
    write(sp - 4, 123);
    rt.rt_n_call(c, pc);
    eq(regs[BX], 0);
    eq(cpu[F] & 65, 65);
    eq(regs[SP], sp);
    regs[AX] = 100;
    regs[SP] -= 4;
    rt.rt_n_indirect(c, 123, pc);
    eq(regs[BX], 100 + pc);
    eq(regs[SP], sp);
}
rt.rt_unregister_guest_modules();
for (const index of slots) {
    mod.wasmTable.set(index, null);
    mod.wasmTable.set(index + 1, null);
}
// Previously registered PCs now reach the interpreter (INC EAX, RET).
write(42, 0xc340, 2);
for (const pc of [42, 43]) {
    regs[SP] -= 4;
    rt.rt_n_call(c, pc);
    eq(regs[AX], 101);
    eq(regs[SP], sp);
}
eq(rt.rt_test_harness_init(), c);
eq(read(42), 0);
console.log(`PASS runtime ABI v1 (${imports.length} typed exports), integer, memory, x87 and dynamic guests`);
