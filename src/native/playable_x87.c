#include "cpu.h"
#include <math.h>

/* Convert the explicit 64-bit significand directly into binary64. In the
 * subnormal range round once at the final exponent to avoid double rounding. */
double fdecode(const void *bytes) {
    const uint8_t *b = bytes;
    uint64_t sig = 0, raw = (uint64_t)(b[9] >> 7) << 63;
    for (unsigned i = 0; i < 8; ++i) sig |= (uint64_t)b[i] << (8*i);
    int exp = ((b[9] & 127) << 8) | b[8];
    if (exp && !(sig >> 63)) {
        raw |= UINT64_C(0x7ff8000000000000); /* unsupported unnormal */
    } else if (exp == 0x7fff) {
        uint64_t payload = (sig << 1) >> 12;
        if (!payload && (sig << 1)) payload = UINT64_C(1) << 51;
        raw |= UINT64_C(0x7ff0000000000000) | payload;
    } else {
        exp += 1023 - 16383;
        if (exp >= 2047) raw |= UINT64_C(0x7ff0000000000000);
        else if (exp >= -52) {
            unsigned shift = exp > 0 ? 11 : 12 - exp;
            uint64_t half = UINT64_C(1) << (shift - 1);
            uint64_t tail = sig & (half | (half - 1));
            uint64_t mant = shift == 64 ? 0 : sig >> shift;
            mant += tail > half || (tail == half && (mant & 1));
            /* Include the leading one in the addition, allowing carry. */
            raw |= mant + (exp > 0 ? (uint64_t)(exp - 1) << 52 : 0);
        }
    }
    double value;
    memcpy(&value, &raw, 8);
    return value;
}

void fencode(void *bytes, double value) {
    uint8_t *b = bytes;
    uint64_t raw;
    memcpy(&raw, &value, 8);
    unsigned exp = (raw >> 52) & 2047;
    uint64_t sig = (raw << 12) >> 1;
    if (exp) {
        exp = exp == 2047 ? 0x7fff : exp + 16383 - 1023;
        sig |= UINT64_C(1) << 63;
    } else if (sig) {
        exp = 16383 - 1022;
        while (!(sig >> 63)) {
            sig <<= 1;
            --exp;
        }
    }
    for (unsigned i = 0; i < 8; ++i) b[i] = (uint8_t)(sig >> (8*i));
    b[8] = (uint8_t)exp;
    b[9] = (uint8_t)((exp >> 8) | ((raw >> 56) & 128));
}

double cf(Cpu *c, uint32_t a, unsigned n) {
    GuestMem *g = c->call->g;
    if (n == 4) return g_f32(g, a);
    if (n == 8) return g_f64(g, a);
    if (n == 10) {
        uint8_t bytes[10];
        g_read(g, a, bytes, 10);
        return fdecode(bytes);
    }
    cpu_fail("float width", a);
    return 0;
}

static double adjust_dir(double r, double err, unsigned rc) {
    if (!isfinite(r) || err == 0.0) return r;
    if (rc == 1) return err < 0.0 ? nextafter(r, -INFINITY) : r;
    if (rc == 2) return err > 0.0 ? nextafter(r, INFINITY) : r;
    /* rc == 3: toward zero */
    if ((r > 0.0 && err < 0.0) || (r < 0.0 && err > 0.0)) return nextafter(r, 0.0);
    return r;
}

static float cast_f32_dir(double x, unsigned rc) {
    float f = (float)x;
    if (!rc || !isfinite(x)) return f;
    double err = x - (double)f;
    if (err == 0.0) return f;
    if (rc == 1) return err < 0.0 ? nextafterf(f, -INFINITY) : f;
    if (rc == 2) return err > 0.0 ? nextafterf(f, INFINITY) : f;
    if ((f > 0.0f && err < 0.0) || (f < 0.0f && err > 0.0)) return nextafterf(f, 0.0f);
    return f;
}

