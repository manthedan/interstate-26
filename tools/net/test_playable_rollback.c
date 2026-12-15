#include "playable_rollback.h"
#include <assert.h>
#include <inttypes.h>
#include <stdlib.h>

enum { N = 320, SIZE = PLAYABLE_MEM_CHUNK_SIZE, T = 12 };
static uint32_t random_word(void) {
    static uint32_t seed = 123;
    seed = seed * 1664525u + 1013904223u;
    return seed;
}

static void compare(const void *a, const void *b, size_t n) {
    assert(memcmp(a, b, n) == 0);
}

static void check_memory(const GuestMem *g, const GuestMem *expected) {
    for (unsigned i = 0; i < PLAYABLE_MEM_CHUNKS; ++i) {
        assert(!!g->chunks[i] == !!expected->chunks[i]);
        if (g->chunks[i]) compare(g->chunks[i], expected->chunks[i], SIZE);
    }
    assert(g->stack_low == expected->stack_low && g->stack_end == expected->stack_end &&
           g->stack_scratch_end == expected->stack_scratch_end);
}

static void test_sparse(void) {
    PlayableRollback *rb = playable_rollback_create(32, 0);
    GuestMem g;
    Cpu cpu = {0};
    PlayableRollbackStats stats;
    g_init(&g);
    assert(rb && playable_rollback_save(rb, 0, &g, &cpu, NULL, 0));
    uint64_t empty = playable_rollback_hash(&g, &cpu);
    uint8_t *p = g_ensure_chunk(&g, 65535);
    assert(p && playable_rollback_hash(&g, &cpu) != empty);
    assert(playable_rollback_save(rb, 1, &g, &cpu, NULL, 0));
    playable_rollback_stats(rb, &stats);
    assert(stats.last_dirty_chunks == 1 && stats.total_stored_chunks == 0);
    p[SIZE-1] = 42;
    for (unsigned t = 2; t < 32; ++t) assert(playable_rollback_save(rb, t, &g, &cpu, NULL, 0));
    playable_rollback_stats(rb, &stats);
    assert(stats.saved_slots == 32 && stats.total_stored_chunks == 1);
    assert(playable_rollback_restore(rb, 0, &g, &cpu, NULL, NULL));
    assert(!g.chunks[65535]);
    assert(playable_rollback_restore(rb, 1, &g, &cpu, NULL, NULL));
    assert(g.chunks[65535] && !g.chunks[65535][SIZE-1]);
    assert(playable_rollback_restore(rb, 31, &g, &cpu, NULL, NULL));
    assert(g.chunks[65535][SIZE-1] == 42);
    assert(playable_rollback_rebase(rb, 31));
    assert(playable_rollback_save(rb, 32, &g, &cpu, NULL, 0));
    playable_rollback_stats(rb, &stats);
    assert(stats.last_dirty_chunks == 0 && stats.total_stored_chunks == 1);
    playable_rollback_destroy(rb);
    g_destroy(&g);
}

