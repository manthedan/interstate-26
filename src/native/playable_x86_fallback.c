#include "playable_core.h"
#include <math.h>
#include <stdlib.h>

/* Instruction-local decode state. Addresses and IP wrap at guest width. */
typedef struct {
    Cpu *c;
    uint32_t ip, segment;
    unsigned width, rep;
} Decoder;

typedef struct {
    int reg; /* -1 denotes memory */
    uint32_t addr;
} Operand;

static uint32_t fetch(Decoder *d, unsigned n) {
    uint32_t x = cr(d->c, d->ip, n);
    d->ip += n;
    return x;
}

static uint32_t mask(unsigned n) { return UINT32_MAX >> (32 - n*8); }

static int32_t sx(uint32_t x, unsigned n) {
    return n == 1 ? (int8_t)x : n == 2 ? (int16_t)x : (int32_t)x;
}

static Operand regop(unsigned r) { return (Operand){(int)r, 0}; }

static Operand modrm(Decoder *d, unsigned byte) {
    unsigned mod = byte >> 6, base = byte & 7;
    if (mod == 3) return regop(base);
    uint32_t addr = d->segment;
    if (base == 4) {
        unsigned sib = fetch(d, 1), index = (sib >> 3) & 7;
        if (index != SP) addr += d->c->r[index] << (sib >> 6);
        base = sib & 7;
    }
    if (mod == 0 && base == BP) addr += fetch(d, 4);
    else addr += d->c->r[base];
    if (mod == 1) addr += sx(fetch(d, 1), 1);
    if (mod == 2) addr += fetch(d, 4);
    return (Operand){-1, addr};
}

static uint32_t read_op(Cpu *c, Operand o, unsigned n) {
    if (o.reg < 0) return cr(c, o.addr, n);
    if (n == 1 && o.reg >= 4) return (c->r[o.reg - 4] >> 8) & 255;
    return c->r[o.reg] & mask(n);
}

static void write_op(Cpu *c, Operand o, unsigned n, uint32_t x) {
    if (o.reg < 0) cw(c, o.addr, x, n);
    else if (n == 1 && o.reg >= 4) {
        uint32_t *r = &c->r[o.reg - 4];
        *r = (*r & ~0xff00u) | ((x & 255) << 8);
    } else c->r[o.reg] = (c->r[o.reg] & ~mask(n)) | (x & mask(n));
}

static void stack_push(Cpu *c, unsigned n, uint32_t x) {
    c->r[SP] -= n;
    cw(c, c->r[SP], x, n);
}

static uint32_t stack_pop(Cpu *c, unsigned n) {
    uint32_t value = cr(c, c->r[SP], n);
    c->r[SP] += n;
    return value;
}

static void binary(Cpu *c, unsigned fn, Operand dst, unsigned n, uint32_t b) {
    static const unsigned ops[] = {0,4,0,1,2,1,3,1};
    uint32_t a = read_op(c, dst, n);
    unsigned carry = (fn == 2 || fn == 3) && (c->flags & 1);
    uint32_t v = alu(c, a, b + carry, 8*n, ops[fn]);
    if (carry) {
        /* ADC/SBB: derive overflow and auxiliary carry from the original
         * operands, including the case where b+1 wrapped to zero. */
        uint32_t sign = 1u << (8*n-1);
        unsigned cf = fn == 2 ? v <= a : a <= b;
        unsigned of = !!((fn == 2 ? ~(a^b) : (a^b)) & (a^v) & sign);
        c->flags = (c->flags & ~0x811u) | cf | ((a^b^v) & 16) | (of << 11);
    }
    if (fn != 7) write_op(c, dst, n, v);
}

static void inc_dec(Cpu *c, Operand dst, unsigned n, int dec) {
    unsigned carry = c->flags & 1, defined = c->flags_defined & 1;
    binary(c, dec ? 5 : 0, dst, n, 1);
    c->flags = (c->flags & ~1u) | carry;
    c->flags_defined = (c->flags_defined & ~1u) | defined;
}

