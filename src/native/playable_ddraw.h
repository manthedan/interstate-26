#ifndef I76_PLAYABLE_DDRAW_H
#define I76_PLAYABLE_DDRAW_H
/* Locked Phase 1 ABI — Slice 1D: Native DirectDraw + Minimal GDI Presenter.
 * Implemented by:
 *   - src/native/playable_ddraw.c
 *   - web/native_worker/playable_display.mjs
 *
 * Uses playable_dispatch.h synthetic COM vtables for IDirectDraw,
 * IDirectDrawSurface, IDirectDrawPalette, IDirectDrawClipper — zero hardcoded
 * Nitro call-site PCs so nitro.exe, NITSHELL.DLL, i76.exe, and i76shell.dll
 * share the exact same graphics stack.
 */
#include "playable_dispatch.h"
#include <stdint.h>

typedef struct PlayableFrameView {
    uint32_t width;
    uint32_t height;
    uint32_t pitch;
    uint32_t frame_seq;
    uint32_t palette_seq;
    const uint8_t *pixels;       /* width*height (or pitch*height) 8-bit indices */
    const uint8_t *palette_rgba; /* 256 * 4 RGBA bytes (alpha = 255) */
    int valid;
} PlayableFrameView;

typedef void (*PlayablePresentCb)(void *user, const PlayableFrameView *view);

PlayableDdraw *playable_ddraw_create(
    PlayableRuntime *rt, uint32_t surface_arena_base, uint32_t surface_arena_size);
void playable_ddraw_destroy(PlayableDdraw *dd);

/* Register ddraw.dll, gdi32.dll, and user32 DC/paint imports on rt->dispatch,
 * plus synthetic COM classes for DirectDraw interfaces. */
void playable_ddraw_register(PlayableRuntime *rt);

/* Callback fired whenever the primary surface is presented (Blt or Flip) or
 * its attached palette changes while a valid primary frame exists. */
void playable_ddraw_set_present_cb(PlayableDdraw *dd, PlayablePresentCb cb, void *user);

/* Copy metadata + pointers to the latest primary surface and palette.
 * Returns 1 if a valid primary surface and palette exist, 0 otherwise. */
int playable_ddraw_get_frame(const PlayableDdraw *dd, PlayableFrameView *out);

/* Copy packed width*height 8-bit indices and 1024-byte RGBA palette into caller
 * buffers (used by Emscripten WASM exports). Returns 1 on success. */
int playable_ddraw_copy_frame(
    const PlayableDdraw *dd,
    uint8_t *dst_indices, uint32_t dst_indices_cap,
    uint8_t dst_rgba[1024],
    uint32_t *out_width, uint32_t *out_height,
    uint32_t *out_frame_seq, uint32_t *out_palette_seq);

/* Direct 8-bit indexed presentation helper (used by Smacker cutscene blitting).
 * If rgb768 != NULL, updates the active 256-color palette (3 bytes/entry RGB).
 * Copies an 8-bit indexed rectangle from `indices` (stride `pitch`) onto the
 * primary surface (creating a 640x480 primary if none exists) and presents it. */
int playable_ddraw_present_indexed(
    PlayableDdraw *dd,
    const uint8_t *indices, uint32_t pitch,
    const uint8_t rgb768[768],
    int src_x, int src_y, int w, int h,
    int dst_x, int dst_y);

/* Returns 1 if the latest presented frame included Win32 GDI menu/text drawing
 * (e.g., Spanner's Cafe pause receipt, options, or modal dialogs), 0 for pure
 * DirectDraw 3D/cutscene frames. */
int playable_ddraw_has_gdi_overlay(const PlayableDdraw *dd);

#endif /* I76_PLAYABLE_DDRAW_H */
