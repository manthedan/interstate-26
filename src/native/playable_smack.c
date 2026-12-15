#include "playable_smack.h"
#include "playable_ddraw.h"
#include "playable_dsound.h"
#include "playable_vfs.h"
#include "smacker.h"

#include <stdlib.h>
#include <string.h>

typedef struct Movie {
    struct Movie *next;
    smk decoder;
    uint32_t guest, width, height, frame_ms, next_frame_ms;
    uint32_t dest, left, top, pitch, rows, rect_height;
    uint32_t rate;
    uint8_t scale, track, channels, bits;
    int sound_on, pushed, rect_pending, new_palette;
    char name[128];
    uint8_t palette[768];
} Movie;

typedef struct Buffer {
    struct Buffer *next;
    uint32_t guest, pixels, width, height;
    uint8_t palette[768];
    /* Guest memory spans discontiguous 64 KiB chunks. */
    uint8_t indices[];
} Buffer;

struct PlayableSmack {
    PlayableRuntime *rt;
    Movie *movies;
    Buffer *buffers;
    int sound_enabled;
    uint32_t opens, frames, blits;
    uint64_t audio_bytes;
};

static uint32_t allocate(PlayableRuntime *rt, uint32_t size) {
    return playable_heap_alloc(rt->heap, playable_heap_process_handle(rt->heap),
                               PLAYABLE_HEAP_ZERO_MEMORY, size);
}

static void release(PlayableRuntime *rt, uint32_t ptr) {
    if (ptr) playable_heap_free(rt->heap, playable_heap_process_handle(rt->heap), 0, ptr);
}

static void close_movie(PlayableRuntime *rt, Movie **slot) {
    Movie *m = *slot;
    *slot = m->next;
    smk_close(m->decoder);
    if (rt->dsound) playable_dsound_clear_stream(rt->dsound);
    release(rt, m->guest);
    free(m);
}

static void close_buffer(PlayableSmack *sm, Buffer **slot) {
    PlayableRuntime *rt = sm->rt;
    Buffer *b = *slot;
    *slot = b->next;
    for (Movie *m = sm->movies; m; m = m->next)
        if (m->dest == b->pixels) m->dest = 0;
    release(rt, b->pixels);
    release(rt, b->guest);
    free(b);
}

PlayableSmack *playable_smack_create(PlayableRuntime *rt) {
    if (!rt || !rt->g || !rt->heap) return NULL;
    PlayableSmack *sm = calloc(1, sizeof *sm);
    if (sm) {
        sm->rt = rt;
        sm->sound_enabled = rt->dsound != NULL;
    }
    return sm;
}

void playable_smack_destroy(PlayableSmack *sm) {
    if (!sm) return;
    while (sm->movies) close_movie(sm->rt, &sm->movies);
    while (sm->buffers) close_buffer(sm, &sm->buffers);
    free(sm);
}

void playable_smack_stats(const PlayableSmack *sm, uint32_t *opens, uint32_t *frames,
                          uint32_t *blits, uint64_t *bytes) {
    if (opens) *opens = sm ? sm->opens : 0;
    if (frames) *frames = sm ? sm->frames : 0;
    if (blits) *blits = sm ? sm->blits : 0;
    if (bytes) *bytes = sm ? sm->audio_bytes : 0;
}

const char *playable_smack_active_name(const PlayableSmack *sm) {
    return (sm && sm->movies && sm->movies->name[0]) ? sm->movies->name : "";
}

static uint32_t open_buffer(PlayableRuntime *rt, uint16_t w, uint16_t h) {
    uint32_t size = (uint32_t)w * h;
    if (!size || size > PLAYABLE_HEAP_SIZE) return 0;
    Buffer *b = calloc(1, sizeof *b + size);
    if (!b) return 0;
    b->guest = allocate(rt, 0x460);
    if (!b->guest || !(b->pixels = allocate(rt, size))) {
        release(rt, b->guest);
        free(b);
        return 0;
    }
    b->width = w;
    b->height = h;
    /* Zero initialization sets Reversed, PalStart and PalTable to zero. */
    g_put_u32(rt->g, b->guest + 0x14, h);
    g_put_u32(rt->g, b->guest + 0x18, w);
    g_put_u32(rt->g, b->guest + 0x30, 256);
    g_put_u32(rt->g, b->guest + 0x448, b->pixels);
    b->next = rt->smack->buffers;
    rt->smack->buffers = b;
    return b->guest;
}

