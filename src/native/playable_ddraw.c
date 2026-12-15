/* Indexed DirectDraw and GDI. Guest addresses never assume contiguous host pages. */
#include "playable_ddraw.h"
#include "playable_ttf.h"
#include "playable_vfs.h"
#include <ctype.h>
#include <stdlib.h>
#include <string.h>

typedef uint32_t U;
typedef PlayableDdraw DD;
enum { DRAW, SURFACE, PALETTE, CLIPPER, DC, BITMAP, FONT, LOGPAL };
enum {
    BACK = 4,
    COMPLEX = 8,
    FLIP = 16,
    FRONT = 32,
    PRIMARY = 512,
    COLORFILL = 0x400,
    KEYSRC = 0x8000,
    STOCK = 0x50000000
};
#define INVALID 0x80070057u
#define NOMEM 0x8007000eu
#define MISSING 0x887600ffu
#define UNSUPPORTED 0x80004001u

typedef struct Block {
    struct Block *next;
    U base, size;
} Block;

enum { MAX_FACES = 8, CACHE_SIZE = 512 };
typedef struct {
    TTFont font;
    uint8_t *data;
    char path[260], resource[260];
    unsigned refs;
} Face;
typedef struct {
    TTFont *face;
    int height, ascent, width, bold, italic, charset;
    float sx, sy;
} TextFont;
typedef struct {
    TextFont font;
    int glyph;
    TTBitmap bitmap;
} CachedGlyph;

typedef struct {
    int x, y, w, h;
} Rect;
typedef struct SurfaceLock {
    struct SurfaceLock *next;
    Rect rect;
    U address;
} SurfaceLock;

typedef struct Object Object;
struct Object {
    Object *next;
    U handle, kind, refs, caps;
    Block *block;
    SurfaceLock *locks;
    U bits, pitch, bytes;
    int w, h, bottom_up;
    Object *back, *palette, *clipper;
    U key[2], hwnd;
    /* RGBA in little endian order. */
    U colors[256];
    int has_table;
    /* DC selections and drawing state */
    Object *target;
    U font, brush, pen, fg, bg, mode;
    TextFont text;
    int window_dc;
};
struct PlayableDdraw {
    Face faces[MAX_FACES];
    CachedGlyph cache[CACHE_SIZE];
    char fot[260], ttf[260];
    int probed;
    GuestMem *g;
    PlayableDispatch *dispatch;
    U classes[4], next_handle, base, size;
    int w, h;
    Block *blocks;
    Object *objects, *primary;
    U gray[256], active[256];
    uint8_t scratch[32768];
    PlayableFrameView view;
    PlayablePresentCb callback;
    void *user;
    uint32_t gdi_draw_pending;
    int gdi_overlay_active;
};

PlayableDdraw *playable_ddraw_create(PlayableRuntime *rt, U base, U size) {
    if (!rt || !rt->g || !base || !size || base > UINT32_MAX - size) return NULL;
    DD *d = calloc(1, sizeof *d);
    if (!d) return NULL;
    d->g = rt->g;
    d->dispatch = rt->dispatch;
    d->base = base;
    d->size = size;
    d->w = 640;
    d->h = 480;
    d->next_handle = STOCK + 256;
    for (U i = 0; i < 256; i++)
        d->active[i] = d->gray[i] = 0xff000000u + i * 0x10101;
    d->view.palette_rgba = (const uint8_t *)d->active;
    return d;
}
static void destroy_object(Object *o) {
    while (o->locks) {
        SurfaceLock *lock = o->locks;
        o->locks = lock->next;
        free(lock);
    }
    free(o);
}
void playable_ddraw_destroy(DD *d) {
    if (!d) return;
    while (d->objects) {
        Object *o = d->objects;
        d->objects = o->next;
        destroy_object(o);
    }
    while (d->blocks) {
        Block *b = d->blocks;
        d->blocks = b->next;
        free(b);
    }
    for (int i = 0; i < MAX_FACES; i++) free(d->faces[i].data);
    for (int i = 0; i < CACHE_SIZE; i++) free(d->cache[i].bitmap.alpha);
    free((void *)d->view.pixels);
    free(d);
}
void playable_ddraw_set_present_cb(DD *d, PlayablePresentCb cb, void *user) {
    d->callback = cb;
    d->user = user;
}
int playable_ddraw_has_gdi_overlay(const DD *d) {
    return d ? d->gdi_overlay_active : 0;
}
int playable_ddraw_get_frame(const DD *d, PlayableFrameView *out) {
    if (!d || !out) return 0;
    *out = d->view;
    return out->valid;
}
int playable_ddraw_copy_frame(const DD *d, uint8_t *dst, U cap, uint8_t rgba[1024], U *w, U *h,
                              U *frame, U *pal) {
    if (!d || !dst || !rgba || !d->view.valid) return 0;
    const PlayableFrameView *v = &d->view;
    if (cap < v->width * v->height) return 0;
    memcpy(dst, v->pixels, v->width * v->height);
    memcpy(rgba, v->palette_rgba, 1024);
    if (w) *w = v->width;
    if (h) *h = v->height;
    if (frame) *frame = v->frame_seq;
    if (pal) *pal = v->palette_seq;
    return 1;
}
static Object *surface(DD *d, int w, int h, U caps, U count);
static void present(DD *d, Object *o);
static void set_active(DD *d, const U *colors);
static U row(const Object *o, int y);
int playable_ddraw_present_indexed(DD *d, const uint8_t *indices, U pitch,
                                   const uint8_t rgb768[768],
                                   int src_x, int src_y, int w, int h,
                                   int dst_x, int dst_y) {
    if (!d || !indices || w <= 0 || h <= 0 || pitch == 0) return 0;
    if (!d->primary && !surface(d, d->w ? d->w : 640, d->h ? d->h : 480, PRIMARY, 0))
        return 0;
    Object *p = d->primary;
    if (rgb768) {
        U pal[256];
        for (U i = 0; i < 256; i++)
            pal[i] = 0xff000000u | (U)rgb768[3 * i] | ((U)rgb768[3 * i + 1] << 8) |
                     ((U)rgb768[3 * i + 2] << 16);
        memcpy(d->active, pal, 1024);
        d->view.palette_seq++;
    }
    for (int y = 0; y < h; y++) {
        int dy = dst_y + y;
        if (dy < 0 || dy >= p->h) continue;
        int sx = src_x, dx = dst_x, n = w;
        if (dx < 0) { sx -= dx; n += dx; dx = 0; }
        if (dx + n > p->w) n = p->w - dx;
        if (n <= 0 || sx < 0) continue;
        g_write(d->g, row(p, dy) + (U)dx, indices + (size_t)(src_y + y) * pitch + (size_t)sx, (size_t)n);
    }
    present(d, p);
    return 1;
}
static void notify(DD *d) {
    if (d->callback && d->view.valid) d->callback(d->user, &d->view);
}
static void set_active(DD *d, const U *colors) {
    memcpy(d->active, colors, 1024);
    d->view.palette_seq++;
    notify(d);
}
static U row(const Object *o, int y) { return o->bits + (o->bottom_up ? o->h - 1 - y : y) * o->pitch; }
static void present(DD *d, Object *o) {
    if (!o || o != d->primary) return;
    PlayableFrameView *v = &d->view;
    uint8_t *p = (uint8_t *)v->pixels;
    if (o->pitch == (U)o->w)
        g_read(d->g, o->bits, p, o->pitch * o->h);
    else
        for (int y = 0; y < o->h; y++)
            g_read(d->g, row(o, y), p + y * o->w, o->w);
    v->width = v->pitch = o->w;
    v->height = o->h;
    v->valid = 1;
    v->frame_seq++;
    d->gdi_overlay_active = d->gdi_draw_pending > 0 ? 1 : 0;
    d->gdi_draw_pending = 0;
    notify(d);
}
static Object *lookup(DD *d, U handle, U kind) {
    for (Object *o = d->objects; o; o = o->next)
        if (o->handle == handle && o->kind == kind) return o;
    return NULL;
}
static Object *make(DD *d, U kind) {
    Object *o = calloc(1, sizeof *o);
    if (!o) return NULL;
    o->handle =
        kind < DC ? playable_com_alloc_object(d->dispatch, d->classes[kind], 0) : ++d->next_handle;
    if (!o->handle) {
        free(o);
        return NULL;
    }
    o->kind = kind;
    o->refs = 1;
    o->next = d->objects;
    d->objects = o;
    return o;
}
static U release(DD *d, Object *o) {
    if (!o) return 0;
    if (--o->refs) return o->refs;
    Object **link = &d->objects;
    while (*link != o)
        link = &(*link)->next;
    *link = o->next;
    if (o == d->primary) {
        d->primary = NULL;
        d->view.valid = 0;
    }
    if (o->block) {
        Block **b = &d->blocks;
        while (*b != o->block)
            b = &(*b)->next;
        *b = o->block->next;
        free(o->block);
    }
    release(d, o->back);
    release(d, o->target);
    release(d, o->palette);
    release(d, o->clipper);
    destroy_object(o);
    return 0;
}
static void select_ref(DD *d, Object **slot, Object *value) {
    if (value) value->refs++;
    release(d, *slot);
    *slot = value;
}
static U output(DD *d, U ptr, Object *o) {
    if (!ptr) return INVALID;
    g_put_u32(d->g, ptr, o ? o->handle : 0);
    if (!o) return MISSING;
    o->refs++;
    return 0;
}
static int dimensions(Object *o, int w, int h, U bytes) {
    if (w <= 0 || w > 32768 || h <= 0 || h > 32768 || bytes < 1 || bytes > 4)
        return 0;
    o->w = w;
    o->h = h;
    o->bytes = bytes;
    o->pitch = (w * bytes + 3) & ~3u;
    return (uint64_t)o->pitch * h <= INT32_MAX;
}
/* Sorted live ranges. Removing any block immediately joins both neighboring gaps. */
static int allocate_pixels(DD *d, Object *o) {
    U size = o->pitch * o->h, base = d->base;
    Block **link = &d->blocks;
    while (*link && (*link)->base - base < size) {
        base = (*link)->base + (*link)->size;
        link = &(*link)->next;
    }
    if (size > d->base + d->size - base) return 0;
    Block *b = malloc(sizeof *b);
    if (!b) return 0;
    *b = (Block){*link, base, size};
    *link = o->block = b;
    o->bits = base;
    static const uint8_t zeros[4096] = {0};
    while (size) {
        U n = size > sizeof zeros ? sizeof zeros : size;
        g_write(d->g, base, zeros, n);
        base += n;
        size -= n;
    }
    return 1;
}
static Object *surface(DD *d, int w, int h, U caps, U count) {
    if (count > 64) return NULL;
    Object *first = NULL, **next = &first;
    for (U i = 0; i <= count; i++) {
        Object *o = *next = make(d, SURFACE);
        if (!o || !dimensions(o, w, h, 1) || !allocate_pixels(d, o)) {
            release(d, first);
            return NULL;
        }
        o->caps = i ? ((caps & ~(PRIMARY | FRONT)) | BACK) : caps;
        next = &o->back;
    }
    if (caps & PRIMARY) {
        /* Suppress palette notifications until present fills the resized view. */
        d->view.valid = 0;
        d->view.width = d->view.height = d->view.pitch = 0;
        uint8_t *p = realloc((void *)d->view.pixels, (size_t)w * h);
        if (!p) {
            release(d, first);
            return NULL;
        }
        memset(p, 0, (size_t)w * h);
        d->view.pixels = p;
        d->primary = first;
        if (count) first->caps |= FRONT;
        set_active(d, d->gray);
    }
    return first;
}
static void describe(GuestMem *g, U addr, const Object *o, U bits) {
    /* 32-bit DDSURFACEDESC, with DDPIXELFORMAT at byte 72 and DDSCAPS at 104. */
    U desc[27] = {0};
    desc[0] = 108;
    desc[1] = 0x100f | (bits ? 0x800 : 0);
    desc[2] = o->h;
    desc[3] = o->w;
    desc[4] = o->pitch;
    for (Object *p = o->back; p; p = p->back)
        desc[5]++;
    if (desc[5]) desc[1] |= 32;
    desc[9] = bits;
    desc[16] = o->key[0];
    desc[17] = o->key[1];
    desc[18] = 32;
    desc[19] = 0x60;
    desc[21] = 8;
    desc[26] = o->caps;
    g_write(g, addr, desc, sizeof desc);
}