static void rotate_shift(Cpu *c, Operand dst, unsigned n, unsigned fn, unsigned count) {
    count &= 31;
    if (!count) return;
    uint32_t x = read_op(c, dst, n), v, cf, of;
    unsigned bits = n*8;
    if (fn == 5 || fn == 7) {
        v = shift(c, x, count, bits, fn == 7);
    } else if (fn >= 4) {
        v = alu(c, x << count, 0, bits, 4);
        cf = count <= bits ? (x >> (bits-count)) & 1 : 0;
        of = cf ^ (v >> (bits-1));
        c->flags = (c->flags & ~0x801u) | cf | (of << 11);
        if (count >= bits) c->flags_defined &= ~1u;
        if (count != 1) c->flags_defined &= ~0x800u;
    } else {
        /* The carry rotates as an extra high bit for RCL/RCR. */
        unsigned width = bits + (fn >= 2), k = count % width;
        if (!k && fn >= 2) return;
        uint64_t value = x;
        if (fn >= 2) value |= (uint64_t)(c->flags & 1) << bits;
        unsigned left = (fn & 1) ? width-k : k;
        uint64_t r = (value << left) | (value >> (width-left));
        v = (uint32_t)r & mask(n);
        cf = fn >= 2 ? (r >> bits) & 1 : fn ? v >> (bits-1) : v & 1;
        of = (v >> (bits-1)) ^ ((fn & 1) ? (v >> (bits-2)) & 1 : cf);
        c->flags = (c->flags & ~0x801u) | cf | (of << 11);
        c->flags_defined = (c->flags_defined & ~0x801u) | 1 | (count == 1 ? 0x800 : 0);
    }
    write_op(c, dst, n, v);
}

static uint64_t multiply(Cpu *c, unsigned n, uint32_t a, uint32_t b, int is_signed) {
    uint64_t product;
    int overflow;
    if (is_signed) {
        int64_t p = (int64_t)sx(a, n) * sx(b, n);
        overflow = p != sx((uint32_t)p, n);
        product = (uint64_t)p;
    } else {
        product = (uint64_t)a * b;
        overflow = product > mask(n);
    }
    c->flags = (c->flags & ~0x801u) | (overflow ? 0x801 : 0);
    c->flags_defined = (c->flags_defined & ~0x8d5u) | 0x801;
    return product;
}

static int mul_div(Cpu *c, unsigned n, uint32_t b, unsigned fn) {
    unsigned bits = n*8;
    uint32_t a = c->r[AX] & mask(n), lo, hi;
    if (fn < 6) {
        uint64_t product = multiply(c, n, a, b, fn == 5);
        lo = (uint32_t)product;
        hi = (uint32_t)(product >> bits);
    } else {
        if (!b) return 0;
        uint64_t dividend = n == 1 ? c->r[AX] & 65535 :
                            ((uint64_t)(c->r[DX] & mask(n)) << bits) | a;
        if (fn == 7) {
            int64_t x = n == 4 ? (int64_t)dividend : sx((uint32_t)dividend, n*2);
            int64_t y = sx(b, n);
            if (x == INT64_MIN && y == -1) return 0;
            int64_t q = x / y;
            if (q != sx((uint32_t)q, n)) return 0;
            lo = (uint32_t)q;
            hi = (uint32_t)(x % y);
        } else {
            if (dividend / b > mask(n)) return 0;
            lo = (uint32_t)(dividend / b);
            hi = (uint32_t)(dividend % b);
        }
        c->flags_defined &= ~0x8d5u;
    }
    write_op(c, regop(AX), n, lo);
    write_op(c, regop(n == 1 ? 4 : DX), n, hi);
    return 1;
}

