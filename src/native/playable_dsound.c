#include "playable_dsound.h"
#include <math.h>
#include <stdlib.h>
#include <string.h>

#define INVALID 0x80070057u
#define NO_INTERFACE 0x80004002u
#define NO_MEMORY 0x8007000eu
#define BAD_FORMAT 0x88780064u
#define MIN_FREQUENCY 100u
#define MAX_FREQUENCY 200000u
#define PRIMARY 1u
#define CTRL3D 0x10u
#define MUTE_AT_MAX 0x20000u

enum Kind { DEVICE, BUFFER, LISTENER, SOURCE, KINDS };
static const uint32_t iid[KINDS] = {0x279afa83, 0x279afa85, 0x279afa84, 0x279afa86};
static const uint32_t unknown_guid[] = {0, 0, 0xc0, 0x46000000};
static const uint32_t ds_clsid[] = {0x47d4d946, 0x11cf62e8, 0x4544bc93, 0x5453};

typedef struct { float x, y, z; } Vec;
typedef struct {
    uint32_t size;
    Vec position, velocity, front, top;
    float distance, rolloff, doppler;
} Listener;
typedef struct {
    uint32_t size;
    Vec position, velocity;
    uint32_t inside, outside;
    Vec cone;
    int32_t cone_volume;
    float min_dist, max_dist;
    uint32_t mode;
} Source;
_Static_assert(sizeof(Listener) == 64 && sizeof(Source) == 64, "DX3 parameter layout");

typedef struct Pcm {
    struct Pcm *next;
    uint32_t addr, bytes, refs;
    uint8_t *samples;
} Pcm;

typedef struct {
    uint32_t rate, channels, bits, stride;
} Format;

typedef struct Object {
    struct Object *next;
    uint32_t guest, spatial, refs;
    enum Kind kind;
    uint32_t flags, frequency;
    Format format;
    Pcm *pcm;
    uint64_t phase; /* source frame index times output rate, retaining exact remainder */
    int playing, looping, spatialized;
    int32_t volume, pan;
    Source source, pending;
} Object;

enum { STREAM_CAP = 131072u }; /* ~3s stereo f32 FIFO for Smacker PCM */

struct PlayableDsound {
    GuestMem *g;
    PlayableDispatch *dispatch;
    uint32_t classes[KINDS], base, size, rate, speakers;
    Object *objects;
    Pcm *blocks;
    Listener listener, pending;
    uint32_t plays, created;
    uint64_t frames;
    float *stream_buf;
    uint32_t stream_head, stream_count;
};

PlayableDsound *playable_dsound_create(PlayableRuntime *rt, uint32_t base, uint32_t size,
                                       uint32_t rate) {
    if (!rt || !rt->g || !base || !size || !rate || (uint64_t)base + size > (1ull << 32))
        return NULL;
    PlayableDsound *ds = calloc(1, sizeof(*ds));
    if (!ds) return NULL;
    ds->g = rt->g;
    ds->dispatch = rt->dispatch;
    ds->base = base;
    ds->size = size;
    ds->rate = rate;
    ds->speakers = 4; /* DSSPEAKER_STEREO */
    ds->listener = ds->pending = (Listener){
        .size = sizeof(Listener), .front.z = 1, .top.y = 1,
        .distance = 1, .rolloff = 1, .doppler = 1
    };
    return ds;
}

static void drop_pcm(PlayableDsound *ds, Pcm *p) {
    if (!p || --p->refs) return;
    Pcm **link = &ds->blocks;
    while (*link != p) link = &(*link)->next;
    *link = p->next;
    free(p->samples);
    free(p);
}

void playable_dsound_destroy(PlayableDsound *ds) {
    if (!ds) return;
    while (ds->objects) {
        Object *o = ds->objects;
        ds->objects = o->next;
        if (o->refs) drop_pcm(ds, o->pcm);
        free(o);
    }
    free(ds->stream_buf);
    free(ds);
}