static Rect rect(GuestMem *g, U a, Object *o) {
    if (!a) return (Rect){0, 0, o->w, o->h};
    int32_t r[4];
    g_read(g, a, r, sizeof r);
    return (Rect){r[0], r[1], (int)((U)r[2] - r[0]), (int)((U)r[3] - r[1])};
}
static int inside(Rect r, Object *o) {
    return r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 && r.x <= o->w - r.w && r.y <= o->h - r.h;
}
static const U *table(DD *d, Object *o) {
    if (o->palette) return o->palette->colors;
    return o->has_table ? o->colors : d->active;
}
static U closest(const U *colors, U rgb) {
    int best = INT32_MAX;
    U index = 0;
    if ((rgb >> 24) == 1) return rgb & 255;
    for (U i = 0; i < 256; i++) {
        int r = (int)(rgb & 255) - (int)(colors[i] & 255);
        int g = (int)((rgb >> 8) & 255) - (int)((colors[i] >> 8) & 255);
        int b = (int)((rgb >> 16) & 255) - (int)((colors[i] >> 16) & 255);
        int dist = r * r + g * g + b * b;
        if (dist < best) {
            index = i;
            best = dist;
            if (!best) break;
        }
    }
    return index;
}
static U bgr(U c) { return ((c & 255) << 16) | (c & 0xff00) | ((c >> 16) & 255); }
/* BI_RGB 16-bit DIBs are RGB555. */
static U unpack(Object *o, U pixel) {
    if (o->bytes != 2) return bgr(pixel);
    U rgb = ((pixel >> 7) & 248) | ((pixel << 6) & 0xf800) | ((pixel & 31) << 19);
    return rgb | ((rgb >> 5) & 0x070707);
}
static U encode(DD *d, Object *o, U rgb) {
    if (o->bytes == 2) return ((rgb & 248) << 7) | ((rgb & 0xf800) >> 6) | ((rgb >> 19) & 31);
    return o->bytes == 1 ? closest(table(d, o), rgb) : bgr(rgb);
}
static void put(GuestMem *g, Object *o, int x, int y, U value) {
    U a = row(o, y) + x * o->bytes;
    if (o->bytes == 1)
        g_put_u8(g, a, value);
    else
        g_write(g, a, &value, o->bytes);
}
static int min_int(int a, int b) { return a < b ? a : b; }
static int max_int(int a, int b) { return a > b ? a : b; }
/* Clip destination after computing scale. Snapshot overlapping self-blits. */
static int blit(DD *d, Object *dst, Rect dr, Object *src, Rect sr, int key, U fill) {
    if (dr.w <= 0 || dr.h <= 0 || dr.w > INT32_MAX / 2 || dr.h > INT32_MAX / 2 || dr.x >= dst->w ||
        dr.y >= dst->h || dr.x <= -dr.w || dr.y <= -dr.h || (src && !inside(sr, src)))
        return 0;
    int left = max_int(0, dr.x), right = min_int(dst->w, dr.x + dr.w);
    int top = max_int(0, dr.y), end = min_int(dst->h, dr.y + dr.h);
    GuestMem *g = d->g;
    uint8_t *snapshot = NULL;
    if (src == dst) {
        snapshot = malloc(src->pitch * src->h);
        if (!snapshot) return 0;
        g_read(g, src->bits, snapshot, src->pitch * src->h);
    }
    int indexed = src && src->bytes == 1 && dst->bytes == 1;
    U lut[256];
    int translate = indexed && src->has_table && table(d, src) != table(d, dst);
    if (translate && !memcmp(table(d, src), table(d, dst), sizeof lut)) translate = 0;
    if (translate)
        for (int i = 0; i < 256; i++)
            lut[i] = closest(table(d, dst), table(d, src)[i]);
    uint8_t *line = d->scratch;
    if (!src && dst->bytes == 1) memset(line, fill, right - left);
    for (int y = top; y < end; y++) {
        int sy = sr.y + (int)((int64_t)(y - dr.y) * sr.h / dr.h);
        U dest = row(dst, y) + left * dst->bytes;
        if (!src && dst->bytes == 1) {
            g_write(g, dest, line, right - left);
            continue;
        }
        if (indexed && !key && !translate && sr.w == dr.w && !snapshot) {
            g_read(g, row(src, sy) + sr.x + left - dr.x, line, right - left);
            g_write(g, dest, line, right - left);
            continue;
        }
        for (int x = left; x < right; x++) {
            U v = fill;
            if (src) {
                int sx = sr.x + (int)((int64_t)(x - dr.x) * sr.w / dr.w);
                U a = row(src, sy) + sx * src->bytes;
                v = 0;
                if (snapshot)
                    memcpy(&v, snapshot + (a - src->bits), src->bytes);
                else if (src->bytes == 1)
                    v = g_u8(g, a);
                else
                    g_read(g, a, &v, src->bytes);
                if (key && v >= src->key[0] && v <= src->key[1]) continue;
                if (translate)
                    v = lut[v];
                else if (src->bytes != dst->bytes)
                    v = encode(d, dst, src->bytes == 1 ? table(d, src)[v] : unpack(src, v));
            }
            put(g, dst, x, y, v);
        }
    }
    free(snapshot);
    return 1;
}

