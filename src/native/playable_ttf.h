#ifndef PLAYABLE_TTF_H
#define PLAYABLE_TTF_H
/* Private, unhinted TrueType reader for ANSI GDI. All views borrow the VFS
 * buffer. Work limits also bound cyclic composites and pathological curves. */
#include <stdint.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    const uint8_t *p;
    size_t n;
} TTSpan;
typedef struct {
    TTSpan loca, glyf, hmtx;
    int em, asc, desc, gap, count, metrics, wide, average;
    char family[64], style[64];
    uint16_t glyph[256];
} TTFont;
static TTSpan tt_slice(TTSpan s, size_t off, size_t n) {
    if (off > s.n || n > s.n - off) return (TTSpan){0};
    return (TTSpan){s.p + off, n};
}
static int tt_u(TTSpan s, size_t i) {
    TTSpan t = tt_slice(s, i, 2);
    return t.p ? t.p[0] * 256 + t.p[1] : 0;
}
static int tt_s(TTSpan s, size_t i) { return (int16_t)tt_u(s, i); }
static uint32_t tt_long(TTSpan s, size_t i) {
    return ((uint32_t)tt_u(s, i) << 16) | tt_u(s, i + 2);
}
static TTSpan tt_table(TTSpan file, const char *tag) {
    for (int i = 0; i < tt_u(file, 4); i++) {
        size_t p = 12 + 16 * i;
        if (!memcmp(file.p + p, tag, 4))
            return tt_slice(file, tt_long(file, p + 8), tt_long(file, p + 12));
    }
    return (TTSpan){0};
}
static int tt_names(TTFont *f, TTSpan names) {
    int n = tt_u(names, 2), rank[2] = {0};
    if (names.n < 6u + 12 * n) return 0;
    for (int i = 0; i < n; i++) {
        int p = 6 + 12 * i, id = tt_u(names, p + 6), platform = tt_u(names, p);
        if ((id != 1 && id != 2) || (platform != 0 && platform != 1 && platform != 3)) continue;
        int score = platform == 1 ? 1 : tt_u(names, p + 4) == 0x409 ? 3 : 2;
        if (rank[id - 1] >= score) continue;
        TTSpan str = tt_slice(names, tt_u(names, 4) + tt_u(names, p + 10), tt_u(names, p + 8));
        int step = platform == 1 ? 1 : 2;
        if (!str.n || str.n % step) continue;
        char *out = id == 1 ? f->family : f->style;
        size_t j = 0;
        for (; j < 63 && j < str.n / step; j++) {
            int c = step == 1 ? str.p[j] : tt_u(str, 2 * j);
            out[j] = c >= 32 && c < 127 ? c : '?';
        }
        out[j] = 0;
        rank[id - 1] = score;
    }
    return f->family[0] != 0;
}
/* Decode once at load time. GDI's input is single-byte Windows ANSI. */
static int tt_map(TTFont *f, TTSpan cmap) {
    static const uint16_t cp1252[32] = {
        8364, 129,  8218, 402,  8222, 8230, 8224, 8225, 710, 8240, 352, 8249, 338, 141, 381, 143,
        144,  8216, 8217, 8220, 8221, 8226, 8211, 8212, 732, 8482, 353, 8250, 339, 157, 382, 376};
    int n = tt_u(cmap, 2), best = 0;
    if (n > 256 || cmap.n < 4u + 8 * n) return 0;
    TTSpan s = {0};
    for (int i = 0; i < n; i++) {
        int p = 4 + 8 * i, platform = tt_u(cmap, p);
        size_t off = tt_long(cmap, p + 4);
        if (off >= cmap.n) continue;
        TTSpan sub = tt_slice(cmap, off, cmap.n - off);
        sub = tt_slice(sub, 0, tt_u(sub, 2));
        int fmt = tt_u(sub, 0);
        if ((fmt != 4 && fmt != 0 && fmt != 6) || sub.n < 6) continue;
        int score = (platform == 3 || platform == 0 ? 4 : 0) + (fmt == 4 ? 3 : fmt == 6 ? 2 : 1);
        if (score > best) {
            best = score;
            s = sub;
        }
    }
    if (!best) return 0;
    int fmt = tt_u(s, 0), seg = tt_u(s, 6) / 2;
    if (fmt == 0 && s.n < 262) return 0;
    if (fmt == 6 && s.n < 10u + 2 * tt_u(s, 8)) return 0;
    if (fmt == 4) {
        if (!seg || tt_u(s, 6) % 2 || s.n < 16u + 8 * seg) return 0;
        for (int i = 0; i < seg; i++) {
            int end = tt_u(s, 14 + 2 * i), start = tt_u(s, 16 + 2 * seg + 2 * i);
            int r = 16 + 6 * seg + 2 * i, offset = tt_u(s, r);
            /* Some legacy cmaps repeat an endpoint. First matching segment wins. */
            if (start > end || (i && end < tt_u(s, 12 + 2 * i))) return 0;
            if (offset && (offset % 2 || r + offset + 2u * (end - start + 1) > s.n)) return 0;
        }
    }
    for (int b = 0; b < 256; b++) {
        int c = (b >= 128 && b < 160 && fmt != 0) ? cp1252[b - 128] : b, g = 0;
        if (fmt == 0)
            g = s.p[6 + b];
        else if (fmt == 6) {
            int j = c - tt_u(s, 6);
            if (j >= 0 && j < tt_u(s, 8)) g = tt_u(s, 10 + 2 * j);
        } else {
            for (int i = 0; i < seg; i++) {
                if (c > tt_u(s, 14 + 2 * i)) continue;
                int start = tt_u(s, 16 + 2 * seg + 2 * i);
                if (c < start) break;
                int r = 16 + 6 * seg + 2 * i, offset = tt_u(s, r);
                g = offset ? tt_u(s, r + offset + 2 * (c - start)) : c;
                if (g || !offset) g = (g + tt_s(s, r - 2 * seg)) & 65535;
                break;
            }
        }
        f->glyph[b] = g < f->count ? g : 0;
    }
    return 1;
}
static uint32_t tt_location(const TTFont *f, int g) {
    return f->wide ? tt_long(f->loca, 4 * g) : 2u * tt_u(f->loca, 2 * g);
}
static int tt_advance(const TTFont *f, int g) {
    return tt_u(f->hmtx, 4 * (g < f->metrics ? g : f->metrics - 1));
}
static int tt_open(TTFont *f, const uint8_t *data, size_t size) {
    *f = (TTFont){0};
    TTSpan file = {data, size};
    if (!data || size < 12 || (tt_long(file, 0) != 65536 && memcmp(data, "true", 4)) ||
        size < 12u + 16 * tt_u(file, 4))
        return 0;
    TTSpan head = tt_table(file, "head"), maxp = tt_table(file, "maxp"),
           hhea = tt_table(file, "hhea");
    if (head.n < 54 || maxp.n < 6 || hhea.n < 36 || tt_long(head, 12) != 0x5f0f3cf5) return 0;
    f->em = tt_u(head, 18);
    f->wide = tt_u(head, 50);
    f->count = tt_u(maxp, 4);
    f->asc = tt_s(hhea, 4);
    f->desc = -tt_s(hhea, 6);
    f->gap = tt_s(hhea, 8);
    f->metrics = tt_u(hhea, 34);
    f->loca = tt_table(file, "loca");
    f->glyf = tt_table(file, "glyf");
    f->hmtx = tt_table(file, "hmtx");
    if (f->em < 16 || f->em > 16384 || f->wide > 1 || f->asc <= 0 || f->desc < 0 || !f->metrics ||
        f->metrics > f->count || !f->glyf.p || f->loca.n < (f->count + 1) * (f->wide ? 4u : 2u) ||
        f->hmtx.n < 2u * (f->count + f->metrics))
        return 0;
    uint32_t prev = 0;
    for (int i = 0; i <= f->count; i++) {
        uint32_t off = tt_location(f, i);
        if (off < prev || off > f->glyf.n) return 0;
        prev = off;
    }
    f->average = tt_s(tt_table(file, "OS/2"), 2);
    if (f->average <= 0) f->average = f->em / 2;
    return tt_names(f, tt_table(file, "name")) && tt_map(f, tt_table(file, "cmap"));
}