/* Keep live spans sorted. Removing a span implicitly merges both adjacent gaps. */
static Pcm *allocate_pcm(PlayableDsound *ds, uint32_t bytes, int silence) {
    uint64_t addr = ds->base;
    Pcm **link = &ds->blocks;
    while (*link && addr + bytes > (*link)->addr) {
        addr = ((uint64_t)(*link)->addr + (*link)->bytes + 3) & ~3ull;
        link = &(*link)->next;
    }
    if (addr + bytes > (uint64_t)ds->base + ds->size) return NULL;
    Pcm *p = malloc(sizeof(*p));
    if (!p) return NULL;
    *p = (Pcm){*link, (uint32_t)addr, bytes, 1, malloc(bytes)};
    if (!p->samples) {
        free(p);
        return NULL;
    }
    memset(p->samples, silence, bytes);
    g_write(ds->g, p->addr, p->samples, bytes);
    *link = p;
    return p;
}

/* Dispatch has no COM deallocator. Recycle identities of the same class at
 * final Release, keeping the base and 3D interfaces on one refcount. */
static Object *new_object(PlayableDsound *ds, enum Kind kind, uint32_t flags) {
    for (Object *o = ds->objects; o; o = o->next) {
        if (!o->refs && o->kind == kind && !((o->flags ^ flags) & PRIMARY)) {
            *o = (Object){.next=o->next, .guest=o->guest, .spatial=o->spatial,
                          .kind=kind, .refs=1};
            return o;
        }
    }
    Object *o = calloc(1, sizeof(*o));
    if (!o) return NULL;
    o->guest = playable_com_alloc_object(ds->dispatch, ds->classes[kind], 0);
    if (!o->guest) {
        free(o);
        return NULL;
    }
    o->kind = kind;
    o->refs = 1;
    o->next = ds->objects;
    ds->objects = o;
    return o;
}

static Object *lookup(PlayableDsound *ds, uint32_t guest) {
    for (Object *o = ds->objects; guest && o; o = o->next)
        if (o->refs && (o->guest == guest || o->spatial == guest)) return o;
    return NULL;
}

static int guid(GuestMem *g, uint32_t addr, const uint32_t expected[4]) {
    uint32_t words[4];
    if (!addr) return 0;
    g_read(g, addr, words, sizeof(words));
    return !memcmp(words, expected, sizeof(words));
}

static int is_iid(GuestMem *g, uint32_t addr, enum Kind kind) {
    const uint32_t value[] = {iid[kind], 0x11ce4981, 0x200021a5, 0x60e50baf};
    return guid(g, addr, value);
}

uint32_t playable_dsound_co_create(PlayableDsound *ds, uint32_t cls, uint32_t id,
                                   uint32_t *out) {
    if (!ds || !out) return INVALID;
    *out = 0;
    if (!guid(ds->g, cls, ds_clsid)) return 0x80040111u;
    if (!is_iid(ds->g, id, DEVICE) && !guid(ds->g, id, unknown_guid)) return NO_INTERFACE;
    Object *o = new_object(ds, DEVICE, 0);
    if (!o) return NO_MEMORY;
    *out = o->guest;
    return 0;
}

static int direct_create(Cpu *c, PlayableRuntime *rt, const char *dll,
                         const char *sym, uint32_t site) {
    (void)dll; (void)sym; (void)site;
    uint32_t out = playable_arg(c, 1);
    Object *o = out ? new_object(rt->dsound, DEVICE, 0) : NULL;
    if (out) g_put_u32(rt->g, out, o ? o->guest : 0);
    playable_ret_stdcall(c, !out ? INVALID : o ? 0 : NO_MEMORY, 3);
    return 1;
}

static uint32_t query(PlayableDsound *ds, Object *o, uint32_t id, uint32_t out) {
    if (!out) return INVALID;
    GuestMem *g = ds->g;
    uint32_t result = o->guest;
    if (!guid(g, id, unknown_guid) && !is_iid(g, id, o->kind)) {
        g_put_u32(g, out, 0);
        enum Kind kind = o->flags & PRIMARY ? LISTENER : SOURCE;
        if (o->kind != BUFFER || !is_iid(g, id, kind)) return NO_INTERFACE;
        if (!o->spatial)
            o->spatial = playable_com_alloc_object(ds->dispatch, ds->classes[kind], 0);
        if (!o->spatial) return NO_MEMORY;
        result = o->spatial;
        o->spatialized = 1;
    }
    ++o->refs;
    g_put_u32(g, out, result);
    return 0;
}

