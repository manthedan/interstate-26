/* 32-bit guest CRT. All addresses (including va_list and FILE *) are guest
 * words, never native pointers. The target locale is always "C". */
#include "playable_vfs.h"
#include <ctype.h>
#include <limits.h>
#include <math.h>
#include <stdlib.h>

enum {
    MBMAX = 0,
    PCTYPE = 4,
    FDIV = 8,
    CMD = 12,
    LOOKUP = 16,
    ERRNUM = 20,
    FMODE = 24,
    COMMODE = 28,
    RANDOM_STATE = 32,
    TOKEN = 36,
    LOCALE = 40,
    ARGV = 48,
    ENV = 56,
    EXE = 64,
    CMDLINE = 96,
    CTYPE = 128,
    MBCTYPE = 656,
    IOB = 928
};
#define DATA(x) (PLAYABLE_CRT_DATA_BASE + (x))

static unsigned bits(unsigned x) {
    if (x >= 128) return 0;
    if (x < 32 || x == 127) return 32 + 8 * (x >= 9 && x <= 13);
    if (x == 32) return 72;
    if (x >= '0' && x <= '9') return 132;
    if (x >= 'A' && x <= 'Z') return 1 + 128 * (x <= 'F');
    if (x >= 'a' && x <= 'z') return 2 + 128 * (x <= 'f');
    return 16;
}
void playable_crt_seed_data(GuestMem *g, uint32_t base, uint32_t *mb, uint32_t *pc, uint32_t *mbc,
                            uint32_t *io, uint32_t *fd, uint32_t *cmd, uint32_t *global) {
    static const uint8_t zero[4096] = {0};
    static const char exe[] = "C:\\I76\\nitro.exe", line[] = "\"C:\\I76\\nitro.exe\"";
    g_write(g, base, zero, sizeof zero);
    g_put_u32(g, base + MBMAX, 1);
    g_put_u32(g, base + PCTYPE, base + CTYPE + 2);
    for (unsigned i = 0; i < 128; i++)
        g_put_u16(g, base + CTYPE + 2 + 2 * i, bits(i));
    g_put_u32(g, base + CMD, base + CMDLINE);
    g_write(g, base + CMDLINE, line, sizeof line);
    g_write(g, base + EXE, exe, sizeof exe);
    g_put_u32(g, base + ARGV, base + EXE);
    g_put_u32(g, base + RANDOM_STATE, 1);
    g_put_u8(g, base + LOCALE, 'C');
    if (mb) *mb = base + MBMAX;
    if (pc) *pc = base + PCTYPE;
    if (mbc) *mbc = base + MBCTYPE;
    if (io) *io = base + IOB;
    if (fd) *fd = base + FDIV;
    if (cmd) *cmd = base + CMD;
    if (global) *global = base + LOOKUP;
}

static uint32_t length(GuestMem *g, uint32_t p, uint32_t limit) {
    uint32_t n = 0;
    while (n < limit && n <= UINT32_MAX - p && g_u8(g, p + n))
        n++;
    return n;
}
static char *copy_string(GuestMem *g, uint32_t p, uint32_t limit) {
    size_t n = length(g, p, limit);
    if (n == SIZE_MAX) return NULL;
    char *s = malloc(n + 1);
    if (s) {
        if (n) g_read(g, p, s, n);
        s[n] = 0;
    }
    return s;
}
static uint32_t word(GuestMem *g, uint32_t *va) {
    uint32_t x = g_u32(g, *va);
    *va += 4;
    return x;
}
static int decimal(const char **s) {
    int n = 0;
    while (isdigit((unsigned char)**s)) {
        int d = *(*s)++ - '0';
        n = n > (INT_MAX - d) / 10 ? INT_MAX : n * 10 + d;
    }
    return n;
}
enum Len { SHORT, NORMAL, LONG, QUAD };
static enum Len modifier(const char **p) {
    if (**p == 'h') {
        (*p)++;
        return SHORT;
    }
    if (**p == 'l') {
        (*p)++;
        if (**p == 'l') {
            (*p)++;
            return QUAD;
        }
        return LONG;
    }
    if (!strncmp(*p, "I64", 3)) {
        *p += 3;
        return QUAD;
    }
    return NORMAL;
}
static void put_integer(GuestMem *g, uint32_t dest, enum Len len, uint64_t val) {
    if (len == SHORT)
        g_put_u16(g, dest, val);
    else {
        g_put_u32(g, dest, val);
        if (len == QUAD) g_put_u32(g, dest + 4, val >> 32);
    }
}

