#include "playable_ddraw.h"
#include "playable_dsound.h"
#include "playable_vfs.h"
#include <assert.h>
#include <math.h>
#include <stdlib.h>

#ifdef TEST_STANDALONE
/* A sparse flat address space, including non-contiguous adjacent chunks. */
void g_init(GuestMem *g) {
    g->chunks = calloc(PLAYABLE_MEM_CHUNKS, sizeof *g->chunks);
    assert(g->chunks);
}
void g_destroy(GuestMem *g) {
    for (unsigned i = 0; i < PLAYABLE_MEM_CHUNKS; i++)
        free(g->chunks[i]);
    free(g->chunks);
}
static uint8_t *byte(GuestMem *g, uint32_t addr) {
    uint8_t **p = &g->chunks[addr >> 16];
    if (!*p) *p = calloc(1, 65536);
    assert(*p);
    return *p + (addr & 65535);
}
void g_read(GuestMem *g, uint32_t a, void *p, size_t n) {
    for (size_t i = 0; i < n; i++)
        ((uint8_t *)p)[i] = *byte(g, a + i);
}
void g_write(GuestMem *g, uint32_t a, const void *p, size_t n) {
    for (size_t i = 0; i < n; i++)
        *byte(g, a + i) = ((const uint8_t *)p)[i];
}
void cpu_fail(const char *s, uint32_t pc) {
    fprintf(stderr, "%s %x\n", s, pc);
    abort();
}
void cpu_ftol(Cpu *c) {
    int64_t val = (int64_t)st(c, 0);
    fpop(c);
    c->r[AX] = val;
    c->r[DX] = (uint64_t)val >> 32;
}
struct PlayableHeap {
    GuestMem *g;
    uint32_t next;
};
struct PlayableVirtual {
    uint32_t base;
};
struct PlayableVfs {
    GuestMem *g;
    char bytes[512];
    int pos, size;
};
struct PlayableDsound {
    uint32_t obj;
};

