#include "playable_dsound.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef TEST_STANDALONE
void g_init(GuestMem *g) {
    g->chunks = calloc(PLAYABLE_MEM_CHUNKS, sizeof(*g->chunks));
    assert(g->chunks);
}
void g_destroy(GuestMem *g) {
    for (unsigned i = 0; i < PLAYABLE_MEM_CHUNKS; ++i) free(g->chunks[i]);
    free(g->chunks);
}
void g_write(GuestMem *g, uint32_t a, const void *src, size_t n) {
    const uint8_t *p = src;
    while (n--) {
        uint8_t **chunk = &g->chunks[a >> 16];
        if (!*chunk) *chunk = calloc(1, 65536);
        assert(*chunk);
        (*chunk)[a++ & 65535] = *p++;
    }
}
void g_read(GuestMem *g, uint32_t a, void *dst, size_t n) {
    uint8_t *p = dst;
    while (n--) {
        assert(g->chunks[a >> 16]);
        *p++ = g->chunks[a >> 16][a & 65535];
        ++a;
    }
}

typedef struct {
    uint32_t vtable, count;
    const uint8_t *argc;
    PlayableComMethodFn fn;
    void *user;
} Class;
struct PlayableDispatch {
    GuestMem *g;
    PlayableImportFn create;
    Class classes[4];
    uint32_t count, next;
};
PlayableDispatch *playable_dispatch_create(GuestMem *g) {
    PlayableDispatch *d = calloc(1, sizeof(*d));
    assert(d);
    d->g = g;
    d->next = PLAYABLE_COM_BASE + 4096;
    return d;
}
void playable_dispatch_destroy(PlayableDispatch *d) { free(d); }
void playable_iat_register(PlayableDispatch *d, const char *dll, const char *sym,
                           PlayableImportFn fn) {
    assert(!strcmp(dll, "dsound.dll") && !strcmp(sym, "DirectSoundCreate"));
    d->create = fn;
}
uint32_t playable_iat_token_for(PlayableDispatch *d, const char *dll, const char *sym) {
    assert(d->create && !strcmp(dll, "dsound.dll") && !strcmp(sym, "DirectSoundCreate"));
    return PLAYABLE_IAT_BASE;
}
uint32_t playable_com_register_class(PlayableDispatch *d, const char *name, uint32_t n,
                                     const uint8_t *argc, PlayableComMethodFn fn, void *user) {
    (void)name;
    assert(d->count < 4 && n <= 32);
    uint32_t base = PLAYABLE_COM_BASE + 256*d->count;
    d->classes[d->count++] = (Class){base, n, argc, fn, user};
    for (unsigned i = 0; i < n; ++i) g_put_u32(d->g, base+4*i, base+128+4*i);
    return d->count;
}
uint32_t playable_com_alloc_object(PlayableDispatch *d, uint32_t id, uint32_t extra) {
    assert(id && id <= d->count && !extra);
    uint32_t obj = d->next;
    d->next += 4;
    g_put_u32(d->g, obj, d->classes[id-1].vtable);
    return obj;
}
int playable_dispatch_invoke(PlayableDispatch *d, Cpu *c, PlayableRuntime *rt,
                             uint32_t site, uint32_t target) {
    if (target == PLAYABLE_IAT_BASE)
        return d->create(c, rt, "dsound.dll", "DirectSoundCreate", site);
    uint32_t index = (target-PLAYABLE_COM_BASE)/256;
    assert(index < d->count);
    Class *cls = &d->classes[index];
    uint32_t slot = (target - cls->vtable - 128)/4;
    assert(slot < cls->count);
    uint32_t n = cls->argc[slot], args[8];
    assert(n && n <= 8);
    for (unsigned i = 0; i < n; ++i) args[i] = playable_arg(c, i);
    playable_ret_stdcall(c, cls->fn(c, rt, cls->user, args[0], slot, args, n), n);
    return 1;
}
#endif

enum { OUT = 0x10000, DESC = OUT+32, FMT = OUT+64, IID = OUT+96,
       CAPS = OUT+128, LOCK = OUT+256, CLS = OUT+288, STACK = PLAYABLE_STACK_BASE+4096 };
static GuestMem memory;
static GuestMem *g = &memory;
static PlayableRuntime rt;