static Object *new_dc(DD *d, Object *target) {
    Object *dc = make(d, DC);
    if (dc) {
        select_ref(d, &dc->target, target);
        dc->mode = 2;
        dc->bg = 0xffffff;
        dc->brush = STOCK;
        dc->pen = STOCK + 7;
        dc->font = STOCK + 13;
    }
    return dc;
}
static void close_dc(DD *d, Object *dc) {
    present(d, dc->target);
    release(d, dc);
}
static int entries(DD *d, U *colors, U start, U count, U ptr, int write, int quad) {
    if (!ptr || start > 256 || count > 256 - start) return 0;
    for (U i = start; i < start + count; i++, ptr += 4) {
        if (write) {
            U c = g_u32(d->g, ptr);
            colors[i] = 0xff000000 | (quad ? bgr(c) : c);
        } else
            g_put_u32(d->g, ptr, colors[i] & 0xffffff);
    }
    return 1;
}
static U draw_method(Cpu *c, PlayableRuntime *rt, DD *d, U slot, const U *a) {
    GuestMem *g = d->g;
    Object mode = {0};
    dimensions(&mode, d->w, d->h, 1);
    switch (slot) {
    case 4:
    case 5: {
        U out = slot == 4 ? a[2] : a[3];
        if (!out) return INVALID;
        Object *o = make(d, slot == 4 ? CLIPPER : PALETTE);
        if (!o) return NOMEM;
        o->caps = a[1];
        if (slot == 5) {
            memcpy(o->colors, d->gray, 1024);
            if (a[2]) entries(d, o->colors, 0, 256, a[2], 1, 0);
        }
        g_put_u32(g, out, o->handle);
        return 0;
    }
    case 6: {
        U p = a[1];
        if (!p || !a[2]) return INVALID;
        U flags = g_u32(g, p + 4), caps = g_u32(g, p + 104);
        int w = (caps & PRIMARY) ? d->w : (int)g_u32(g, p + 12);
        int h = (caps & PRIMARY) ? d->h : (int)g_u32(g, p + 8);
        U count = (flags & 32) ? g_u32(g, p + 20) : 0;
        if (!count && (caps & (COMPLEX | FLIP)) == (COMPLEX | FLIP)) count = 1;
        Object *o = surface(d, w, h, caps, count);
        g_put_u32(g, a[2], o ? o->handle : 0);
        return o ? 0 : NOMEM;
    }
    case 7: {
        Object *s = lookup(d, a[1], SURFACE);
        if (!s || !a[2]) return INVALID;
        Object *o = surface(d, s->w, s->h, s->caps & ~(PRIMARY | FLIP | COMPLEX | FRONT | BACK), 0);
        if (!o) return NOMEM;
        Rect r = {0, 0, s->w, s->h};
        blit(d, o, r, s, r, 0, 0);
        g_put_u32(g, a[2], o->handle);
        return 0;
    }
    case 8: {
        if (!a[4]) return INVALID;
        const int sizes[][2] = {{640, 480}, {800, 600}, {1024, 768}};
        U sp = c->r[SP], args[] = {sp - 108, a[3]};
        c->r[SP] = args[0];
        for (int i = 0; i < 3; i++) {
            dimensions(&mode, sizes[i][0], sizes[i][1], 1);
            describe(g, args[0], &mode, 0);
            if (!playable_invoke_guest_callback(c, rt, a[4], args, 2, 1)) break;
        }
        c->r[SP] = sp;
        return 0;
    }
    case 11:
        for (int i = 1; i <= 2; i++)
            if (a[i]) {
                U caps[95] = {0}, size = g_u32(g, a[i]);
                if (size < 4 || size > sizeof caps) return INVALID;
                caps[0] = size;
                caps[1] = 0x40 | 0x200 | 0x400 | 0x10000 | 0x4000000;
                caps[3] = 0x200;
                caps[5] = 0x44;
                caps[15] = caps[16] = d->size;
                for (Block *b = d->blocks; b; b = b->next)
                    caps[16] -= b->size;
                g_write(g, a[i], caps, size);
            }
        return 0;
    case 12:
        if (!a[1]) return INVALID;
        describe(g, a[1], &mode, 0);
        return 0;
    case 14:
        return output(d, a[1], d->primary);
    case 13:
    case 15:
    case 16:
    case 17:
        if (!a[1]) return INVALID;
        g_put_u32(g, a[1], slot == 15 ? 60 : 0);
        return 0;
    case 19:
        d->w = 640;
        d->h = 480;
        return 0;
    case 21:
        if (a[3] != 8 || !dimensions(&mode, a[1], a[2], 1)) return INVALID;
        d->w = a[1];
        d->h = a[2];
        return 0;
    default:
        return 0;
    }
}
static void swap_pixels(Object *p, Object *q) {
    Block *b = p->block;
    p->block = q->block;
    q->block = b;
    p->bits = p->block->base;
    q->bits = b->base;
}
static U surface_method(DD *d, Object *o, U slot, const U *a) {
    GuestMem *g = d->g;
    switch (slot) {
    case 3: {
        Object *s = lookup(d, a[1], SURFACE);
        if (!s || s->w != o->w || s->h != o->h || o->back) return INVALID;
        for (Object *p = s; p; p = p->back)
            if (p == o) return INVALID;
        select_ref(d, &o->back, s);
        return 0;
    }
    case 5:
    case 7: {
        int fast = slot == 7, fill = !fast && (a[4] & COLORFILL);
        Object *s = fill ? NULL : lookup(d, a[fast ? 3 : 2], SURFACE);
        if (fill ? !a[5] : !s) return INVALID;
        Rect sr = s ? rect(g, a[fast ? 4 : 3], s) : (Rect){0};
        Rect dr = fast ? (Rect){a[1], a[2], sr.w, sr.h} : rect(g, a[1], o);
        if (!blit(d, o, dr, s, sr, fast ? (a[5] & 1) : (a[4] & KEYSRC), fill ? g_u32(g, a[5] + 80) : 0))
            return INVALID;
        present(d, o);
        return 0;
    }
    case 8:
        if (!o->back || o->back->handle != a[2]) return MISSING;
        select_ref(d, &o->back, NULL);
        return 0;
    case 11: {
        if (!o->back) return MISSING;
        for (Object *p = o; p; p = p->back)
            if (p->locks) return INVALID;
        if (a[1]) {
            Object *s = o->back;
            while (s && s->handle != a[1])
                s = s->back;
            if (!s) return MISSING;
            swap_pixels(o, s);
        } else
            for (Object *p = o; p->back; p = p->back)
                swap_pixels(p, p->back);
        present(d, o);
        return 0;
    }
    case 12: {
        U caps = a[1] ? g_u32(g, a[1]) : BACK;
        Object *s = o->back;
        while (s && (s->caps & caps) != caps)
            s = s->back;
        return output(d, a[2], s);
    }
    case 14:
        if (!a[1]) return INVALID;
        g_put_u32(g, a[1], o->caps);
        return 0;
    case 15:
        return output(d, a[1], o->clipper);
    case 16:
        if (!a[2]) return INVALID;
        g_write(g, a[2], o->key, 8);
        return 0;
    case 17: {
        if (!a[1]) return INVALID;
        Object *dc = new_dc(d, o);
        if (!dc) return NOMEM;
        g_put_u32(g, a[1], dc->handle);
        return 0;
    }
    case 20:
        return output(d, a[1], o->palette);
    case 21: {
        U fmt[8] = {32, 0x60, 0, 8};
        if (!a[1]) return INVALID;
        g_write(g, a[1], fmt, 32);
        return 0;
    }
    case 22:
        if (!a[1]) return INVALID;
        describe(g, a[1], o, 0);
        return 0;
    case 25: {
        Rect r = rect(g, a[1], o);
        if (!a[2] || !inside(r, o)) return INVALID;
        for (SurfaceLock *p = o->locks; p; p = p->next) {
            Rect b = p->rect;
            if (r.x < b.x+b.w && b.x < r.x+r.w && r.y < b.y+b.h && b.y < r.y+r.h)
                return INVALID;
        }
        SurfaceLock *lock = malloc(sizeof *lock);
        if (!lock) return NOMEM;
        *lock = (SurfaceLock){o->locks, r, row(o, r.y) + r.x};
        o->locks = lock;
        describe(g, a[2], o, lock->address);
        g_put_u32(g, a[2] + 8, r.h);
        g_put_u32(g, a[2] + 12, r.w);
        return 0;
    }
    case 26: {
        Object *dc = lookup(d, a[1], DC);
        if (!dc || dc->target != o) return INVALID;
        close_dc(d, dc);
        return 0;
    }
    case 28:
    case 31: {
        Object *p = lookup(d, a[1], slot == 28 ? CLIPPER : PALETTE);
        if (a[1] && !p) return INVALID;
        if (slot == 28)
            select_ref(d, &o->clipper, p);
        else {
            select_ref(d, &o->palette, p);
            if (o == d->primary) set_active(d, p ? p->colors : d->gray);
        }
        return 0;
    }
    case 29:
        if (a[2])
            g_read(g, a[2], o->key, 8);
        else
            memset(o->key, 0, 8);
        return 0;
    case 32: {
        /* IDirectDrawSurface identifies a region by its returned address.
         * NULL is unambiguous only with a single outstanding lock. */
        SurfaceLock **link = &o->locks;
        if (!a[1] && *link && (*link)->next) return INVALID;
        while (*link && a[1] && (*link)->address != a[1]) link = &(*link)->next;
        if (!*link) return INVALID;
        SurfaceLock *lock = *link;
        *link = lock->next;
        free(lock);
        if (!o->locks) present(d, o);
        return 0;
    }
    case 13:
    case 18:
    case 24:
    case 27:
        return 0;
    default:
        return UNSUPPORTED;
    }
}
static U com_method(Cpu *c, PlayableRuntime *rt, void *user, U handle, U slot, const U *a, U argc) {
    (void)argc;
    DD *d = rt->ddraw;
    U kind = *(const U *)user;
    Object *o = lookup(d, handle, kind);
    if (!o) return INVALID;
    GuestMem *g = d->g;
    if (slot == 0) return output(d, a[2], o);
    if (slot == 1) return ++o->refs;
    if (slot == 2) return release(d, o);
    if (kind == DRAW) return draw_method(c, rt, d, slot, a);
    if (kind == SURFACE) return surface_method(d, o, slot, a);
    if (kind == PALETTE) {
        if (slot == 3) {
            if (!a[1]) return INVALID;
            g_put_u32(g, a[1], o->caps);
        }
        if (slot == 4 || slot == 6) {
            if (!entries(d, o->colors, a[2], a[3], a[4], slot == 6, 0)) return INVALID;
            if (slot == 6) {
                if (d->primary && d->primary->palette == o)
                    set_active(d, o->colors);
                else
                    d->view.palette_seq++;
            }
        }
    } else
        switch (slot) {
        case 3:
            if (a[3]) g_put_u32(g, a[3], 0);
            break;
        case 4:
        case 6:
            if (!a[1]) return INVALID;
            g_put_u32(g, a[1], slot == 4 ? o->hwnd : 0);
            break;
        case 8:
            o->hwnd = a[2];
            break;
        }
    return 0;
}