/* Rebuild one typed conversion at a time. Guest long and pointer are
 * 32 bits even on LP64. Never forward a guest format or va_list to libc. */
static int format(GuestMem *g, char *out, size_t cap, const char *p, uint32_t va) {
    size_t total = 0;
    while (*p) {
        if (*p != '%' || p[1] == '%') {
            if (*p == '%') p++;
            if (total == INT_MAX) return -1;
            if (total + 1 < cap) out[total] = *p;
            total++;
            p++;
            continue;
        }
        p++;
        char spec[16] = "%";
        unsigned j = 1;
        while (*p && strchr("-+ #0", *p)) {
            if (!strchr(spec, *p)) {
                spec[j++] = *p;
                spec[j] = 0;
            }
            p++;
        }
        int width, prec = -1;
        if (*p == '*') {
            p++;
            width = (int32_t)word(g, &va);
        } else
            width = decimal(&p);
        if (*p == '.') {
            p++;
            if (*p == '*') {
                p++;
                prec = (int32_t)word(g, &va);
            } else
                prec = decimal(&p);
        }
        enum Len len = modifier(&p);
        char k = *p++;
        if (!k) return -1;
        if (k == 'n') {
            put_integer(g, word(g, &va), len, total);
            continue;
        }
        if (k == 'p') {
            k = 'X';
            prec = 8;
            len = NORMAL;
        }
        int integer = strchr("diuoxX", k) != NULL;
        spec[j++] = '*';
        if (k != 'c') {
            spec[j++] = '.';
            spec[j++] = '*';
        }
        if (integer) {
            spec[j++] = 'l';
            spec[j++] = 'l';
        }
        spec[j++] = k;
        spec[j] = 0;
        size_t left = total < cap ? cap - total : 0;
        char *dst = left ? out + total : NULL;
        int n;
        if (integer) {
            uint64_t x = word(g, &va);
            if (len == QUAD) x |= (uint64_t)word(g, &va) << 32;
            if (k == 'd' || k == 'i') {
                long long v = len == SHORT ? (int16_t)x : len == QUAD ? (long long)x : (int32_t)x;
                n = snprintf(dst, left, spec, width, prec, v);
            } else {
                unsigned long long v = len == SHORT ? (uint16_t)x : x;
                n = snprintf(dst, left, spec, width, prec, v);
            }
        } else if (k == 's') {
            uint32_t at = word(g, &va);
            char *s = at ? copy_string(g, at, prec < 0 ? UINT32_MAX : (uint32_t)prec) : NULL;
            if (at && !s) return -1;
            n = snprintf(dst, left, spec, width, prec, s ? s : "(null)");
            free(s);
        } else if (k == 'c')
            n = snprintf(dst, left, spec, width, (int)word(g, &va));
        else if (strchr("fFgGeE", k)) {
            n = snprintf(dst, left, spec, width, prec, g_f64(g, va));
            va += 8;
        } else
            return -1;
        if (n < 0 || n > INT_MAX - (int)total) return -1;
        total += n;
    }
    if (cap) out[total < cap ? total : cap - 1] = 0;
    return (int)total;
}
int playable_format_printf(GuestMem *g, char *out, size_t cap, uint32_t fmt, uint32_t va) {
    char *s = copy_string(g, fmt, UINT32_MAX);
    if (!s) return -1;
    int n = format(g, out, cap, s, va);
    free(s);
    return n;
}

/* Shared by user32. For legacy _vsnprintf exact fits omit the terminator,
 * truncation returns -1. A stream is staged through the guest heap once. */
int playable_crt_print(PlayableRuntime *rt, uint32_t dest, uint32_t fmt, uint32_t va, uint32_t limit,
                       int stream) {
    GuestMem *g = rt->g;
    char local[512], *buf = local;
    int n = playable_format_printf(g, buf, sizeof local, fmt, va);
    if (n < 0) return -1;
    uint32_t size = (uint32_t)n + 1;
    if (size > limit) size = limit;
    if (size > sizeof local || (size == sizeof local && n >= (int)sizeof local)) {
        buf = malloc((size_t)size + 1);
        if (!buf) return -1;
        if (playable_format_printf(g, buf, (size_t)size + 1, fmt, va) != n) {
            free(buf);
            return -1;
        }
    }
    if (!stream) {
        if (size) g_write(g, dest, buf, size);
        if ((uint32_t)n > limit) n = -1;
    } else if (dest == DATA(IOB) + 32 || dest == DATA(IOB) + 64) {
        if (fwrite(buf, 1, n, dest == DATA(IOB) + 32 ? stdout : stderr) != (size_t)n) n = -1;
    } else if (n) {
        uint32_t h = playable_heap_process_handle(rt->heap);
        uint32_t tmp = playable_heap_alloc(rt->heap, h, 0, n);
        if (!tmp)
            n = -1;
        else {
            g_write(g, tmp, buf, n);
            if (!rt->vfs || playable_vfs_fwrite(rt->vfs, tmp, 1, n, dest) != (uint32_t)n) n = -1;
            playable_heap_free(rt->heap, h, 0, tmp);
        }
    }
    if (buf != local) free(buf);
    return n;
}