static uint32_t invoke(uint32_t target, const uint32_t *args, unsigned n) {
    Cpu *c = rt.cpu;
    c->r[SP] = STACK - 4*(n+1);
    g_put_u32(g, c->r[SP], 0);
    g_write(g, c->r[SP]+4, args, 4*n);
    assert(playable_dispatch_invoke(rt.dispatch, c, &rt, 0, target));
    assert(c->r[SP] == STACK);
    return c->r[AX];
}
static uint32_t call_slot(unsigned slot, const uint32_t *args, unsigned n) {
    return invoke(g_u32(g, g_u32(g, args[0])+4*slot), args, n);
}
#define CALL(slot, ...) call_slot(slot, (uint32_t[]){__VA_ARGS__}, \
                                  sizeof((uint32_t[]){__VA_ARGS__})/4)
#define OK(...) assert(CALL(__VA_ARGS__) == 0)

static uint32_t bits(float x) {
    uint32_t u;
    memcpy(&u, &x, 4);
    return u;
}
static uint32_t query(uint32_t obj, uint32_t id) {
    uint32_t guid[] = {id, 0x11ce4981, 0x200021a5, 0x60e50baf};
    g_write(g, IID, guid, sizeof(guid));
    OK(0, obj, IID, OUT);
    return g_u32(g, OUT);
}
static void format(unsigned channels, unsigned width, unsigned rate) {
    unsigned stride = channels*width/8;
    g_put_u16(g, FMT, 1);
    g_put_u16(g, FMT+2, channels);
    g_put_u32(g, FMT+4, rate);
    g_put_u32(g, FMT+8, stride*rate);
    g_put_u16(g, FMT+12, stride);
    g_put_u16(g, FMT+14, width);
    g_put_u16(g, FMT+16, 0);
}
static uint32_t create(uint32_t device, uint32_t flags, uint32_t bytes) {
    uint32_t desc[] = {20, flags, bytes, 0, bytes ? FMT : 0};
    g_write(g, DESC, desc, sizeof(desc));
    OK(3, device, DESC, OUT, 0);
    return g_u32(g, OUT);
}
static uint32_t lock(uint32_t obj, uint32_t start, uint32_t n) {
    OK(11, obj, start, n, LOCK, LOCK+4, LOCK+8, LOCK+12, 0);
    return g_u32(g, LOCK);
}
static void unlock(uint32_t obj) {
    OK(19, obj, g_u32(g, LOCK), g_u32(g, LOCK+4), g_u32(g, LOCK+8), g_u32(g, LOCK+12));
}
static void sine(uint32_t obj, unsigned frames, unsigned rate, int stereo) {
    uint32_t bytes = frames*(stereo ? 4 : 1), p = lock(obj, 0, bytes);
    assert(g_u32(g, LOCK+4) == bytes);
    for (unsigned i = 0; i < frames; ++i) {
        double x = sin(6.283185307179586 * 440 * i / rate);
        if (stereo) {
            g_put_u16(g, p+4*i, (int16_t)(16000*x));
            g_put_u16(g, p+4*i+2, (int16_t)(8000*x));
        } else g_put_u8(g, p+i, (uint8_t)(128+100*x));
    }
    unlock(obj);
}
static unsigned status(uint32_t obj) {
    OK(9, obj, OUT);
    return g_u32(g, OUT);
}
static float audio[2048];
static void mix(unsigned n) {
    assert(n <= 1024 && playable_dsound_mix_f32(rt.dsound, audio, n) == n);
    for (unsigned i = 0; i < 2*n; ++i) assert(fabsf(audio[i]) <= 1);
}
static float rms(unsigned channel, unsigned n) {
    double energy = 0;
    for (unsigned i = 0; i < n; ++i) energy += audio[2*i+channel]*audio[2*i+channel];
    return sqrt(energy/n);
}