/* Printable ASCII, seven rows of five bits centered in an eight-pixel cell. */
static const uint8_t glyphs[95][7] = {
    {0},
    {4, 4, 4, 4, 4, 0, 4},
    {10, 10, 10},
    {10, 10, 31, 10, 31, 10, 10},
    {4, 15, 20, 14, 5, 30, 4},
    {24, 25, 2, 4, 8, 19, 3},
    {12, 18, 20, 8, 21, 18, 13},
    {4, 4, 8},
    {2, 4, 8, 8, 8, 4, 2},
    {8, 4, 2, 2, 2, 4, 8},
    {0, 21, 14, 31, 14, 21},
    {0, 4, 4, 31, 4, 4},
    {0, 0, 0, 0, 0, 4, 8},
    {0, 0, 0, 31},
    {0, 0, 0, 0, 0, 0, 4},
    {0, 1, 2, 4, 8, 16},
    {14, 17, 17, 17, 17, 17, 14},
    {4, 12, 4, 4, 4, 4, 14},
    {14, 17, 1, 2, 4, 8, 31},
    {30, 1, 1, 14, 1, 1, 30},
    {2, 6, 10, 18, 31, 2, 2},
    {31, 16, 16, 30, 1, 1, 30},
    {6, 8, 16, 30, 17, 17, 14},
    {31, 1, 2, 4, 8, 8, 8},
    {14, 17, 17, 14, 17, 17, 14},
    {14, 17, 17, 15, 1, 2, 12},
    {0, 0, 4, 0, 0, 4},
    {0, 0, 4, 0, 0, 4, 8},
    {2, 4, 8, 16, 8, 4, 2},
    {0, 0, 31, 0, 31},
    {8, 4, 2, 1, 2, 4, 8},
    {14, 17, 1, 2, 4, 0, 4},
    {14, 17, 23, 21, 23, 16, 14},
    {14, 17, 17, 31, 17, 17, 17},
    {30, 17, 17, 30, 17, 17, 30},
    {15, 16, 16, 16, 16, 16, 15},
    {30, 17, 17, 17, 17, 17, 30},
    {31, 16, 16, 30, 16, 16, 31},
    {31, 16, 16, 30, 16, 16, 16},
    {15, 16, 16, 23, 17, 17, 15},
    {17, 17, 17, 31, 17, 17, 17},
    {14, 4, 4, 4, 4, 4, 14},
    {7, 2, 2, 2, 2, 18, 12},
    {17, 18, 20, 24, 20, 18, 17},
    {16, 16, 16, 16, 16, 16, 31},
    {17, 27, 21, 21, 17, 17, 17},
    {17, 25, 25, 21, 19, 19, 17},
    {14, 17, 17, 17, 17, 17, 14},
    {30, 17, 17, 30, 16, 16, 16},
    {14, 17, 17, 17, 21, 18, 13},
    {30, 17, 17, 30, 20, 18, 17},
    {15, 16, 16, 14, 1, 1, 30},
    {31, 4, 4, 4, 4, 4, 4},
    {17, 17, 17, 17, 17, 17, 14},
    {17, 17, 17, 17, 17, 10, 4},
    {17, 17, 17, 21, 21, 21, 10},
    {17, 17, 10, 4, 10, 17, 17},
    {17, 17, 10, 4, 4, 4, 4},
    {31, 1, 2, 4, 8, 16, 31},
    {14, 8, 8, 8, 8, 8, 14},
    {0, 16, 8, 4, 2, 1},
    {14, 2, 2, 2, 2, 2, 14},
    {4, 10, 17},
    {0, 0, 0, 0, 0, 0, 31},
    {8, 4, 2},
    {0, 0, 14, 1, 15, 17, 15},
    {16, 16, 30, 17, 17, 17, 30},
    {0, 0, 15, 16, 16, 16, 15},
    {1, 1, 15, 17, 17, 17, 15},
    {0, 0, 14, 17, 31, 16, 14},
    {6, 8, 8, 30, 8, 8, 8},
    {0, 0, 15, 17, 15, 1, 14},
    {16, 16, 30, 17, 17, 17, 17},
    {4, 0, 12, 4, 4, 4, 14},
    {2, 0, 6, 2, 2, 18, 12},
    {16, 16, 18, 20, 24, 20, 18},
    {12, 4, 4, 4, 4, 4, 14},
    {0, 0, 26, 21, 21, 21, 21},
    {0, 0, 30, 17, 17, 17, 17},
    {0, 0, 14, 17, 17, 17, 14},
    {0, 0, 30, 17, 30, 16, 16},
    {0, 0, 15, 17, 15, 1, 1},
    {0, 0, 22, 25, 16, 16, 16},
    {0, 0, 15, 16, 14, 1, 30},
    {8, 8, 30, 8, 8, 8, 6},
    {0, 0, 17, 17, 17, 19, 13},
    {0, 0, 17, 17, 17, 10, 4},
    {0, 0, 17, 17, 21, 21, 10},
    {0, 0, 17, 10, 4, 10, 17},
    {0, 0, 17, 17, 15, 1, 14},
    {0, 0, 31, 2, 4, 8, 31},
    {2, 4, 4, 8, 4, 4, 2},
    {4, 4, 4, 4, 4, 4, 4},
    {8, 4, 4, 2, 4, 4, 8},
    {0, 0, 8, 21, 2},
};
static void font_string(GuestMem *g, U addr, char *out, size_t cap) {
    size_t i = 0;
    if (addr)
        for (; i + 1 < cap; i++)
            if (!(out[i] = g_u8(g, addr + (U)i))) break;
    out[i] = 0;
}
static int font_contains(const char *name, const char *part) {
    if (!*part) return 0;
    for (; *name; name++) {
        size_t i = 0;
        while (part[i] && tolower((unsigned char)name[i]) == tolower((unsigned char)part[i]))
            i++;
        if (!part[i]) return 1;
    }
    return 0;
}
static int font_equal(const char *a, const char *b) {
    return strlen(a) == strlen(b) && font_contains(a, b);
}
/* A .fot registered after CreateScalableFontResourceA is an alias. Keep
 * the parsed backing store alive for existing HFONTs until DD teardown. */