enum { TT_POINTS = 4096, TT_EDGES = 8192 };
typedef struct {
    float x, y;
    int flags, end;
} TTPoint;
typedef struct {
    TTPoint pts[TT_POINTS];
    int n, components;
} TTOutline;
static int tt_simple(TTOutline *o, TTSpan s, int contours) {
    if (!contours) return 1;
    if (s.n < 12u + 2 * contours) return 0;
    int count = 1 + tt_u(s, 8 + 2 * contours);
    if (count > TT_POINTS - o->n) return 0;
    TTPoint *pts = o->pts + o->n;
    int prev = -1;
    for (int i = 0; i < contours; i++) {
        int end = tt_u(s, 10 + 2 * i);
        if (end <= prev || end >= count) return 0;
        pts[end].end = 1;
        prev = end;
    }
    size_t pos = 12 + 2 * contours + tt_u(s, 10 + 2 * contours);
    for (int i = 0; i < count;) {
        if (pos >= s.n) return 0;
        int flag = s.p[pos++], run = 1;
        if (flag & 8) {
            if (pos >= s.n) return 0;
            run += s.p[pos++];
        }
        if (i + run > count) return 0;
        while (run--)
            pts[i++].flags = flag;
    }
    for (int axis = 0; axis < 2; axis++) {
        int v = 0;
        for (int i = 0; i < count; i++) {
            int flags = pts[i].flags >> axis;
            if (flags & 2) {
                if (pos >= s.n) return 0;
                int delta = s.p[pos++];
                v += (flags & 16) ? delta : -delta;
            } else if (!(flags & 16)) {
                if (pos + 2 > s.n) return 0;
                v += tt_s(s, pos);
                pos += 2;
            }
            if (axis)
                pts[i].y = v;
            else
                pts[i].x = v;
        }
    }
    o->n += count;
    return 1;
}
static int tt_outline(const TTFont *f, int g, TTOutline *o, int depth) {
    if (depth > 12 || ++o->components > 128 || g < 0 || g >= f->count) return 0;
    uint32_t start = tt_location(f, g), len = tt_location(f, g + 1) - start;
    if (!len) return 1;
    TTSpan s = tt_slice(f->glyf, start, len);
    if (s.n < 10) return 0;
    int contours = tt_s(s, 0);
    if (contours >= 0) return tt_simple(o, s, contours);
    if (contours != -1) return 0;
    size_t pos = 10;
    int base = o->n, flags;
    do {
        if (pos + 4 > s.n) return 0;
        flags = tt_u(s, pos);
        int child = tt_u(s, pos + 2), words = flags & 1, xy = flags & 2;
        pos += 4;
        int bytes = words ? 2 : 1;
        if (pos + 2 * bytes > s.n) return 0;
        int a = words ? tt_u(s, pos) : s.p[pos],
            b = words ? tt_u(s, pos + bytes) : s.p[pos + bytes];
        pos += 2 * bytes;
        float xx = 1, xyScale = 0, yxScale = 0, yy = 1;
        if (flags & 8) {
            xx = yy = tt_s(s, pos) / 16384.f;
            pos += 2;
        } else if (flags & 64) {
            xx = tt_s(s, pos) / 16384.f;
            yy = tt_s(s, pos + 2) / 16384.f;
            pos += 4;
        } else if (flags & 128) {
            xx = tt_s(s, pos) / 16384.f;
            yxScale = tt_s(s, pos + 2) / 16384.f;
            xyScale = tt_s(s, pos + 4) / 16384.f;
            yy = tt_s(s, pos + 6) / 16384.f;
            pos += 8;
        }
        int first = o->n;
        if (pos > s.n || !tt_outline(f, child, o, depth + 1)) return 0;
        for (int i = first; i < o->n; i++) {
            TTPoint *p = o->pts + i;
            float x = p->x, y = p->y;
            p->x = x * xx + y * xyScale;
            p->y = x * yxScale + y * yy;
        }
        float dx, dy;
        if (xy) {
            int x = words ? (int16_t)a : (int8_t)a, y = words ? (int16_t)b : (int8_t)b;
            dx = (flags & 2048) ? x * xx + y * xyScale : x;
            dy = (flags & 2048) ? x * yxScale + y * yy : y;
        } else {
            if (base + a >= first || first + b >= o->n) return 0;
            dx = o->pts[base + a].x - o->pts[first + b].x;
            dy = o->pts[base + a].y - o->pts[first + b].y;
        }
        for (int i = first; i < o->n; i++) {
            o->pts[i].x += dx;
            o->pts[i].y += dy;
        }
    } while (flags & 32);
    return !(flags & 256) || pos + 2 + tt_u(s, pos) <= s.n;
}

