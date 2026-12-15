// Browser recompiler ABI v1. Compile the interpreter here (once) so guest
// imports and interpreted instructions share the same private ALU helpers.
#include "playable_x86_fallback.c"
#include <emscripten.h>
#include <stddef.h>

#ifdef __wasm32__
#define OFFSET(type, field, n) _Static_assert(offsetof(type, field) == n, #type "." #field)
_Static_assert(sizeof(Cpu) == 152, "Cpu size");
OFFSET(NativeCall, g, 0);
OFFSET(GuestMem, chunks, 0);
OFFSET(Cpu, call, 0);
OFFSET(Cpu, flags_defined, 4);
OFFSET(Cpu, r, 8);
OFFSET(Cpu, r[7], 36);
OFFSET(Cpu, flags, 40);
OFFSET(Cpu, entry_sp, 44);
OFFSET(Cpu, stack_low, 48);
OFFSET(Cpu, sw, 52);
OFFSET(Cpu, cw, 56);
OFFSET(Cpu, top, 60);
OFFSET(Cpu, tag, 64);
OFFSET(Cpu, steps, 68);
OFFSET(Cpu, st, 72);
OFFSET(Cpu, st[7], 128);
OFFSET(Cpu, fip, 136);
OFFSET(Cpu, foo, 140);
OFFSET(Cpu, fcs, 144);
OFFSET(Cpu, fop, 146);
OFFSET(Cpu, fos, 148);
#undef OFFSET
#endif

#define API EMSCRIPTEN_KEEPALIVE
typedef uint32_t U32;
void playable_unlifted_call(Cpu *, U32);

typedef struct {
    PlayableHasLiftedFn has;
    PlayableCallLiftedFn call;
} GuestModule;

static GuestModule guests[2];

API int rt_abi_version(void) { return 1; }

API void rt_register_guest_module(int slot, int has_target_fp, int call_fp) {
    if ((unsigned)slot >= 2 || !has_target_fp || !call_fp)
        cpu_fail("invalid guest registration", slot);
    guests[slot] = (GuestModule){(PlayableHasLiftedFn)(uintptr_t)has_target_fp,
                                 (PlayableCallLiftedFn)(uintptr_t)call_fp};
}

API void rt_unregister_guest_modules(void) {
    guests[0] = guests[1] = (GuestModule){0};
}

int exe_n_has_target(U32 pc) { return guests[0].has && guests[0].has(pc); }
int dll_n_has_target(U32 pc) { return guests[1].has && guests[1].has(pc); }
void exe_n_call(Cpu *c, U32 pc) { guests[0].call(c, pc); }
void dll_n_call(Cpu *c, U32 pc) { guests[1].call(c, pc); }

API Cpu *rt_test_harness_init(void) {
    static GuestMem memory;
    static NativeCall call;
    static Cpu cpu;
    g_destroy(&memory);
    g_init(&memory);
    call = (NativeCall){.g = &memory};
    U32 sp = PLAYABLE_STACK_BASE + PLAYABLE_STACK_SIZE - 256;
    cpu = (Cpu){.call = &call, .cw = 0x37f, .flags = 2, .flags_defined = 0xcd5,
                .stack_low = PLAYABLE_STACK_BASE, .entry_sp = sp, .r = {[SP] = sp}};
    g_stack_bounds(&memory, PLAYABLE_STACK_BASE, PLAYABLE_STACK_BASE + PLAYABLE_STACK_SIZE);
    g_put_u32(&memory, CPU_FS_BASE, UINT32_MAX);
    return &cpu;
}