PlayableHeap *playable_heap_create_arena(GuestMem *g, uint32_t base, uint32_t size) {
    (void)size;
    PlayableHeap *h = malloc(sizeof *h);
    *h = (PlayableHeap){g, base};
    return h;
}
void playable_heap_destroy_arena(PlayableHeap *h) {
    free(h);
}
uint32_t playable_heap_process_handle(const PlayableHeap *h) {
    (void)h;
    return 1;
}
uint32_t playable_heap_create(PlayableHeap *h, uint32_t flags, uint32_t init, uint32_t max) {
    (void)h;
    (void)flags;
    (void)init;
    (void)max;
    return 2;
}
int playable_heap_destroy_handle(PlayableHeap *h, uint32_t id) {
    (void)h;
    return id == 2;
}
uint32_t playable_heap_alloc(PlayableHeap *h, uint32_t id, uint32_t flags, uint32_t n) {
    (void)id;
    (void)flags;
    uint32_t p = h->next + 4;
    g_put_u32(h->g, p - 4, n);
    h->next = p + n;
    return p;
}
uint32_t playable_heap_size(PlayableHeap *h, uint32_t id, uint32_t flags, uint32_t p) {
    (void)id;
    (void)flags;
    return g_u32(h->g, p - 4);
}
int playable_heap_free(PlayableHeap *h, uint32_t id, uint32_t flags, uint32_t p) {
    (void)id;
    (void)flags;
    g_put_u32(h->g, p - 4, 0);
    return 1;
}
uint32_t playable_heap_realloc(PlayableHeap *h, uint32_t id, uint32_t flags, uint32_t p, uint32_t n) {
    uint32_t q = playable_heap_alloc(h, id, flags, n), old = playable_heap_size(h, id, flags, p);
    for (uint32_t i = 0; i < n && i < old; i++)
        g_put_u8(h->g, q + i, g_u8(h->g, p + i));
    playable_heap_free(h, id, flags, p);
    return q;
}
uint32_t playable_heap_compact(PlayableHeap *h, uint32_t id, uint32_t flags) {
    (void)h;
    (void)id;
    (void)flags;
    return 4096;
}
PlayableVirtual *playable_virtual_create(GuestMem *g, uint32_t base, uint32_t size) {
    (void)g;
    (void)size;
    PlayableVirtual *v = malloc(sizeof *v);
    v->base = base;
    return v;
}
void playable_virtual_destroy(PlayableVirtual *v) {
    free(v);
}
uint32_t playable_virtual_alloc(PlayableVirtual *v, uint32_t addr, uint32_t size, uint32_t type,
                                uint32_t prot) {
    (void)size;
    (void)type;
    (void)prot;
    return addr ? addr : v->base;
}
int playable_virtual_free(PlayableVirtual *v, uint32_t addr, uint32_t size, uint32_t type) {
    (void)size;
    (void)type;
    return addr == v->base;
}
int playable_virtual_protect(PlayableVirtual *v, uint32_t addr, uint32_t n, uint32_t prot,
                             uint32_t *old) {
    (void)n;
    (void)prot;
    *old = 4;
    return addr == v->base;
}
uint32_t playable_virtual_query(PlayableVirtual *v, uint32_t addr, uint32_t mbi) {
    (void)mbi;
    return addr == v->base ? 28 : 0;
}
int playable_vfs_close_handle(PlayableVfs *v, uint32_t h) {
    (void)v;
    return h == 42;
}
int playable_vfs_read_all(PlayableVfs *v, const char *path, uint8_t **data, size_t *n) {
    (void)v;
    if (strcmp(path, "overrides.txt")) return 0;
    static const char pairs[] = "# comment\r\nfirst = one\nsecond\ttwo";
    *n = sizeof pairs - 1;
    *data = malloc(*n);
    memcpy(*data, pairs, *n);
    return 1;
}
uint32_t playable_vfs_fwrite(PlayableVfs *v, uint32_t src, uint32_t size, uint32_t count,
                             uint32_t file) {
    (void)file;
    assert(v->pos + size * count <= sizeof v->bytes);
    g_read(v->g, src, v->bytes + v->pos, size * count);
    v->pos += size * count;
    v->size = v->pos;
    return count;
}
int playable_vfs_fgetc(PlayableVfs *v, uint32_t file) {
    (void)file;
    return v->pos < v->size ? (unsigned char)v->bytes[v->pos++] : EOF;
}
int32_t playable_vfs_ftell(PlayableVfs *v, uint32_t file) {
    (void)file;
    return v->pos;
}
int playable_vfs_fseek(PlayableVfs *v, uint32_t file, int32_t off, int origin) {
    (void)file;
    assert(origin == SEEK_SET);
    v->pos = off;
    return 0;
}
uint32_t playable_dsound_co_create(PlayableDsound *ds, uint32_t cls, uint32_t iid, uint32_t *out) {
    (void)cls;
    (void)iid;
    *out = ds->obj;
    return 0;
}
int playable_ddraw_get_frame(const PlayableDdraw *dd, PlayableFrameView *out) {
    (void)dd;
    (void)out;
    return 0;
}
#endif