static int font_resource(PlayableRuntime *rt, const char *path, int remove) {
    DD *d = rt->ddraw;
    if (!rt->vfs || !*path) return 0;
    const char *ttf = font_equal(path, d->fot) ? d->ttf : path;
    Face *slot = NULL;
    for (int i = 0; i < MAX_FACES; i++) {
        Face *face = &d->faces[i];
        if (!face->data) {
            if (!slot) slot = face;
            continue;
        }
        if (font_equal(face->path, ttf) || font_equal(face->resource, path)) {
            if (remove) {
                if (!face->refs) return 0;
                face->refs--;
            } else
                face->refs++;
            return 1;
        }
    }
    if (!slot || remove) return 0;
    uint8_t *data = NULL;
    size_t size = 0;
    if (!playable_vfs_read_all(rt->vfs, ttf, &data, &size)) return 0;
    if (size > 16u * 1024 * 1024 || !tt_open(&slot->font, data, size)) {
        free(data);
        return 0;
    }
    strcpy(slot->path, ttf);
    strcpy(slot->resource, path);
    slot->data = data;
    slot->refs = 1;
    return 1;
}
static TTFont *font_match(PlayableRuntime *rt, const char *name) {
    DD *d = rt->ddraw;
    if (!d->probed && rt->vfs) {
        d->probed = 1;
        int known = 0;
        for (int i = 0; i < MAX_FACES; i++)
            known |= font_equal(d->faces[i].font.family, "Lee");
        if (!known) font_resource(rt, "lee_____.ttf", 0);
    }
    TTFont *match = NULL;
    for (int i = 0; i < MAX_FACES; i++) {
        Face *face = d->faces + i;
        if (!face->refs) continue;
        if (font_equal(name, face->font.family)) return &face->font;
        if (font_contains(name, face->font.family) ||
            (strlen(name) >= 3 && font_contains(face->font.family, name)))
            match = &face->font;
    }
    return match;
}
static TextFont logical_font(PlayableRuntime *rt, U p) {
    GuestMem *g = rt->g;
    char name[33];
    font_string(g, p + 28, name, sizeof name);
    int h = (int)g_u32(g, p), w = (int)g_u32(g, p + 4);
    int px = h ? min_int(512, h < 0 ? -max_int(h, -512) : h) : 16;
    TextFont f = {.face = font_match(rt, name),
                  .height = px,
                  .width = min_int(512, max_int(w, 0)),
                  .bold = (int)g_u32(g, p + 16) >= 600 || font_contains(name, "Bold"),
                  .italic = g_u8(g, p + 20) != 0 || font_contains(name, "Italic"),
                  .charset = g_u8(g, p + 23)};
    TTFont *t = f.face;
    if (t) {
        int cell = t->asc + t->desc;
        f.sy = (float)px / (h < 0 ? t->em : cell);
        f.sx = f.width ? (float)f.width / t->average : f.sy;
        f.ascent = (int)(t->asc * f.sy + .5f);
        f.height = max_int(1, (int)(cell * f.sy + .5f));
        if (font_contains(t->style, "Bold")) f.bold = 0;
        if (font_contains(t->style, "Italic")) f.italic = 0;
    } else {
        f.ascent = (px * 4 + 2) / 5;
        f.sx = f.width ? f.width / 5.f : px / 14.f;
    }
    return f;
}
static TextFont selected_font(DD *d, Object *dc) {
    Object *obj = lookup(d, dc->font, FONT);
    return obj ? obj->text : (TextFont){.height = 8, .ascent = 7, .sx = 1};
}
static int glyph_id(TextFont f, int ch) {
    if (f.face) return f.face->glyph[ch];
    return ch < 32 || ch > 126 ? '?' : ch;
}
static int advance(TextFont f, int g) {
    if (f.face) {
        int a = tt_advance(f.face, g);
        return a ? max_int(1, (int)(a * f.sx + .5f) + f.bold) : 0;
    }
    int units = strchr(" !.,:;'|ijlI", g) ? 3
                : strchr("()[]ft-r", g)   ? 4
                : strchr("MWmw@%", g)     ? 8
                                          : 6;
    return max_int(1, (int)(units * f.sx + .5f));
}
/* Resample the fallback at subpixel centers. Interpolate the stroke
 * boundaries so enlarging a digit doesn't double arbitrary rows/columns. */