static int read_format(GuestMem *g, uint32_t a, Format *f) {
    if (!a || g_u16(g, a) != 1) return 0;
    uint32_t ch = g_u16(g, a+2), rate = g_u32(g, a+4), bits = g_u16(g, a+14);
    if ((ch != 1 && ch != 2) || (bits != 8 && bits != 16) ||
        rate < MIN_FREQUENCY || rate > MAX_FREQUENCY) return 0;
    uint32_t stride = ch * bits / 8;
    *f = (Format){rate, ch, bits, stride};
    return 1;
}

static uint32_t get_format(GuestMem *g, Format f, const uint32_t *a) {
    uint32_t out = a[1];
    if (!out && !a[3]) return INVALID;
    if (out) {
        if (a[2] < 16) return INVALID;
        g_put_u16(g, out, 1);
        g_put_u16(g, out+2, f.channels);
        g_put_u32(g, out+4, f.rate);
        g_put_u32(g, out+8, f.rate * f.stride);
        g_put_u16(g, out+12, f.stride);
        g_put_u16(g, out+14, f.bits);
        if (a[2] >= 18) g_put_u16(g, out+16, 0);
    }
    if (a[3]) g_put_u32(g, a[3], out && a[2] < 18 ? 16 : 18);
    return 0;
}

static uint32_t create_buffer(PlayableDsound *ds, uint32_t desc, uint32_t out, int dup) {
    GuestMem *g = ds->g;
    if (!out || !desc) return INVALID;
    g_put_u32(g, out, 0);
    Object *src = dup ? lookup(ds, desc) : NULL;
    if (dup && (!src || !src->pcm)) return INVALID;
    if (!dup && g_u32(g, desc) < 20) return INVALID;
    uint32_t flags = src ? src->flags : g_u32(g, desc+4);
    Format f = {ds->rate, 2, 16, 4};
    Pcm *p = NULL;
    if (src) {
        f = src->format;
        p = src->pcm;
        ++p->refs;
    } else if (!(flags & PRIMARY)) {
        uint32_t bytes = g_u32(g, desc+8);
        if (!read_format(g, g_u32(g, desc+16), &f)) return BAD_FORMAT;
        if (!bytes || bytes % f.stride) return INVALID;
        p = allocate_pcm(ds, bytes, f.bits == 8 ? 128 : 0);
        if (!p) return NO_MEMORY;
    }
    Object *o = new_object(ds, BUFFER, flags);
    if (!o) {
        drop_pcm(ds, p);
        return NO_MEMORY;
    }
    o->flags = flags;
    o->pcm = p;
    o->format = f;
    o->frequency = src ? src->frequency : f.rate;
    o->volume = src ? src->volume : 0;
    o->pan = src ? src->pan : 0;
    o->spatialized = src ? src->spatialized : !!(flags & CTRL3D);
    o->source = src ? src->source : (Source){
        .size=sizeof(Source), .inside=360, .outside=360, .cone.z=1,
        .min_dist=1, .max_dist=1e9f
    };
    o->pending = o->source;
    ++ds->created;
    g_put_u32(g, out, o->guest);
    return 0;
}

static uint32_t put(GuestMem *g, uint32_t out, uint32_t value) {
    if (!out) return INVALID;
    g_put_u32(g, out, value);
    return 0;
}

static uint32_t device_method(PlayableDsound *ds, uint32_t slot, const uint32_t *a) {
    switch (slot) {
    case 3: return create_buffer(ds, a[1], a[2], 0);
    case 4: {
        if (!a[1]) return INVALID;
        /* Mono/stereo, 8/16-bit primary and secondary, continuous rate, emulated. */
        uint32_t caps[24] = {96, 0x0f3f, MIN_FREQUENCY, MAX_FREQUENCY, 1};
        for (unsigned i = 5; i <= 16; ++i) caps[i] = 32;
        caps[17] = caps[18] = ds->size;
        uint64_t start = ds->base;
        for (Pcm *p = ds->blocks; p; p = p->next) {
            caps[18] -= p->bytes;
            if (p->addr - start > caps[19]) caps[19] = p->addr - start;
            start = (uint64_t)p->addr + p->bytes;
        }
        uint32_t tail = (uint64_t)ds->base + ds->size - start;
        if (tail > caps[19]) caps[19] = tail;
        g_write(ds->g, a[1], caps, sizeof(caps));
        return 0;
    }
    case 5: return create_buffer(ds, a[1], a[2], 1);
    case 6: case 7: case 10: return 0;
    case 8: return put(ds->g, a[1], ds->speakers);
    case 9: ds->speakers = a[1]; return 0;
    default: return INVALID;
    }
}

