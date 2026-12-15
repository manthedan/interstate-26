#include "guest_mem.h"
#include <stdlib.h>

void g_init(GuestMem *m) {
    *m = (GuestMem){0};
    m->chunks = calloc(PLAYABLE_MEM_CHUNKS, sizeof(uint8_t *));
    if (!m->chunks) abort();
}

void g_destroy(GuestMem *m) {
    if (m->chunks) {
        for (unsigned i = 0; i < PLAYABLE_MEM_CHUNKS; ++i) free(m->chunks[i]);
        free(m->chunks);
    }
    *m = (GuestMem){0};
}

uint8_t *g_ensure_chunk(GuestMem *m, uint32_t index) {
    if (index >= PLAYABLE_MEM_CHUNKS) return NULL;
    uint8_t **slot = &m->chunks[index];
    if (!*slot) *slot = calloc(PLAYABLE_MEM_CHUNK_SIZE, 1);
    return *slot;
}

uint8_t *g_host_ptr(GuestMem *m, uint32_t a, size_t n) {
    unsigned offset = a & PLAYABLE_MEM_CHUNK_MASK;
    if (n > PLAYABLE_MEM_CHUNK_SIZE - offset) return NULL;
    uint8_t *chunk = g_ensure_chunk(m, a >> PLAYABLE_MEM_CHUNK_SHIFT);
    return chunk ? chunk + offset : NULL;
}

/* Count down the host length independently of the wrapping guest address. */
static size_t span(uint32_t a, size_t n) {
    size_t room = PLAYABLE_MEM_CHUNK_SIZE - (a & PLAYABLE_MEM_CHUNK_MASK);
    return n < room ? n : room;
}

void g_read(GuestMem *m, uint32_t a, void *p, size_t n) {
    uint8_t *out = p;
    while (n) {
        size_t k = span(a, n);
        uint8_t *chunk = m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT];
        if (chunk) memcpy(out, chunk + (a & PLAYABLE_MEM_CHUNK_MASK), k);
        else if (m->scratch_read) m->scratch_read(a, out, k);
        else memset(out, 0, k);
        a += (uint32_t)k;
        out += k;
        n -= k;
    }
}

void g_write(GuestMem *m, uint32_t a, const void *p, size_t n) {
    const uint8_t *in = p;
    while (n) {
        size_t k = span(a, n);
        uint8_t *dst = g_host_ptr(m, a, k);
        if (!dst) abort();
        memcpy(dst, in, k);
        a += (uint32_t)k;
        in += k;
        n -= k;
    }
}

void g_seed(GuestMem *m, uint32_t a, const void *p, size_t n) {
    g_write(m, a, p, n);
}

int g_valid(GuestMem *m, uint32_t a) {
    return m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT] != NULL;
}

void g_invalidate(GuestMem *m, uint32_t a, size_t n) {
    while (n) {
        size_t k = span(a, n);
        uint8_t *chunk = m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT];
        if (chunk) memset(chunk + (a & PLAYABLE_MEM_CHUNK_MASK), 0, k);
        a += (uint32_t)k;
        n -= k;
    }
}

void g_stack_bounds(GuestMem *m, uint32_t low, uint64_t end) {
    m->stack_low = m->stack_scratch_end = low;
    m->stack_end = end;
}

void g_external_return(GuestMem *m, uint32_t esp) {
    /* Retain real stack contents across calls, just record the high water mark. */
    if (esp > m->stack_scratch_end && esp <= m->stack_end) m->stack_scratch_end = esp;
}

int g_stack_scratch(GuestMem *m, uint32_t a) {
    return a >= m->stack_low && a < m->stack_scratch_end && !g_valid(m, a);
}

/* No write history in the playable ABI. */
int g_written(GuestMem *m, uint32_t a) { (void)m; (void)a; return 0; }
size_t g_write_count(GuestMem *m) { (void)m; return 0; }
size_t g_valid_write_count(GuestMem *m) { (void)m; return 0; }