/* At most one character of lookahead. Save the VFS position before reading
 * it so that a following call sees the delimiter even in text mode. */
typedef struct {
    GuestMem *g;
    PlayableVfs *v;
    uint32_t src, used;
    int ch;
    int32_t pos;
} Input;
enum { UNREAD = -2 };
static int peek(Input *in) {
    if (in->ch == UNREAD) {
        if (in->v) {
            in->pos = playable_vfs_ftell(in->v, in->src);
            in->ch = playable_vfs_fgetc(in->v, in->src);
        } else {
            int ch = g_u8(in->g, in->src + in->used);
            in->ch = ch ? ch : EOF;
        }
    }
    return in->ch;
}
static void consume(Input *in) {
    in->used++;
    in->ch = UNREAD;
}
static void spaces(Input *in) {
    while (isspace(peek(in)))
        consume(in);
}

static int number(Input *in, char k, int width, enum Len len, uint32_t dest) {
    int real = strchr("fFeEgG", k) != NULL;
    int base = k == 'o' ? 8 : k == 'x' || k == 'X' || k == 'p' ? 16 : k == 'i' ? 0 : 10;
    char local[64], *buf = local;
    size_t n = 0, cap = sizeof local;
    int sign = 1, prefix = 0, dot = 0, exp = 0, digits = 0;
    while (width--) {
        int ch = peek(in);
        if (ch == EOF) break;
        if (sign && (ch == '+' || ch == '-'))
            sign = 0;
        else if (prefix && (ch == 'x' || ch == 'X')) {
            base = 16;
            prefix = 0;
            digits = 0;
        } else if (real && !dot && !exp && ch == '.') {
            dot = 1;
            sign = 0;
        } else if (real && !exp && digits && (ch == 'e' || ch == 'E')) {
            exp = 1;
            sign = 1;
            digits = 0;
        } else {
            if (!base) base = ch == '0' ? 8 : 10;
            if (!(base == 16 ? isxdigit(ch) : ch >= '0' && ch < '0' + base)) break;
            prefix = !digits && ch == '0' && (base == 16 || k == 'i');
            digits = 1;
            sign = 0;
        }
        if (n + 1 >= cap) {
            if (cap > SIZE_MAX / 2) {
                digits = 0;
                break;
            }
            char *b = malloc(cap * 2);
            if (!b) {
                digits = 0;
                break;
            }
            memcpy(b, buf, n);
            if (buf != local) free(buf);
            buf = b;
            cap *= 2;
        }
        buf[n++] = (char)ch;
        consume(in);
    }
    buf[n] = 0;
    if (digits && dest) {
        if (real) {
            double x = strtod(buf, NULL);
            if (len == LONG)
                g_put_f64(in->g, dest, x);
            else
                g_put_f32(in->g, dest, (float)x);
        } else
            put_integer(in->g, dest, len, strtoull(buf, NULL, base));
    }
    if (buf != local) free(buf);
    return digits;
}
static const char *scanset(const char *p, uint8_t set[256]) {
    int invert = *p == '^';
    p += invert;
    memset(set, invert, 256);
    if (*p == ']') set[(uint8_t)*p++] = !invert;
    while (*p && *p != ']') {
        unsigned first = (uint8_t)*p++, last = first;
        if (*p == '-' && p[1] && p[1] != ']' && (uint8_t)p[1] >= first) {
            last = (uint8_t)p[1];
            p += 2;
        }
        for (unsigned i = first; i <= last; i++)
            set[i] = !invert;
    }
    return *p ? p + 1 : NULL;
}
static int scan(Input *in, const char *p, uint32_t va) {
    int count = 0, converted = 0;
    while (*p) {
        if (isspace((unsigned char)*p)) {
            spaces(in);
            p++;
            continue;
        }
        if (*p != '%' || p[1] == '%') {
            if (*p == '%') p++;
            if (peek(in) == EOF) goto input_failure;
            if (peek(in) != (uint8_t)*p++) break;
            consume(in);
            continue;
        }
        p++;
        int skip = *p == '*';
        p += skip;
        int width = decimal(&p);
        enum Len len = modifier(&p);
        char k = *p++;
        if (!k) break;
        if (!width) width = k == 'c' ? 1 : INT_MAX;
        uint32_t dest = skip ? 0 : word(in->g, &va);
        if (k == 'n') {
            if (dest) put_integer(in->g, dest, len, in->used);
            converted = 1;
            continue;
        }
        if (k != 'c' && k != '[') spaces(in);
        if (peek(in) == EOF) goto input_failure;
        if (k == 's' || k == 'c' || k == '[') {
            uint8_t set[256];
            if (k == '[' && !(p = scanset(p, set))) break;
            int n = 0;
            while (n < width) {
                int ch = peek(in);
                if (ch == EOF || (k == 's' && isspace(ch)) || (k == '[' && !set[ch])) break;
                if (dest) g_put_u8(in->g, dest + n, ch);
                n++;
                consume(in);
            }
            if (!n) break;
            if (k == 'c' && n < width) goto input_failure;
            if (dest && k != 'c') g_put_u8(in->g, dest + n, 0);
        } else if (!strchr("diuoxXpfFeEgG", k) || !number(in, k, width, len, dest))
            break;
        converted = 1;
        count += !skip;
    }
    return count;
input_failure:
    return converted ? count : EOF;
}
static int scan_args(PlayableRuntime *rt, uint32_t src, uint32_t fmt, uint32_t va, int file) {
    if (file && !rt->vfs) return EOF;
    Input in = {rt->g, file ? rt->vfs : NULL, src, 0, UNREAD, 0};
    char *s = copy_string(rt->g, fmt, UINT32_MAX);
    int n = s ? scan(&in, s, va) : EOF;
    free(s);
    if (file && in.ch >= 0) playable_vfs_fseek(in.v, src, in.pos, SEEK_SET);
    return n;
}