int main(void) {
    g_init(g);
    NativeCall native = {.g=g};
    Cpu cpu = {.call=&native};
    rt = (PlayableRuntime){.g=g, .cpu=&cpu, .dispatch=playable_dispatch_create(g)};
    rt.dsound = playable_dsound_create(&rt, PLAYABLE_DSOUND_BASE, 131072, 44100);
    assert(rt.dsound);
    playable_dsound_register(&rt);
    uint32_t token = playable_iat_token_for(rt.dispatch, "dsound.dll", "DirectSoundCreate");
    assert(!invoke(token, (uint32_t[]){0, OUT, 0}, 3));
    uint32_t device = g_u32(g, OUT);
    OK(6, device, 1, 2);
    g_put_u32(g, CAPS, 96);
    OK(4, device, CAPS);
    assert(g_u32(g, CAPS) == 96 && g_u32(g, CAPS+20) == 32 && g_u32(g, CAPS+32) == 32);
    assert(query(device, 0x279afa83) == device);
    assert(CALL(2, device) == 1);
    uint32_t cls[] = {0x47d4d946, 0x11cf62e8, 0x4544bc93, 0x5453}, other;
    g_write(g, CLS, cls, sizeof(cls));
    assert(!playable_dsound_co_create(rt.dsound, CLS, IID, &other));
    OK(2, other);

    uint32_t primary = create(device, 1, 0);
    format(1, 8, 1);
    assert(CALL(14, primary, FMT) == 0x88780064u);
    format(2, 16, 44100);
    OK(14, primary, FMT);
    OK(5, primary, CAPS, 18, OUT);
    assert(g_u32(g, CAPS+4) == 44100 && g_u32(g, OUT) == 18);
    uint32_t listener = query(primary, 0x279afa84);
    OK(13, listener, 0, 0, bits(1), 0, bits(1), 0, 0);
    OK(11, listener, bits(2), 1);
    OK(4, listener, OUT);
    assert(g_f32(g, OUT) == 1);
    OK(17, listener);
    OK(4, listener, OUT);
    assert(g_f32(g, OUT) == 2);
    uint32_t unknown[] = {0, 0, 0xc0, 0x46000000};
    g_write(g, IID, unknown, sizeof(unknown));
    OK(0, listener, IID, OUT);
    assert(g_u32(g, OUT) == primary && CALL(2, primary) == 2);
    uint32_t stereo = create(device, 0, 441*4);
    sine(stereo, 441, 44100, 1);
    OK(12, stereo, 0, 0, 0);
    assert(status(stereo) == 1);
    mix(440);
    assert(rms(0,440) > 0.3 && rms(1,440) > 0.15 && rms(1,440) < 0.2);
    float peak = 0;
    for (unsigned i = 0; i < 880; ++i) peak = fmaxf(peak, fabsf(audio[i]));
    assert(peak > 0.48f && peak < 0.49f);
    OK(4, stereo, OUT, 0);
    assert(g_u32(g, OUT) == 440*4);
    mix(1);
    assert(status(stereo) == 0);
    OK(2, stereo);

    format(1, 8, 22050);
    uint32_t mono = create(device, 0x20010, 441);
    sine(mono, 441, 22050, 0);
    OK(5, device, mono, OUT);
    uint32_t copy = g_u32(g, OUT);
    assert(copy != mono);
    OK(12, copy, 0, 0, 1);
    mix(201);
    assert(status(copy) == 5 && status(mono) == 0);
    OK(4, copy, OUT, 0);
    assert(g_u32(g, OUT) == 100);
    assert(fabsf(audio[2] - audio[4]*0.5f) < 1e-6f);
    OK(17, copy, 44100);
    /* Out-of-range rates must leave a playing loop alone. A rate of 1 Hz
     * would stretch this 20 ms sound to over seven minutes. */
    const uint32_t bad_rates[] = {1, 99, 200001, UINT32_MAX};
    for (unsigned i = 0; i < sizeof(bad_rates)/sizeof(*bad_rates); ++i) {
        assert(CALL(17, copy, bad_rates[i]) == 0x80070057u);
        OK(8, copy, OUT);
        assert(g_u32(g, OUT) == 44100);
    }
    OK(17, copy, 100);
    OK(17, copy, 200000);
    OK(17, copy, 0);
    OK(8, copy, OUT);
    assert(g_u32(g, OUT) == 22050);
    OK(17, copy, 44100);
    OK(13, copy, 0);
    OK(15, copy, (uint32_t)-2000);
    OK(16, copy, 2000);
    mix(441);
    assert(rms(0,441) > 0.005 && rms(0,441) < 0.006 && rms(1,441) > 0.05);
    OK(18, copy);
    OK(2, copy);

    uint32_t source = query(mono, 0x279afa86);
    assert(query(source, 0x279afa85) == mono);
    assert(CALL(2, mono) == 2);
    OK(19, source, bits(-1), 0, 0, 0);
    OK(12, mono, 0, 0, 1);
    mix(882);
    /* Moving the 3D listener + source far from the origin must not attenuate the primary buffer. */
    OK(14, listener, bits(10000), 0, bits(10000), 0);
    OK(19, source, bits(10000), 0, bits(10000), 0);
    mix(882);
    assert(rms(0, 882) > 0.25f && rms(1, 882) > 0.25f);
    OK(14, listener, 0, 0, 0, 0);
    OK(19, source, bits(-1), 0, 0, 0);
    mix(882);
    assert(rms(0,882) > 0.5 && rms(1,882) < 0.001);
    OK(19, source, bits(1), 0, 0, 1);
    mix(882);
    assert(rms(0,882) > 0.5);
    OK(17, listener);
    mix(882);
    assert(rms(1,882) > 0.5 && rms(0,882) < 0.001 && status(mono) == 5);
    OK(16, source, bits(3), 0);
    OK(19, source, 0, 0, bits(2), 0);
    mix(882);
    assert(rms(0,882) > 0.25 && rms(0,882) < 0.3);
    OK(19, source, 0, 0, bits(4), 0);
    mix(882);
    assert(rms(0,882) == 0 && rms(1,882) == 0);
    assert(CALL(2, source) == 1);
    OK(2, mono);

    uint32_t first = 0;
    for (unsigned i = 0; i < 500; ++i) {
        uint32_t b = create(device, 0, 65540);
        uint32_t ptr = lock(b, 65538, 4);
        if (!i) first = ptr;
        assert(first == ptr && ptr == PLAYABLE_DSOUND_BASE+65538);
        assert(g_u32(g, LOCK+4) == 2 && g_u32(g, LOCK+8) == ptr-65538 &&
               g_u32(g, LOCK+12) == 2);
        g_put_u16(g, ptr, 0x4080);
        g_put_u16(g, ptr-65538, 0x80c0);
        unlock(b);
        OK(2, b);
    }

    uint32_t voices[128];
    voices[0] = create(device, 0, 4);
    for (unsigned i = 1; i < 128; ++i) {
        OK(5, device, voices[0], OUT);
        voices[i] = g_u32(g, OUT);
    }
    uint32_t p = lock(voices[0], 3, 2);
    g_put_u8(g, p, 0);
    g_put_u8(g, g_u32(g, LOCK+8), 255);
    unlock(voices[0]);
    OK(2, voices[0]);
    for (unsigned i = 1; i < 128; ++i) OK(12, voices[i], 0, 0, 1);
    uint32_t last = create(device, 0, 4);
    OK(12, last, 0, 0, 1);
    mix(8);
    assert(audio[0] == 1 && audio[12] == -1);
    uint32_t active, plays, created;
    uint64_t frames;
    playable_dsound_stats(rt.dsound, &active, &plays, &created, &frames);
    assert(active == 128 && plays == 131 && created == 633 && frames == 7265);
    for (unsigned i = 1; i < 128; ++i) OK(2, voices[i]);
    OK(2, last);

    /* A split, partial Unlock publishes only the written bytes to duplicates.
     * Stopping or releasing the original must not rewind or stop the copy. */
    format(1, 8, 44100);
    uint32_t ring = create(device, 0, 4);
    OK(5, device, ring, OUT);
    copy = g_u32(g, OUT);
    p = lock(ring, 3, 3);
    uint32_t head = g_u32(g, LOCK+8);
    g_put_u8(g, p, 64);
    g_put_u8(g, head, 192);
    g_put_u8(g, head+1, 255);
    OK(19, ring, p, 1, head, 1);
    OK(12, ring, 0, 0, 1);
    OK(13, copy, 3);
    OK(12, copy, 0, 0, 1);
    OK(18, ring);
    mix(3);
    assert(audio[0] == -0.5f && audio[2] == 0.5f && audio[4] == 0);
    assert(status(ring) == 0 && status(copy) == 5);
    OK(2, ring);
    mix(2);
    assert(audio[0] == 0 && audio[2] == -0.5f);
    OK(2, copy);
    mix(4);
    assert(rms(0,4) == 0 && rms(1,4) == 0);
    assert(CALL(2, listener) == 1);
    OK(2, primary);
    OK(2, device);
    playable_dsound_destroy(rt.dsound);
    playable_dispatch_destroy(rt.dispatch);
    g_destroy(g);
    puts("playable DirectSound tests passed");
    return 0;
}