static void blit(PlayableRuntime *rt, Buffer *b, int16_t dx, int16_t dy,
                 uint16_t x, uint16_t y, uint16_t w, uint16_t h) {
    if (!rt->ddraw || (uint32_t)x + w > b->width || (uint32_t)y + h > b->height) return;
    if (!dx && !dy && w < 640) {
        dx = (640 - w) / 2;
        dy = (480 - h) / 2;
    }
    g_read(rt->g, b->pixels, b->indices, b->width * b->height);
    if (playable_ddraw_present_indexed(rt->ddraw, b->indices, b->width, b->palette,
                                       x, y, w, h, dx, dy))
        rt->smack->blits++;
}

static uint32_t read_le32(const uint8_t *p) {
    return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

/* libsmacker allocates from the header before returning metadata, and its
 * video decoder writes whole 4x4 blocks even at the edges. */
static int valid_header(const uint8_t *data, size_t size) {
    if (size < 104 || (memcmp(data, "SMK2", 4) && memcmp(data, "SMK4", 4))) return 0;
    uint32_t w = read_le32(data + 4), h = read_le32(data + 8);
    uint32_t frames = read_le32(data + 12);
    uint64_t chunks = (uint64_t)frames + (data[20] & 1);
    uint32_t trees = read_le32(data + 52);
    return w && h && !(w % 4) && !(h % 4) && w <= UINT16_MAX && h <= UINT16_MAX &&
           w * h <= PLAYABLE_HEAP_SIZE && frames && trees && 104 + 5 * chunks + trees <= size;
}

static smk load_decoder(PlayableRuntime *rt, uint32_t name) {
    char path[1024], fallback[sizeof path + 4];
    const char *base = path;
    if (!name || !rt->vfs) return NULL;
    for (size_t i = 0; ; i++) {
        if (i == sizeof path || i > UINT32_MAX - name) return NULL;
        path[i] = g_u8(rt->g, name + i);
        if (!path[i]) break;
        if (path[i] == '/' || path[i] == '\\') base = path + i + 1;
    }
    if (!*base) return NULL;
    uint8_t *data;
    size_t size;
    if (!playable_vfs_read_all(rt->vfs, path, &data, &size)) {
        snprintf(fallback, sizeof fallback, "smk/%s", base);
        if (!playable_vfs_read_all(rt->vfs, fallback, &data, &size)) return NULL;
    }
    /* Memory mode makes its own copy of the compressed frame chunks. */
    smk decoder = NULL;
    if (valid_header(data, size))
        decoder = smk_open_memory(data, (unsigned long)size);
    free(data);
    return decoder;
}

static void write_rect(GuestMem *g, Movie *m) {
    g_put_u32(g, m->guest + 0x380, m->left);
    g_put_u32(g, m->guest + 0x384, m->top);
    g_put_u32(g, m->guest + 0x388, m->width);
    g_put_u32(g, m->guest + 0x38c, m->rect_height);
}

static void write_palette(GuestMem *g, Movie *m) {
    g_put_u32(g, m->guest + 0x68, m->new_palette);
    g_write(g, m->guest + 0x6c, m->palette, sizeof m->palette);
}

static uint32_t open_movie(PlayableRuntime *rt, uint32_t name) {
    smk decoder = load_decoder(rt, name);
    if (!decoder) return 0;
    Movie *m = calloc(1, sizeof *m);
    unsigned long w, h, frames, rates[7];
    unsigned char mask, channels[7], bits[7];
    double usf;
    if (!m || smk_info_all(decoder, NULL, &frames, &usf) ||
        smk_info_video(decoder, &w, &h, &m->scale) ||
        smk_info_audio(decoder, &mask, channels, bits, rates)) goto fail;
    m->decoder = decoder;
    if (name) {
        size_t nl = 0;
        while (nl + 1 < sizeof m->name) {
            uint8_t ch = g_u8(rt->g, name + (uint32_t)nl);
            if (!ch) break;
            m->name[nl++] = (char)ch;
        }
        m->name[nl] = '\0';
    }
    m->width = w;
    m->height = m->rect_height = h;
    m->frame_ms = usf >= 1000 ? (uint32_t)(usf / 1000) : 66;
    m->sound_on = rt->smack->sound_enabled;
    for (unsigned i = 0; i < 7; i++) {
        if (!(mask & (1u << i))) continue;
        m->track = i;
        m->rate = rates[i];
        m->channels = channels[i];
        m->bits = bits[i];
        smk_enable_audio(decoder, i, 1);
        break;
    }
    smk_enable_video(decoder, 1);
    if (smk_first(decoder) == (char)SMK_ERROR) goto fail;
    uint32_t p = allocate(rt, 0x400);
    if (!p) goto fail;
    m->guest = p;
    m->next_frame_ms = playable_win32_get_time_ms(rt->win32);
    g_put_u32(rt->g, p, 0x324b4d53);
    g_put_u32(rt->g, p + 4, w);
    g_put_u32(rt->g, p + 8, h);
    g_put_u32(rt->g, p + 0x0c, frames);
    g_put_u32(rt->g, p + 0x10, m->frame_ms);
    g_put_u32(rt->g, p + 0x14, m->scale);
    m->new_palette = 1;
    memcpy(m->palette, smk_get_palette(decoder), sizeof m->palette);
    write_palette(rt->g, m);
    write_rect(rt->g, m);
    m->next = rt->smack->movies;
    rt->smack->movies = m;
    rt->smack->opens++;
    return p;
fail:
    smk_close(decoder);
    free(m);
    return 0;
}

static void next_frame(PlayableRuntime *rt, Movie *m) {
    char result = smk_next(m->decoder);
    if (result != SMK_MORE && result != SMK_LAST) return;
    unsigned long frame;
    smk_info_all(m->decoder, &frame, NULL, NULL);
    g_put_u32(rt->g, m->guest + 0x374, frame);
    const uint8_t *palette = smk_get_palette(m->decoder);
    m->new_palette = memcmp(m->palette, palette, sizeof m->palette) != 0;
    memcpy(m->palette, palette, sizeof m->palette);
    write_palette(rt->g, m);
    m->next_frame_ms += m->frame_ms;
    m->pushed = m->rect_pending = 0;
}

static void copy_video(PlayableRuntime *rt, Movie *m) {
    if (!m->dest || m->left > m->pitch || m->width > m->pitch - m->left ||
        m->top > m->rows || m->height > m->rows - m->top) return;
    unsigned repeat = (m->scale == SMK_FLAG_Y_DOUBLE || m->scale == SMK_FLAG_Y_INTERLACE)
                      && m->height * 2 <= m->rows - m->top ? 2 : 1;
    uint32_t height = m->height * repeat;
    uint64_t end = (uint64_t)(m->top + height - 1) * m->pitch + m->left + m->width;
    if (end > (1ull << 32) - m->dest) return;
    for (Buffer *b = rt->smack->buffers; b; b = b->next)
        if (b->pixels == m->dest && end > b->width * b->height) return;
    const uint8_t *video = smk_get_video(m->decoder);
    uint32_t dst = m->dest + m->top * m->pitch + m->left;
    for (uint32_t y = 0; y < height; y++, dst += m->pitch)
        g_write(rt->g, dst, video + (y / repeat) * m->width, m->width);
    m->rect_height = height;
    m->rect_pending = 1;
}

static void do_frame(PlayableRuntime *rt, Movie *m) {
    copy_video(rt, m);
    write_palette(rt->g, m);
    if (m->sound_on && !m->pushed && m->rate && rt->dsound) {
        uint32_t bytes = smk_get_audio_size(m->decoder, m->track);
        if (bytes) {
            playable_dsound_push_pcm(rt->dsound, smk_get_audio(m->decoder, m->track),
                                     bytes, m->rate, m->channels, m->bits);
            rt->smack->audio_bytes += bytes;
        }
        m->pushed = 1;
    }
    rt->smack->frames++;
}

static const struct {
    unsigned ordinal, argc;
    const char *name;
} exports[] = {
    {2, 6, "_SmackBufferOpen@24"}, {3, 8, "_SmackBufferBlit@32"},
    {5, 3, "_SmackBufferNewPalette@12"}, {6, 1, "_SmackBufferClose@4"},
    {7, 1, "_SmackBufferSetPalette@4"}, {14, 3, "_SmackOpen@12"},
    {17, 2, "_SmackSoundOnOff@8"}, {18, 1, "_SmackClose@4"},
    {19, 1, "_SmackDoFrame@4"}, {21, 1, "_SmackNextFrame@4"},
    {23, 7, "_SmackToBuffer@28"}, {25, 4, "_SmackColorRemap@16"},
    {28, 2, "_SmackToBufferRect@8"}, {32, 1, "_SmackWait@4"},
    {38, 1, "_SmackSoundUseDirectSound@4"}
};

static uint32_t invoke(PlayableRuntime *rt, Cpu *c, unsigned ordinal) {
#define ARG(i) playable_arg(c, i)
    PlayableSmack *sm = rt->smack;
    if (!sm) return 0;
    uint32_t handle = ARG(0);
    /* RAD takes WORD dimensions and coordinates. The game pushes whole
     * registers after replacing only their low halves. */
    if (ordinal == 2) return open_buffer(rt, ARG(2), ARG(3));
    if (ordinal == 14) return open_movie(rt, handle);
    if (ordinal == 38) {
        sm->sound_enabled = 1;
        return 1;
    }
    if (ordinal <= 7) {
        Buffer **slot = &sm->buffers;
        while (*slot && (*slot)->guest != handle) slot = &(*slot)->next;
        Buffer *b = *slot;
        if (!b) return 0;
        if (ordinal == 3) blit(rt, b, ARG(2), ARG(3), ARG(4), ARG(5), ARG(6), ARG(7));
        if (ordinal == 5 && ARG(1)) g_read(rt->g, ARG(1), b->palette, sizeof b->palette);
        if (ordinal == 6) close_buffer(sm, slot);
        return 0; /* SetPalette is deferred until Blit. */
    }
    Movie **slot = &sm->movies;
    while (*slot && (*slot)->guest != handle) slot = &(*slot)->next;
    Movie *m = *slot;
    if (!m) return 0;
    switch (ordinal) {
    case 17: m->sound_on = ARG(1) != 0; return 1;
    case 18: close_movie(rt, slot); break;
    case 19: do_frame(rt, m); return 1;
    case 21: next_frame(rt, m); break;
    case 23:
        m->left = ARG(1);
        m->top = ARG(2);
        m->pitch = ARG(3);
        m->rows = ARG(4);
        m->dest = ARG(5);
        m->rect_pending = 0;
        break;
    case 25: break; /* 256 colors, no remapping required. */
    case 28:
        if (!m->rect_pending) return 0;
        write_rect(rt->g, m);
        m->rect_pending = 0;
        return 1;
    case 32: {
        uint32_t now = playable_win32_get_time_ms(rt->win32);
        if ((int32_t)(m->next_frame_ms - now) <= 0) return 0;
        if (rt->on_frame_yield) rt->on_frame_yield(rt->yield_user, now);
        return 1;
    }
    }
    return 0;
#undef ARG
}

static int dispatch(Cpu *c, PlayableRuntime *rt, const char *dll, const char *sym, uint32_t site) {
    (void)dll;
    (void)site;
    unsigned long ord = !strncmp(sym, "ordinal:", 8) ? strtoul(sym + 8, NULL, 10) : 0;
    for (size_t i = 0; i < sizeof exports / sizeof *exports; i++) {
        if (ord == exports[i].ordinal || !strcmp(sym, exports[i].name)) {
            playable_ret_stdcall(c, invoke(rt, c, exports[i].ordinal), exports[i].argc);
            return 1;
        }
    }
    /* Preserve Phase 1 stack cleanup for the remaining RAD exports. */
    static const uint8_t args[] = {
        [1] = 2, [4] = 1, [8] = 2, [9] = 1, [10] = 8, [11] = 9, [12] = 4, [13] = 3,
        [15] = 1, [16] = 1, [20] = 2, [22] = 6, [24] = 2, [26] = 3, [27] = 2,
        [29] = 2, [30] = 4, [33] = 1, [34] = 3, [35] = 5, [36] = 5, [37] = 1
    };
    const char *suffix = strrchr(sym, '@');
    unsigned argc = suffix ? strtoul(suffix + 1, NULL, 10) / 4 : ord < sizeof args ? args[ord] : 0;
    playable_ret_stdcall(c, 0, argc);
    return 1;
}

void playable_smack_register(PlayableRuntime *rt) {
    const char *dll = "smackw32.dll";
    for (size_t i = 0; i < sizeof exports / sizeof *exports; i++) {
        char ordinal[24];
        snprintf(ordinal, sizeof ordinal, "ordinal:%u", exports[i].ordinal);
        playable_iat_register(rt->dispatch, dll, ordinal, dispatch);
        playable_iat_register(rt->dispatch, dll, exports[i].name, dispatch);
    }
    playable_iat_register(rt->dispatch, dll, NULL, dispatch);
}