#define IS(name) (!strcmp(sym, name))
#define ARG(i) playable_arg(c, i)
#define IMPORT(name)                                                                                   \
    static int name(Cpu *c, PlayableRuntime *rt, const char *dll, const char *sym, uint32_t site)
#define UNUSED                                                                                         \
    (void)dll;                                                                                         \
    (void)site
IMPORT(formatted) {
    UNUSED;
    uint32_t va = c->r[SP] + 12;
    int result;
    if (IS("sscanf") || IS("fscanf"))
        result = scan_args(rt, ARG(0), ARG(1), va, IS("fscanf"));
    else if (IS("_vsnprintf"))
        result = playable_crt_print(rt, ARG(0), ARG(2), ARG(3), ARG(1), 0);
    else
        result = playable_crt_print(rt, ARG(0), ARG(1), IS("vsprintf") ? ARG(2) : va, UINT32_MAX,
                                    IS("fprintf"));
    playable_ret_cdecl(c, result);
    return 1;
}

/* MSVC constants are not x87 control word bit patterns. */
static uint32_t control(Cpu *c, uint32_t value, uint32_t mask) {
    static const unsigned flags[] = {0x10, 0x80000, 8, 4, 2, 1};
    unsigned old = ((c->cw >> 2) & 0x300) | ((c->cw & 0x1000) ? 0x40000 : 0);
    unsigned pc = (c->cw >> 8) & 3;
    old |= pc == 0 ? 0x20000 : pc == 2 ? 0x10000 : 0;
    for (unsigned i = 0; i < 6; i++)
        if (c->cw & (1u << i)) old |= flags[i];
    unsigned next = (old & ~mask) | (value & mask);
    for (unsigned i = 0; i < 6; i++)
        if (mask & flags[i]) {
            c->cw &= ~(1u << i);
            if (next & flags[i]) c->cw |= 1u << i;
        }
    if (mask & 0x300) c->cw = (c->cw & ~0xc00u) | ((next & 0x300) << 2);
    if (mask & 0x30000) {
        unsigned mode = next & 0x30000;
        c->cw = (c->cw & ~0x300u) | (mode == 0x20000 ? 0 : mode == 0x10000 ? 0x200 : 0x300);
    }
    if (mask & 0x40000) c->cw = (c->cw & ~0x1000u) | ((next & 0x40000) >> 6);
    return old;
}
IMPORT(math_call) {
    UNUSED;
    uint32_t a = c->r[SP] + 4;
    if (IS("_ftol"))
        cpu_ftol(c);
    else if (IS("_controlfp"))
        c->r[AX] = control(c, ARG(0), ARG(1));
    else if (IS("_isnan"))
        c->r[AX] = !!isnan(g_f64(rt->g, a));
    else if (IS("floor"))
        fpush(c, floor(g_f64(rt->g, a)));
    else if (IS("difftime"))
        fpush(c, (double)(int32_t)ARG(0) - (int32_t)ARG(1));
    else if (IS("_CIasin"))
        fst(c, 0, asin(st(c, 0)));
    else if (IS("_CIacos"))
        fst(c, 0, acos(st(c, 0)));
    else {
        double x = st(c, 0), y = st(c, 1);
        fpop(c);
        fpop(c);
        fpush(c, IS("_CIatan2") ? atan2(y, x) : IS("_CIpow") ? pow(y, x) : fmod(y, x));
    }
    c->r[SP] += 4;
    return 1;
}

