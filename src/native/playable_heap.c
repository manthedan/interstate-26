#include "playable_core.h"
#include <stdlib.h>

/* All links live outside guest memory. Blocks stay in address order, with
 * a second index by size when free or by exact user pointer when live. */
typedef struct Block Block;
struct Block {
    uint32_t addr, capacity, requested, owner;
    Block *prev, *next;
    Block *link, **back;
};

typedef struct Handle Handle;
struct Handle {
    uint32_t id, limit, used;
    Handle *next;
};

enum { BINS = 32, BUCKETS = 4096 };
struct PlayableHeap {
    GuestMem *g;
    Block *first, *bins[BINS], *live[BUCKETS];
    Handle process;
    uint32_t last_id, count, size, available;
};

static unsigned bin(uint32_t size) {
    return 31u - (unsigned)__builtin_clz(size);
}

static unsigned bucket(uint32_t addr) {
    return ((addr >> 4) * 2654435761u) >> 20;
}

static void insert(Block **head, Block *b) {
    b->link = *head;
    b->back = head;
    if (*head) (*head)->back = &b->link;
    *head = b;
}

static void detach(Block *b) {
    *b->back = b->link;
    if (b->link) b->link->back = b->back;
}

static void recycle(PlayableHeap *h, Block *b) {
    b->owner = 0;
    insert(&h->bins[bin(b->capacity)], b);
}

/* Absorb the adjacent free block. The caller owns the left block. */
static void merge_right(Block *b) {
    Block *right = b->next;
    detach(right);
    b->capacity += right->capacity;
    b->next = right->next;
    if (b->next) b->next->prev = b;
    free(right);
}

static void split(PlayableHeap *h, Block *b, uint32_t capacity) {
    if (b->capacity <= capacity) return;
    Block *tail = calloc(1, sizeof *tail);
    if (!tail) return; /* keep excess capacity on the live allocation */
    tail->addr = b->addr + capacity;
    tail->capacity = b->capacity - capacity;
    b->capacity = capacity;
    tail->prev = b;
    tail->next = b->next;
    b->next = tail;
    if (tail->next) {
        tail->next->prev = tail;
        if (!tail->next->owner) merge_right(tail);
    }
    recycle(h, tail);
}

static Handle *lookup(PlayableHeap *h, uint32_t id) {
    for (Handle *p = &h->process; p; p = p->next)
        if (p->id == id) return p;
    return NULL;
}

static Block *find_block(PlayableHeap *h, uint32_t id, uint32_t addr) {
    for (Block *b = h->live[bucket(addr)]; b; b = b->link)
        if (b->addr == addr && b->owner == id) return b;
    return NULL;
}

PlayableHeap *playable_heap_create_arena(GuestMem *g, uint32_t base, uint32_t size) {
    if (!g || !base || (uint64_t)base + size > (UINT64_C(1) << 32)) return NULL;
    unsigned pad = -base & 15u;
    if (size < pad + 16) return NULL;
    size = (size - pad) & ~15u;
    PlayableHeap *h = calloc(1, sizeof *h);
    if (!h) return NULL;
    h->first = calloc(1, sizeof(Block));
    if (!h->first) { free(h); return NULL; }
    h->g = g;
    h->process.id = h->last_id = 1;
    h->process.limit = size;
    h->first->addr = base + pad;
    h->first->capacity = h->size = h->available = size;
    recycle(h, h->first);
    return h;
}

void playable_heap_destroy_arena(PlayableHeap *h) {
    if (!h) return;
    while (h->first) {
        Block *b = h->first;
        h->first = b->next;
        free(b);
    }
    while (h->process.next) {
        Handle *p = h->process.next;
        h->process.next = p->next;
        free(p);
    }
    free(h);
}

uint32_t playable_heap_process_handle(const PlayableHeap *h) { return h->process.id; }

uint32_t playable_heap_create(PlayableHeap *h, uint32_t flags, uint32_t init, uint32_t max) {
    (void)flags;
    if ((max && init > max) || init > h->size || h->last_id == UINT32_MAX) return 0;
    Handle *p = calloc(1, sizeof *p);
    if (!p) return 0;
    p->id = ++h->last_id;
    p->limit = max ? max : h->size;
    p->next = h->process.next;
    h->process.next = p;
    return p->id;
}

static Block *release(PlayableHeap *h, Handle *p, Block *b) {
    detach(b);
    --h->count;
    h->available += b->capacity;
    p->used -= b->requested;
    if (b->next && !b->next->owner) merge_right(b);
    if (b->prev && !b->prev->owner) {
        Block *left = b->prev;
        detach(left);
        left->capacity += b->capacity;
        left->next = b->next;
        if (left->next) left->next->prev = left;
        free(b);
        b = left;
    }
    recycle(h, b);
    return b->next;
}

