#ifndef I76_PLAYABLE_DSOUND_H
#define I76_PLAYABLE_DSOUND_H
/* Locked Phase 1 ABI — Slice 1E: Live Boot DirectSound + 3D Software Mixer.
 * Implemented by:
 *   - src/native/playable_dsound.c
 *   - web/native_worker/playable_audio.mjs
 *   - web/native_worker/playable_audio_worklet.mjs
 *
 * Uses playable_dispatch.h synthetic COM vtables for IDirectSound,
 * IDirectSoundBuffer, IDirectSound3DBuffer, IDirectSound3DListener.
 * Services both primary buffer (DSBCAPS_PRIMARYBUFFER + SetFormat + 3D listener)
 * and secondary PCM buffers at cold boot so nitro.exe / i76.exe initialize
 * sound normally and produce real audible PCM into the browser AudioWorklet.
 */
#include "playable_dispatch.h"
#include <stdint.h>

PlayableDsound *playable_dsound_create(
    PlayableRuntime *rt,
    uint32_t guest_arena_base, uint32_t guest_arena_size,
    uint32_t output_sample_rate);
void playable_dsound_destroy(PlayableDsound *ds);

/* Register dsound.dll (DirectSoundCreate) and synthetic COM classes on rt->dispatch. */
void playable_dsound_register(PlayableRuntime *rt);

/* Called by ole32.dll CoCreateInstance when CLSID is DirectSound.
 * Writes created IDirectSound guest pointer to *out_obj and returns DS_OK (0),
 * or returns E_NOINTERFACE / CLASS_E_CLASSNOTAVAILABLE if unrecognized. */
uint32_t playable_dsound_co_create(
    PlayableDsound *ds, uint32_t rclsid_guest, uint32_t riid_guest, uint32_t *out_obj);

/* Mix `frame_count` stereo float32 frames into `interleaved_stereo[2 * frame_count]`,
 * clamped to [-1.0f, 1.0f]. Advances all playing voice cursors in real time
 * (supports looping, one-shot stop, per-buffer volume/pan/frequency, and 3D
 * listener/source distance attenuation + azimuth panning).
 * Returns `frame_count`. */
uint32_t playable_dsound_mix_f32(PlayableDsound *ds, float *interleaved_stereo, uint32_t frame_count);

/* Runtime diagnostics (non-zero active voices & play calls prove live audio). */
void playable_dsound_stats(
    const PlayableDsound *ds,
    uint32_t *active_voices,
    uint32_t *total_play_calls,
    uint32_t *created_buffers,
    uint64_t *mixed_frames);

/* Streaming PCM push helper (used by Smacker cutscene audio decoder).
 * Resamples 8-bit unsigned or 16-bit signed mono/stereo PCM at `sample_rate`
 * into the mixer's internal stereo FIFO ring so it plays seamlessly through
 * the same AudioWorklet output. */
void playable_dsound_push_pcm(
    PlayableDsound *ds,
    const uint8_t *pcm, uint32_t bytes,
    uint32_t sample_rate, uint32_t channels, uint32_t bits);
void playable_dsound_clear_stream(PlayableDsound *ds);

#endif /* I76_PLAYABLE_DSOUND_H */
