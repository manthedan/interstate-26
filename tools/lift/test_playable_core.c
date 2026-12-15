#include "playable_core.h"
#include <assert.h>
#include <float.h>
#include <math.h>

static void scratch(uint32_t a, uint8_t *p, size_t n) {
    for (size_t i = 0; i < n; ++i) p[i] = (uint8_t)(a+i);
}

static void memory(GuestMem *g) {
    assert(!g_valid(g, 0x30000) && g_u32(g, 0x30001) == 0);
    g_stack_bounds(g, 0x30000, 0x50000);
    g_external_return(g, 0x40000);
    assert(g_stack_scratch(g, 0x30001));
    g->scratch_read = scratch;
    assert(g_u32(g, 0x3ffff) == 0x020100ff);
    g->scratch_read = NULL;
    assert(!g_valid(g, 0x30001));
    assert(!g_host_ptr(g, 0xffff, 2) && !g_host_ptr(g, 1, SIZE_MAX));
    uint8_t *last = g_host_ptr(g, 0xffff, 1);
    assert(last);
    g_put_u8(g, 0xffff, 0x55);
    assert(*last == 0x55 && g_u8(g, 0xffff) == 0x55);
    g_put_u16(g, 0xffff, 0xaabb);
    assert(g_u16(g, 0xffff) == 0xaabb && g_u8(g, 0x10000) == 0xaa);
    g_put_u32(g, 0xfffe, 0x12345678);
    assert(g_u32(g, 0xfffe) == 0x12345678);
    for (unsigned i = 1; i < 8; ++i) {
        g_put_f64(g, 0x10000-i, -123.75);
        assert(g_f64(g, 0x10000-i) == -123.75);
    }
    g_invalidate(g, 0xfff8, 16);
    assert(!g_u32(g, 0xfffe));
    g_put_u32(g, UINT32_MAX-1, 0x12345678);
    assert(g_u16(g, 0) == 0x1234 && g_u32(g, UINT32_MAX-1) == 0x12345678);
    g_invalidate(g, UINT32_MAX, 2);
    assert(g_u32(g, UINT32_MAX-1) == 0x12000078);
    static uint8_t data[150000], copy[sizeof data];
    for (size_t i = 0; i < sizeof data; ++i) data[i] = (uint8_t)(i*31);
    g_seed(g, 0x5fffe, data, sizeof data);
    g_read(g, 0x5fffe, copy, sizeof copy);
    assert(!memcmp(data, copy, sizeof data));
}

static void close_to(double actual, double expected) {
    assert(fabs(actual - expected) < 1e-13);
}

static void encoding(void) {
    const double values[] = {0, -0.0, 1, -2.25, 0.1, DBL_MAX, DBL_MIN,
                             DBL_TRUE_MIN, -0x1.ffffffffffffep-1023, INFINITY, -INFINITY, NAN};
    uint8_t b[10];
    for (size_t i = 0; i < sizeof values / sizeof *values; ++i) {
        fencode(b, values[i]);
        double x = fdecode(b);
        assert(!memcmp(&x, &values[i], 8));
    }
    const uint8_t one[] = {0,0,0,0,0,0,0,0x80,0xff,0x3f};
    fencode(b, 1);
    assert(!memcmp(one, b, 10));
    b[1] = 4; /* halfway, ties to even */
    assert(fdecode(b) == 1);
    b[0] = 1;
    assert(fdecode(b) == 1 + DBL_EPSILON);
    fencode(b, DBL_TRUE_MIN);
    --b[8];
    assert(fdecode(b) == 0);
    b[0] = 1;
    assert(fdecode(b) == DBL_TRUE_MIN);
    memset(b, 0, sizeof b);
    b[0] = 1;
    b[9] = 128;
    assert(signbit(fdecode(b)) && fdecode(b) == 0);
}

