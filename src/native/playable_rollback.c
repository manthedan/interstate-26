#include "playable_rollback.h"
#include <stdlib.h>
#include <time.h>
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif
#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#endif

enum { SIZE = PLAYABLE_MEM_CHUNK_SIZE, COUNT = PLAYABLE_MEM_CHUNKS };
static const uint8_t zero[SIZE];

static double now_us(void) {
#ifdef __EMSCRIPTEN__
    return emscripten_get_now() * 1000;
#else
    struct timespec t;
    timespec_get(&t, TIME_UTC);
    return (double)t.tv_sec * 1e6 + t.tv_nsec / 1000.0;
#endif
}

/* Each slot has a sorted directory of allocated addresses. Absent entries
 * represent holes, NULL images represent allocated zeros. Immutable images
 * are shared with the base or last delta. Consequently a rebase only drops
 * references and never has to reconstruct or copy surviving pages. */
typedef struct Image {
    uint64_t refs;
    uint8_t bytes[SIZE];
} Image;
typedef struct Entry {
    uint32_t index;
    Image *image;
} Entry;
typedef struct Slot {
    Cpu cpu;
    uint32_t tick, low, scratch, count, len;
    uint64_t end;
    void *extra;
    Entry *entries;
} Slot;

struct PlayableRollback {
    uint32_t capacity, max_extra;
    PlayableRollbackStats stats;
    Slot slots[32];
};

static void release(PlayableRollback *rb, Slot *s) {
    for (uint32_t i = 0; i < s->count; ++i) {
        Image *p = s->entries[i].image;
        if (p && !--p->refs) {
            free(p);
            --rb->stats.total_stored_chunks;
        }
    }
    free(s->entries);
    free(s->extra);
}

PlayableRollback *playable_rollback_create(uint32_t slots, uint32_t extra) {
    if (slots > 32) return NULL;
    PlayableRollback *rb = calloc(1, sizeof(*rb));
    if (rb) {
        rb->capacity = slots ? slots : 16;
        rb->max_extra = extra;
    }
    return rb;
}

void playable_rollback_reset(PlayableRollback *rb) {
    if (!rb) return;
    for (uint32_t i = 0; i < rb->stats.saved_slots; ++i) release(rb, &rb->slots[i]);
    rb->stats = (PlayableRollbackStats){0};
}

void playable_rollback_destroy(PlayableRollback *rb) {
    playable_rollback_reset(rb);
    free(rb);
}

static uint32_t find(const PlayableRollback *rb, uint32_t tick) {
    uint32_t i = 0;
    while (i < rb->stats.saved_slots && rb->slots[i].tick != tick) ++i;
    return i;
}

int playable_rollback_rebase(PlayableRollback *rb, uint32_t tick) {
    if (!rb) return 0;
    uint32_t n = find(rb, tick);
    if (n == rb->stats.saved_slots) return 0;
    for (uint32_t i = 0; i < n; ++i) release(rb, &rb->slots[i]);
    rb->stats.saved_slots -= n;
    memmove(rb->slots, rb->slots + n, rb->stats.saved_slots * sizeof(Slot));
    return 1;
}

/* Alternate traversal direction so the most recently scanned pages can
 * be reused while still hot. Directories stay sorted in address order. */
typedef struct Scan {
    const Slot *slot;
    int pos, step;
} Scan;

static Scan begin(const Slot *s, int step) {
    return (Scan){s, step > 0 ? 0 : (int)s->count-1, step};
}

static const Entry *lookup(Scan *scan, uint32_t index) {
    while ((uint32_t)scan->pos < scan->slot->count) {
        const Entry *e = &scan->slot->entries[scan->pos];
        if (e->index == index) return e;
        if ((int)e->index * scan->step > (int)index * scan->step) break;
        scan->pos += scan->step;
    }
    return NULL;
}

static const uint8_t *data(const Entry *e) {
    return e->image ? e->image->bytes : zero;
}