static uint32_t cursor(const PlayableDsound *ds, const Object *o) {
    return (uint32_t)(o->phase / ds->rate) * o->format.stride;
}

static uint32_t lock_pcm(PlayableDsound *ds, Object *o, const uint32_t *a) {
    Pcm *p = o->pcm;
    if (!p || !a[3] || !a[4]) return INVALID;
    uint32_t off = a[7] & 1 ? cursor(ds, o) : a[1];
    uint32_t len = a[7] & 2 ? p->bytes : a[2];
    if (off >= p->bytes || len > p->bytes) return INVALID;
    uint32_t first = len < p->bytes - off ? len : p->bytes - off;
    if (len > first && (!a[5] || !a[6])) return INVALID;
    g_put_u32(ds->g, a[3], p->addr + off);
    g_put_u32(ds->g, a[4], first);
    if (a[5]) g_put_u32(ds->g, a[5], len > first ? p->addr : 0);
    if (a[6]) g_put_u32(ds->g, a[6], len - first);
    return 0;
}

static uint32_t unlock_pcm(GuestMem *g, Pcm *p, const uint32_t *a) {
    if (!p) return INVALID;
    for (unsigned i = 1; i <= 3; i += 2) {
        uint32_t len = a[i+1];
        if (len && (len > p->bytes || a[i] - p->addr > p->bytes - len)) return INVALID;
    }
    for (unsigned i = 1; i <= 3; i += 2)
        if (a[i+1]) g_read(g, a[i], p->samples + (a[i] - p->addr), a[i+1]);
    return 0;
}

static int32_t clamp_mb(int32_t value, int32_t upper) {
    return value < -10000 ? -10000 : value > upper ? upper : value;
}

static uint32_t buffer_method(PlayableDsound *ds, Object *o, uint32_t slot,
                              const uint32_t *a) {
    GuestMem *g = ds->g;
    switch (slot) {
    case 3: {
        if (!a[1]) return INVALID;
        uint32_t caps[5] = {20, o->flags, o->pcm ? o->pcm->bytes : 0, 0, 0};
        g_write(g, a[1], caps, sizeof(caps));
        return 0;
    }
    case 4:
        /* No render-ahead in the software mixer. Both cursors point to the
         * next frame that will be read from the host mirror. */
        if (a[1]) g_put_u32(g, a[1], cursor(ds, o));
        if (a[2]) g_put_u32(g, a[2], cursor(ds, o));
        return 0;
    case 5: return get_format(g, o->format, a);
    case 6: return put(g, a[1], o->volume);
    case 7: return put(g, a[1], o->pan);
    case 8: return put(g, a[1], o->frequency);
    case 9: return put(g, a[1], o->playing ? (o->looping ? 5 : 1) : 0);
    case 10: case 20: return 0;
    case 11: return lock_pcm(ds, o, a);
    case 12:
        o->playing = 1;
        o->looping = a[3] & 1;
        ++ds->plays;
        return 0;
    case 13:
        if (!o->pcm || a[1] >= o->pcm->bytes) return INVALID;
        o->phase = (uint64_t)(a[1] / o->format.stride) * ds->rate;
        return 0;
    case 14:
        if (o->pcm || !read_format(g, a[1], &o->format)) return BAD_FORMAT;
        o->frequency = o->format.rate;
        return 0;
    case 15: o->volume = clamp_mb((int32_t)a[1], 0); return 0;
    case 16: o->pan = clamp_mb((int32_t)a[1], 10000); return 0;
    case 17:
        /* Zero restores the original PCM rate. Reject invalid guest DWORDs
         * before they can freeze or alias a looping voice. */
        if (a[1] && (a[1] < MIN_FREQUENCY || a[1] > MAX_FREQUENCY)) return INVALID;
        o->frequency = a[1] ? a[1] : o->format.rate;
        return 0;
    case 18: o->playing = 0; return 0;
    case 19: return unlock_pcm(g, o->pcm, a);
    default: return INVALID;
    }
}