static void trans(Cpu *c, unsigned control) {
    double x = 0.375, y = -2.25;
    const double expected[] = {sin(x),cos(x),cos(x),1,atan2(y,x),
                               y*log2(x),y*log2(1+x),exp2(x)-1};
    for (unsigned op = 0; op < 8; ++op) {
        floadcw(c, control);
        assert(c->cw == control);
        fpush(c, 77);
        if (op >= 4 && op <= 6) fpush(c, y);
        fpush(c, x);
        c->sw = 0x600;
        ftrans(c, op, 0x1234 + op);
        close_to(st(c, 0), expected[op]);
        fpop(c);
        if (op == 2 || op == 3) {
            close_to(st(c, 0), op == 2 ? sin(x) : tan(x));
            fpop(c);
        }
        assert(st(c, 0) == 77);
        fpop(c);
        assert(!c->tag && !c->top);
    }
}

static void floating(Cpu *c) {
    encoding();
    uint32_t addr = 0xaffff;
    floadcw(c, 0);
    assert((c->cw & 63) == 63);
    finit(c);
    assert(fop(c, 8, 2, 0) == 10 && fop(c, 8, 2, 1) == 6);
    assert(fop(c, 8, 2, 2) == 16 && fop(c, 8, 2, 3) == 4);
    close_to(fop(c, 2, 3, 4), atan2(2, 3));
    close_to(fop(c, 2, 0, 5), sin(2));
    assert(fop(c, 9, 0, 8) == 3);
    cs(c, addr, 1.25, 10);
    assert(cf(c, addr, 10) == 1.25);
    for (unsigned n = 4; n <= 8; n *= 2) {
        cs(c, addr, 2, n);
        double results[] = {10,6,16,4,0,0,-6,0.25};
        for (int op = 0; op < 8; ++op)
            if (op != 4 && op != 5) assert(fmem(c, 8, addr, n, op) == results[op]);
        fcmpmem(c, 2, addr, n);
        assert((c->sw & 0x4700) == 0x4000);
    }
    fcmp(c, NAN, 1);
    assert((c->sw & 0x4700) == 0x4500);
    fcmp(c, -1, 1);
    assert((c->sw & 0x4700) == 0x100);
    fcmp(c, 2, 1);
    assert(!(c->sw & 0x4700));

    const double input[] = {2.5,-2.5,3.5,-3.5};
    const int expected[][4] = {{2,-2,4,-4},{2,-3,3,-4},{3,-2,4,-3},{2,-2,3,-3}};
    fpush(c, 0);
    for (unsigned n = 2; n <= 8; n *= 2) {
        for (unsigned rc = 0; rc < 4; ++rc) {
            floadcw(c, 0x27f | (rc << 10));
            for (unsigned i = 0; i < 4; ++i) {
                fst(c, 0, input[i]);
                fist(c, addr, n);
                assert(fild(c, addr, n) == expected[rc][i]);
                frndint(c);
                assert(st(c, 0) == expected[rc][i]);
            }
        }
        double limit = ldexp(1, n*8-1);
        fst(c, 0, limit);
        fist(c, addr, n);
        assert(fild(c, addr, n) == -limit);
    }
    fst(c, 0, -0x1.23456789p45);
    fist(c, addr, 8);
    assert(fild(c, addr, 8) == st(c, 0));
    assert(fast_ftol(c, -9.99) == (uint64_t)-9);
    assert(fast_ftol(c, NAN) == (UINT64_C(1) << 63));
    assert(fast_ftol(c, 0x1p63) == (UINT64_C(1) << 63));
    fst(c, 0, 4);
    fpush(c, 23);
    fprem(c);
    assert(st(c, 0) == 3 && (c->sw & 0x4700) == 0x300);
    fst(c, 0, -23);
    fprem1(c);
    assert(st(c, 0) == 1 && (c->sw & 0x4700) == 0x4100);
    fst(c, 1, -2.9);
    fscale(c);
    assert(st(c, 0) == 0.25);
    fnsave(c, addr, 0);
    assert(!c->tag);
    frstor(c, addr);
    assert(st(c, 0) == 0.25 && st(c, 1) == -2.9);
    finit(c);
    trans(c, 0x027f);
    trans(c, 0x037f);
}

static uint32_t random32(void) {
    static uint32_t x = 12345;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    return x;
}

