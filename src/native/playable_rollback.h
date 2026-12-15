#ifndef I76_PLAYABLE_ROLLBACK_H
#define I76_PLAYABLE_ROLLBACK_H
#include "playable_core.h"

typedef struct PlayableRollback PlayableRollback;
typedef struct PlayableRollbackStats {
    uint32_t saved_slots, oldest_tick, newest_tick, total_stored_chunks;
    uint64_t bytes_used, save_count, restore_count;
    uint32_t last_dirty_chunks;
    double last_save_us, last_restore_us;
} PlayableRollbackStats;

/* Zero selects 16 slots. Values above 32 are rejected. Operations return
 * one on success, zero on failure. Pause guest execution during each call. */
PlayableRollback *playable_rollback_create(uint32_t max_slots, uint32_t max_extra_bytes);
void playable_rollback_destroy(PlayableRollback *rb);
void playable_rollback_reset(PlayableRollback *rb);
/* Resaving a tick replaces that slot and drops the abandoned future.
 * Restore alone is non-destructive. Save in simulation order. */
int playable_rollback_save(PlayableRollback *rb, uint32_t tick, const GuestMem *g,
                           const Cpu *cpu, const void *extra, uint32_t extra_len);
/* Pass both outputs NULL to skip the blob. Otherwise supply capacity in
 * *extra_len_io. A short buffer returns zero and reports the required size. */
int playable_rollback_restore(PlayableRollback *rb, uint32_t tick, GuestMem *g,
                              Cpu *cpu, void *extra_out, uint32_t *extra_len_io);
/* Retain tick and later slots, releasing all older history. */
int playable_rollback_rebase(PlayableRollback *rb, uint32_t tick);
uint64_t playable_rollback_hash(const GuestMem *g, const Cpu *cpu);
void playable_rollback_stats(const PlayableRollback *rb, PlayableRollbackStats *out);
#endif