/* Getter and setter groups have identical field order. Cone angles and
 * listener orientation have two output pointers but contiguous input words. */
typedef struct { size_t offset, bytes; } Field;
#define FIELD(T, name) {offsetof(T, name), sizeof(((T *)0)->name)}
static const Field listener_fields[] = {
    {0, sizeof(Listener)}, FIELD(Listener, distance), FIELD(Listener, doppler),
    {offsetof(Listener, front), 2*sizeof(Vec)}, FIELD(Listener, position),
    FIELD(Listener, rolloff), FIELD(Listener, velocity)
};
static const Field source_fields[] = {
    {0, sizeof(Source)}, {offsetof(Source, inside), 8}, FIELD(Source, cone),
    FIELD(Source, cone_volume), FIELD(Source, max_dist), FIELD(Source, min_dist),
    FIELD(Source, mode), FIELD(Source, position), FIELD(Source, velocity)
};
#undef FIELD

static uint32_t spatial_method(PlayableDsound *ds, Object *o, uint32_t slot,
                               const uint32_t *a, uint32_t argc) {
    int listener = !!(o->flags & PRIMARY);
    if (listener && slot == 17) {
        ds->listener = ds->pending;
        for (Object *v = ds->objects; v; v = v->next)
            if (v->refs && v->pcm) v->source = v->pending;
        return 0;
    }
    unsigned setters = listener ? 10 : 12;
    int set = slot >= setters;
    unsigned index = slot - (set ? setters : 3);
    Field field = (listener ? listener_fields : source_fields)[index];
    uint8_t *live = listener ? (uint8_t *)&ds->listener : (uint8_t *)&o->source;
    uint8_t *next = listener ? (uint8_t *)&ds->pending : (uint8_t *)&o->pending;
    size_t n = field.bytes;
    live += field.offset;
    next += field.offset;
    if (!set) {
        if (!a[1] || (argc == 3 && !a[2])) return INVALID;
        if (argc == 3) {
            n /= 2;
            g_write(ds->g, a[2], live+n, n);
        }
        g_write(ds->g, a[1], live, n);
    } else {
        if (a[argc-1] > 1) return INVALID;
        if (!index) {
            if (!a[1] || g_u32(ds->g, a[1]) != n) return INVALID;
            g_read(ds->g, a[1], next, n);
        } else {
            memcpy(next, a+1, n);
        }
        if (!a[argc-1]) memcpy(live, next, n);
    }
    return 0;
}

static uint32_t method(Cpu *c, PlayableRuntime *rt, void *userdata, uint32_t guest,
                       uint32_t slot, const uint32_t *a, uint32_t argc) {
    (void)c;
    PlayableDsound *ds = rt->dsound;
    Object *o = lookup(ds, guest);
    if (!o) return INVALID;
    /* A guest can pass another interface's this pointer to a trampoline.
     * Check the registered class before interpreting its argument layout. */
    enum Kind kind = o->kind;
    if (guest == o->spatial) kind = o->flags & PRIMARY ? LISTENER : SOURCE;
    if (userdata != &ds->classes[kind]) return INVALID;
    if (slot == 0) return query(ds, o, a[1], a[2]);
    if (slot == 1) return ++o->refs;
    if (slot == 2) {
        if (!--o->refs) {
            drop_pcm(ds, o->pcm);
            o->pcm = NULL;
            o->playing = 0;
        }
        return o->refs;
    }
    if (guest == o->spatial) return spatial_method(ds, o, slot, a, argc);
    if (o->kind == DEVICE) return device_method(ds, slot, a);
    return buffer_method(ds, o, slot, a);
}