static float ink(const uint8_t *rows, int x, int y) {
    return x >= 0 && x < 5 && y >= 0 && y < 7 && (rows[y] & (16 >> x)) ? 1.f : 0.f;
}
static TTBitmap fallback(TextFont f, int g) {
    const uint8_t *rows = glyphs[g - 32];
    int mask = 0;
    for (int i = 0; i < 7; i++)
        mask |= rows[i];
    if (!mask) return (TTBitmap){0};
    int l = 0, r = 4;
    while (!(mask & (16 >> l)))
        l++;
    while (!(mask & (16 >> r)))
        r--;
    int w = max_int(1, advance(f, g) - 1), h = max_int(1, (f.height * 7 + 4) / 10);
    TTBitmap b = {0, -h, w + (f.italic ? h / 5 : 0), h, NULL};
    b.alpha = calloc(b.w, h);
    if (!b.alpha) return b;
    for (int y = 0; y < 4 * h; y++) {
        float v = (y + .5f) * 7 / (4 * h) - .5f;
        int j = (int)floorf(v);
        float dy = v - j;
        int slant = f.italic ? (4 * h - 1 - y) / 5 : 0;
        for (int x = 0; x < 4 * w; x++) {
            float u = l + (x + .5f) * (r - l + 1) / (4 * w) - .5f;
            int i = (int)floorf(u);
            float dx = u - i;
            float a = ink(rows, i, j) * (1 - dx) + ink(rows, i + 1, j) * dx;
            float c = ink(rows, i, j + 1) * (1 - dx) + ink(rows, i + 1, j + 1) * dx;
            if (a * (1 - dy) + c * dy >= (f.bold ? .36f : .47f) && (x + slant) / 4 < b.w)
                b.alpha[y / 4 * b.w + (x + slant) / 4]++;
        }
    }
    return b;
}
static TTBitmap cached_glyph(DD *d, TextFont f, int g) {
    U key = g + 31u * f.height + 127u * f.width + 191u * f.bold + 71u * f.italic;
    CachedGlyph *entry = d->cache + key % CACHE_SIZE;
    TextFont old = entry->font;
    if (old.face != f.face || old.height != f.height || old.sx != f.sx || old.sy != f.sy ||
        old.bold != f.bold || old.italic != f.italic || entry->glyph != g) {
        free(entry->bitmap.alpha);
        entry->font = f;
        entry->glyph = g;
        entry->bitmap =
            f.face ? tt_render(f.face, g, f.sx, f.sy, f.bold ? .8f : 0, f.italic) : fallback(f, g);
    }
    return entry->bitmap;
}
static U mix_rgb(U bg, U fg, int a) {
    U result = 0;
    for (int shift = 0; shift <= 16; shift += 8)
        result |= ((((bg >> shift) & 255) * (16 - a) + ((fg >> shift) & 255) * a + 8) / 16)
                  << shift;
    return result;
}
static U text_blend(DD *d, Object *o, U fg, U bg, int alpha, uint16_t lut[256][16]) {
    if (alpha >= 15) return fg;

    if (o->bytes != 1) return encode(d, o, mix_rgb(unpack(o, bg), unpack(o, fg), alpha));
    if (lut[bg][alpha]) return lut[bg][alpha] - 1;
    const U *pal = table(d, o);
    U rgb = mix_rgb(pal[bg], pal[fg], alpha), index = closest(pal, rgb);
    /* On sparse palettes prefer the nearer endpoint over a tinted edge. */
    int error = 0;
    for (int shift = 0; shift <= 16; shift += 8) {
        int diff = (int)((rgb >> shift) & 255) - (int)((pal[index] >> shift) & 255);
        error += diff * diff;
    }
    if (error > 3 * 24 * 24) index = alpha >= 8 ? fg : bg;
    lut[bg][alpha] = index + 1;
    return index;
}
static U text_out(DD *d, Object *dc, Object *o, const U *a) {
    TextFont f = selected_font(d, dc);
    if (a[4] > 65535 || (!a[3] && a[4])) return 0;
    U fg = encode(d, o, dc->fg), bg = encode(d, o, dc->bg);
    int64_t x = (int)a[1], y = (int)a[2];
    if (a[4] > 0) d->gdi_draw_pending++;
    if (y >= o->h + 4096 || y + f.height + 4096 < 0) return 1;
    /* Paint the complete opaque run first to preserve neighboring overhangs. */
    if (dc->mode == 2) {
        int64_t end = x;
        for (U i = 0; i < a[4] && end < o->w; i++)
            end += advance(f, glyph_id(f, g_u8(d->g, a[3] + i)));
        for (int64_t j = y < 0 ? 0 : y; j < o->h && j < y + f.height; j++)
            for (int64_t k = x < 0 ? 0 : x; k < o->w && k < end; k++)
                put(d->g, o, k, j, bg);
    }
    /* Palette-relative text on transparent sprites can target an all-ones
     * clear index. When it is black like the ink, use the caller's matte
     * for partial coverage only. Leave all other destination colors intact. */
    const U *pal = table(d, o);
    int matte = o->bytes == 1 && o->has_table && dc->mode == 1 && (dc->bg >> 24) == 2 &&
                !(pal[255] & 0xf8f8f8) && !(pal[fg] & 0xe0e0e0);
    uint16_t lut[256][16] = {0};
    for (U i = 0; i < a[4] && x < o->w + 4096; i++) {
        int g = glyph_id(f, g_u8(d->g, a[3] + i));
        TTBitmap b = cached_glyph(d, f, g);
        if (b.alpha) {
            int64_t left = x + b.x, top = y + f.ascent + b.y;
            for (int j = 0; j < b.h; j++) {
                int64_t dy = top + j;
                if (dy < 0 || dy >= o->h) continue;
                for (int k = 0; k < b.w; k++) {
                    int64_t dx = left + k;
                    int alpha = b.alpha[j * b.w + k];
                    if (dx < 0 || dx >= o->w || alpha <= 1) continue;
                    U dst = 0;
                    if (alpha < 15) g_read(d->g, row(o, dy) + dx * o->bytes, &dst, o->bytes);
                    if (matte && dst == 255) dst = bg;
                    /* Give thin, unhinted pen strokes enough contrast on indexed displays. */
                    if (f.face && o->bytes == 1) alpha += alpha * (16 - alpha) / 32;
                    put(d->g, o, dx, dy, text_blend(d, o, fg, dst, alpha, lut));
                }
            }
        }
        x += advance(f, g);
    }
    return 1;
}
static int dib_info(DD *d, Object *o, U p, U usage, Object *dc) {
    GuestMem *g = d->g;
    if (!p || g_u32(g, p) < 40 || g_u32(g, p + 16)) return 0;
    int h = g_u32(g, p + 8);
    U depth = g_u16(g, p + 14);
    if (h == INT32_MIN || depth % 8 || !dimensions(o, g_u32(g, p + 4), h < 0 ? -h : h, depth / 8))
        return 0;
    o->bottom_up = h > 0;
    if (depth == 8) {
        U n = g_u32(g, p + 32);
        if (!n) n = 256;
        if (n > 256) return 0;
        U data = p + g_u32(g, p);
        memcpy(o->colors, d->active, 1024);
        if (usage == 1) {
            const U *pal = dc && dc->palette ? dc->palette->colors : d->active;
            for (U i = 0; i < n; i++)
                o->colors[i] = pal[g_u16(g, data + 2 * i) & 255];
        } else
            entries(d, o->colors, 0, n, data, 1, 1);
        o->has_table = 1;
    }
    return 1;
}
static U replace(U *slot, U value) {
    U old = *slot;
    *slot = value;
    return old;
}
static U stock_color(U handle) {
    static const U colors[] = {0xffffff, 0xc0c0c0, 0x808080, 0x404040, 0, 0, 0xffffff, 0};
    return handle - STOCK < 8 ? colors[handle - STOCK] : 0xffffff;
}
static U rectangle(DD *d, Object *dc, Object *o, Rect r, U brush, int outline) {
    if (r.w <= 0 || r.h <= 0) return 0;
    U fill = encode(d, o, stock_color(brush)), edge = encode(d, o, stock_color(dc->pen));
    int right = (U)r.x + r.w, bottom = (U)r.y + r.h;
    for (int y = max_int(0, r.y); y < min_int(o->h, bottom); y++)
        for (int x = max_int(0, r.x); x < min_int(o->w, right); x++) {
            if (outline && dc->pen != STOCK + 8 &&
                (x == r.x || y == r.y || x == right - 1 || y == bottom - 1))
                put(d->g, o, x, y, edge);
            else if (brush != STOCK + 5)
                put(d->g, o, x, y, fill);
        }
    return 1;
}
static U devices(DD *d, U index) {
    switch (index) {
    case 8:
        return d->w;
    case 10:
        return d->h;
    case 12:
        return 8;
    case 14:
        return 1;
    case 24:
    case 104:
        return 256;
    case 38:
        return 0x2f01;
    case 88:
    case 90:
        return 96;
    case 106:
        return 20;
    case 108:
        return 24;
    default:
        return 0;
    }
}