static void heap(GuestMem *g) {
    const uint32_t size = 4u << 20, zero = PLAYABLE_HEAP_ZERO_MEMORY;
    PlayableHeap *h = playable_heap_create_arena(g, PLAYABLE_HEAP_BASE, size);
    assert(h);
    uint32_t id = playable_heap_process_handle(h), id2 = playable_heap_create(h, 0, 0, 0);
    assert(id && id2 && id != id2);
    uint32_t a = playable_heap_realloc(h, id, 0, 0, 0);
    assert(a && playable_heap_size(h, id, 0, a) == 16);
    uint32_t b = playable_heap_alloc(h, id2, 0, 32);
    uint32_t p = playable_heap_alloc(h, id, 0, 32);
    assert(b && p && playable_heap_alloc(h, id2, 0, 128));
    assert(!playable_heap_free(h, id, 0, b));
    g_put_u32(g, b, 42);
    g_put_u32(g, a, 1);
    assert(playable_heap_destroy_handle(h, id2));
    assert(!playable_heap_alloc(h, id2, 0, 128));
    assert(playable_heap_realloc(h, id, zero, a, 48) == a);
    assert(g_u32(g, a) == 1 && !g_u32(g, b));
    assert(!playable_heap_realloc(h, id, 0, a, UINT32_MAX));
    b = playable_heap_realloc(h, id, zero, a, 65537);
    assert(b && b != a && g_u32(g, b) == 1);
    assert(playable_heap_free(h, id, 0, b) && playable_heap_free(h, id, 0, p));
    assert(!playable_heap_free(h, id, 0, b));

    enum { SLOTS = 512 };
    uint32_t ptr[SLOTS] = {0}, len[SLOTS] = {0};
    uint8_t buf[4096];
    for (unsigned round = 0; round < 200000; ++round) {
        unsigned i = random32() % SLOTS;
        uint32_t n = random32() % sizeof buf + 1;
        uint8_t pattern = (uint8_t)(i+1);
        if (ptr[i]) {
            assert(playable_heap_size(h, id, 0, ptr[i]) == len[i]);
            g_read(g, ptr[i], buf, len[i]);
            for (unsigned k = 0; k < len[i]; ++k) assert(buf[k] == pattern);
            if (random32() % 3 == 0) {
                assert(playable_heap_free(h, id, 0, ptr[i]));
                ptr[i] = len[i] = 0;
                continue;
            }
            ptr[i] = playable_heap_realloc(h, id, zero, ptr[i], n);
        } else ptr[i] = playable_heap_alloc(h, id, zero, n);
        assert(ptr[i] && !(ptr[i] & 15));
        g_read(g, ptr[i], buf, n);
        for (unsigned k = 0; k < n; ++k) assert(buf[k] == (k < len[i] ? pattern : 0));
        memset(buf, pattern, n);
        g_write(g, ptr[i], buf, n);
        len[i] = n;
    }
    for (unsigned i = 0; i < SLOTS; ++i)
        if (ptr[i]) assert(playable_heap_free(h, id, 0, ptr[i]));
    uint32_t blocks, live, avail;
    playable_heap_stats(h, &blocks, &live, &avail);
    assert(!blocks && !live && avail == size);
    assert(playable_heap_compact(h, id, 0) == size);
    assert(playable_heap_alloc(h, id, 0, size) == PLAYABLE_HEAP_BASE);
    assert(!playable_heap_alloc(h, id, 0, 1));
    playable_heap_destroy_arena(h);
}