IMPORT(allocator) {
    UNUSED;
    PlayableHeap *h = rt->heap;
    uint32_t id = playable_heap_process_handle(h), a = ARG(0), ret = 0;
    if (IS("_msize"))
        ret = playable_heap_size(h, id, 0, a);
    else if (IS("free") || IS("??3@YAXPAX@Z") || (IS("realloc") && a && !ARG(1))) {
        if (a) playable_heap_free(h, id, 0, a);
    } else if (IS("realloc"))
        ret = a ? playable_heap_realloc(h, id, 0, a, ARG(1)) : playable_heap_alloc(h, id, 0, ARG(1));
    else if (IS("calloc")) {
        uint64_t n = (uint64_t)a * ARG(1);
        if (n <= UINT32_MAX) ret = playable_heap_alloc(h, id, PLAYABLE_HEAP_ZERO_MEMORY, n);
    } else if (IS("_strdup")) {
        uint32_t n = length(rt->g, a, UINT32_MAX) + 1;
        if (a && n) ret = playable_heap_alloc(h, id, 0, n);
        if (ret)
            for (uint32_t i = 0; i < n; i++)
                g_put_u8(rt->g, ret + i, g_u8(rt->g, a + i));
    } else
        ret = playable_heap_alloc(h, id, 0, a);
    playable_ret_cdecl(c, ret);
    return 1;
}