int main(void) {
    test_sparse();
    GuestMem g, expected;
    g_init(&g);
    g_init(&expected);
    NativeCall live = {.g = &g}, old = {.g = &g};
    Cpu cpu = {.call = &old}, saved;
    uint32_t extra[5], blob[5];
    uint64_t hashes[24];
    PlayableRollbackStats stats;
    PlayableRollback *rb = playable_rollback_create(0, sizeof extra);
    assert(rb && !playable_rollback_create(33, 0));
    for (unsigned i = 0; i < N; ++i) {
        uint8_t *p = g_ensure_chunk(&g, i);
        for (unsigned j = 0; j < SIZE; j += 4) {
            uint32_t v = random_word();
            memcpy(p+j, &v, 4);
        }
    }
    assert(g_ensure_chunk(&g, 65535));
    double save = 0, restore = 0, cold = 0;
    for (unsigned tick = 0; tick < 24; ++tick) {
        for (unsigned j = 0; j < 6; ++j) {
            uint32_t address = random_word() % (N * SIZE - 4);
            uint32_t v = random_word();
            g_write(&g, address, &v, sizeof v);
        }
        if (tick == T+1) {
            free(g.chunks[65535]);
            g.chunks[65535] = NULL;
            free(g.chunks[271]);
            g.chunks[271] = NULL;
            g_ensure_chunk(&g, 501)[1] = 123;
            assert(g_ensure_chunk(&g, 502));
            memset(g.chunks[0], 0, SIZE);
        }
        g_stack_bounds(&g, 100 + tick, UINT64_C(1)<<32);
        g_external_return(&g, 500 + tick);
        cpu.r[tick % 8] = random_word();
        cpu.flags = random_word();
        cpu.st[tick % 8] = tick * -1.125;
        cpu.top = tick % 8;
        cpu.fos = tick;
        for (unsigned j = 0; j < 5; ++j) extra[j] = random_word();
        assert(playable_rollback_save(rb, tick, &g, &cpu, extra, sizeof extra));
        playable_rollback_stats(rb, &stats);
        if (tick) save += stats.last_save_us;
        else cold = stats.last_save_us;
        hashes[tick] = playable_rollback_hash(&g, &cpu);
        if (tick == T) {
            memcpy(&saved, &cpu, sizeof cpu);
            memcpy(blob, extra, sizeof extra);
            expected.stack_low = g.stack_low;
            expected.stack_end = g.stack_end;
            expected.stack_scratch_end = g.stack_scratch_end;
            for (unsigned i = 0; i < PLAYABLE_MEM_CHUNKS; ++i)
                if (g.chunks[i]) memcpy(g_ensure_chunk(&expected, i), g.chunks[i], SIZE);
        }
    }
    assert(stats.saved_slots == 16 && stats.oldest_tick == 8 && stats.newest_tick == 23);
    assert(stats.total_stored_chunks < N + 16 * 10 && stats.save_count == 24);
    assert(!playable_rollback_restore(rb, 7, &g, &cpu, NULL, NULL));
    assert(!playable_rollback_save(rb, 24, &g, &cpu, extra, sizeof extra + 1));
    uint32_t len = 1;
    cpu.call = &live;
    assert(!playable_rollback_restore(rb, T, &g, &cpu, extra, &len));
    assert(len == sizeof extra && playable_rollback_hash(&g, &cpu) == hashes[23]);
    assert(playable_rollback_restore(rb, T, &g, &cpu, extra, &len));
    saved.call = &live;
    compare(&cpu, &saved, sizeof cpu);
    compare(extra, blob, sizeof extra);
    check_memory(&g, &expected);
    assert(hashes[T] == playable_rollback_hash(&g, &cpu));
    /* Same fixture on native and wasm32, despite different CPU padding. */
    assert(hashes[T] == UINT64_C(0x0bc82b58fbf523b7));
    assert(!playable_rollback_rebase(rb, 7));
    assert(playable_rollback_rebase(rb, T));
    assert(!playable_rollback_restore(rb, T-1, &g, &cpu, NULL, NULL));
    for (unsigned i = T; i < 24; ++i) {
        assert(playable_rollback_restore(rb, i, &g, &cpu, NULL, NULL));
        playable_rollback_stats(rb, &stats);
        restore += stats.last_restore_us;
        assert(playable_rollback_hash(&g, &cpu) == hashes[i]);
    }
    assert(stats.restore_count == 13 && stats.saved_slots == 12 && stats.oldest_tick == T);
    printf("20 MiB tick %u hash %016" PRIx64 ", %u images, %" PRIu64 " bytes after rebase\n"
           "cold %.3f ms, mean incremental save %.3f ms, mean restore %.3f ms\n",
           T, hashes[T], stats.total_stored_chunks, stats.bytes_used,
           cold/1000, save/23000, restore/12000);
    assert(playable_rollback_save(rb, T+1, &g, &cpu, NULL, 0));
    playable_rollback_stats(rb, &stats);
    assert(stats.saved_slots == 2 && stats.newest_tick == T+1);
    playable_rollback_reset(rb);
    playable_rollback_stats(rb, &stats);
    assert(!stats.saved_slots && !stats.total_stored_chunks && !stats.save_count);
    /* Sustained rollback workload, excluding initial allocation and the
     * full-memory hash between ticks used by the correctness checks above. */
    for (unsigned i = 256; i < PLAYABLE_MEM_CHUNKS; ++i) {
        free(g.chunks[i]);
        g.chunks[i] = NULL;
    }
    save = restore = 0;
    for (unsigned t = 0; t <= 100; ++t) {
        uint32_t word = random_word();
        g_write(&g, random_word() % (256 * SIZE - 4), &word, 4);
        assert(playable_rollback_save(rb, t, &g, &cpu, NULL, 0));
        if (!t) continue;
        playable_rollback_stats(rb, &stats);
        save += stats.last_save_us;
    }
    for (unsigned t = 0; t < 100; ++t) {
        assert(playable_rollback_restore(rb, 100-t%16, &g, &cpu, NULL, NULL));
        playable_rollback_stats(rb, &stats);
        restore += stats.last_restore_us;
    }
    printf("16 MiB sustained mean save %.3f ms, restore %.3f ms (100 iterations)\n",
           save/100000, restore/100000);
    playable_rollback_destroy(rb);
    g_destroy(&expected);
    g_destroy(&g);
    return 0;
}