API U32 rt_cr(Cpu *c, U32 a, U32 n) { return cr(c, a, n); }
API void rt_cw(Cpu *c, U32 a, U32 v, U32 n) { cw(c, a, v, n); }
API U32 rt_cpu_fs_load(Cpu *c, U32 off, U32 n) { return cr(c, CPU_FS_BASE + off, n); }
API void rt_cpu_fs_store(Cpu *c, U32 off, U32 n, U32 v) { cw(c, CPU_FS_BASE + off, v, n); }
API void rt_n_call(Cpu *c, U32 pc) { n_call(c, pc); }
API void rt_n_indirect(Cpu *c, U32 site, U32 target) { n_indirect(c, site, target); }
API void rt_cpu_import(Cpu *c, U32 iat, U32 target) { cpu_import(c, iat, target); }
API void rt_unlifted_call(Cpu *c, U32 pc) { playable_unlifted_call(c, pc); }
API void rt_cpu_fail(U32 code, U32 pc) {
    char reason[64];
    snprintf(reason, sizeof reason, "guest trap code=%u", code);
    cpu_fail(reason, pc);
}

API U32 rt_alu(Cpu *c, U32 a, U32 b, U32 bits, int op) {
    return alu(c, a, b, bits, op);
}

API U32 rt_adc_sbb(Cpu *c, U32 a, U32 b, U32 bits, int sub) {
    // Like rotate_shift, binary requires a writable destination register.
    U32 saved = c->r[AX], width = bits / 8;
    c->r[AX] = a;
    binary(c, sub ? 3 : 2, regop(AX), width, b & mask(width));
    U32 result = c->r[AX] & mask(width);
    c->r[AX] = saved;
    return result;
}

API U32 rt_shift(Cpu *c, U32 v, U32 count, U32 bits, U32 kind) {
    // The interpreter takes an lvalue. Borrow EAX only for the register op.
    U32 saved = c->r[AX];
    c->r[AX] = v;
    rotate_shift(c, regop(AX), bits / 8, kind, count);
    U32 result = c->r[AX] & mask(bits / 8);
    c->r[AX] = saved;
    return result;
}

static U32 double_shift(Cpu *c, U32 dst, U32 src, U32 count, U32 bits, int right) {
    U32 m = mask(bits / 8);
    dst &= m;
    src &= m;
    count &= 31;
    if (!count) return dst;
    // Rotate the concatenated pair, including for undefined 16-bit counts > 16.
    uint64_t pair = right ? ((uint64_t)src << bits) | dst : ((uint64_t)dst << bits) | src;
    U32 cf = (pair >> (right ? count - 1 : bits * 2 - count)) & 1;
    U32 v = right ? (pair >> count) | (pair << (bits * 2 - count))
                  : ((pair << count) | (pair >> (bits * 2 - count))) >> bits;
    v = alu(c, v, 0, bits, 4);
    c->flags |= cf | (((dst ^ v) >> (bits - 1)) << 11);
    if (count > bits) c->flags_defined &= ~0x8d5u;
    else if (count != 1) c->flags_defined &= ~0x800u;
    return v;
}

API U32 rt_shld(Cpu *c, U32 dst, U32 src, U32 count, U32 bits) {
    return double_shift(c, dst, src, count, bits, 0);
}
API U32 rt_shrd(Cpu *c, U32 dst, U32 src, U32 count, U32 bits) {
    return double_shift(c, dst, src, count, bits, 1);
}
API U32 rt_cond(Cpu *c, U32 cc) { return cpu_condition(c, cc); }
API U32 rt_imul(Cpu *c, U32 a, U32 b, U32 bits) {
    return multiply(c, bits / 8, a, b, 1) & mask(bits / 8);
}
API void rt_mul_div(Cpu *c, U32 width, U32 operand, U32 fn) {
    if (!mul_div(c, width, operand & mask(width), fn)) cpu_fail("divide error", 0);
}
API int rt_bsf(Cpu *c, U32 src, U32 bits, int reverse) {
    src &= mask(bits / 8);
    c->flags = (c->flags & ~64u) | (src ? 0 : 64);
    c->flags_defined = (c->flags_defined & ~0x8d5u) | 64;
    if (!src) return -1;
    return reverse ? 31 - __builtin_clz(src) : __builtin_ctz(src);
}
API U32 rt_bt(Cpu *c, U32 v, U32 bit, U32 bits, U32 kind) {
    U32 b = 1u << (bit & (bits - 1));
    v &= mask(bits / 8);
    c->flags = (c->flags & ~1u) | !!(v & b);
    c->flags_defined = (c->flags_defined & ~0x895u) | 1;
    return kind == 1 ? v | b : kind == 2 ? v & ~b : kind == 3 ? v ^ b : v;
}
API void rt_string(Cpu *c, U32 op, U32 width, U32 rep, U32 segment) {
    Decoder d = {.c = c, .segment = segment, .width = width, .rep = rep};
    string_op(&d, op, width);
}
API void rt_sahf(Cpu *c) { cpu_sahf(c); }
API void rt_leave(Cpu *c) { cpu_leave(c); }
API void rt_pushad(Cpu *c, U32 width) {
    U32 sp = c->r[SP];
    for (unsigned i = 0; i < 8; ++i) stack_push(c, width, i == SP ? sp : c->r[i]);
}
API void rt_popad(Cpu *c, U32 width) {
    for (int i = 7; i >= 0; --i) {
        U32 x = stack_pop(c, width);
        if (i != SP) write_op(c, regop(i), width, x);
    }
}