void playable_dsound_register(PlayableRuntime *rt) {
    static const uint8_t device[] = {3,1,1,4,2,3,3,1,2,2,2};
    static const uint8_t buffer[] = {3,1,1,2,3,4,2,2,2,2,3,8,4,2,2,2,2,2,1,5,1};
    static const uint8_t listener[] = {3,1,1,2,2,2,3,2,2,2,3,3,3,8,5,3,5,1};
    static const uint8_t source[] = {3,1,1,2,3,2,2,2,2,2,2,2,3,4,5,3,3,3,3,5,5};
    PlayableDsound *ds = rt->dsound;
    ds->dispatch = rt->dispatch;
    static const struct {
        const char *name;
        const uint8_t *args;
        uint32_t count;
    } tables[KINDS] = {
        [DEVICE] = {"IDirectSound", device, sizeof(device)},
        [BUFFER] = {"IDirectSoundBuffer", buffer, sizeof(buffer)},
        [LISTENER] = {"IDirectSound3DListener", listener, sizeof(listener)},
        [SOURCE] = {"IDirectSound3DBuffer", source, sizeof(source)}
    };
    for (unsigned i = 0; i < KINDS; ++i)
        ds->classes[i] = playable_com_register_class(rt->dispatch, tables[i].name,
            tables[i].count, tables[i].args, method, &ds->classes[i]);
    playable_iat_register(rt->dispatch, "dsound.dll", "DirectSoundCreate", direct_create);
}

static float dot(Vec a, Vec b) {
    return a.x*b.x + a.y*b.y + a.z*b.z;
}

static void gains(const Listener *l, const Object *o, float *left, float *right) {
    float gain = powf(10, o->volume / 2000.0f);
    float pan = o->pan;
    const Source *s = &o->source;
    /* A primary buffer carries the 3D listener interface, never a 3D source. */
    if (!(o->flags & PRIMARY) && o->spatialized && s->mode != 2) {
        Vec relative = s->position;
        Vec axis = {1,0,0};
        if (s->mode == 0) {
            relative.x -= l->position.x;
            relative.y -= l->position.y;
            relative.z -= l->position.z;
            Vec t = l->top, f = l->front;
            axis = (Vec){t.y*f.z-t.z*f.y, t.z*f.x-t.x*f.z, t.x*f.y-t.y*f.x};
        }
        float dist = sqrtf(dot(relative, relative));
        float min = fmaxf(1e-6f, s->min_dist), max = fmaxf(min, s->max_dist);
        if (dist >= max && (o->flags & MUTE_AT_MAX)) gain = 0;
        float delta = fmaxf(0, fminf(dist, max) - min);
        gain *= min / (min + fmaxf(0, l->rolloff)*delta);
        float norm = dist * sqrtf(dot(axis, axis));
        if (norm > 0) pan += 10000 * dot(relative, axis) / norm;
    }
    pan = fmaxf(-10000, fminf(10000, pan));
    *left = gain * powf(10, -fmaxf(0, pan)/2000);
    *right = gain * powf(10, fminf(0, pan)/2000);
}

static float sample(const Object *o, uint32_t index) {
    const uint8_t *bytes = o->pcm->samples;
    if (o->format.bits == 8) return (bytes[index] - 128) / 128.0f;
    int16_t value;
    memcpy(&value, bytes + 2*index, 2);
    return value / 32768.0f;
}

static void mix_voice(PlayableDsound *ds, Object *o, float *out, uint32_t frames) {
    uint32_t count = o->pcm->bytes / o->format.stride;
    uint64_t end = (uint64_t)count * ds->rate;
    float left, right;
    gains(&ds->listener, o, &left, &right);
    uint32_t channels = o->format.channels;
    for (uint32_t i = 0; i < frames; ++i, out += 2) {
        uint32_t frame = o->phase / ds->rate;
        float t = (float)(o->phase % ds->rate) / ds->rate;
        uint32_t next = frame+1 < count ? frame+1 : o->looping ? 0 : frame;
        uint32_t a = frame*channels, b = next*channels;
        float x = sample(o, a), y = sample(o, b);
        float l = x + (y-x)*t, r = l;
        if (channels == 2) {
            x = sample(o, a+1);
            y = sample(o, b+1);
            r = x + (y-x)*t;
        }
        out[0] += left*l;
        out[1] += right*r;
        o->phase += o->frequency;
        if (o->phase >= end) {
            if (!o->looping) {
                o->phase = 0;
                o->playing = 0;
                break;
            }
            o->phase %= end;
        }
    }
}