static GuestMem mem;
static NativeCall call = {.g = &mem};
static Cpu cpu = {.call = &call};
static PlayableRuntime rt = {.g = &mem, .cpu = &cpu};
enum {
    FMT = 0x1fffc,
    SRC = 0x21000,
    DST = 0x2fff8,
    VA = 0x31000,
    CELLS = 0x32000,
    MSG = 0x33000,
    CMP = 1,
    WND = 2,
    SUB = 3,
    INIT = 4
};
static uint32_t last_msg, last_key, last_proc, yields, init_count;
static void callback(Cpu *c, uint32_t pc) {
    assert(g_u32(&mem, c->r[SP]) == PLAYABLE_CALLBACK_RET);
    if (pc == CMP) {
        int32_t a = g_u32(&mem, playable_arg(c, 0)), b = g_u32(&mem, playable_arg(c, 1));
        playable_ret_cdecl(c, (a > b) - (a < b));
    } else if (pc == INIT) {
        init_count++;
        playable_ret_cdecl(c, 0);
    } else {
        assert(pc == WND || pc == SUB);
        last_proc = pc;
        last_msg = playable_arg(c, 1);
        last_key = playable_arg(c, 2);
        if (last_msg == 1) assert(g_u32(&mem, playable_arg(c, 3)) == 123);
        playable_ret_stdcall(c, 99, 4);
    }
}
static void frame(void *p, uint32_t now) {
    assert(p == &rt && now == 1234);
    yields++;
}
static uint32_t method(Cpu *c, PlayableRuntime *r, void *user, uint32_t obj, uint32_t slot,
                       const uint32_t *args, uint32_t argc) {
    assert(c == &cpu && r == &rt && user == &mem && obj == args[0] && slot == 1 && argc == 3);
    return args[1] + args[2];
}
static int custom(Cpu *c, PlayableRuntime *r, const char *dll, const char *sym, uint32_t site) {
    assert(r == &rt && !strcmp(dll, "test.dll") && site == 17);
    playable_ret_stdcall(c, strcmp(sym, "sum") ? 0 : playable_arg(c, 0) + playable_arg(c, 1), 2);
    return 1;
}
static uint32_t invoke(uint32_t token, int stdcall, const uint32_t *args, unsigned n) {
    uint32_t sp = cpu.r[SP];
    for (unsigned i = n; i; i--)
        push(&cpu, args[i - 1]);
    push(&cpu, 0x1234);
    assert(playable_dispatch_invoke(rt.dispatch, &cpu, &rt, 17, token));
    assert(cpu.r[SP] == sp - (stdcall ? 0 : n * 4));
    cpu.r[SP] = sp;
    return cpu.r[AX];
}
#define RUN(dll, name, stdcall, ...)                                                                   \
    invoke(playable_iat_token_for(rt.dispatch, dll, name), stdcall, (uint32_t[]){0, __VA_ARGS__} + 1,  \
           sizeof((uint32_t[]){0, __VA_ARGS__}) / 4 - 1)
