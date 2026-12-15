#include "playable_vfs.h"
#include <assert.h>
#include <dirent.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <unistd.h>

#ifdef TEST_STANDALONE
void g_init(GuestMem *g) {
    g->chunks = calloc(PLAYABLE_MEM_CHUNKS, sizeof *g->chunks);
    assert(g->chunks);
}
void g_destroy(GuestMem *g) {
    for (unsigned i = 0; i < PLAYABLE_MEM_CHUNKS; ++i) free(g->chunks[i]);
    free(g->chunks);
}
void g_write(GuestMem *g, uint32_t addr, const void *p, size_t n) {
    const uint8_t *src = p;
    while (n--) {
        uint8_t **page = g->chunks + (addr >> 16);
        if (!*page) *page = calloc(1, 65536);
        assert(*page);
        (*page)[addr++ & 65535] = *src++;
    }
}
void g_read(GuestMem *g, uint32_t addr, void *p, size_t n) {
    uint8_t *dst = p;
    while (n--) {
        uint8_t *page = g->chunks[addr >> 16];
        *dst++ = page ? page[addr & 65535] : 0;
        ++addr;
    }
}
struct PlayableHeap { int live; };
PlayableHeap *playable_heap_create_arena(GuestMem *g, uint32_t base, uint32_t size) {
    (void)g; (void)base; (void)size;
    return calloc(1, sizeof(PlayableHeap));
}
void playable_heap_destroy_arena(PlayableHeap *h) { assert(!h->live); free(h); }
uint32_t playable_heap_process_handle(const PlayableHeap *h) { (void)h; return 1; }
uint32_t playable_heap_alloc(PlayableHeap *h, uint32_t handle, uint32_t flags, uint32_t size) {
    assert(handle == 1 && !flags && size && !h->live);
    h->live = 1;
    return PLAYABLE_HEAP_BASE;
}
int playable_heap_free(PlayableHeap *h, uint32_t handle, uint32_t flags, uint32_t addr) {
    assert(handle == 1 && !flags && h->live && addr == PLAYABLE_HEAP_BASE);
    h->live = 0;
    return 1;
}
struct PlayableDispatch {
    unsigned n;
    struct { const char *dll, *name; PlayableImportFn fn; } slots[64];
};
PlayableDispatch *playable_dispatch_create(GuestMem *g) {
    (void)g;
    return calloc(1, sizeof(PlayableDispatch));
}
void playable_dispatch_destroy(PlayableDispatch *d) { free(d); }
void playable_iat_register(PlayableDispatch *d, const char *dll, const char *name, PlayableImportFn fn) {
    unsigned i = d->n++;
    assert(i < 64 && strcmp(name, "fprintf") && strcmp(name, "fscanf"));
    d->slots[i].dll = dll;
    d->slots[i].name = name;
    d->slots[i].fn = fn;
}
uint32_t playable_iat_token_for(PlayableDispatch *d, const char *dll, const char *name) {
    for (unsigned i = 0; i < d->n; ++i)
        if (!strcmp(dll, d->slots[i].dll) && !strcmp(name, d->slots[i].name)) return i + 1;
    abort();
}
int playable_dispatch_invoke(PlayableDispatch *d, Cpu *c, PlayableRuntime *rt, uint32_t pc, uint32_t token) {
    unsigned i = token - 1;
    assert(i < d->n);
    return d->slots[i].fn(c, rt, d->slots[i].dll, d->slots[i].name, pc);
}
#endif