/* Keep the IAT signatures and stack cleanup in one table. */
#define IMPORTS(X)                                                                                     \
    X(ddraw, DirectDrawCreate, 3)                                                                      \
    X(ddraw, DirectDrawEnumerateA, 2)                                                                  \
    X(user32, GetDC, 1) X(user32, ReleaseDC, 2) X(user32, BeginPaint, 2) X(user32, EndPaint, 2)        \
        X(user32, FillRect, 3) X(gdi32, CreateCompatibleDC, 1) X(gdi32, DeleteDC, 1) X(                \
            gdi32, CreateDIBSection, 6) X(gdi32, SetDIBColorTable, 4) X(gdi32, SetDIBitsToDevice, 12)  \
            X(gdi32, SelectObject, 2) X(gdi32, DeleteObject, 1) X(gdi32, GetStockObject, 1)            \
                X(gdi32, CreatePalette, 1) X(gdi32, SelectPalette, 3) X(gdi32, RealizePalette, 1)      \
                    X(gdi32, SetPaletteEntries, 4) X(gdi32, GetSystemPaletteEntries, 4)                \
                        X(gdi32, SetSystemPaletteUse, 2) X(gdi32, CreateFontIndirectA, 1)              \
                            X(gdi32, AddFontResourceA, 1) X(gdi32, RemoveFontResourceA, 1)             \
                                X(gdi32, CreateScalableFontResourceA, 4) X(gdi32, SetMapperFlags, 2)   \
                                    X(gdi32, GdiFlush, 0) X(gdi32, GetDeviceCaps, 2)                   \
                                        X(gdi32, SetTextColor, 2) X(gdi32, SetBkColor, 2)              \
                                            X(gdi32, SetBkMode, 2) X(gdi32, GetTextExtentPoint32A, 4)  \
                                                X(gdi32, GetTextExtentExPointA, 7)                     \
                                                    X(gdi32, TextOutA, 5) X(gdi32, Rectangle, 5)       \
                                                        X(gdi32, BitBlt, 9) X(gdi32, StretchBlt, 11)
#define ID(lib, name, count) API_##name,
enum { IMPORTS(ID) API_COUNT };
#define ENTRY(lib, name, count) {#lib ".dll", #name, count},
static const struct {
    const char *dll, *name;
    U argc;
} imports[] = {IMPORTS(ENTRY)};