#define CRT(...) RUN("msvcrt.dll", __VA_ARGS__)
#define C(name, ...) CRT(name, 0, __VA_ARGS__)
#define U(name, ...) RUN("user32.dll", name, 1, __VA_ARGS__)
#define K(name, ...) RUN("kernel32.dll", name, 1, __VA_ARGS__)
#define R(name, ...) RUN("advapi32.dll", name, 1, __VA_ARGS__)
static uint32_t str(uint32_t addr, const char *s) {
    g_write(&mem, addr, s, strlen(s) + 1);
    return addr;
}
static void check(uint32_t p, const char *s) {
    do {
        assert(g_u8(&mem, p++) == (uint8_t)*s);
    } while (*s++);
}
static void dispatch_test(void) {
    uint32_t token = playable_iat_bind(rt.dispatch, CELLS, "TeST.DLL", "sum");
    assert(token == g_u32(&mem, CELLS) &&
           token == playable_iat_token_for(rt.dispatch, "test.dll", "sum"));
    playable_iat_register(rt.dispatch, "test.dll", NULL, custom);
    playable_iat_register(rt.dispatch, "test.dll", "sum", custom);
    assert(invoke(token, 1, (uint32_t[]){5, 7}, 2) == 12);
    assert(RUN("test.dll", "other", 1, 1, 2) == 0);
    assert(RUN("WIN32.dll", "timeGetTime", 1) == 1234 && RUN("winmm.dll", "timeGetTime", 1) == 1234);
    uint32_t id = playable_com_register_class(rt.dispatch, "ITest", 2, (uint8_t[]){1, 3}, method, &mem);
    uint32_t obj = playable_com_alloc_object(rt.dispatch, id, 7);
    assert(id && obj >= PLAYABLE_COM_BASE + 0x20000 && !g_u32(&mem, obj + 4));
    uint32_t stub = g_u32(&mem, g_u32(&mem, obj) + 4);
    assert(playable_dispatch_is_synthetic(rt.dispatch, stub) && stub < obj);
    assert(invoke(stub, 1, (uint32_t[]){obj, 13, 29}, 3) == 42);
    assert(!playable_dispatch_invoke(rt.dispatch, &cpu, &rt, 0, stub + 1));
    assert(!playable_com_alloc_object(rt.dispatch, id, UINT32_MAX));
    assert(RUN("smackw32.dll", "ordinal:14", 1, 1, 2, 3) == 0);
    uint32_t h = K("LoadLibraryA", str(SRC, "winmm.dll"));
    assert(K("GetModuleHandleA", str(SRC, "WINMM")) == h);
    assert(!K("GetModuleHandleA", str(SRC, "absent.dll")));
    assert(K("GetProcAddress", h, str(SRC, "timeGetTime")) ==
           playable_iat_token_for(rt.dispatch, "winmm.dll", "timeGetTime"));
}
static void seed_test(void) {
    uint32_t mb, pc, mbc, io, fd, cmd, global;
    playable_crt_seed_data(&mem, PLAYABLE_CRT_DATA_BASE, &mb, &pc, &mbc, &io, &fd, &cmd, &global);
    assert(g_u32(&mem, mb) == 1 && !g_u32(&mem, fd) && !g_u32(&mem, global));
    pc = g_u32(&mem, pc);
    assert(!g_u16(&mem, pc - 2) && g_u16(&mem, pc + 2 * 'A') == 129 &&
           g_u16(&mem, pc + 2 * '9') == 132);
    for (unsigned i = 128; i < 256; i++)
        assert(!g_u16(&mem, pc + 2 * i));
    for (unsigned i = 0; i < 257; i++)
        assert(!g_u8(&mem, mbc + i));
    for (unsigned i = 0; i < 640; i++)
        assert(!g_u8(&mem, io + i));
    check(g_u32(&mem, cmd), "\"C:\\I76\\nitro.exe\"");
    assert(RUN("strlkup.dll", "StrLookupFind", 0, 0, 0xdeadbeef) == 0xdeadbeef);
    assert(RUN("strlkup.dll", "StrLookupCreate", 0, str(SRC, "lang.txt")) == 0);
#ifdef TEST_STANDALONE
    uint32_t obj = RUN("strlkup.dll", "StrLookupCreate", 0, str(SRC, "overrides.txt"));
    assert(obj);
    check(RUN("strlkup.dll", "StrLookupFind", 0, obj, str(SRC, "second")), "two");
    assert(RUN("strlkup.dll", "StrLookupFind", 0, obj, str(SRC, "missing")) == SRC);
#endif
}