static PlayableRuntime rt;
static GuestMem mem;
static Cpu cpu;
static NativeCall call;
enum { ARG = 0x1000, OTHER = 0x2000, DATA = 0xfffe, OUT = 0x20000, STACK = 0x30000 };
static uint32_t invoke(const char *sym, const uint32_t *args, size_t bytes) {
    int win = *sym >= 'A' && *sym <= 'Z';
    const char *dll = win ? "kernel32.dll" : "msvcrt.dll";
    uint32_t token = playable_iat_token_for(rt.dispatch, dll, sym);
    cpu.r[SP] = STACK;
    g_write(&mem, STACK + 4, args, bytes);
    assert(playable_dispatch_invoke(rt.dispatch, &cpu, &rt, 0, token));
    assert(cpu.r[SP] == STACK + 4 + (win ? bytes : 0));
    return cpu.r[AX];
}
#define CALL(sym, ...) invoke(#sym, (uint32_t[]){__VA_ARGS__}, sizeof((uint32_t[]){__VA_ARGS__}))
static void put(uint32_t addr, const char *s) { g_write(&mem, addr, s, strlen(s) + 1); }
static void expect(uint32_t addr, const void *s, size_t n) {
    char buf[512];
    assert(n <= sizeof buf);
    g_read(&mem, addr, buf, n);
    assert(!memcmp(buf, s, n));
}
static unsigned events;
static int deleted;
static char last[1024];
static void dirty(void *user, const char *path, int del) {
    assert(user == &events);
    ++events;
    strcpy(last, path);
    deleted = del;
}
static void seed(const char *name, const char *data) {
    FILE *fp = fopen(name, "wb");
    assert(fp && fputs(data, fp) >= 0 && !fclose(fp));
}
static void check_file(const char *name, const char *data) {
    FILE *fp = fopen(name, "rb");
    char buf[128];
    assert(fp && fread(buf, 1, sizeof buf, fp) == strlen(data));
    assert(!memcmp(buf, data, strlen(data)) && !fclose(fp));
}
static void check_vfs(const char *name, const char *data) {
    uint8_t *buf;
    size_t size;
    assert(playable_vfs_read_all(rt.vfs, name, &buf, &size));
    assert(size == strlen(data) && !memcmp(buf, data, size));
    free(buf);
}
static void cleanup(const char *name) {
    DIR *d = opendir(name);
    assert(d);
    struct dirent *e;
    while ((e = readdir(d))) {
        if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
        char path[1024];
        assert(snprintf(path, sizeof path, "%s/%s", name, e->d_name) < (int)sizeof path);
        struct stat st;
        assert(!lstat(path, &st));
        if (S_ISDIR(st.st_mode)) cleanup(path);
        else assert(!unlink(path));
    }
    closedir(d);
    assert(!rmdir(name));
}

static void streams(void) {
    PlayableVfs *v = rt.vfs;
    uint32_t f = playable_vfs_fopen(v, "C:\\I76\\ADDON\\TEST.DAT", "rb");
    assert(f == 0x73010000 && playable_vfs_fread(v, DATA, 2, 3, f) == 3);
    expect(DATA, "abcdef", 6);
    assert(playable_vfs_fputc(v, '!', f) == EOF);
    assert(!playable_vfs_fclose(v, f) && !events);
    assert(!playable_vfs_fopen(v, "C:\\I76\\..\\base\\addon\\test.dat", "wb"));
    assert(!playable_vfs_fopen(v, "../base/addon/test.dat", "wb"));
    assert(!playable_vfs_fopen(v, "missing", "r+"));
    assert(!playable_vfs_fopen(v, "link/test.dat", "wb"));

    f = playable_vfs_fopen(v, "addon\\vehscn.vcf", "wb");
    put(DATA, "custom");
    assert(f && playable_vfs_fwrite(v, DATA, 3, 2, f) == 2);
    assert(!playable_vfs_fflush(v, f) && events == 1 && !deleted && !strcmp(last, "addon/vehscn.vcf"));
    assert(!playable_vfs_fclose(v, f) && events == 2);
    check_file("overlay/addon/vehscn.vcf", "custom");
    check_vfs("D:\\ADDON\\Vehscn.VCF", "custom");

    f = playable_vfs_fopen(v, ".\\addon//sub/../test.dat", "ab");
    assert(f && playable_vfs_fputs(v, "gh", f) >= 0 && !playable_vfs_fclose(v, f));
    check_file("overlay/addon/test.dat", "abcdefgh");
    f = playable_vfs_fopen(v, "mixed.txt", "r+");
    assert(f && !playable_vfs_fseek(v, f, 1, SEEK_SET) && playable_vfs_fputc(v, 'X', f) == 'X');
    assert(playable_vfs_ftell(v, f) == 2 && !playable_vfs_fclose(v, f));
    check_vfs("MIXED.txt", "aXc");
    for (unsigned i = 0; i < 128; ++i)
        assert(playable_vfs_fopen(v, "mixed.txt", "rb") == 0x73010000u + 32 * i);
    assert(!playable_vfs_fopen(v, "mixed.txt", "wb"));
    for (unsigned i = 0; i < 128; ++i)
        assert(!playable_vfs_fclose(v, 0x73010000u + 32 * i));
    check_vfs("mixed.txt", "aXc");
    check_file("base/Mixed.TXT", "abc");
    check_file("base/addon/test.dat", "abcdef");
    check_file("base/addon/vehscn.vcf", "stock");
}