static int equal(const uint8_t *a, const uint8_t *b) {
#if defined(__wasm_simd128__)
    for (size_t i = 0; i < SIZE; i += 128) {
        v128_t diff = wasm_i32x4_splat(0);
        for (size_t j = i; j < i + 128; j += 16)
            diff = wasm_v128_or(diff, wasm_v128_xor(wasm_v128_load(a+j), wasm_v128_load(b+j)));
        if (wasm_v128_any_true(diff)) return 0;
    }
    return 1;
#elif defined(__EMSCRIPTEN__)
    /* Avoid a byte-at-a-time libc loop. memcpy permits unaligned loads
     * without aliasing guest floats as integer objects. */
    for (size_t i = 0; i < SIZE; i += 32) {
        uint64_t x[4], y[4];
        memcpy(x, a + i, sizeof x);
        memcpy(y, b + i, sizeof y);
        if ((x[0]^y[0]) | (x[1]^y[1]) | (x[2]^y[2]) | (x[3]^y[3])) return 0;
    }
    return 1;
#else
    return !memcmp(a, b, SIZE);
#endif
}

int playable_rollback_save(PlayableRollback *rb, uint32_t tick, const GuestMem *g,
                           const Cpu *cpu, const void *extra, uint32_t len) {
    double start = now_us();
    if (!rb || !g || !g->chunks || !cpu || len > rb->max_extra || (len && !extra)) return 0;
    Slot s = {.tick = tick, .low = g->stack_low, .scratch = g->stack_scratch_end,
              .end = g->stack_end, .len = len};
    memcpy(&s.cpu, cpu, sizeof(*cpu));
    if (len) {
        s.extra = malloc(len);
        if (!s.extra) return 0;
        memcpy(s.extra, extra, len);
    }
    uint32_t count = 0;
    for (uint32_t i = 0; i < COUNT; ++i) count += !!g->chunks[i];
    s.entries = calloc(count, sizeof(Entry));
    if (count && !s.entries) goto fail;

    PlayableRollbackStats *stats = &rb->stats;
    uint32_t n = stats->saved_slots, dirty = 0;
    const Slot *base = &rb->slots[0];
    int step = (stats->save_count & 1) ? -1 : 1;
    Scan first = begin(base, step), previous = begin(&rb->slots[n ? n-1 : 0], step);
    s.count = count;
    int pos = step > 0 ? 0 : (int)count-1;
    for (int i = step > 0 ? 0 : COUNT-1; (unsigned)i < COUNT; i += step) {
        const uint8_t *src = g->chunks[i];
        if (!src) continue;
        Entry *e = &s.entries[pos];
        pos += step;
        e->index = i;
        const Entry *b = n ? lookup(&first, i) : NULL;
        if (b && equal(src, data(b))) {
            e->image = b->image;
        } else {
            ++dirty;
            const Entry *last = n > 1 ? lookup(&previous, i) : NULL;
            if (last && (!b || last->image != b->image) && equal(src, data(last))) {
                e->image = last->image;
            } else if (!equal(src, zero)) {
                e->image = malloc(sizeof(Image));
                if (!e->image) goto fail;
                ++stats->total_stored_chunks;
                e->image->refs = 0;
                memcpy(e->image->bytes, src, SIZE);
            }
        }
        if (e->image) ++e->image->refs;
    }
    if (n) {
        for (uint32_t j = 0; j < base->count; ++j)
            dirty += !g->chunks[base->entries[j].index];
    }
    /* Commit only after the complete snapshot is owned. */
    uint32_t keep = find(rb, tick);
    while (stats->saved_slots > keep) release(rb, &rb->slots[--stats->saved_slots]);
    if (stats->saved_slots == rb->capacity) {
        release(rb, rb->slots);
        --stats->saved_slots;
        memmove(rb->slots, rb->slots + 1, stats->saved_slots * sizeof(Slot));
    }
    memcpy(&rb->slots[stats->saved_slots++], &s, sizeof s);
    ++stats->save_count;
    stats->last_dirty_chunks = dirty;
    stats->last_save_us = now_us() - start;
    return 1;
fail:
    release(rb, &s);
    return 0;
}