int playable_heap_destroy_handle(PlayableHeap *h, uint32_t id) {
    Handle **slot = &h->process.next;
    while (*slot && (*slot)->id != id) slot = &(*slot)->next;
    if (!*slot) return 0;
    Handle *p = *slot;
    for (Block *b = h->first; b; )
        b = b->owner == id ? release(h, p, b) : b->next;
    *slot = p->next;
    free(p);
    return 1;
}

static Block *allocate(PlayableHeap *h, Handle *p, uint32_t size) {
    uint32_t need = (size + 15u) & ~15u;
    if (!need || need > h->available) return NULL;
    for (unsigned i = bin(need); i < BINS; ++i) {
        for (Block *b = h->bins[i]; b; b = b->link) {
            if (b->capacity < need) continue;
            detach(b);
            split(h, b, need);
            b->owner = p->id;
            b->requested = size;
            insert(&h->live[bucket(b->addr)], b);
            ++h->count;
            p->used += size;
            h->available -= b->capacity;
            return b;
        }
    }
    return NULL;
}

uint32_t playable_heap_alloc(PlayableHeap *h, uint32_t id, uint32_t flags, uint32_t size) {
    (void)flags;
    Handle *p = lookup(h, id);
    if (!size) size = 16;
    if (!p || size > p->limit - p->used) return 0;
    Block *b = allocate(h, p, size);
    if (!b) return 0;
    /* Win95 private heaps created via HeapCreate begin on zero-filled pages;
     * zeroing allocations prevents cross-heap stale bytes leaking into structs
     * that omit explicit zero-init on newly created private heaps. */
    g_invalidate(h->g, b->addr, size);
    return b->addr;
}

uint32_t playable_heap_realloc(PlayableHeap *h, uint32_t id, uint32_t flags,
                               uint32_t ptr, uint32_t size) {
    if (!ptr) return playable_heap_alloc(h, id, flags, size);
    Block *b = find_block(h, id, ptr);
    if (!b) return 0;
    Handle *p = lookup(h, id);
    if (!size) size = 16;
    uint32_t old = b->requested, need = (size + 15u) & ~15u;
    if (!need || size > p->limit - (p->used - old)) return 0;
    if (need <= b->capacity || (b->next && !b->next->owner &&
                                need - b->capacity <= b->next->capacity)) {
        h->available += b->capacity;
        if (need > b->capacity) merge_right(b);
        split(h, b, need);
        h->available -= b->capacity;
        p->used = p->used - old + size;
        b->requested = size;
    } else {
        if (flags & 0x10u) return 0; /* HEAP_REALLOC_IN_PLACE_ONLY */
        Block *dest = allocate(h, p, size);
        if (!dest) return 0;
        uint8_t buf[4096];
        for (uint32_t i = 0; i < old; ) {
            uint32_t n = old - i < sizeof buf ? old - i : sizeof buf;
            g_read(h->g, ptr + i, buf, n);
            g_write(h->g, dest->addr + i, buf, n);
            i += n;
        }
        release(h, p, b);
        ptr = dest->addr;
    }
    if (size > old)
        g_invalidate(h->g, ptr + old, size - old);
    return ptr;
}

int playable_heap_free(PlayableHeap *h, uint32_t id, uint32_t flags, uint32_t ptr) {
    (void)flags;
    Block *b = find_block(h, id, ptr);
    if (!b) return 0;
    release(h, lookup(h, id), b);
    return 1;
}

uint32_t playable_heap_size(PlayableHeap *h, uint32_t id, uint32_t flags, uint32_t ptr) {
    (void)flags;
    Block *b = find_block(h, id, ptr);
    return b ? b->requested : UINT32_MAX;
}

uint32_t playable_heap_compact(PlayableHeap *h, uint32_t id, uint32_t flags) {
    (void)flags;
    Handle *p = lookup(h, id);
    if (!p) return 0;
    uint32_t largest = 0;
    for (int i = BINS - 1; i >= 0 && !largest; --i)
        for (Block *b = h->bins[i]; b; b = b->link)
            if (b->capacity > largest) largest = b->capacity;
    return largest < p->limit - p->used ? largest : p->limit - p->used;
}

void playable_heap_stats(const PlayableHeap *h, uint32_t *blocks, uint32_t *live, uint32_t *avail) {
    if (blocks) *blocks = h->count;
    if (live) *live = h->size - h->available; /* includes alignment padding */
    if (avail) *avail = h->available;
}

/* A zero allocation base denotes a free page. Otherwise zero protection
 * denotes a reserved page. Keep the original protection across decommits. */
enum { PAGE = 4096 };
typedef struct {
    uint32_t base, initial, protect;
} Page;

struct PlayableVirtual {
    GuestMem *g;
    uint32_t base, count;
    Page pages[];
};