static void string_op(Decoder *d, unsigned op, unsigned n) {
    Cpu *c = d->c;
    unsigned kind = op & ~1u;
    uint32_t step = c->flags & 0x400 ? -n : n;
    while (!d->rep || c->r[CX]) {
        int source = kind == 0xa4 || kind == 0xa6 || kind == 0xac;
        uint32_t x = source ? cr(c, d->segment + c->r[SI], n) : c->r[AX];
        if (kind == 0xac) write_op(c, regop(AX), n, x);
        else if (kind == 0xa4 || kind == 0xaa) cw(c, c->r[DI], x, n);
        else alu(c, x, cr(c, c->r[DI], n), 8*n, 1);
        if (source) c->r[SI] += step;
        if (kind != 0xac) c->r[DI] += step;
        if (!d->rep) break;
        --c->r[CX];
        if ((kind == 0xa6 || kind == 0xae) && !!(c->flags & 64) != (d->rep == 0xf3)) break;
    }
}

static int x87(Decoder *d, unsigned op, uint32_t pc) {
    Cpu *c = d->c;
    unsigned byte = fetch(d, 1), fn = (byte >> 3) & 7, i = byte & 7;
    Operand rm = modrm(d, byte);
    uint32_t a = rm.addr;
    int mem = rm.reg < 0;
    if (!(op & 1)) {
        /* D8/DC use reals, DA/DE use signed integers. DC/DE register
         * operations reverse the destination and the SUB/DIV selectors. */
        static const int operation[] = {0,2,-1,-1,1,1,3,3};
        if (!mem && op == 0xda && byte != 0xe9) return 0;
        if (!mem && op == 0xde && (fn == 2 || fn == 3) && byte != 0xd9) return 0;
        unsigned n = op == 0xde ? 2 : op == 0xdc ? 8 : 4;
        double x = st(c, 0);
        double y = !mem ? st(c, i) : (op & 2) ? fild(c, a, n) : cf(c, a, n);
        if (fn == 2 || fn == 3 || (!mem && op == 0xda)) {
            fcmp(c, x, y);
            if (fn == 3 || (!mem && op == 0xda)) fpop(c);
            if (!mem && (op == 0xde || op == 0xda)) fpop(c);
        } else {
            int reverse = fn == 5 || fn == 7;
            double v = reverse ? fop(c, y, x, operation[fn]) : fop(c, x, y, operation[fn]);
            fst(c, !mem && op != 0xd8 ? i : 0, v);
            if (!mem && op == 0xde) fpop(c);
        }
        return 1;
    }
    if (mem) {
        unsigned n = op == 0xd9 || op == 0xdb ? 4 : op == 0xdd ? 8 : 2;
        if (op == 0xd9 && fn == 5) floadcw(c, cr(c, a, 2));
        else if (op == 0xd9 && fn == 7) cw(c, a, c->cw, 2);
        else if (op == 0xdd && fn == 7) cw(c, a, fsw(c), 2);
        else if (op == 0xdd && fn == 6) fnsave(c, a, 0);
        else if (op == 0xdd && fn == 4) frstor(c, a);
        else if (op == 0xdb && fn == 5) fpush(c, cf(c, a, 10));
        else if (op == 0xdb && fn == 7) { cs(c, a, st(c, 0), 10); fpop(c); }
        else if (op == 0xdf && fn == 5) fpush(c, fild(c, a, 8));
        else if (op == 0xdf && fn == 7) { fist(c, a, 8); fpop(c); }
        else if (fn == 0) fpush(c, (op & 2) ? fild(c, a, n) : cf(c, a, n));
        else if (fn == 2 || fn == 3) {
            if (op & 2) fist(c, a, n);
            else cs(c, a, st(c, 0), n);
            if (fn == 3) fpop(c);
        } else return 0;
        return 1;
    }
    if (op == 0xdf && byte == 0xe0) write_op(c, regop(AX), 2, fsw(c));
    else if (op == 0xdb && byte == 0xe2) c->sw &= ~0x80ffu;
    else if (op == 0xdb && byte == 0xe3) { c->cw |= 63; finit(c); }
    else if ((op == 0xdb || op == 0xdf) && (fn == 5 || fn == 6)) {
        double x = st(c, 0), y = st(c, i);
        c->flags = (c->flags & ~0x8d5u) | (isunordered(x,y) ? 0x45 : x < y ? 1 : x == y ? 64 : 0);
        c->flags_defined |= 0x8d5u;
        if (op == 0xdf) fpop(c);
    } else if (op == 0xdd && fn == 0) c->tag &= ~(1u << ((c->top+i) & 7));
    else if (op == 0xdd && (fn == 2 || fn == 3)) {
        fst(c, i, st(c, 0));
        c->tag |= 1u << ((c->top+i) & 7);
        if (fn == 3) fpop(c);
    } else if (op == 0xdd && (fn == 4 || fn == 5)) {
        fcmp(c, st(c, 0), st(c, i));
        if (fn == 5) fpop(c);
    } else if (op != 0xd9) return 0;
    else if (fn == 0) fpush(c, st(c, i));
    else if (fn == 1) {
        double x = st(c, 0);
        fst(c, 0, st(c, i));
        fst(c, i, x);
    } else if (byte >= 0xe8 && byte <= 0xee) {
        static const double constants[] = {
            1, 0x1.a934f0979a371p1, 0x1.71547652b82fep0, 0x1.921fb54442d18p1,
            0x1.34413509f79ffp-2, 0x1.62e42fefa39efp-1, 0
        };
        fpush(c, constants[i]);
    } else switch (byte) {
    case 0xd0: break;
    case 0xe0: case 0xe1: fst(c, 0, fsign(st(c, 0), i)); break;
    case 0xe4: fcmp(c, st(c, 0), 0); break;
    case 0xe5: fexam(c); break;
    case 0xf0: ftrans(c, 7, pc); break;
    case 0xf1: ftrans(c, 5, pc); break;
    case 0xf2: ftrans(c, 3, pc); break;
    case 0xf3: ftrans(c, 4, pc); break;
    case 0xf5: fprem1(c); break;
    case 0xf6: c->top = (c->top - 1) & 7; break;
    case 0xf7: c->top = (c->top + 1) & 7; break;
    case 0xf8: fprem(c); break;
    case 0xf9: ftrans(c, 6, pc); break;
    case 0xfa: fst(c, 0, fop(c, st(c, 0), 0, 8)); break;
    case 0xfb: ftrans(c, 2, pc); break;
    case 0xfc: frndint(c); break;
    case 0xfd: fscale(c); break;
    case 0xfe: ftrans(c, 0, pc); break;
    case 0xff: ftrans(c, 1, pc); break;
    default: return 0;
    }
    return 1;
}