static void block(GuestMem *g, uint32_t dst, uint32_t src, uint32_t n, int fill) {
    uint8_t buf[4096];
    if (fill) memset(buf, src, sizeof buf);
    int reverse = !fill && dst > src && dst - src < n;
    while (n) {
        uint32_t m = n > sizeof buf ? sizeof buf : n;
        uint32_t offset = reverse ? n - m : 0;
        if (!fill) g_read(g, src + offset, buf, m);
        g_write(g, dst + offset, buf, m);
        if (!reverse) {
            dst += m;
            src += m;
        }
        n -= m;
    }
}
static int compare(GuestMem *g, uint32_t a, uint32_t b, uint32_t n, int fold) {
    while (n--) {
        int x = g_u8(g, a++), y = g_u8(g, b++);
        if (fold) {
            x = tolower(x);
            y = tolower(y);
        }
        if (x != y || !x) return x - y;
    }
    return 0;
}
static int contains(GuestMem *g, uint32_t set, unsigned ch) {
    unsigned t;
    while ((t = g_u8(g, set++)))
        if (t == ch) return 1;
    return 0;
}
static uint32_t tokenize(GuestMem *g, uint32_t p, uint32_t sep) {
    if (!p) p = g_u32(g, DATA(TOKEN));
    if (!p) return 0;
    while (contains(g, sep, g_u8(g, p)))
        p++;
    uint32_t start = p;
    while (g_u8(g, p) && !contains(g, sep, g_u8(g, p)))
        p++;
    uint32_t next = 0;
    if (g_u8(g, p)) {
        g_put_u8(g, p, 0);
        next = p + 1;
    }
    g_put_u32(g, DATA(TOKEN), next);
    return start == p ? 0 : start;
}
static void split(Cpu *c, GuestMem *g, uint32_t p) {
    uint32_t drive = g_u8(g, p) && g_u8(g, p + 1) == ':' ? p + 2 : p;
    uint32_t file = drive, dot = 0, end = drive;
    for (int ch; (ch = g_u8(g, end)); end++) {
        if (ch == '/' || ch == '\\') {
            file = end + 1;
            dot = 0;
        } else if (ch == '.')
            dot = end;
    }
    uint32_t part[] = {p, drive, file, dot ? dot : end, end};
    for (unsigned i = 0; i < 4; i++) {
        uint32_t dst = ARG(i + 1), size = part[i + 1] - part[i];
        if (dst) {
            block(g, dst, part[i], size, 0);
            g_put_u8(g, dst + size, 0);
        }
    }
}
static uint32_t itoa_guest(GuestMem *g, uint32_t x, uint32_t dst, unsigned base) {
    if (base < 2 || base > 36) return 0;
    char buf[34];
    unsigned n = sizeof buf;
    int neg = base == 10 && (int32_t)x < 0;
    if (neg) x = 0u - x;
    buf[--n] = 0;
    do {
        buf[--n] = "0123456789abcdefghijklmnopqrstuvwxyz"[x % base];
        x /= base;
    } while (x);
    if (neg) buf[--n] = '-';
    g_write(g, dst, buf + n, sizeof buf - n);
    return dst;
}
IMPORT(strings) {
    UNUSED;
    GuestMem *g = rt->g;
    uint32_t a = ARG(0), r = a;
    if (IS("strlen") || IS("_mbslen"))
        r = length(g, a, UINT32_MAX);
    else if (IS("_splitpath"))
        split(c, g, a);
    else if (IS("_strlwr")) {
        for (uint32_t p = a; g_u8(g, p); p++)
            g_put_u8(g, p, tolower(g_u8(g, p)));
    } else if (IS("atoi") || IS("atol")) {
        char *s = copy_string(g, a, UINT32_MAX);
        long long value = s ? strtoll(s, NULL, 10) : 0;
        free(s);
        r = value > INT32_MAX ? INT32_MAX : value < INT32_MIN ? INT32_MIN : value;
    } else {
        uint32_t b = ARG(1);
        if (IS("memset") || IS("memmove") || IS("memcpy"))
            block(g, a, b, ARG(2), IS("memset"));
        else if (IS("_itoa"))
            r = itoa_guest(g, a, b, ARG(2));
        else if (IS("strtok"))
            r = tokenize(g, a, b);
        else if (IS("strncpy") || IS("_mbsnbcpy") || IS("_mbsnbcat") || IS("strcpy") || IS("strcat")) {
            int cat = IS("_mbsnbcat") || IS("strcat");
            int pad = IS("strncpy") || IS("_mbsnbcpy");
            uint32_t dst = cat ? a + length(g, a, UINT32_MAX) : a;
            uint32_t n = pad || IS("_mbsnbcat") ? ARG(2) : UINT32_MAX;
            uint32_t size = length(g, b, n);
            block(g, dst, b, size, 0);
            if (pad)
                block(g, dst + size, 0, n - size, 1);
            else
                g_put_u8(g, dst + size, 0);
        } else if (IS("strchr") || IS("strrchr")) {
            r = 0;
            do {
                if (g_u8(g, a) == (uint8_t)b) {
                    r = a;
                    if (IS("strchr")) break;
                }
            } while (g_u8(g, a++));
        } else if (IS("strstr")) {
            uint32_t n = length(g, b, UINT32_MAX);
            while (g_u8(g, a) && compare(g, a, b, n, 0))
                a++;
            r = !n || g_u8(g, a) ? a : 0;
        } else if (IS("strpbrk")) {
            while (g_u8(g, a) && !contains(g, b, g_u8(g, a)))
                a++;
            r = g_u8(g, a) ? a : 0;
        } else {
            int limited = IS("strncmp") || IS("_strnicmp") || IS("_mbsnicmp") || IS("_mbsnbcmp") ||
                          IS("_mbsnbicmp");
            r = compare(g, a, b, limited ? ARG(2) : UINT32_MAX, strstr(sym, "icmp") != NULL);
        }
    }
    playable_ret_cdecl(c, r);
    return 1;
}

/* Heap sort uses only addresses inside the original guest array for both
 * comparator arguments. No process-global comparator or callback state. */
typedef struct {
    Cpu *cpu;
    PlayableRuntime *rt;
    uint32_t base, size, cmp;
} Array;
static int32_t order(Array *v, uint32_t a, uint32_t b) {
    uint32_t args[] = {a, b};
    return playable_invoke_guest_callback(v->cpu, v->rt, v->cmp, args, 2, 0);
}
static void swap(Array *v, uint32_t a, uint32_t b) {
    GuestMem *g = v->rt->g;
    a = v->base + a * v->size;
    b = v->base + b * v->size;
    for (uint32_t i = 0; i < v->size; i++) {
        uint8_t x = g_u8(g, a + i);
        g_put_u8(g, a + i, g_u8(g, b + i));
        g_put_u8(g, b + i, x);
    }
}
static void sift(Array *v, uint32_t i, uint32_t n) {
    while (i < n / 2) {
        uint32_t j = 2 * i + 1, p = v->base + j * v->size;
        if (j + 1 < n && order(v, p, p + v->size) < 0) {
            j++;
            p += v->size;
        }
        if (order(v, v->base + i * v->size, p) >= 0) break;
        swap(v, i, j);
        i = j;
    }
}
IMPORT(sort_search) {
    UNUSED;
    unsigned off = IS("bsearch");
    Array v = {c, rt, ARG(off), ARG(off + 2), ARG(off + 3)};
    uint32_t n = ARG(off + 1), r = 0;
    if (!v.size || (uint64_t)n * v.size + v.base > UINT64_C(0x100000000)) n = 0;
    if (off) {
        uint32_t lo = 0, key = ARG(0);
        while (lo < n) {
            uint32_t mid = lo + (n - lo) / 2, p = v.base + mid * v.size;
            int32_t d = order(&v, key, p);
            if (!d) {
                r = p;
                break;
            }
            if (d < 0)
                n = mid;
            else
                lo = mid + 1;
        }
    } else {
        for (uint32_t i = n / 2; i; i--)
            sift(&v, i - 1, n);
        while (n > 1) {
            swap(&v, 0, --n);
            sift(&v, 0, n);
        }
    }
    playable_ret_cdecl(c, r);
    return 1;
}

