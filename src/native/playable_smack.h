#ifndef I76_PLAYABLE_SMACK_H
#define I76_PLAYABLE_SMACK_H
/* LGPL libsmacker decodes into guest Smack/SmackBuf layouts at RAD binary offsets. */
#include "playable_dispatch.h"
#include <stdint.h>

PlayableSmack *playable_smack_create(PlayableRuntime *rt);
void playable_smack_destroy(PlayableSmack *sm);

void playable_smack_register(PlayableRuntime *rt);

void playable_smack_stats(
    const PlayableSmack *sm,
    uint32_t *opens,
    uint32_t *frames_decoded,
    uint32_t *blits,
    uint64_t *audio_bytes_pushed);

/* Active Smacker movie basename/path while open, or "" when idle. */
const char *playable_smack_active_name(const PlayableSmack *sm);

#endif /* I76_PLAYABLE_SMACK_H */