int playable_rollback_restore(PlayableRollback *rb, uint32_t tick, GuestMem *g,
                              Cpu *cpu, void *out, uint32_t *len) {
    double start = now_us();
    if (!rb || !g || !g->chunks || !cpu || (out && !len)) return 0;
    uint32_t k = find(rb, tick);
    if (k == rb->stats.saved_slots) return 0;
    const Slot *s = &rb->slots[k];
    if (len) {
        uint32_t cap = *len;
        *len = s->len;
        if (s->len && (!out || cap < s->len)) return 0;
    }

    /* Stage missing allocations before mutating any guest bytes. */
    uint32_t *added = NULL, count = 0;
    for (uint32_t j = 0; j < s->count; ++j) {
        uint32_t i = s->entries[j].index;
        if (g->chunks[i]) continue;
        if (!added) added = malloc(s->count * sizeof(*added));
        if (!added || !g_ensure_chunk(g, i)) {
            while (count) {
                uint32_t a = added[--count];
                free(g->chunks[a]);
                g->chunks[a] = NULL;
            }
            free(added);
            return 0;
        }
        added[count++] = i;
    }
    free(added);
    int step = (rb->stats.restore_count & 1) ? -1 : 1;
    Scan scan = begin(s, step);
    for (int i = step > 0 ? 0 : COUNT-1; (unsigned)i < COUNT; i += step) {
        uint8_t *dst = g->chunks[i];
        if (!dst) continue;
        const Entry *e = lookup(&scan, i);
        if (!e) {
            free(dst);
            g->chunks[i] = NULL;
        } else if (!equal(dst, data(e))) memcpy(dst, data(e), SIZE);
    }
    g->stack_low = s->low;
    g->stack_scratch_end = s->scratch;
    g->stack_end = s->end;
    NativeCall *call = cpu->call;
    memcpy(cpu, &s->cpu, sizeof(*cpu));
    cpu->call = call;
    if (out && s->len) memcpy(out, s->extra, s->len);
    ++rb->stats.restore_count;
    rb->stats.last_restore_us = now_us() - start;
    return 1;
}

/* Word-wise FNV-1a with SplitMix64 finalization of each input word so
 * paired sign-bit flips cannot cancel. Little-endian playable targets only.
 * Hash address tags
 * even for zero chunks. Split the CPU at ABI-dependent alignment gaps. */
static uint64_t hash_words(uint64_t h, const void *p, size_t len) {
    const uint8_t *bytes = p;
    const uint64_t prime = UINT64_C(1099511628211);
    while (len >= 8) {
        uint64_t word;
        memcpy(&word, bytes, 8);
        word = (word ^ (word >> 30)) * UINT64_C(0xbf58476d1ce4e5b9);
        word = (word ^ (word >> 27)) * UINT64_C(0x94d049bb133111eb);
        h = (h ^ word ^ (word >> 31)) * prime;
        bytes += 8;
        len -= 8;
    }
    while (len--) h = (h ^ *bytes++) * prime;
    return h;
}

uint64_t playable_rollback_hash(const GuestMem *g, const Cpu *cpu) {
    uint64_t h = UINT64_C(14695981039346656037);
    if (!g || !g->chunks || !cpu) return 0;
    for (uint32_t i = 0; i < COUNT; ++i) {
        if (!g->chunks[i]) continue;
        h = hash_words(h, &i, sizeof i);
        h = hash_words(h, g->chunks[i], SIZE);
    }
    h = hash_words(h, &cpu->flags_defined,
                   offsetof(Cpu, steps) + sizeof(cpu->steps) - offsetof(Cpu, flags_defined));
    h = hash_words(h, cpu->st, sizeof(cpu->st));
    return hash_words(h, &cpu->fip, offsetof(Cpu, fos) + sizeof(cpu->fos) - offsetof(Cpu, fip));
}

void playable_rollback_stats(const PlayableRollback *rb, PlayableRollbackStats *out) {
    if (!out) return;
    *out = rb ? rb->stats : (PlayableRollbackStats){0};
    if (!rb) return;
    out->bytes_used = sizeof(*rb) + (uint64_t)out->total_stored_chunks * sizeof(Image);
    if (out->saved_slots) {
        out->oldest_tick = rb->slots[0].tick;
        out->newest_tick = rb->slots[out->saved_slots-1].tick;
    }
    for (uint32_t i = 0; i < out->saved_slots; ++i)
        out->bytes_used += rb->slots[i].count * sizeof(Entry) + rb->slots[i].len;
}