IMPORT(character) {
    UNUSED;
    (void)rt;
    unsigned x = ARG(0), b = bits(x), r = 0;
    if (IS("tolower"))
        r = b & 1 ? x + 32 : x;
    else if (IS("toupper"))
        r = b & 2 ? x - 32 : x;
    else if (IS("_isctype"))
        r = b & ARG(1);
    else if (IS("_ismbcalnum"))
        r = !!(b & 7);
    else if (IS("_ismbcpunct"))
        r = !!(b & 16);
    else if (IS("isdigit"))
        r = b & 4;
    else if (IS("islower"))
        r = b & 2;
    else if (IS("_ismbcspace"))
        r = !!(b & 8);
    else
        r = b & 8;
    playable_ret_cdecl(c, r);
    return 1;
}
IMPORT(startup) {
    UNUSED;
    GuestMem *g = rt->g;
    uint32_t r = 0;
    if (IS("rand")) {
        uint32_t seed = g_u32(g, DATA(RANDOM_STATE)) * 214013u + 2531011u;
        g_put_u32(g, DATA(RANDOM_STATE), seed);
        r = (seed >> 16) & 0x7fff;
    } else if (IS("srand"))
        g_put_u32(g, DATA(RANDOM_STATE), ARG(0));
    else if (IS("div")) {
        int64_t a = (int32_t)ARG(0), b = (int32_t)ARG(1);
        if (b) {
            r = a / b;
            c->r[DX] = a % b;
        }
    } else if (IS("time")) {
        r = playable_win32_get_time_ms(rt->win32) / 1000;
        if (ARG(0)) g_put_u32(g, ARG(0), r);
    } else if (IS("clock"))
        r = playable_win32_get_time_ms(rt->win32);
    else if (IS("setlocale"))
        r = DATA(LOCALE);
    else if (IS("_errno"))
        r = DATA(ERRNUM);
    else if (IS("__p__fmode"))
        r = DATA(FMODE);
    else if (IS("__p__commode"))
        r = DATA(COMMODE);
    else if (IS("__getmainargs")) {
        if (ARG(0)) g_put_u32(g, ARG(0), 1);
        if (ARG(1)) g_put_u32(g, ARG(1), DATA(ARGV));
        if (ARG(2)) g_put_u32(g, ARG(2), DATA(ENV));
    } else if (IS("_initterm")) {
        uint32_t end = ARG(1);
        for (uint64_t p = ARG(0); p < end && !rt->quit_requested; p += 4) {
            uint32_t fn = g_u32(g, p);
            if (fn) playable_invoke_guest_callback(c, rt, fn, NULL, 0, 0);
        }
    } else if (IS("exit") || IS("_exit") || IS("abort") || IS("_assert")) {
        rt->quit_requested = 1;
        rt->exit_code = IS("exit") || IS("_exit") ? (int32_t)ARG(0) : 3;
    } else if (IS("_putch"))
        r = fputc((uint8_t)ARG(0), stdout);
    else if (IS("_except_handler3") || IS("__CxxFrameHandler"))
        r = 1; /* ContinueSearch */
    /* C locale, single-threaded startup, no native SEH or matherr hooks. */
    playable_ret_cdecl(c, r);
    return 1;
}
/* The installed English version has no language file. For optional plain
 * text overrides, keep pairs of NUL-terminated keys and values in the guest
 * heap for the lifetime of the process so returned pointers remain borrowed. */