static void virtual_memory(GuestMem *g) {
    const uint32_t base = PLAYABLE_VIRTUAL_BASE, rw = PLAYABLE_PAGE_READWRITE;
    const uint32_t ro = PLAYABLE_PAGE_READONLY, reserve = PLAYABLE_MEM_RESERVE;
    const uint32_t commit = PLAYABLE_MEM_COMMIT, mbi = 0xcfff8;
    PlayableVirtual *v = playable_virtual_create(g, base, PLAYABLE_VIRTUAL_SIZE);
    assert(v && playable_virtual_alloc(v, 0, 16384, reserve, ro) == base);
    uint32_t p = base + 4096, old;
    assert(!playable_virtual_alloc(v, p, 1, reserve, rw));
    assert(!playable_virtual_alloc(v, p, 16384, commit, rw));
    assert(playable_virtual_alloc(v, p+1, 4096, commit, rw) == p);
    assert(playable_virtual_query(v, p+9, mbi) == 28);
    uint32_t expected[] = {p, base, ro, 8192, commit, rw, PLAYABLE_MEM_PRIVATE};
    for (int i = 0; i < 7; ++i) assert(g_u32(g, mbi+4*i) == expected[i]);
    assert(!playable_virtual_protect(v, p, 12288, ro, &old));
    assert(playable_virtual_protect(v, p, 1, ro, &old) && old == rw);
    assert(playable_virtual_query(v, p, mbi) == 28 && g_u32(g, mbi+12) == 4096);
    assert(g_u32(g, mbi+20) == ro);
    g_put_u32(g, p, 0xfeed);
    assert(playable_virtual_alloc(v, p, 1, commit, ro) == p && g_u32(g, p) == 0xfeed);
    assert(playable_virtual_free(v, p, 1, PLAYABLE_MEM_DECOMMIT));
    assert(!g_u32(g, p));
    assert(playable_virtual_query(v, p, mbi) == 28 && g_u32(g, mbi+16) == reserve);
    assert(playable_virtual_alloc(v, p, 4096, commit, rw) == p && !g_u32(g, p));
    assert(!playable_virtual_free(v, p, 0, PLAYABLE_MEM_RELEASE));
    assert(playable_virtual_free(v, base, 0, PLAYABLE_MEM_RELEASE));
    assert(playable_virtual_query(v, base, mbi) == 28);
    assert(g_u32(g, mbi+12) == PLAYABLE_VIRTUAL_SIZE && g_u32(g, mbi+16) == PLAYABLE_MEM_FREE);
    assert(playable_virtual_alloc(v, 0, PLAYABLE_VIRTUAL_SIZE, reserve|commit, rw) == base);
    assert(!playable_virtual_alloc(v, 0, 1, commit, rw));
    playable_virtual_destroy(v);
}

enum { CODE = 0x10fffa, STACK = PLAYABLE_STACK_BASE + 0x10000 };
static unsigned lifted_calls, indirect_calls;

static int has_lifted(uint32_t pc) { return pc == CODE+64; }

static void lifted(Cpu *c, uint32_t pc) {
    assert(has_lifted(pc));
    ++lifted_calls;
    c->r[AX] *= 2;
    pop(c);
}

static void indirect(Cpu *c, uint32_t pc, uint32_t target) {
    assert(pc >= CODE && pc < CODE+64);
    assert(target == PLAYABLE_IAT_BASE);
    ++indirect_calls;
    c->r[AX] += 7;
    pop(c);
}

static int run(Cpu *c, const uint8_t *code, size_t n, const char **err) {
    *c = (Cpu){.call=c->call, .cw=0x37f};
    c->r[SP] = STACK;
    push(c, 0x12345678);
    g_seed(c->call->g, CODE, code, n);
    return playable_x86_exec_until_lifted(c, CODE, has_lifted, lifted, indirect, err);
}