typedef struct {
    float x, y, x2, y2;
} TTEdge;
typedef struct {
    float x;
    int winding;
} TTHit;
typedef struct {
    int x, y, w, h;
    uint8_t *alpha;
} TTBitmap;
static TTPoint tt_mid(TTPoint a, TTPoint b) {
    return (TTPoint){(a.x + b.x) * .5f, (a.y + b.y) * .5f, 1, 0};
}
static int tt_line(TTEdge *edges, int *n, TTPoint a, TTPoint b) {
    if (a.y == b.y) return 1;
    if (*n == TT_EDGES) return 0;
    edges[(*n)++] = (TTEdge){a.x, a.y, b.x, b.y};
    return 1;
}
static int tt_quad(TTEdge *edges, int *n, TTPoint a, TTPoint b, TTPoint c, int depth) {
    TTPoint mid = tt_mid(a, c);
    if (depth >= 8 || (fabsf(mid.x - b.x) < .2f && fabsf(mid.y - b.y) < .2f))
        return tt_line(edges, n, a, c);
    TTPoint l = tt_mid(a, b), r = tt_mid(b, c), m = tt_mid(l, r);
    return tt_quad(edges, n, a, l, m, depth + 1) && tt_quad(edges, n, m, r, c, depth + 1);
}
static int tt_contour(TTEdge *edges, int *n, TTPoint *p, int count) {
    TTPoint first = p[0], last = p[count - 1];
    int i = 0;
    if (first.flags & 1)
        i++;
    else if (last.flags & 1) {
        first = last;
        count--;
    } else
        first = tt_mid(last, first);
    TTPoint cur = first;
    while (i < count) {
        TTPoint b = p[i++];
        if (b.flags & 1) {
            if (!tt_line(edges, n, cur, b)) return 0;
            cur = b;
        } else {
            TTPoint c = i < count ? p[i] : first;
            if (c.flags & 1)
                i++;
            else
                c = tt_mid(b, c);
            if (!tt_quad(edges, n, cur, b, c, 0)) return 0;
            cur = c;
        }
    }
    return tt_line(edges, n, cur, first);
}
static int tt_compare(const void *a, const void *b) {
    float x = ((const TTHit *)a)->x, y = ((const TTHit *)b)->x;
    return (x > y) - (x < y);
}
/* Nonzero winding at four subrows. Merge expanded spans before accumulating
 * coverage so synthetic bold never counts a sample twice. */