static uint32_t lookup_create(PlayableRuntime *rt, uint32_t filename) {
    if (!rt->vfs || !filename) return 0;
    char *path = copy_string(rt->g, filename, UINT32_MAX);
    uint8_t *data = NULL;
    size_t n = 0;
    int ok = path && playable_vfs_read_all(rt->vfs, path, &data, &n);
    free(path);
    if (!ok || n > UINT32_MAX - 2) {
        free(data);
        return 0;
    }
    uint32_t obj = playable_heap_alloc(rt->heap, playable_heap_process_handle(rt->heap), 0, n + 2);
    if (obj) {
        uint32_t out = obj;
        for (size_t i = 0; i < n;) {
            size_t line = i;
            while (i < n && data[i] != '\n' && data[i] != '\r')
                i++;
            size_t end = i++;
            while (line < end && isspace(data[line]))
                line++;
            if (line == end || data[line] == '#' || data[line] == ';') continue;
            size_t sep = line;
            while (sep < end && data[sep] != '=' && data[sep] != '\t')
                sep++;
            if (sep == end || sep == line) continue;
            size_t key_end = sep++;
            while (key_end > line && isspace(data[key_end - 1]))
                key_end--;
            while (sep < end && isspace(data[sep]))
                sep++;
            g_write(rt->g, out, data + line, key_end - line);
            out += key_end - line;
            g_put_u8(rt->g, out++, 0);
            g_write(rt->g, out, data + sep, end - sep);
            out += end - sep;
            g_put_u8(rt->g, out++, 0);
        }
        g_put_u8(rt->g, out, 0);
    }
    free(data);
    return obj;
}
IMPORT(lookup_call) {
    UNUSED;
    uint32_t r = 0;
    if (IS("StrLookupCreate"))
        r = lookup_create(rt, ARG(0));
    else if (IS("StrLookupFind")) {
        uint32_t p = ARG(0);
        r = ARG(1);
        while (p && g_u8(rt->g, p)) {
            uint32_t value = p + length(rt->g, p, UINT32_MAX) + 1;
            if (!compare(rt->g, p, r, UINT32_MAX, 0)) {
                r = value;
                break;
            }
            p = value + length(rt->g, value, UINT32_MAX) + 1;
        }
    } else if (IS("StrLookupFormat"))
        r = ARG(1);
    playable_ret_cdecl(c, r);
    return 1;
}

void playable_crt_register(PlayableRuntime *rt) {
#define GROUP(fn, ...)                                                                                 \
    do {                                                                                               \
        static const char *const names[] = {__VA_ARGS__};                                              \
        for (size_t i = 0; i < sizeof names / sizeof *names; i++)                                      \
            playable_iat_register(rt->dispatch, "msvcrt.dll", names[i], fn);                           \
    } while (0)
    GROUP(formatted, "sprintf", "vsprintf", "_vsnprintf", "fprintf", "sscanf", "fscanf");
    GROUP(math_call, "_CIatan2", "_CIpow", "_CIfmod", "_CIasin", "_CIacos", "floor", "_ftol",
          "_controlfp", "_isnan", "difftime");
    GROUP(allocator, "malloc", "calloc", "realloc", "free", "_msize", "??2@YAPAXI@Z", "??3@YAXPAX@Z",
          "_strdup");
    GROUP(strings, "memmove", "memset", "memcpy", "strcpy", "strcat", "strcmp", "strlen", "strchr",
          "strrchr", "strstr", "strpbrk", "strncmp", "strncpy", "strtok", "_stricmp", "_strnicmp",
          "_strlwr", "_mbsicmp", "_mbscmp", "_mbsnicmp", "_mbsnbcmp", "_mbsnbicmp", "_mbsnbcpy",
          "_mbsnbcat", "_mbslen", "_splitpath", "_itoa", "atoi", "atol");
    GROUP(sort_search, "qsort", "bsearch");
    GROUP(character, "tolower", "toupper", "isdigit", "islower", "isspace", "_isctype", "_ismbcalnum",
          "_ismbcpunct", "_ismbcspace");
    GROUP(startup, "div", "rand", "srand", "time", "clock", "setlocale", "_errno", "__p__fmode",
          "__p__commode", "_initterm", "__getmainargs", "__set_app_type", "__setusermatherr",
          "_XcptFilter", "_except_handler3", "__CxxFrameHandler", "_local_unwind2",
          "_abnormal_termination", "exit", "_exit", "abort", "_assert", "_putch");
#undef GROUP
    const char *names[] = {"StrLookupCreate", "StrLookupDestroy", "StrLookupFind", "StrLookupFormat"};
    for (unsigned i = 0; i < 4; i++)
        playable_iat_register(rt->dispatch, "strlkup.dll", names[i], lookup_call);
}