static void searches(void) {
    put(ARG, "ADDON/hidden.VCF");
    assert(CALL(DeleteFileA, ARG) && deleted && !strcmp(last, "addon/hidden.vcf"));
    assert(!playable_vfs_fopen(rt.vfs, "addon/hidden.vcf", "rb"));
    assert(CALL(_access, ARG, 0) == UINT32_MAX);
    assert(CALL(FindFirstFileA, ARG, OUT) == UINT32_MAX);
    seed("overlay/addon/new.vcf", "new");
    put(ARG, "C:\\i76\\ADDON\\*.vcf");
    g_put_u8(&mem, OUT + 320, 0xcc);
    uint32_t h = CALL(FindFirstFileA, ARG, OUT);
    assert(h == 0x73040000);
    unsigned seen = 0, count = 0;
    do {
        char name[260];
        g_read(&mem, OUT + 44, name, sizeof name);
        if (!strcmp(name, "vehscn.vcf")) {
            assert(g_u32(&mem, OUT + 32) == 6);
            seen |= 1;
        } else if (!strcmp(name, "new.vcf")) seen |= 2;
        else if (!strcmp(name, "base.VCF")) seen |= 4;
        ++count;
    } while (CALL(FindNextFileA, h, OUT));
    assert(seen == 7 && count == 3 && CALL(FindClose, h));
    assert(g_u8(&mem, OUT + 320) == 0xcc);

    put(ARG, "p??.msn");
    g_put_u8(&mem, OUT + 280, 0xcc);
    h = CALL(_findfirst, ARG, OUT);
    assert(h != UINT32_MAX && g_u32(&mem, OUT + 16) == 1);
    count = 0;
    do {
        assert(g_u8(&mem, OUT + 20 + 3) == '.');
        ++count;
    } while (!CALL(_findnext, h, OUT));
    assert(count == 2 && !CALL(_findclose, h) && g_u8(&mem, OUT + 280) == 0xcc);

    uint32_t f = playable_vfs_fopen(rt.vfs, "addon/Hidden.vcf", "ab");
    assert(f && playable_vfs_fputc(rt.vfs, 'x', f) == 'x' && !playable_vfs_fclose(rt.vfs, f));
    check_vfs("addon/hidden.vcf", "x");
    put(ARG, "addon/hidden.vcf");
    assert(!CALL(_access, ARG, 2));
    f = playable_vfs_fopen(rt.vfs, "addon/hidden.vcf", "r+");
    assert(f && !CALL(_unlink, ARG) && deleted);
    unsigned before = events;
    assert(!playable_vfs_fclose(rt.vfs, f) && before == events);
    assert(!playable_vfs_fopen(rt.vfs, "addon/hidden.vcf", "r"));
    check_file("base/addon/hidden.vcf", "hidden");
    playable_vfs_add_tombstone(rt.vfs, "P01.MSN");
    assert(!playable_vfs_fopen(rt.vfs, "p01.msn", "rb"));
}

static void handles(void) {
    put(ARG, "D:\\addon\\base.vcf");
    assert(CALL(SetFileAttributesA, ARG, 1));
    uint32_t find = CALL(FindFirstFileA, ARG, OUT);
    assert(find != UINT32_MAX && g_u32(&mem, OUT) == 1 && CALL(FindClose, find));
    uint32_t h = CALL(CreateFileA, ARG, 0x80000000, 1, 0, 3, 0, 0);
    assert(h == 0x73020000 && CALL(GetFileSize, h, 0) == 5);
    assert(CALL(ReadFile, h, DATA, 2, OUT, 0) && g_u32(&mem, OUT) == 2);
    expect(DATA, "lo", 2);
    assert(CALL(GetFileTime, h, 0, 0, OUT) && g_u32(&mem, OUT + 4));
    uint32_t m = CALL(CreateFileMappingA, h, 0, 2, 0, 0, 0);
    assert(m == 0x73030000 && CALL(CloseHandle, h));
    uint32_t view = CALL(MapViewOfFile, m, 4, 0, 0, 0);
    assert(view && CALL(CloseHandle, m));
    expect(view, "lower", 5);
    assert(CALL(UnmapViewOfFile, view) && !CALL(UnmapViewOfFile, view));
    h = CALL(CreateFileA, ARG, 0xc0000000, 1, 0, 3, 0, 0);
    assert(h != UINT32_MAX && CALL(SetFilePointer, h, 2, 0, 0) == 2);
    put(DATA, "ad");
    assert(CALL(WriteFile, h, DATA, 2, OUT, 0) && CALL(CloseHandle, h) && !deleted);
    check_vfs("addon/base.vcf", "loadr");
    check_file("base/addon/base.VCF", "lower");

    put(ARG, "save/deep/new.dat");
    uint32_t fd = CALL(_open, ARG, 0x8102);
    put(DATA, "save");
    assert(fd == 3 && CALL(_write, fd, DATA, 4) == 4 && CALL(_filelength, fd) == 4);
    assert(!CALL(_lseek, fd, 0, 0) && CALL(_read, fd, OUT, 10) == 4);
    expect(OUT, "save", 4);
    assert(!CALL(_close, fd) && !CALL(_stat, ARG, OUT) && g_u32(&mem, OUT + 20) == 4);
    put(OTHER, "copy.bin");
    assert(CALL(CopyFileA, ARG, OTHER, 1) && !CALL(CopyFileA, ARG, OTHER, 1));
    put(ARG, "moved.bin");
    assert(!CALL(rename, OTHER, ARG) && deleted && !strcmp(last, "copy.bin"));
    check_vfs("/moved.bin", "save");
    assert(!playable_vfs_rename(rt.vfs, "p1.msn", "p1.bak"));
    check_vfs("p1.bak", "short");
    check_file("base/p1.msn", "short");
    assert(!playable_vfs_fopen(rt.vfs, "p1.msn", "rb"));
}