uint32_t playable_dsound_mix_f32(PlayableDsound *ds, float *out, uint32_t frames) {
    if (!ds || !out) return 0;
#if SIZE_MAX == UINT32_MAX
    if (frames > SIZE_MAX / (2*sizeof(float))) return 0;
#endif
    memset(out, 0, (size_t)frames*2*sizeof(float));
    float left = 1, right = 1;
    for (Object *o = ds->objects; o; o = o->next) {
        if (o->pcm && o->playing) mix_voice(ds, o, out, frames);
        if (o->refs && (o->flags & PRIMARY)) gains(&ds->listener, o, &left, &right);
    }
    if (ds->stream_buf && ds->stream_count) {
        uint32_t take = ds->stream_count < frames ? ds->stream_count : frames;
        for (uint32_t i = 0; i < take; ++i) {
            uint32_t idx = (ds->stream_head + i) % STREAM_CAP;
            out[2 * i] += ds->stream_buf[2 * idx];
            out[2 * i + 1] += ds->stream_buf[2 * idx + 1];
        }
        ds->stream_head = (ds->stream_head + take) % STREAM_CAP;
        ds->stream_count -= take;
    }
    for (size_t i = 0; i < (size_t)frames*2; i += 2) {
        out[i] = fmaxf(-1, fminf(1, out[i]*left));
        out[i+1] = fmaxf(-1, fminf(1, out[i+1]*right));
    }
    ds->frames += frames;
    return frames;
}

void playable_dsound_clear_stream(PlayableDsound *ds) {
    if (!ds) return;
    ds->stream_head = 0;
    ds->stream_count = 0;
}

void playable_dsound_push_pcm(PlayableDsound *ds, const uint8_t *pcm, uint32_t bytes,
                              uint32_t sample_rate, uint32_t channels, uint32_t bits) {
    if (!ds || !pcm || !bytes || !sample_rate || !(channels == 1 || channels == 2) ||
        !(bits == 8 || bits == 16))
        return;
    if (!ds->stream_buf) {
        ds->stream_buf = calloc((size_t)STREAM_CAP * 2, sizeof(float));
        if (!ds->stream_buf) return;
    }
    uint32_t stride = channels * (bits / 8u);
    uint32_t src_frames = bytes / stride;
    if (!src_frames) return;
    uint32_t dst_frames = (uint32_t)(((uint64_t)src_frames * ds->rate + sample_rate / 2u) / sample_rate);
    if (!dst_frames) return;
    for (uint32_t i = 0; i < dst_frames; ++i) {
        uint64_t pos_num = (uint64_t)i * sample_rate;
        uint32_t sf = (uint32_t)(pos_num / ds->rate);
        if (sf >= src_frames) sf = src_frames - 1u;
        float l = 0.0f, r = 0.0f;
        const uint8_t *p = pcm + (size_t)sf * stride;
        if (bits == 8) {
            l = ((int)p[0] - 128) / 128.0f;
            r = channels == 2 ? ((int)p[1] - 128) / 128.0f : l;
        } else {
            int16_t s0, s1;
            memcpy(&s0, p, 2);
            l = s0 / 32768.0f;
            if (channels == 2) { memcpy(&s1, p + 2, 2); r = s1 / 32768.0f; }
            else r = l;
        }
        if (ds->stream_count >= STREAM_CAP) {
            ds->stream_head = (ds->stream_head + 1u) % STREAM_CAP;
            ds->stream_count--;
        }
        uint32_t tail = (ds->stream_head + ds->stream_count) % STREAM_CAP;
        ds->stream_buf[2 * tail] = l;
        ds->stream_buf[2 * tail + 1] = r;
        ds->stream_count++;
    }
}

void playable_dsound_stats(const PlayableDsound *ds, uint32_t *active, uint32_t *plays,
                           uint32_t *created, uint64_t *frames) {
    if (active) {
        *active = 0;
        for (Object *o = ds->objects; o; o = o->next)
            if (o->pcm && o->playing) ++*active;
        if (ds->stream_count) ++*active;
    }
    if (plays) *plays = ds->plays;
    if (created) *created = ds->created;
    if (frames) *frames = ds->frames;
}