void cs(Cpu *c, uint32_t a, double x, unsigned n) {
    GuestMem *g = c->call->g;
    c->sw &= ~0x200u;
    if (n == 4) g_put_f32(g, a, cast_f32_dir(x, (c->cw >> 10) & 3u));
    else if (n == 8) g_put_f64(g, a, x);
    else if (n == 10) {
        uint8_t bytes[10];
        fencode(bytes, x);
        g_write(g, a, bytes, 10);
    } else cpu_fail("float store width", a);
}

double fild(Cpu *c, uint32_t a, unsigned n) {
    if (n == 2) return (int16_t)cr(c, a, 2);
    if (n == 4) return (int32_t)cr(c, a, 4);
    if (n == 8) {
        int64_t v;
        g_read(c->call->g, a, &v, 8);
        return (double)v;
    }
    cpu_fail("FILD width", a);
    return 0;
}

static double rounded(double x, unsigned rc) {
    switch (rc) {
    case 1: return floor(x);
    case 2: return ceil(x);
    case 3: return trunc(x);
    default: {
        if (!isfinite(x) || fabs(x) >= 0x1p52) return x;
        double i = trunc(x), frac = fabs(x - i);
        if (frac > 0.5 || (frac == 0.5 && ((int64_t)i & 1))) i += copysign(1, x);
        return i;
    }
    }
}

static void rounding_status(Cpu *c, double x, double result) {
    c->sw &= ~0x200u;
    if (isfinite(x) && x != result) c->sw |= fabs(result) > fabs(x) ? 0x220u : 0x20u;
}

static uint64_t integer(Cpu *c, double x, unsigned n, unsigned rc) {
    double result = rounded(x, rc);
    uint64_t sign = UINT64_C(1) << (8*n - 1);
    double limit = (double)sign;
    if (!(result >= -limit && result < limit)) {
        c->sw = (c->sw & ~0x200u) | 1;
        return sign;
    }
    rounding_status(c, x, result);
    return (uint64_t)(int64_t)result;
}

void fist(Cpu *c, uint32_t a, unsigned n) {
    if (n != 2 && n != 4 && n != 8) {
        cpu_fail("FIST width", a);
        return;
    }
    uint64_t bits = integer(c, st(c, 0), n, (c->cw >> 10) & 3);
    if (n == 8) g_write(c->call->g, a, &bits, 8);
    else cw(c, a, (uint32_t)bits, n);
}

uint64_t fast_ftol(Cpu *c, double x) { return integer(c, x, 8, 3); }

void frndint(Cpu *c) {
    double x = st(c, 0), result = rounded(x, (c->cw >> 10) & 3);
    rounding_status(c, x, result);
    fst(c, 0, result);
}

void floadcw(Cpu *c, uint32_t value) {
    /* FAST_X87 has no exception delivery. Mask exceptions for FINIT/FSAVE. */
    c->cw = (value & 0x1f00u) | 0x7fu;
}

uint16_t fcontrol(uint16_t control) {
    /* Preserve the save/restore API without changing the host FP environment. */
    static _Thread_local uint16_t current = 0x037f;
    uint16_t old = current;
    current = control;
    return old;
}

double fzero(void) { return 0; }
double fsign(double x, int absolute) { return absolute ? fabs(x) : -x; }

double fop(Cpu *c, double a, double b, int op) {
    c->sw &= ~0x200u;
    unsigned rc = (c->cw >> 10) & 3u;
    switch (op) {
    case 0: {
        double s = a + b;
        if (!rc || !isfinite(s)) return s;
        /* Knuth TwoSum: exact rounding residual for directed rounding modes
         * (e.g. 2^52+2^51 magic float-to-int ceil/floor in software rasterizer). */
        double v = s - a;
        double err = (a - (s - v)) + (b - v);
        return adjust_dir(s, err, rc);
    }
    case 1: {
        double nb = -b;
        double s = a + nb;
        if (!rc || !isfinite(s)) return s;
        double v = s - a;
        double err = (a - (s - v)) + (nb - v);
        return adjust_dir(s, err, rc);
    }
    case 2: {
        double p = a * b;
        if (!rc || !isfinite(p)) return p;
        return adjust_dir(p, fma(a, b, -p), rc);
    }
    case 3: {
        double q = a / b;
        if (!rc || !isfinite(q) || b == 0.0) return q;
        double rem = fma(-q, b, a);
        double err = b < 0.0 ? -rem : rem;
        return adjust_dir(q, err, rc);
    }
    case 4: return atan2(a, b);
    case 5: c->sw &= ~0x400u; return sin(a);
    case 8: {
        double r = sqrt(a);
        if (!rc || !isfinite(r) || r == 0.0) return r;
        return adjust_dir(r, fma(-r, r, a), rc);
    }
    default: cpu_fail("x87 operation", 0); return 0;
    }
}