static void volumes(void) {
    put(ARG, "C:\\");
    assert(CALL(GetDriveTypeA, ARG) == 3);
    put(ARG, "d:\\");
    assert(CALL(GetDriveTypeA, ARG) == 5);
    assert(CALL(GetVolumeInformationA, ARG, OUT, 32, OUT+32, OUT+36, OUT+40, OUT+44, 16));
    expect(OUT, "NITRO", 6);
    expect(OUT + 44, "CDFS", 5);
    assert(g_u32(&mem, OUT + 32) == 0x19761998 && g_u32(&mem, OUT + 36) == 255);
    assert(CALL(GetLogicalDriveStringsA, 0, 0) == 9 && CALL(GetLogicalDriveStringsA, 9, OUT) == 8);
    expect(OUT, "C:\\\0D:\\\0", 9);
    assert(CALL(GetCurrentDirectoryA, 16, OUT) == 6);
    expect(OUT, "C:\\I76", 7);
    playable_vfs_set_volume(rt.vfs, "CUSTOM", 42);
    assert(CALL(GetVolumeInformationA, 0, OUT, 32, OUT+32, 0, 0, OUT+44, 16));
    expect(OUT, "CUSTOM", 7);
    expect(OUT + 44, "FAT", 4);
    assert(g_u32(&mem, OUT + 32) == 42);
}

int main(void) {
    char tmp[] = "/tmp/test_playable_vfs_XXXXXX", cwd[4096];
    assert(getcwd(cwd, sizeof cwd) && mkdtemp(tmp) && !chdir(tmp));
    assert(!mkdir("base", 0700) && !mkdir("base/addon", 0700));
    seed("base/addon/test.dat", "abcdef");
    seed("base/addon/vehscn.vcf", "stock");
    seed("base/addon/hidden.vcf", "hidden");
    seed("base/addon/base.VCF", "lower");
    seed("base/Mixed.TXT", "abc");
    seed("base/p01.msn", "1");
    seed("base/p1.msn", "short");
    g_init(&mem);
    cpu.call = &call;
    call.g = &mem;
    rt.cpu = &cpu;
    rt.g = &mem;
    rt.heap = playable_heap_create_arena(&mem, PLAYABLE_HEAP_BASE, PLAYABLE_HEAP_SIZE);
    rt.dispatch = playable_dispatch_create(&mem);
    rt.vfs = playable_vfs_create(&mem, rt.heap, "base", "overlay");
    assert(rt.vfs && rt.dispatch && rt.heap);
    assert(!symlink("../base/addon", "overlay/link"));
    seed("overlay/P02.MSN", "2");
    playable_vfs_register(&rt);
    playable_vfs_set_dirty_cb(rt.vfs, dirty, &events);
    streams();
    searches();
    handles();
    volumes();
    playable_vfs_destroy(rt.vfs);
    playable_dispatch_destroy(rt.dispatch);
    playable_heap_destroy_arena(rt.heap);
    g_destroy(&mem);
    assert(!chdir(cwd));
    cleanup(tmp);
    puts("playable_vfs: PASS");
    return 0;
}