static void fallback(Cpu *c) {
    GuestMem *g = c->call->g;
    const char *err;
    const uint8_t loop[] = {
        0x55,0x89,0xe5,                 /* push ebp; mov ebp,esp */
        0x31,0xc0,0xb9,5,0,0,0,         /* xor eax,eax; mov ecx,5 */
        0x01,0xc8,0x49,0x75,0xfb,       /* add eax,ecx; dec ecx; jnz */
        0xe8,44,0,0,0,0xc9,0xc3         /* call lifted; leave; ret */
    };
    assert(run(c, loop, sizeof loop, &err) && !err);
    assert(lifted_calls == 1 && c->r[AX] == 30 && c->r[SP] == STACK && !c->r[BP]);

    const uint8_t nested[] = {
        0xe8,4,0,0,0, 0x40,0xc2,8,0,    /* call local; inc eax; ret 8 */
        0xbb,0,0,0,0x7f, 0xff,0xd3,      /* mov ebx,token; call ebx */
        0xe9,43,0,0,0                    /* jmp lifted */
    };
    assert(run(c, nested, sizeof nested, &err));
    assert(lifted_calls == 2 && indirect_calls == 1 && c->r[AX] == 15 && c->r[SP] == STACK+8);
    const uint8_t thunk[] = {
        0xe8,2,0,0,0,0x40,0xc3,          /* call local; inc eax; ret */
        0xbb,0,0,0,0x7f,0xff,0xe3        /* mov ebx,token; jmp ebx */
    };
    assert(run(c, thunk, sizeof thunk, &err) && c->r[AX] == 8 && indirect_calls == 2);

    const uint8_t integer[] = {
        0x6a,0xf7,0x58,0x99,            /* eax=-9; cdq */
        0x6a,4,0x59,0xf7,0xf9,          /* ecx=4; idiv ecx */
        0x6b,0xc0,0xfd,                 /* imul eax,eax,-3 */
        0xc1,0xe0,2,0xd1,0xc8,          /* shl eax,2; ror eax,1 */
        0x8d,0x5c,0x88,3,               /* lea ebx,[eax+ecx*4+3] */
        0x64,0x89,0x1d,0,0,0,0,         /* mov fs:[0],ebx */
        0xf9,0x83,0xd0,0xff,            /* stc; adc eax,-1 */
        0x0f,0x92,0xc5,                 /* setc ch */
        0x66,0x83,0xd8,1,               /* sbb ax,1 */
        0xb4,0xfe,0x0f,0xbe,0xf4,       /* mov ah,-2; movsx esi,ah */
        0x0f,0xb6,0xc0,0xc3             /* movzx eax,al; ret */
    };
    assert(run(c, integer, sizeof integer, &err));
    assert(g_u32(g, CPU_FS_BASE) == 31 && c->r[AX] == 10 && c->r[CX] == 260);
    assert(c->r[SI] == (uint32_t)-2 && c->r[DX] == UINT32_MAX);

    const uint8_t strings[] = {
        0xbe,0,0,0x20,0,0xbf,0,0,0x21,0, /* esi=0x200000; edi=0x210000 */
        0x6a,4,0x59,0xf3,0xa4,           /* rep movsb */
        0x83,0xef,4,0xb0,3,              /* sub edi,4; mov al,3 */
        0x6a,4,0x59,0xf2,0xae,0xc3       /* repne scasb; ret */
    };
    g_put_u32(g, 0x200000, 0x04030201);
    assert(run(c, strings, sizeof strings, &err) && c->r[DI] == 0x210003);
    assert(g_u32(g, 0x210000) == 0x04030201 && c->r[CX] == 1 && (c->flags & 64));

    const uint8_t floating_point[] = {
        0x6a,8,0xdb,0x04,0x24,           /* push 8; fild dword [esp] */
        0xda,0x14,0x24,                 /* ficom dword [esp], no pop */
        0xd9,0xe8,0xde,0xe9,             /* fld1; fsubp st1,st0 */
        0xd9,0xc0,0xde,0xc9,             /* fld st0; fmulp st1,st0 */
        0xdb,0x1c,0x24,0x58,0xc3         /* fistp dword [esp]; pop eax; ret */
    };
    assert(run(c, floating_point, sizeof floating_point, &err) && c->r[AX] == 49 && !c->tag);
    assert(c->sw & 0x4000);

    const uint8_t unknown[] = {0x90,0x0f,0x0b};
    assert(!run(c, unknown, sizeof unknown, &err));
    assert(err && strstr(err, "0x0010fffb") && strstr(err, "0f 0b"));
}

int main(void) {
    GuestMem g;
    g_init(&g);
    NativeCall call = {.g=&g};
    Cpu c = {.call=&call};
    memory(&g);
    floating(&c);
    heap(&g);
    virtual_memory(&g);
    fallback(&c);
    g_destroy(&g);
    puts("playable core tests passed");
    return 0;
}