static void log_once(uint32_t pc) {
    typedef struct Seen { uint32_t pc; struct Seen *next; } Seen;
    static Seen *table[256];
    Seen **head = &table[(pc ^ (pc >> 8)) & 255];
    for (Seen *p = *head; p; p = p->next)
        if (p->pc == pc) return;
    Seen *p = malloc(sizeof *p);
    if (p) {
        *p = (Seen){pc, *head};
        *head = p;
    }
    fprintf(stderr, "[x86-fallback] unlifted pc=0x%08x\n", pc);
}

static int fail(Cpu *c, const char **err, uint32_t pc, const char *why) {
    static _Thread_local char message[160];
    if (err) {
        int len = snprintf(message, sizeof message, "%s pc=0x%08x bytes=", why, pc);
        for (unsigned i = 0; i < 15; ++i)
            len += snprintf(message + len, sizeof message - len, "%s%02x",
                            i ? " " : "", cr(c, pc+i, 1));
        *err = message;
    }
    return 0;
}

static uint32_t relative(Decoder *d, unsigned n) {
    int32_t offset = sx(fetch(d, n), n);
    return (d->ip + offset) & (n == 2 ? 65535u : UINT32_MAX);
}

static int prefix(Decoder *d, unsigned op) {
    switch (op) {
    case 0x66: d->width = 2; break;
    case 0x64: d->segment = CPU_FS_BASE; break;
    case 0x2e: case 0x36: case 0x3e: case 0x26: d->segment = 0; break;
    case 0xf2: case 0xf3: d->rep = op; break;
    case 0xf0: break; /* single guest thread */
    default: return 0;
    }
    return 1;
}

