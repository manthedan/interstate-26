#ifndef I76_PLAYABLE_SMACK_H
#define I76_PLAYABLE_SMACK_H
/* Locked Phase 2 ABI — Slice 2A: Smacker Video & Audio Bridge (smackw32.dll)
 * Implemented by:
 *   - src/native/playable_smack.c  (linked with third_party/libsmacker)
 *   - tools/lift/test_playable_smack.c
 *
 * Bridges all 15 smackw32.dll ordinals imported by nitro.exe and i76.exe:
 *   ord:2  _SmackBufferOpen@24        ord:3  _SmackBufferBlit@32
 *   ord:5  _SmackBufferNewPalette@12  ord:6  _SmackBufferClose@4
 *   ord:7  _SmackBufferSetPalette@4   ord:14 _SmackOpen@12
 *   ord:17 _SmackSoundOnOff@8         ord:18 _SmackClose@4
 *   ord:19 _SmackDoFrame@4            ord:21 _SmackNextFrame@4
 *   ord:23 _SmackToBuffer@28          ord:25 _SmackColorRemap@16
 *   ord:28 _SmackToBufferRect@8       ord:32 _SmackWait@4
 *   ord:38 _SmackSoundUseDirectSound@4
 *
 * Reads .smk files through playable_vfs_read_all(), decodes via LGPL libsmacker,
 * updates guest Smack/SmackBuf structs at the verified RAD binary offsets,
 * presents 8-bit indexed frames via playable_ddraw_present_indexed(), and pushes
 * decoded PCM chunks via playable_dsound_push_pcm().
 */
#include "playable_dispatch.h"
#include <stdint.h>

PlayableSmack *playable_smack_create(PlayableRuntime *rt);
void playable_smack_destroy(PlayableSmack *sm);

/* Register all 15 smackw32.dll ordinals (ordinal:N) + fallback on rt->dispatch. */
void playable_smack_register(PlayableRuntime *rt);

/* Diagnostics for unit/E2E verification. */
void playable_smack_stats(
    const PlayableSmack *sm,
    uint32_t *opens,
    uint32_t *frames_decoded,
    uint32_t *blits,
    uint64_t *audio_bytes_pushed);

/* Active Smacker movie basename/path while open, or "" when idle. */
const char *playable_smack_active_name(const PlayableSmack *sm);

#endif /* I76_PLAYABLE_SMACK_H */