static U api(Cpu *c, PlayableRuntime *rt, U fn, const U *a) {
    DD *d = rt->ddraw;
    GuestMem *g = d->g;
    Object *dc = lookup(d, a[0], DC);
    /* A window DC may be acquired before DirectDraw creates its primary. */
    if (dc && dc->window_dc && !dc->target && d->primary) select_ref(d, &dc->target, d->primary);
    Object *o = dc ? dc->target : NULL;
    switch (fn) {
    case API_DirectDrawCreate: {
        if (!a[1]) return INVALID;
        Object *draw = make(d, DRAW);
        if (!draw) return NOMEM;
        g_put_u32(g, a[1], draw->handle);
        return 0;
    }
    case API_DirectDrawEnumerateA: {
        if (!a[0]) return INVALID;
        U sp = c->r[SP], args[] = {0, sp - 48, sp - 16, a[1]};
        c->r[SP] -= 48;
        static const char name[] = "Primary Display Driver", driver[] = "display";
        g_write(g, args[1], name, sizeof name);
        g_write(g, args[2], driver, sizeof driver);
        playable_invoke_guest_callback(c, rt, a[0], args, 4, 1);
        c->r[SP] = sp;
        return 0;
    }
    case API_GetDC:
    case API_BeginPaint:
    case API_CreateCompatibleDC: {
        dc = new_dc(d, fn == API_CreateCompatibleDC ? NULL : d->primary);
        if (!dc) return 0;
        dc->window_dc = fn != API_CreateCompatibleDC;
        if (fn == API_BeginPaint && a[1]) {
            U paint[16] = {dc->handle, 0, 0, 0, d->w, d->h};
            g_write(g, a[1], paint, sizeof paint);
        }
        return dc->handle;
    }
    case API_ReleaseDC:
    case API_EndPaint:
    case API_DeleteDC:
        if (fn != API_DeleteDC) dc = lookup(d, fn == API_EndPaint ? g_u32(g, a[1]) : a[1], DC);
        if (!dc) return 0;
        close_dc(d, dc);
        return 1;
    case API_CreateDIBSection: {
        if (!a[3]) return 0;
        g_put_u32(g, a[3], 0);
        Object *b = make(d, BITMAP);
        if (!b || !dib_info(d, b, a[1], a[2], dc) || !allocate_pixels(d, b)) {
            release(d, b);
            return 0;
        }
        g_put_u32(g, a[3], b->bits);
        return b->handle;
    }
    case API_DeleteObject: {
        Object *p = lookup(d, a[0], BITMAP);
        if (!p) p = lookup(d, a[0], LOGPAL);
        if (!p) p = lookup(d, a[0], FONT);
        if (!p || p->refs != 1) return 0;
        release(d, p);
        return 1;
    }
    case API_GetStockObject:
        return STOCK + a[0];
    case API_CreateFontIndirectA: {
        if (!a[0]) return 0;
        Object *f = make(d, FONT);
        if (!f) return 0;
        f->text = logical_font(rt, a[0]);
        return f->handle;
    }
    case API_CreatePalette: {
        Object *p = make(d, LOGPAL);
        if (!p) return 0;
        memcpy(p->colors, d->active, 1024);
        if (!entries(d, p->colors, 0, g_u16(g, a[0] + 2), a[0] + 4, 1, 0)) {
            release(d, p);
            return 0;
        }
        return p->handle;
    }
    case API_SetPaletteEntries: {
        Object *p = lookup(d, a[0], LOGPAL);
        return p && entries(d, p->colors, a[1], a[2], a[3], 1, 0) ? a[2] : 0;
    }
    case API_GetSystemPaletteEntries:
        if (!a[3]) return 256;
        return entries(d, d->active, a[1], a[2], a[3], 0, 0) ? a[2] : 0;
    case API_GetDeviceCaps:
        return devices(d, a[1]);
    case API_SetMapperFlags:
        return 0;
    case API_AddFontResourceA:
    case API_RemoveFontResourceA: {
        char path[260];
        font_string(g, a[0], path, sizeof path);
        return font_resource(rt, path, fn == API_RemoveFontResourceA);
    }
    case API_CreateScalableFontResourceA:
        font_string(g, a[1], d->fot, sizeof d->fot);
        font_string(g, a[2], d->ttf, sizeof d->ttf);
        return d->fot[0] && d->ttf[0];
    case API_GdiFlush:
    case API_SetSystemPaletteUse:
        return 1;
    }
    if (!dc) return 0;
    switch (fn) {
    case API_SelectPalette: {
        Object *p = lookup(d, a[1], LOGPAL);
        U old = dc->palette ? dc->palette->handle : STOCK + 15;
        if (!p && a[1] != STOCK + 15) return 0;
        select_ref(d, &dc->palette, p);
        return old;
    }
    case API_RealizePalette:
        if (!dc->palette) return 0;
        set_active(d, dc->palette->colors);
        return 256;
    case API_SelectObject: {
        Object *b = lookup(d, a[1], BITMAP);
        if (b || a[1] == STOCK + 21) {
            if (o && o->kind == SURFACE) return 0;
            U old = o ? o->handle : STOCK + 21;
            select_ref(d, &dc->target, b);
            return old;
        }
        if (a[1] - STOCK <= 5) return replace(&dc->brush, a[1]);
        if (a[1] - STOCK <= 8) return replace(&dc->pen, a[1]);
        if (a[1] - STOCK <= 17 || lookup(d, a[1], FONT)) return replace(&dc->font, a[1]);
        return 0;
    }
    case API_SetTextColor:
        return replace(&dc->fg, a[1]);
    case API_SetBkColor:
        return replace(&dc->bg, a[1]);
    case API_SetBkMode:
        return replace(&dc->mode, a[1]);
    case API_GetTextExtentPoint32A:
    case API_GetTextExtentExPointA: {
        int ex = fn == API_GetTextExtentExPointA;
        U p = a[ex ? 6 : 3];
        if (!p || a[2] > 65535 || (!a[1] && a[2])) return 0;
        TextFont f = selected_font(d, dc);
        U width = 0, fit = 0;
        for (U i = 0; i < a[2]; i++) {
            U step = advance(f, glyph_id(f, g_u8(g, a[1] + i)));
            if (step > INT32_MAX - width) return 0;
            width += step;
            if (ex && width <= a[3]) fit++;
            if (ex && a[5]) g_put_u32(g, a[5] + 4 * i, width);
        }
        if (ex && a[4]) g_put_u32(g, a[4], fit);
        g_put_u32(g, p, width);
        g_put_u32(g, p + 4, f.height);
        return 1;
    }
    }
    if (!o) return 0;
    switch (fn) {
    case API_SetDIBColorTable:
        if (o->kind != BITMAP || o->bytes != 1) return 0;
        return entries(d, o->colors, a[1], a[2], a[3], 1, 1) ? a[2] : 0;
    case API_SetDIBitsToDevice: {
        Object src = {0};
        if (!a[9] || !dib_info(d, &src, a[10], a[11], dc) || a[7] >= (U)src.h) return 0;
        src.bits = a[9];
        src.h = min_int(src.h - (int)a[7], a[8]);
        int h = min_int(a[4], src.h);
        Rect sr = {a[5], src.bottom_up ? (int)((U)src.h - h - a[6]) : (int)a[6], a[3], h};
        if (o == d->primary || (d->primary && o == d->primary->back)) d->gdi_draw_pending++;
        return blit(d, o, (Rect){a[1], a[2], a[3], h}, &src, sr, 0, 0) ? h : 0;
    }
    case API_TextOutA:
        return text_out(d, dc, o, a);
    case API_Rectangle:
        return rectangle(d, dc, o, (Rect){a[1], a[2], a[3] - a[1], a[4] - a[2]}, dc->brush, 1);
    case API_FillRect:
        return rectangle(d, dc, o, rect(g, a[1], o), a[2], 0);
    case API_BitBlt:
    case API_StretchBlt: {
        int stretch = fn == API_StretchBlt;
        Object *src = lookup(d, a[5], DC);
        Rect dr = {a[1], a[2], a[3], a[4]};
        Rect sr = {a[6], a[7], stretch ? (int)a[8] : dr.w, stretch ? (int)a[9] : dr.h};
        U rop = a[stretch ? 10 : 8];
        if (o == d->primary || (d->primary && o == d->primary->back)) d->gdi_draw_pending++;
        if (rop == 0x42 || rop == 0xff0062)
            return blit(d, o, dr, NULL, (Rect){0}, 0, encode(d, o, rop == 0x42 ? 0 : 0xffffff));
        return src && src->target && blit(d, o, dr, src->target, sr, 0, 0);
    }
    default:
        return 0;
    }
}
static int dispatch_api(Cpu *c, PlayableRuntime *rt, const char *dll, const char *sym, U site) {
    (void)dll;
    (void)site;
    for (U i = 0; i < API_COUNT; i++)
        if (!strcmp(sym, imports[i].name)) {
            U a[12] = {0}, argc = imports[i].argc;
            for (U j = 0; j < argc; j++)
                a[j] = playable_arg(c, j);
            playable_ret_stdcall(c, api(c, rt, i, a), argc);
            return 1;
        }
    return 0;
}
void playable_ddraw_register(PlayableRuntime *rt) {
    static const uint8_t draw[] = {3, 1, 1, 1, 4, 5, 4, 3, 5, 5, 1, 3, 2, 3, 2, 2, 2, 2, 2, 1, 3, 4, 3};
    static const uint8_t surf[] = {3, 1, 1, 2, 2, 6, 4, 6, 3, 3, 4, 3, 3, 2, 2, 2, 3, 2,
                                   2, 3, 2, 2, 2, 3, 1, 5, 2, 1, 2, 3, 3, 2, 2, 6, 2, 3};
    static const uint8_t pal[] = {3, 1, 1, 2, 5, 4, 5}, clip[] = {3, 1, 1, 4, 2, 3, 2, 3, 3};
    static U kinds[] = {DRAW, SURFACE, PALETTE, CLIPPER};
    static const struct {
        const char *name;
        U count;
        const uint8_t *argc;
    } classes[] = {{"IDirectDraw", sizeof draw, draw},
                   {"IDirectDrawSurface", sizeof surf, surf},
                   {"IDirectDrawPalette", sizeof pal, pal},
                   {"IDirectDrawClipper", sizeof clip, clip}};
    DD *d = rt->ddraw;
    d->dispatch = rt->dispatch;
    for (U i = 0; i < 4; i++)
        d->classes[i] = playable_com_register_class(rt->dispatch, classes[i].name, classes[i].count,
                                                    classes[i].argc, com_method, &kinds[i]);
    for (U i = 0; i < API_COUNT; i++)
        playable_iat_register(rt->dispatch, imports[i].dll, imports[i].name, dispatch_api);
}