API void rt_cpuid(Cpu *c) {
    U32 leaf = c->r[AX];
    c->r[AX] = c->r[BX] = c->r[CX] = c->r[DX] = 0;
    if (!leaf) {
        c->r[AX] = 1;
        c->r[BX] = 0x756e6547; // GenuineIntel
        c->r[DX] = 0x49656e69;
        c->r[CX] = 0x6c65746e;
    } else if (leaf == 1) {
        c->r[AX] = 0x524;
        c->r[DX] = 0x11; // FPU and TSC
    }
}
API void rt_rdtsc(Cpu *c) {
    static uint64_t last;
    uint64_t ticks = (uint64_t)(emscripten_get_now() * 100000.0); // 100 MHz
    last = ticks > last ? ticks : last + 1;
    c->r[AX] = (U32)last;
    c->r[DX] = (U32)(last >> 32);
}

API double rt_cf(Cpu *c, U32 addr, U32 n) { return cf(c, addr, n); }
API void rt_cs(Cpu *c, U32 addr, double x, U32 n) { cs(c, addr, x, n); }
API double rt_fild(Cpu *c, U32 addr, U32 n) { return fild(c, addr, n); }
API void rt_fist(Cpu *c, U32 addr, U32 n) { fist(c, addr, n); }
API double rt_fop(Cpu *c, double a, double b, int op) { return fop(c, a, b, op); }
API double rt_fmem(Cpu *c, double a, U32 addr, U32 n, int op) { return fmem(c, a, addr, n, op); }
API void rt_fcmp(Cpu *c, double a, double b) { fcmp(c, a, b); }
API void rt_fcmpmem(Cpu *c, double a, U32 addr, U32 n) { fcmpmem(c, a, addr, n); }
API void rt_fcomi(Cpu *c, double a, double b) {
    c->flags = (c->flags & ~0x8d5u) | (isunordered(a, b) ? 0x45 : a < b ? 1 : a == b ? 64 : 0);
    c->flags_defined |= 0x8d5u;
}
API void rt_finit(Cpu *c) { c->cw |= 63; finit(c); }
API void rt_floadcw(Cpu *c, U32 value) { floadcw(c, value); }
API U32 rt_fsw(Cpu *c) { return fsw(c); }
API void rt_fexam(Cpu *c) { fexam(c); }
API void rt_fldpi(Cpu *c) { fldpi(c); }
API void rt_fprem(Cpu *c) { fprem(c); }
API void rt_fprem1(Cpu *c) { fprem1(c); }
API void rt_frndint(Cpu *c) { frndint(c); }
API void rt_fscale(Cpu *c) { fscale(c); }
API void rt_ftrans(Cpu *c, U32 op, U32 pc) { ftrans(c, op, pc); }
API void rt_fnsave(Cpu *c, U32 addr, int wait) { fnsave(c, addr, wait); }
API void rt_frstor(Cpu *c, U32 addr) { frstor(c, addr); }
API void rt_cpu_ftol(Cpu *c) { cpu_ftol(c); }