int playable_x86_exec_until_lifted(Cpu *c, uint32_t start_pc,
                                   PlayableHasLiftedFn has_lifted,
                                   PlayableCallLiftedFn call_lifted,
                                   PlayableCallIndirectFn call_indirect,
                                   const char **err_out) {
    const uint32_t entry_sp = c->r[SP];
    uint32_t pc = start_pc;
    if (err_out) *err_out = NULL;
    int entering = 1;
    for (;;) {
        if (has_lifted && has_lifted(pc)) {
            if (!call_lifted) return fail(c, err_out, pc, "missing lifted callback");
            /* The lifted callee consumes its return address, even on a
             * tail jump inside a nested interpreted call. */
            uint32_t resume = cr(c, c->r[SP], 4);
            call_lifted(c, pc);
            if (c->r[SP] > entry_sp) return 1;
            pc = resume;
            continue;
        }
        if (entering) {
            log_once(pc);
            entering = 0;
        }
        Decoder d = {c, pc, 0, 4, 0};
        unsigned op, byte, fn, n;
        Operand rm, reg;
        uint32_t x, y, target;
        if (!g_valid(c->call->g, pc) && !c->call->g->scratch_read)
            return fail(c, err_out, pc, "unmapped instruction");
        do {
            if (d.ip - pc == 15) goto unknown;
            op = fetch(&d, 1);
        } while (prefix(&d, op));
        n = (op & 1) ? d.width : 1;
        if (op <= 0x3d && (op & 7) < 6) {
            fn = op >> 3;
            if (op & 4) binary(c, fn, regop(AX), n, fetch(&d, n));
            else {
                byte = fetch(&d, 1);
                rm = modrm(&d, byte);
                reg = regop((byte >> 3) & 7);
                if (op & 2) binary(c, fn, reg, n, read_op(c, rm, n));
                else binary(c, fn, rm, n, read_op(c, reg, n));
            }
        } else if (op >= 0x40 && op < 0x50) {
            inc_dec(c, regop(op & 7), d.width, op & 8);
        } else if (op >= 0x50 && op < 0x58) {
            stack_push(c, d.width, c->r[op & 7]);
        } else if (op >= 0x58 && op < 0x60) {
            write_op(c, regop(op & 7), d.width, stack_pop(c, d.width));
        } else if (op >= 0x70 && op < 0x80) {
            target = relative(&d, 1);
            if (cpu_condition(c, op & 15)) goto transfer;
        } else if (op >= 0x90 && op <= 0x97) {
            reg = regop(op & 7);
            x = read_op(c, reg, d.width);
            write_op(c, reg, d.width, c->r[AX]);
            write_op(c, regop(AX), d.width, x);
        } else if (op >= 0xb0 && op < 0xc0) {
            n = (op & 8) ? d.width : 1;
            write_op(c, regop(op & 7), n, fetch(&d, n));
        } else if (op >= 0xd8 && op <= 0xdf) {
            if (!x87(&d, op, pc)) goto unknown;
        } else switch (op) {
        case 0x0f:
            op = fetch(&d, 1);
            if (op >= 0x80 && op < 0x90) {
                target = relative(&d, d.width);
                if (cpu_condition(c, op & 15)) goto transfer;
                break;
            }
            byte = fetch(&d, 1);
            rm = modrm(&d, byte);
            reg = regop((byte >> 3) & 7);
            if (op >= 0x90 && op < 0xa0) write_op(c, rm, 1, cpu_condition(c, op & 15));
            else if (op >= 0x40 && op < 0x50) {
                if (cpu_condition(c, op & 15)) write_op(c, reg, d.width, read_op(c, rm, d.width));
            } else if (op == 0xb6 || op == 0xb7 || op == 0xbe || op == 0xbf) {
                n = (op & 1) + 1;
                x = read_op(c, rm, n);
                if (op & 8) x = sx(x, n);
                write_op(c, reg, d.width, x);
            } else if (op == 0xaf) {
                x = read_op(c, reg, d.width);
                y = read_op(c, rm, d.width);
                write_op(c, reg, d.width, (uint32_t)multiply(c, d.width, x, y, 1));
            } else if (op == 0xbc || op == 0xbd) {
                x = read_op(c, rm, d.width);
                c->flags = (c->flags & ~64u) | (x ? 0 : 64);
                c->flags_defined = (c->flags_defined & ~0x8d5u) | 64;
                if (x) write_op(c, reg, d.width, op == 0xbc ? __builtin_ctz(x) : 31-__builtin_clz(x));
            } else if (op != 0x1f) goto unknown;
            break;
        case 0x60:
            x = c->r[SP];
            for (unsigned i = 0; i < 8; ++i) stack_push(c, d.width, i == SP ? x : c->r[i]);
            break;
        case 0x61:
            for (int i = 7; i >= 0; --i) {
                x = stack_pop(c, d.width);
                if (i != SP) write_op(c, regop(i), d.width, x);
            }
            break;
        case 0x68: case 0x6a:
            x = op == 0x68 ? fetch(&d, d.width) : (uint32_t)sx(fetch(&d, 1), 1);
            stack_push(c, d.width, x);
            break;
        case 0x69: case 0x6b:
            byte = fetch(&d, 1);
            rm = modrm(&d, byte);
            x = read_op(c, rm, d.width);
            y = op == 0x69 ? fetch(&d, d.width) : (uint32_t)sx(fetch(&d, 1), 1);
            write_op(c, regop((byte >> 3) & 7), d.width, (uint32_t)multiply(c, d.width, x, y, 1));
            break;
        case 0x80: case 0x81: case 0x83:
            byte = fetch(&d, 1);
            rm = modrm(&d, byte);
            x = op == 0x83 ? (uint32_t)sx(fetch(&d, 1), 1) & mask(n) : fetch(&d, n);
            binary(c, (byte >> 3) & 7, rm, n, x);
            break;
        case 0x84: case 0x85: case 0x86: case 0x87:
        case 0x88: case 0x89: case 0x8a: case 0x8b: case 0x8d:
            byte = fetch(&d, 1);
            rm = modrm(&d, byte);
            reg = regop((byte >> 3) & 7);
            if (op == 0x8d) {
                if (rm.reg >= 0) goto unknown;
                write_op(c, reg, n, rm.addr - d.segment);
            } else if (op >= 0x8a) write_op(c, reg, n, read_op(c, rm, n));
            else if (op >= 0x88) write_op(c, rm, n, read_op(c, reg, n));
            else {
                x = read_op(c, rm, n);
                y = read_op(c, reg, n);
                if (op >= 0x86) {
                    write_op(c, rm, n, y);
                    write_op(c, reg, n, x);
                } else alu(c, x, y, n*8, 2);
            }
            break;
        case 0x8f:
            byte = fetch(&d, 1);
            if (byte & 0x38) goto unknown;
            x = stack_pop(c, n); /* POP [esp+...] uses post-increment ESP */
            write_op(c, modrm(&d, byte), n, x);
            break;
        case 0x98:
            write_op(c, regop(AX), d.width, sx(c->r[AX], d.width/2));
            break;
        case 0x99:
            write_op(c, regop(DX), d.width, sx(c->r[AX], d.width) < 0 ? UINT32_MAX : 0);
            break;
        case 0x9b: break; /* WAIT */
        case 0x9c: stack_push(c, d.width, c->flags | 2); break;
        case 0x9d:
            c->flags = (c->flags & ~mask(d.width)) | stack_pop(c, d.width) | 2;
            c->flags_defined |= 0xcd5;
            break;
        case 0x9e: cpu_sahf(c); break;
        case 0x9f: write_op(c, regop(4), 1, (c->flags & 0xd5) | 2); break;
        case 0xa0: case 0xa1: case 0xa2: case 0xa3:
            x = d.segment + fetch(&d, 4);
            if (op & 2) cw(c, x, c->r[AX], n);
            else write_op(c, regop(AX), n, cr(c, x, n));
            break;
        case 0xa4: case 0xa5: case 0xa6: case 0xa7:
        case 0xaa: case 0xab: case 0xac: case 0xad: case 0xae: case 0xaf:
            string_op(&d, op, n);
            break;
        case 0xa8: case 0xa9: alu(c, c->r[AX], fetch(&d, n), n*8, 2); break;
        case 0xc0: case 0xc1: case 0xd0: case 0xd1: case 0xd2: case 0xd3:
            byte = fetch(&d, 1);
            rm = modrm(&d, byte);
            x = op < 0xd0 ? fetch(&d, 1) : (op & 2) ? c->r[CX] : 1;
            rotate_shift(c, rm, n, (byte >> 3) & 7, x);
            break;
        case 0xc2: case 0xc3:
            x = op == 0xc2 ? fetch(&d, 2) : 0;
            target = stack_pop(c, d.width);
            c->r[SP] += x;
            if (c->r[SP] > entry_sp) return 1;
            goto transfer;
        case 0xc6: case 0xc7:
            byte = fetch(&d, 1);
            if (byte & 0x38) goto unknown;
            rm = modrm(&d, byte);
            write_op(c, rm, n, fetch(&d, n));
            break;
        case 0xc9:
            c->r[SP] = c->r[BP];
            write_op(c, regop(BP), d.width, stack_pop(c, d.width));
            break;
        case 0xe0: case 0xe1: case 0xe2: case 0xe3:
            target = relative(&d, 1);
            if (op == 0xe3 ? !c->r[CX] :
                --c->r[CX] && (op == 0xe2 || !!(c->flags & 64) == (op == 0xe1))) goto transfer;
            break;
        case 0xe8:
            target = relative(&d, d.width);
            stack_push(c, d.width, d.ip);
            goto transfer;
        case 0xe9: case 0xeb:
            target = relative(&d, op == 0xeb ? 1 : d.width);
            goto transfer;
        case 0xf5: c->flags ^= 1; break;
        case 0xf6: case 0xf7:
            byte = fetch(&d, 1);
            fn = (byte >> 3) & 7;
            rm = modrm(&d, byte);
            x = read_op(c, rm, n);
            if (fn == 0) alu(c, x, fetch(&d, n), n*8, 2);
            else if (fn == 1) goto unknown;
            else if (fn == 2) write_op(c, rm, n, ~x);
            else if (fn == 3) write_op(c, rm, n, alu(c, 0, x, 8*n, 1));
            else if (!mul_div(c, n, x, fn)) return fail(c, err_out, pc, "divide error");
            break;
        case 0xf8: case 0xf9: case 0xfc: case 0xfd:
            x = (op & 4) ? 0x400 : 1;
            c->flags = (c->flags & ~x) | ((op & 1) ? x : 0);
            c->flags_defined |= x;
            break;
        case 0xfe: case 0xff:
            byte = fetch(&d, 1);
            fn = (byte >> 3) & 7;
            rm = modrm(&d, byte);
            if (fn <= 1) inc_dec(c, rm, n, fn);
            else if (op == 0xfe) goto unknown;
            else if (fn == 6) stack_push(c, n, read_op(c, rm, n));
            else if (fn == 2 || fn == 4) {
                target = read_op(c, rm, n);
                if (fn == 2) stack_push(c, n, d.ip);
                if (!call_indirect || (fn == 4 && target - PLAYABLE_IAT_BASE >= PLAYABLE_IAT_SIZE &&
                                       target - PLAYABLE_COM_BASE >= PLAYABLE_COM_SIZE)) goto transfer;
                uint32_t resume = cr(c, c->r[SP], n);
                call_indirect(c, pc, target);
                if (c->r[SP] > entry_sp) return 1;
                d.ip = resume;
            } else goto unknown;
            break;
        default: goto unknown;
        }
        pc = d.ip;
        continue;

    transfer:
        pc = target;
        continue;
    unknown:
        return fail(c, err_out, pc, "unsupported x86 opcode");
    }
}
