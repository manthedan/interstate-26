#ifndef I76_PLAYABLE_MCI_H
#define I76_PLAYABLE_MCI_H
/* MCI track 1 is data. Audio runs from 2 through 11 (Nitro) or 17 (Base). */
#include "playable_dispatch.h"
#include <stdint.h>

typedef enum PlayableMusicCmd {
    PLAYABLE_MUSIC_PLAY = 1,
    PLAYABLE_MUSIC_STOP = 2,
    PLAYABLE_MUSIC_PAUSE = 3,
    PLAYABLE_MUSIC_RESUME = 4,
    PLAYABLE_MUSIC_VOLUME = 5,
} PlayableMusicCmd;

typedef void (*PlayableMusicCb)(
    void *user, PlayableMusicCmd cmd, uint32_t track, float volume);

PlayableMci *playable_mci_create(PlayableRuntime *rt);
void playable_mci_destroy(PlayableMci *mci);

void playable_mci_register(PlayableRuntime *rt);

/* Set track count (default scanned from music/<N>.mp3 or 11 for Nitro / 17 for Base). */
void playable_mci_set_track_count(PlayableMci *mci, uint32_t count);

/* Host/browser callback invoked on play/stop/pause/resume/volume changes. */
void playable_mci_set_cb(PlayableMci *mci, PlayableMusicCb cb, void *user);

/* Called by browser host when the current MP3 finishes naturally so MCI_STATUS
 * transitions from MCI_MODE_PLAY (526) to MCI_MODE_STOP (525). */
void playable_mci_notify_ended(PlayableMci *mci);

/* Diagnostics for tests & telemetry. */
void playable_mci_stats(
    const PlayableMci *mci,
    uint32_t *current_track,
    int *is_playing,
    int *is_paused,
    float *volume,
    uint32_t *play_count);

#endif /* I76_PLAYABLE_MCI_H */