static void formatting_test(void) {
    str(SRC, "hello");
    str(FMT, "%s %d %02d %x %.2f %%");
    g_put_f64(&mem, VA, 1.25);
    uint32_t lo = g_u32(&mem, VA), hi = g_u32(&mem, VA + 4);
    assert(C("sprintf", DST, FMT, SRC, -3, 5, 255, lo, hi) == strlen("hello -3 05 ff 1.25 %"));
    check(DST, "hello -3 05 ff 1.25 %");
    RUN("user32.dll", "wsprintfA", 0, DST, str(FMT, "[%*.*s] %#08x %f"), -6, 3, SRC, 42, lo, hi);
    check(DST, "[hel   ] 0x00002a 1.250000");
    g_write(&mem, VA, (uint32_t[]){SRC, 7, lo, hi}, 16);
    str(FMT, "%s %02d %.2f");
    assert(C("_vsnprintf", DST, 20, FMT, VA) == 13);
    check(DST, "hello 07 1.25");
    str(DST, "XXXXXXXXX");
    assert(C("_vsnprintf", DST, 4, FMT, VA) == UINT32_MAX);
    check(DST, "hellXXXXX");
    assert(U("wvsprintfA", DST, FMT, VA) == 13);
    check(DST, "hello 07 1.25");
    C("sprintf", DST, str(FMT, "%+hd %lu %lld %#o %c %n"), 65535, UINT32_MAX, 2, 1, 9, '!', CELLS);
    check(DST, "-1 4294967295 4294967298 011 ! ");
    assert(g_u32(&mem, CELLS) == strlen("-1 4294967295 4294967298 011 ! "));
    assert(C("sprintf", DST, str(FMT, "%0600d"), 1) == 600);
    assert(g_u8(&mem, DST + 599) == '1' && !g_u8(&mem, DST + 600));
#ifdef TEST_STANDALONE
    assert(C("fprintf", 42, str(FMT, "%d,%s"), 33, SRC) == 8);
    rt.vfs->pos = 0;
    assert(C("fscanf", 42, str(FMT, "%d"), CELLS) == 1);
    assert(g_u32(&mem, CELLS) == 33 && playable_vfs_fgetc(rt.vfs, 42) == ',');
    assert(C("fscanf", 42, str(FMT, "%s"), DST) == 1);
    check(DST, "hello");
    assert(C("fscanf", 42, FMT, DST) == UINT32_MAX);
#endif
}
#define SCAN(input, fmt, ...) C("sscanf", str(SRC, input), str(FMT, fmt), __VA_ARGS__)
static void scanning_test(void) {
    assert(SCAN("  - abc def", " %1[+-] %s %s", DST, DST + 8, DST + 16) == 3);
    check(DST, "-");
    check(DST + 8, "abc");
    check(DST + 16, "def");
    assert(SCAN("1 2 -3 a b c 1.5 d 2.25 e -1e2", " %d %d %d %s %s %s %f %s %f %s %f ", DST, DST + 4,
                DST + 8, DST + 12, DST + 16, DST + 20, DST + 24, DST + 28, DST + 32, DST + 36,
                DST + 40) == 11);
    assert((int32_t)g_u32(&mem, DST + 8) == -3 && g_f32(&mem, DST + 24) == 1.5f &&
           g_f32(&mem, DST + 32) == 2.25f && g_f32(&mem, DST + 40) == -100);
    assert(SCAN("12-34", "%d-%d", DST, DST + 4) == 2 && g_u32(&mem, DST + 4) == 34);
    assert(SCAN("p31.", "p%d.", DST) == 1 && g_u32(&mem, DST) == 31);
    assert(SCAN("nvclB.vcf", "nvcl%1x.vcf", DST) == 1 && g_u32(&mem, DST) == 11);
    assert(SCAN("xx:abcd,0X2a 012 -2.5E+1", "%*2c:%[^,],%i %o %lf%n", DST, DST + 8, DST + 12, DST + 16,
                DST + 24) == 4);
    check(DST, "abcd");
    assert(g_u32(&mem, DST + 8) == 42 && g_u32(&mem, DST + 12) == 10 && g_f64(&mem, DST + 16) == -25);
    assert(g_u32(&mem, DST + 24) == strlen("xx:abcd,0X2a 012 -2.5E+1"));
    assert(SCAN("123hi", "%2d%1s%2c", DST, DST + 4, DST + 8) == 3);
    assert(g_u32(&mem, DST) == 12 && g_u8(&mem, DST + 8) == 'h' && g_u8(&mem, DST + 9) == 'i');
    check(DST + 4, "3");
}
static void arithmetic_test(void) {
    fpush(&cpu, 3);
    fpush(&cpu, 2);
    C("_CIatan2");
    assert(fabs(st(&cpu, 0) - atan2(3, 2)) < 1e-12);
    fpop(&cpu);
    fpush(&cpu, 2);
    fpush(&cpu, 3);
    C("_CIpow");
    assert(st(&cpu, 0) == 8);
    fpop(&cpu);
    fpush(&cpu, 7);
    fpush(&cpu, 3);
    C("_CIfmod");
    assert(st(&cpu, 0) == 1);
    fpop(&cpu);
    fpush(&cpu, 0.5);
    C("_CIasin");
    assert(fabs(st(&cpu, 0) - asin(0.5)) < 1e-12);
    fpop(&cpu);
    fpush(&cpu, 0.5);
    C("_CIacos");
    assert(fabs(st(&cpu, 0) - acos(0.5)) < 1e-12);
    fpop(&cpu);
    fpush(&cpu, -3.5);
    assert((int32_t)C("_ftol") == -3 && !cpu.tag);
    g_put_f64(&mem, VA, -3.2);
    C("floor", g_u32(&mem, VA), g_u32(&mem, VA + 4));
    assert(st(&cpu, 0) == -4);
    fpop(&cpu);
    cpu.cw = 0x037f;
    assert((C("_controlfp", 0x10200, 0x30300) & 0x30300) == 0 && cpu.cw == 0xa7f);
    assert((C("_controlfp", 0, 0x30300) & 0x30300) == 0x10200 && cpu.cw == 0x37f);
    assert((int32_t)C("div", -17, 5) == -3 && (int32_t)cpu.r[DX] == -2);
    C("srand", 1);
    assert(C("rand") == 41 && C("rand") == 18467 && C("rand") == 6334);
    g_write(&mem, DST, (int32_t[]){3, -4, 2, 7, 2, 0}, 24);
    C("qsort", DST, 6, 4, CMP);
    int32_t sorted[] = {-4, 0, 2, 2, 3, 7};
    for (unsigned i = 0; i < 6; i++)
        assert((int32_t)g_u32(&mem, DST + 4 * i) == sorted[i]);
    g_put_u32(&mem, CELLS, 3);
    assert(C("bsearch", CELLS, DST, 6, 4, CMP) == DST + 16);
    g_write(&mem, DST, (uint32_t[]){INIT, 0, INIT}, 12);
    C("_initterm", DST, DST + 12);
    assert(init_count == 2);
    uint32_t p = C("calloc", 4, 8);
    assert(p && !g_u32(&mem, p) && C("_msize", p) >= 32);
    C("free", p);
    p = C("_strdup", str(SRC, "ABC"));
    C("_strlwr", p);
    check(p, "abc");
    C("free", p);
    str(SRC, "a,b,c");
    str(FMT, ",");
    assert(C("strtok", SRC, FMT) == SRC && C("strtok", 0, FMT) == SRC + 2);
    C("_splitpath", str(SRC, "C:\\a\\b.txt"), DST, DST + 8, DST + 16, DST + 24);
    check(DST, "C:");
    check(DST + 8, "\\a\\");
    check(DST + 16, "b");
    check(DST + 24, ".txt");
}
static uint32_t take(void) {
    assert(U("PeekMessageA", MSG, 0, 0, 0, 1));
    return g_u32(&mem, MSG + 4);
}
static void input_test(void) {
    g_put_u32(&mem, CELLS + 4, WND);
    g_put_u32(&mem, CELLS + 36, str(SRC, "main"));
    uint32_t atom = U("RegisterClassA", CELLS);
    uint32_t h = U("CreateWindowExA", 0, atom, 0, 0, 0, 0, 640, 480, 0, 0, 0, 123);
    assert(h && h == playable_win32_main_hwnd(rt.win32) && last_proc == WND);
    assert(U("SetWindowLongA", h, -4, SUB) == WND && U("GetWindowLongA", h, -4) == SUB);
    assert(U("SendMessageA", h, 1000, 10, 20) == 99 && last_proc == SUB);
    assert(!U("PeekMessageA", MSG, 0, 0, 0, 1) && yields == 1);
    playable_win32_push_key(rt.win32, 'A', 30, 0, 1);
    assert(U("GetAsyncKeyState", 'A') == 0xffff8001u && U("GetAsyncKeyState", 'A') == 0xffff8000u);
    assert(take() == 256 && U("TranslateMessage", MSG));
    assert(U("DispatchMessageA", MSG) == 99 && last_msg == 256 && last_key == 'A');
    assert(take() == 258 && U("DispatchMessageA", MSG) == 99 && last_key == 'a');
    playable_win32_release_all_keys(rt.win32);
    assert(take() == 257 && !U("GetKeyState", 'A'));
    playable_win32_push_key(rt.win32, 16, 42, 0, 1);
    playable_win32_push_key(rt.win32, 189, 12, 0, 1);
    playable_win32_push_key(rt.win32, 16, 42, 0, 0);
    assert(take() == 256 && take() == 256 && U("TranslateMessage", MSG));
    assert(take() == 257 && take() == 258 && g_u32(&mem, MSG + 8) == '_');
    playable_win32_push_mouse_move(rt.win32, 11, 22, 0);
    playable_win32_push_mouse_button(rt.win32, 0, 1, 13, 25);
    assert(take() == 512 && take() == 513 && g_u32(&mem, MSG + 8) == 1);
    assert(U("GetCursorPos", DST) && g_u32(&mem, DST) == 13 && g_u32(&mem, DST + 4) == 25);
    assert(U("PostMessageA", h, 15, 0, 0) && U("PostMessageA", h, 500, 0, 0));
    assert(U("PeekMessageA", MSG, h, 500, 500, 1) && g_u32(&mem, MSG + 4) == 500);
    assert(take() == 15 && yields == 2);
    /* Moving the cursor reports one mouse move, after everything that was posted. */
    assert(U("SetCursorPos", 40, 50) && U("SetCursorPos", 30, 60) && U("PostMessageA", h, 1000, 0, 0));
    assert(take() == 1000 && U("PeekMessageA", MSG, 0, 0, 0, 0) && g_u32(&mem, MSG + 4) == 512);
    assert(take() == 512 && g_u32(&mem, MSG) == h && g_u32(&mem, MSG + 12) == (60u << 16 | 30));
    assert(!U("PeekMessageA", MSG, 0, 0, 0, 1) && yields == 3);
    assert(U("SetCursorPos", 30, 60) && !U("PeekMessageA", MSG, 0, 256, 264, 1) && !U("PeekMessageA", MSG, h + 1, 0, 0, 1));
    assert(take() == 512 && yields == 5);
    for (unsigned i = 0; i < 512; i++)
        assert(U("PostMessageA", h, 1000, i, 0));
    assert(!U("PostMessageA", h, 1000, 0, 0));
    for (unsigned i = 0; i < 512; i++)
        assert(take() == 1000 && g_u32(&mem, MSG + 8) == i);
    U("PostQuitMessage", 7);
    assert(U("PeekMessageA", MSG, h, 100, 200, 0) && take() == 18 && g_u32(&mem, MSG + 8) == 7);
}
static void platform_test(void) {
    uint32_t h = K("GetProcessHeap");
    uint32_t p = K("HeapAlloc", h, 8, 17);
    assert(p && K("HeapSize", h, 0, p) >= 17 && K("HeapFree", h, 0, p));
    p = K("VirtualAlloc", 0, 4096, 0x3000, 4);
    assert(p && K("VirtualProtect", p, 4096, 2, CELLS) && g_u32(&mem, CELLS) == 4);
    assert(K("VirtualQuery", p, DST, 28) == 28 && K("VirtualFree", p, 0, 0x8000));
    K("GetSystemInfo", DST);
    assert(g_u32(&mem, DST + 4) == 4096 && g_u32(&mem, DST + 20) == 1);
    assert(K("MultiByteToWideChar", 65001, 0, str(SRC, "A\xf0\x9f\x98\x80"), -1, DST, 4) == 4);
    assert(g_u16(&mem, DST) == 'A' && g_u16(&mem, DST + 2) == 0xd83d &&
           g_u16(&mem, DST + 4) == 0xde00 && !g_u16(&mem, DST + 6));
    assert(C("_ismbcalnum", '8') == 1 && C("_ismbcpunct", '!') == 1 && C("_isctype", 'f', 128) == 128);
    assert(RUN("ole32.dll", "CoCreateInstance", 1, 0, 0, 0, 0, DST) == 0x80040154u &&
           !g_u32(&mem, DST));
#ifdef TEST_STANDALONE
    PlayableDsound ds = {123};
    rt.dsound = &ds;
    assert(!RUN("ole32.dll", "CoCreateInstance", 1, 0, 0, 0, 0, DST) && g_u32(&mem, DST) == 123);
    rt.dsound = NULL;
    assert(K("CloseHandle", 42));
#endif
    /* Verify that the US layout covers every printable ASCII character. */
    int seen[128] = {0};
    g_write(&mem, CELLS, (uint8_t[256]){0}, 256);
    for (unsigned shift = 0; shift <= 1; shift++) {
        g_put_u8(&mem, CELLS + 16, shift * 128);
        for (unsigned i = 0; i < 256; i++) {
            if (U("ToAscii", i, 0, CELLS, DST, 0)) {
                unsigned ch = g_u16(&mem, DST);
                assert(ch < 128);
                seen[ch] = 1;
            }
        }
    }
    for (unsigned i = 32; i < 127; i++)
        assert(seen[i]);
    g_put_u8(&mem, CELLS + 16, 0);
    g_put_u8(&mem, CELLS + 17, 128);
    assert(U("ToAscii", 'Z', 0, CELLS, DST, 0) && g_u16(&mem, DST) == 26);
    U("PostQuitMessage", 18);
    assert(!U("GetMessageA", MSG, 0, 0, 0) && g_u32(&mem, MSG + 8) == 18);
}
static void registry_test(void) {
    str(SRC, "SOFTWARE\\Activision\\Interstate '76 Nitro Pack");
    assert(!R("RegOpenKeyExA", 0x80000002, SRC, 0, 0, CELLS));
    uint32_t h = g_u32(&mem, CELLS);
    g_put_u32(&mem, CELLS + 4, 32);
    assert(!R("RegQueryValueExA", h, str(SRC, "Minimum"), 0, 0, DST, CELLS + 4));
    check(DST, "0");
    assert(!R("RegCreateKeyExA", h, str(SRC, "Preferences\\audio"), 0, 0, 0, 0, 0, CELLS, CELLS + 4));
    assert(g_u32(&mem, CELLS + 4) == 1);
    uint32_t sub = g_u32(&mem, CELLS);
    g_put_u32(&mem, DST, 88);
    assert(!R("RegSetValueExA", sub, str(SRC, "Volume"), 0, 4, DST, 4));
    assert(R("RegQueryValueExA", sub, str(SRC, "volume"), 0, CELLS, DST + 4, CELLS + 4) == 234);
    assert(g_u32(&mem, CELLS + 4) == 4 &&
           !R("RegQueryValueExA", sub, SRC, 0, CELLS, DST + 4, CELLS + 4));
    assert(g_u32(&mem, DST + 4) == 88 && g_u32(&mem, CELLS) == 4);
    assert(!R("RegCloseKey", sub) && R("RegCloseKey", sub) == 6 && !R("RegCloseKey", h));
}
int main(void) {
    g_init(&mem);
    cpu.r[SP] = PLAYABLE_STACK_BASE + PLAYABLE_STACK_SIZE;
    rt.heap = playable_heap_create_arena(&mem, PLAYABLE_HEAP_BASE, PLAYABLE_HEAP_SIZE);
    rt.virt = playable_virtual_create(&mem, PLAYABLE_VIRTUAL_BASE, PLAYABLE_VIRTUAL_SIZE);
    rt.dispatch = playable_dispatch_create(&mem);
    rt.win32 = playable_win32_create(&rt);
    assert(rt.heap && rt.virt && rt.dispatch && rt.win32);
#ifdef TEST_STANDALONE
    PlayableVfs v = {.g = &mem};
    rt.vfs = &v;
#endif
    rt.call_guest = callback;
    rt.on_frame_yield = frame;
    rt.yield_user = &rt;
    playable_win32_set_time_ms(rt.win32, 1234);
    playable_crt_register(&rt);
    playable_win32_register(&rt);
    dispatch_test();
    seed_test();
    formatting_test();
    scanning_test();
    arithmetic_test();
    input_test();
    registry_test();
    platform_test();
    playable_win32_destroy(rt.win32);
    playable_dispatch_destroy(rt.dispatch);
    playable_virtual_destroy(rt.virt);
    playable_heap_destroy_arena(rt.heap);
    g_destroy(&mem);
    puts("playable dispatch, CRT and Win32 tests passed");
    return 0;
}