PlayableVirtual *playable_virtual_create(GuestMem *g, uint32_t base, uint32_t size) {
    if (!g || !base || !size || (base | size) % PAGE ||
        (uint64_t)base + size > (UINT64_C(1) << 32)) return NULL;
    PlayableVirtual *v = calloc(1, sizeof *v + size / PAGE * sizeof(Page));
    if (v) {
        v->g = g;
        v->base = base;
        v->count = size / PAGE;
    }
    return v;
}

void playable_virtual_destroy(PlayableVirtual *v) { free(v); }

static uint32_t address(PlayableVirtual *v, uint32_t i) {
    return v->base + i * PAGE;
}

/* Return exclusive page bounds, including both partial pages. */
static int page_range(PlayableVirtual *v, uint32_t addr, uint32_t size,
                      uint32_t *first, uint32_t *end) {
    if (!size || addr < v->base) return 0;
    uint64_t limit = (uint64_t)(addr - v->base) + size;
    if (limit > (uint64_t)v->count * PAGE) return 0;
    *first = (addr - v->base) / PAGE;
    *end = (uint32_t)((limit + PAGE - 1) / PAGE);
    return 1;
}

static int same_reservation(PlayableVirtual *v, uint32_t first, uint32_t end, int committed) {
    uint32_t base = v->pages[first].base;
    if (!base) return 0;
    for (uint32_t i = first; i < end; ++i)
        if (v->pages[i].base != base || (committed && !v->pages[i].protect)) return 0;
    return 1;
}

uint32_t playable_virtual_alloc(PlayableVirtual *v, uint32_t addr, uint32_t size,
                                uint32_t type, uint32_t protect) {
    int reserve = !!(type & PLAYABLE_MEM_RESERVE), commit = !!(type & PLAYABLE_MEM_COMMIT);
    uint32_t first, end;
    if ((!reserve && !commit) || !protect || !size) return 0;
    if (!addr) {
        uint32_t need = (size - 1) / PAGE + 1, run = 0;
        for (end = 0; end < v->count && run < need; ++end)
            run = v->pages[end].base ? 0 : run + 1;
        if (run < need) return 0;
        first = end - need;
        reserve = 1;
    } else if (!page_range(v, addr, size, &first, &end)) return 0;

    if (reserve) {
        for (uint32_t i = first; i < end; ++i)
            if (v->pages[i].base) return 0;
    } else if (!same_reservation(v, first, end, 0)) return 0;

    uint32_t start = address(v, first);
    for (uint32_t i = first; i < end; ++i) {
        Page *page = &v->pages[i];
        if (reserve) *page = (Page){start, protect, 0};
        if (commit && !page->protect) {
            g_invalidate(v->g, address(v, i), PAGE);
            page->protect = protect;
        }
    }
    return start;
}

int playable_virtual_free(PlayableVirtual *v, uint32_t addr, uint32_t size, uint32_t type) {
    uint32_t first, end;
    if (!page_range(v, addr, size ? size : 1, &first, &end)) return 0;
    if (type != PLAYABLE_MEM_RELEASE && type != PLAYABLE_MEM_DECOMMIT) return 0;
    if (type == PLAYABLE_MEM_RELEASE && size) return 0;
    if (!size) {
        if (v->pages[first].base != addr) return 0;
        while (end < v->count && v->pages[end].base == addr) ++end;
    }
    if (!same_reservation(v, first, end, 0)) return 0;
    g_invalidate(v->g, address(v, first), (end - first) * PAGE);
    for (uint32_t i = first; i < end; ++i) {
        if (type == PLAYABLE_MEM_RELEASE) v->pages[i] = (Page){0};
        else v->pages[i].protect = 0;
    }
    return 1;
}

int playable_virtual_protect(PlayableVirtual *v, uint32_t addr, uint32_t size,
                             uint32_t protect, uint32_t *old) {
    uint32_t first, end;
    if (!old || !protect || !page_range(v, addr, size, &first, &end) ||
        !same_reservation(v, first, end, 1)) return 0;
    *old = v->pages[first].protect;
    for (uint32_t i = first; i < end; ++i) v->pages[i].protect = protect;
    return 1;
}

uint32_t playable_virtual_query(PlayableVirtual *v, uint32_t addr, uint32_t mbi) {
    uint32_t first, end;
    if (!mbi || mbi > UINT32_MAX - 27 || !page_range(v, addr, 1, &first, &end)) return 0;
    Page p = v->pages[first];
    while (end < v->count && v->pages[end].base == p.base &&
           v->pages[end].protect == p.protect) ++end;
    uint32_t state = !p.base ? PLAYABLE_MEM_FREE :
                     p.protect ? PLAYABLE_MEM_COMMIT : PLAYABLE_MEM_RESERVE;
    uint32_t fields[7] = {address(v, first), p.base, p.initial, (end - first) * PAGE,
                          state, p.protect, p.base ? PLAYABLE_MEM_PRIVATE : 0};
    g_write(v->g, mbi, fields, sizeof fields);
    return sizeof fields;
}