double fmem(Cpu *c, double a, uint32_t address, unsigned n, int op) {
    double b = cf(c, address, n);
    if (op == 6 || op == 7) return fop(c, b, a, op == 6 ? 1 : 3);
    return fop(c, a, b, op);
}

void fcmp(Cpu *c, double a, double b) {
    c->sw &= ~0x4700u;
    if (isunordered(a, b)) c->sw |= 0x4501u;
    else if (a < b) c->sw |= 0x100u;
    else if (a == b) c->sw |= 0x4000u;
}

void fcmpmem(Cpu *c, double a, uint32_t address, unsigned n) {
    fcmp(c, a, cf(c, address, n));
}

static void reduce(Cpu *c, int nearest) {
    double a = st(c, 0), b = st(c, 1);
    int q = 0;
    /* remquo retains low quotient bits even when a/b would overflow. */
    double r = remquo(fabs(a), fabs(b), &q);
    c->sw &= ~0x600u;
    if (isnan(r)) {
        if (!isnan(a) && !isnan(b)) c->sw |= 1;
    } else {
        if (!nearest && r < 0) {
            r += fabs(b);
            q = (q & 7) - 1;
        }
        unsigned bits = (unsigned)q;
        c->sw = (c->sw & ~0x4100u) | ((bits & 4) << 6) |
                ((bits & 2) << 13) | ((bits & 1) << 9);
    }
    fst(c, 0, signbit(a) ? -r : r);
}

void fprem1(Cpu *c) { reduce(c, 1); }
void fprem(Cpu *c) { reduce(c, 0); }

void fscale(Cpu *c) {
    double x = st(c, 0), y = st(c, 1);
    /* +/- 4096 saturates every finite nonzero binary64 input. */
    int scale = (int)fmax(-4096, fmin(y, 4096));
    fst(c, 0, isnan(y) ? y : ldexp(x, scale));
    c->sw &= ~0x200u;
}

void cpu_trans(Cpu *c, double x, double y, unsigned op, uint32_t pc, double out[2]) {
    const double ln2 = 0x1.62e42fefa39efp-1;
    c->sw &= ~(op <= 3 ? 0x600u : 0x200u);
    out[1] = 0;
    switch (op) {
    case 0: out[0] = sin(x); break;
    case 1: out[0] = cos(x); break;
    case 2: out[0] = cos(x); out[1] = sin(x); break;
    case 3: out[0] = tan(x); out[1] = 1; break;
    case 4: out[0] = atan2(y, x); break;
    case 5: out[0] = y * log2(x); break;
    case 6: out[0] = y * (log1p(x) / ln2); break;
    case 7: out[0] = expm1(x * ln2); break;
    default: cpu_fail("transcendental opcode", pc);
    }
}

void ftrans(Cpu *c, unsigned op, uint32_t pc) {
    int binary = op >= 4 && op <= 6;
    double out[2];
    cpu_trans(c, st(c, 0), binary ? st(c, 1) : 0, op, pc, out);
    if (binary) fpop(c);
    fst(c, 0, out[op == 2]);
    if (op == 2 || op == 3) fpush(c, out[op == 3]);
}

void f_sincos(Cpu *c) { ftrans(c, 2, 0); }