static int tt_scan(TTBitmap *bmp, TTEdge *edges, int n, float bold) {
    if (!n || n * bmp->h > 2000000) return 0;
    TTHit *hits = malloc(n * sizeof *hits);
    if (!hits) return 0;
    bmp->alpha = calloc(bmp->w, bmp->h);
    if (!bmp->alpha) {
        free(hits);
        return 0;
    }
    for (int j = 0; j < 4 * bmp->h; j++) {
        float y = bmp->y + (j + .5f) * .25f;
        int k = 0;
        for (int i = 0; i < n; i++) {
            TTEdge e = edges[i];
            if ((e.y > y) == (e.y2 > y)) continue;
            float t = (y - e.y) / (e.y2 - e.y);
            hits[k++] = (TTHit){e.x + t * (e.x2 - e.x), e.y < e.y2 ? 1 : -1};
        }
        qsort(hits, k, sizeof *hits, tt_compare);
        int winding = 0, x = 0;
        for (int i = 0; i < k; i++) {
            float edge = hits[i].x - bmp->x;
            if (!winding) {
                int left = (int)ceilf(4 * edge - .5f);
                if (left > x) x = left;
            }
            winding += hits[i].winding;
            if (!winding) {
                int right = (int)ceilf(4 * (edge + bold) - .5f);
                for (; x < right && x < 4 * bmp->w; x++)
                    bmp->alpha[j / 4 * bmp->w + x / 4]++;
            }
        }
    }
    free(hits);
    return 1;
}
static TTBitmap tt_render(const TTFont *f, int g, float sx, float sy, float bold, int italic) {
    TTBitmap bmp = {0};
    TTOutline *o = calloc(1, sizeof *o);
    TTEdge *edges = NULL;
    if (!o || !tt_outline(f, g, o, 0) || !o->n) goto done;
    edges = malloc(TT_EDGES * sizeof *edges);
    if (!edges) goto done;
    int left = 4096, top = 4096, right = -4096, bottom = -4096, n = 0, first = 0;
    for (int i = 0; i < o->n; i++) {
        TTPoint *p = o->pts + i;
        p->x = p->x * sx + (italic ? .22f * sy * p->y : 0);
        p->y *= -sy;
        if (!(fabsf(p->x) <= 4096 && fabsf(p->y) <= 4096)) goto done;
        if (p->x < left) left = (int)floorf(p->x);
        if (p->x + bold > right) right = (int)ceilf(p->x + bold);
        if (p->y < top) top = (int)floorf(p->y);
        if (p->y > bottom) bottom = (int)ceilf(p->y);
        if (p->end) {
            if (!tt_contour(edges, &n, o->pts + first, i - first + 1)) goto done;
            first = i + 1;
        }
    }
    if (right > left && bottom > top && (right - left) * (bottom - top) <= 65536) {
        bmp = (TTBitmap){left, top, right - left, bottom - top, NULL};
        tt_scan(&bmp, edges, n, bold);
    }
done:
    free(edges);
    free(o);
    return bmp;
}
#endif
