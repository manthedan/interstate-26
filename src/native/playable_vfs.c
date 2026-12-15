#define _XOPEN_SOURCE 700
#include "playable_vfs.h"
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <limits.h>
#include <stdlib.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
EM_JS(int, js_playable_vfs_ensure, (const char *rel_path), {
    if (typeof Module.onVfsEnsure === 'function') {
        return Module.onVfsEnsure(UTF8ToString(rel_path)) ? 1 : 0;
    }
    return 0;
});
#endif

enum { CAP = 128, PATH_CAP = 1024, STREAM = 0x73010000, FILE_HANDLE = 0x73020000,
       MAPPING = 0x73030000, SEARCH = 0x73040000, STREAM_FD_BASE = 0x1000 };
typedef struct {
    FILE *fp;
    int writable, readable, text;
    char rel[PATH_CAP];
} File;
typedef struct {
    char name[260];
    struct stat st;
    uint32_t attributes;
} Entry;
typedef struct {
    Entry *entries;
    size_t count, next;
} Search;
typedef struct { int fd; uint32_t size; } Mapping;
// Only deviations from the host metadata need an entry. DOS flags are
// session-local and never change host permissions.
typedef struct Metadata {
    struct Metadata *next;
    uint32_t attributes;
    int deleted;
    char rel[];
} Metadata;

struct PlayableVfs {
    GuestMem *g;
    PlayableHeap *heap;
    char base[PATH_CAP], overlay[PATH_CAP], label[256], last_mission[256];
    uint32_t serial, mission_gen;
    PlayableVfsDirtyCb dirty;
    void *user;
    Metadata *metadata;
    File streams[CAP], descriptors[CAP], handles[CAP];
    Mapping maps[CAP];
    uint32_t views[CAP];
    Search searches[CAP];
};

static int under(const char *root, const char *path) {
    size_t n = strlen(root);
    return !strncmp(root, path, n) && (n == 1 || !path[n] || path[n] == '/');
}

PlayableVfs *playable_vfs_create(GuestMem *g, PlayableHeap *heap, const char *base, const char *overlay) {
    if (!base || !overlay) return NULL;
    char b[PATH_MAX], o[PATH_MAX];
    struct stat st;
    if (!realpath(base, b) || stat(b, &st) || !S_ISDIR(st.st_mode)) return NULL;
    if (!realpath(overlay, o)) {
        // Check the parent before creating even the overlay root.
        if (errno != ENOENT || strlen(overlay) >= sizeof o) return NULL;
        char parent[PATH_MAX];
        strcpy(parent, overlay);
        char *slash = strrchr(parent, '/');
        if (slash) *(slash == parent ? slash + 1 : slash) = 0;
        if (!realpath(slash ? parent : ".", o) || under(b, o) ||
            mkdir(overlay, 0777) || !realpath(overlay, o)) return NULL;
    }
    if (stat(o, &st) || !S_ISDIR(st.st_mode) || under(b, o) || under(o, b) ||
        strlen(b) >= PATH_CAP || strlen(o) >= PATH_CAP) return NULL;
    PlayableVfs *v = calloc(1, sizeof *v);
    if (!v) return NULL;
    v->g = g;
    v->heap = heap;
    strcpy(v->base, b);
    strcpy(v->overlay, o);
    playable_vfs_set_volume(v, "NITRO", 0x19761998u);
    for (int i = 0; i < CAP; ++i) v->maps[i].fd = -1;
    return v;
}

void playable_vfs_set_volume(PlayableVfs *v, const char *label, uint32_t serial) {
    snprintf(v->label, sizeof v->label, "%s", label ? label : "NITRO");
    v->serial = serial;
}

void playable_vfs_set_dirty_cb(PlayableVfs *v, PlayableVfsDirtyCb cb, void *user) {
    v->dirty = cb;
    v->user = user;
}

static int append(char *path, const char *name) {
    size_t n = strlen(path), m = strlen(name);
    if (n + !!n + m >= PATH_CAP) return 0;
    if (n) path[n++] = '/';
    memcpy(path + n, name, m + 1);
    return 1;
}

static int normalize(const char *path, char *rel) {
    if (!path || !*path || strlen(path) >= PATH_CAP) return 0;
    int drive = path[1] == ':' && isalpha((unsigned char)*path);
    int install = drive && tolower((unsigned char)*path) == 'c';
    char tmp[PATH_CAP], *save;
    strcpy(tmp, path + 2 * drive);
    *rel = 0;
    for (char *p = strtok_r(tmp, "/\\", &save); p; p = strtok_r(NULL, "/\\", &save)) {
        if (!strcmp(p, ".")) continue;
        int prefix = install && !strcasecmp(p, "i76");
        install = 0;
        if (prefix) continue;
        if (!strcmp(p, "..")) {
            if (!*rel) return 0;
            char *last = strrchr(rel, '/');
            *(last ? last : rel) = 0;
        } else if (strchr(p, ':') || strlen(p) > 255 || !append(rel, p)) return 0;
    }
    return 1;
}

static Metadata **metadata(PlayableVfs *v, const char *rel) {
    Metadata **t = &v->metadata;
    while (*t && strcasecmp((*t)->rel, rel)) t = &(*t)->next;
    return t;
}

static int deleted(PlayableVfs *v, const char *rel) {
    Metadata *m = *metadata(v, rel);
    return m && m->deleted;
}

static int set_metadata(PlayableVfs *v, const char *rel, uint32_t attributes, int removed) {
    Metadata **link = metadata(v, rel);
    if (!*link) {
        *link = calloc(1, sizeof **link + strlen(rel) + 1);
        if (!*link) return 0;
        strcpy((*link)->rel, rel);
    }
    (*link)->attributes = attributes;
    (*link)->deleted = removed;
    return 1;
}

static void clear_metadata(PlayableVfs *v, const char *rel) {
    Metadata **link = metadata(v, rel), *t = *link;
    if (t) {
        *link = t->next;
        free(t);
    }
}

void playable_vfs_add_tombstone(PlayableVfs *v, const char *path) {
    char rel[PATH_CAP];
    if (normalize(path, rel) && *rel) set_metadata(v, rel, 0, 1);
}

typedef struct {
    char base[PATH_CAP], overlay[PATH_CAP], rel[PATH_CAP];
    int lower, upper, exists;
    struct stat st;
} Path;

static const char *visible(const Path *p) { return p->upper ? p->overlay : p->base; }

// Append the actual directory spelling. Never follow guest-selected symlinks.
static int descend(char *path, const char *part, struct stat *st) {
    DIR *dir = opendir(path);
    if (!dir) return -1;
    struct dirent *ent;
    while ((ent = readdir(dir)) && strcasecmp(ent->d_name, part)) {}
    int ok = append(path, ent ? ent->d_name : part);
    int found = ent != NULL;
    closedir(dir);
    if (!ok) return -1;
    if (!found) return 0;
    if (lstat(path, st) || !(S_ISREG(st->st_mode) || S_ISDIR(st->st_mode))) return -1;
    return 1;
}

static int resolve_once(PlayableVfs *v, const char *name, Path *p, int parents) {
    char rel[PATH_CAP], *save;
    if (!normalize(name, rel)) return 0;
    strcpy(p->base, v->base);
    strcpy(p->overlay, v->overlay);
    p->lower = p->upper = p->exists = 1;
    *p->rel = 0;
    if (!*rel) return !stat(p->overlay, &p->st);
    char *part = strtok_r(rel, "/", &save);
    while (part) {
        char *next = strtok_r(NULL, "/", &save);
        struct stat low, high;
        if (p->lower) p->lower = descend(p->base, part, &low);
        if (p->lower < 0) return 0;
        const char *fallback = p->lower ? strrchr(p->base, '/') + 1 : part;
        if (p->upper) p->upper = descend(p->overlay, fallback, &high);
        else if (!append(p->overlay, fallback)) return 0;
        if (p->upper < 0) return 0;
        strcpy(p->rel, p->overlay + strlen(v->overlay) + 1);
        p->exists = (p->upper || p->lower) && !deleted(v, p->rel);
        if (p->upper) p->st = high;
        else if (p->lower) p->st = low;
        if (!next) return 1;
        if ((p->exists && !S_ISDIR(p->st.st_mode)) || deleted(v, p->rel)) return 0;
        if (p->lower && !S_ISDIR(low.st_mode)) p->lower = 0;
        if (!p->upper && parents) {
            if (mkdir(p->overlay, 0777)) return 0;
            p->upper = 1;
        }
        if (!p->upper && !p->lower) return 0;
        part = next;
    }
    return 1;
}

static int resolve(PlayableVfs *v, const char *name, Path *p, int parents) {
    int ok = resolve_once(v, name, p, parents);
#ifdef __EMSCRIPTEN__
    if (!ok || !p->exists) {
        char norm[PATH_CAP];
        if (normalize(name, norm) && *norm && !deleted(v, norm) &&
            js_playable_vfs_ensure(norm)) {
            ok = resolve_once(v, name, p, parents);
        }
    }
#endif
    return ok;
}

// Stage copies next to the destination so a failed copy cannot shadow the base.
static int copy_bytes(const char *from, const char *to) {
    char tmp[PATH_CAP];
    strcpy(tmp, to);
    *strrchr(tmp, '/') = 0;
    if (!append(tmp, ".copy-XXXXXX")) return 0;
    FILE *in = fopen(from, "rb");
    if (!in) return 0;
    int fd = mkstemp(tmp);
    FILE *out = fd < 0 ? NULL : fdopen(fd, "wb");
    int ok = out != NULL;
    if (out) {
        unsigned char buf[4096];
        size_t n;
        while ((n = fread(buf, 1, sizeof buf, in))) {
            if (fwrite(buf, 1, n, out) != n) { ok = 0; break; }
        }
        if (fclose(out) || ferror(in)) ok = 0;
    } else if (fd >= 0) close(fd);
    fclose(in);
    if (ok && !rename(tmp, to)) return 1;
    if (fd >= 0) unlink(tmp);
    return 0;
}

enum { READ = 1, WRITE = 2, CREATE = 4, EXCLUSIVE = 8, TRUNCATE = 16, APPEND = 32, TEXT = 64 };

static uint32_t open_file(PlayableVfs *v, File *table, const char *name, int flags) {
    unsigned i = 0;
    while (i < CAP && table[i].fp) ++i;
    int write = flags & WRITE;
    Path p;
    if (i == CAP || !resolve(v, name, &p, !!(flags & CREATE)) ||
        (p.exists ? (flags & EXCLUSIVE) || !S_ISREG(p.st.st_mode) : !(flags & CREATE))) return 0;
    int fresh = !p.exists || (flags & TRUNCATE);
    int modify = write || fresh;
    if (modify && p.upper && (!S_ISREG(p.st.st_mode) || p.st.st_nlink > 1)) return 0;
    /* OPEN_EXISTING and r+ also need overlay parents for copy-up.
     * Only materialize them after verifying the base file exists. */
    if (modify && !p.upper && !(flags & CREATE) && !resolve(v, name, &p, 1)) return 0;
    if (modify && !fresh && !p.upper && !copy_bytes(p.base, p.overlay)) return 0;
    const char *mode = !modify ? "rb" : fresh ? "w+b" : flags & APPEND ? "a+b" : "r+b";
    File *f = table + i;
    f->fp = fopen(modify ? p.overlay : visible(&p), mode);
    if (!f->fp) return 0;
    if ((flags & APPEND) && fresh) {
        // Reopen truncated or newly created files in append mode so seeks
        // affect reads only, including for a+ and _O_APPEND.
        f->fp = freopen(p.overlay, "a+b", f->fp);
        if (!f->fp) return 0;
    }
    if (table != v->streams) setvbuf(f->fp, NULL, _IONBF, 0);
    f->writable = write;
    f->readable = flags & READ;
    f->text = !!(flags & TEXT);
    strcpy(f->rel, p.rel);
    if (!write && p.rel[0]) {
        size_t rl = strlen(p.rel);
        if (rl >= 4) {
            const char *ext = p.rel + rl - 4;
            if ((ext[0] == '.' &&
                 ((tolower((unsigned char)ext[1]) == 'm' && tolower((unsigned char)ext[2]) == 's' && tolower((unsigned char)ext[3]) == 'n') ||
                  (tolower((unsigned char)ext[1]) == 'c' && tolower((unsigned char)ext[2]) == 'b' && tolower((unsigned char)ext[3]) == 't') ||
                  (tolower((unsigned char)ext[1]) == 'r' && tolower((unsigned char)ext[2]) == 'a' && tolower((unsigned char)ext[3]) == 'c')))) {
                snprintf(v->last_mission, sizeof v->last_mission, "%s", p.rel);
                v->mission_gen++;
            }
        }
    }
    if (fresh) clear_metadata(v, p.rel);
    if (fresh && !write && v->dirty) v->dirty(v->user, p.rel, 0);
    if (table == v->streams) {
        uint32_t addr = STREAM + i * 32;
        uint8_t zero[32] = {0};
        g_write(v->g, addr, zero, sizeof zero);
        /* MSVC FILE._file sits at offset +16; inline fileno(fp) reads it. */
        g_put_u32(v->g, addr + 16, STREAM_FD_BASE + i);
        return addr;
    }
    if (table == v->descriptors) return 3 + i;
    return FILE_HANDLE + i * 4;
}

static File *lookup(File *table, uint32_t offset, unsigned step) {
    return offset % step || offset / step >= CAP || !table[offset / step].fp ?
        NULL : table + offset / step;
}
static File *stream(PlayableVfs *v, uint32_t id) { return lookup(v->streams, id - STREAM, 32); }
static File *descriptor(PlayableVfs *v, uint32_t id) {
    if (id >= STREAM_FD_BASE && id < STREAM_FD_BASE + CAP) {
        File *f = &v->streams[id - STREAM_FD_BASE];
        return f->fp ? f : NULL;
    }
    return lookup(v->descriptors, id - 3, 1);
}
static File *handle(PlayableVfs *v, uint32_t id) { return lookup(v->handles, id - FILE_HANDLE, 4); }

static int finish(PlayableVfs *v, File *f, int close_file) {
    if (!f) return EOF;
    int result = close_file ? fclose(f->fp) : fflush(f->fp);
    if (close_file) {
        f->fp = NULL;
        if (f >= v->streams && f < v->streams + CAP) {
            uint32_t idx = (uint32_t)(f - v->streams);
            g_put_u32(v->g, STREAM + idx * 32 + 16, UINT32_MAX);
        }
    }
    if (!result && f->writable && *f->rel && v->dirty) v->dirty(v->user, f->rel, 0);
    return result;
}

uint32_t playable_vfs_fopen(PlayableVfs *v, const char *path, const char *mode) {
    if (!mode || !*mode || !strchr("rwa", *mode)) return 0;
    int flags = *mode == 'r' ? READ : WRITE | CREATE | (*mode == 'w' ? TRUNCATE : APPEND);
    if (strchr(mode, '+')) flags |= READ | WRITE;
    if (strchr(mode, 'x')) flags |= EXCLUSIVE;
    if (!strchr(mode, 'b')) flags |= TEXT;
    return open_file(v, v->streams, path, flags);
}

int playable_vfs_fclose(PlayableVfs *v, uint32_t id) { return finish(v, stream(v, id), 1); }

int playable_vfs_fflush(PlayableVfs *v, uint32_t id) {
    if (id) return finish(v, stream(v, id), 0);
    int rc = 0;
    for (int i = 0; i < CAP; ++i)
        if (v->streams[i].fp && finish(v, &v->streams[i], 0)) rc = EOF;
    return rc;
}

static int text_getc(File *f) {
    int ch = fgetc(f->fp);
    if (ch == '\r' && f->text) {
        int next = fgetc(f->fp);
        if (next == '\n') return '\n';
        if (next != EOF) ungetc(next, f->fp);
    }
    return ch;
}

static uint32_t transfer(GuestMem *g, File *f, uint32_t addr, uint32_t len, int writing) {
    if (!f || !(writing ? f->writable : f->readable) || (len && len - 1 > UINT32_MAX - addr))
        return UINT32_MAX;
    unsigned char buf[4096];
    uint32_t done = 0;
    if (!writing && f->text) {
        while (done < len) {
            size_t n = len - done, got = 0;
            if (n > sizeof buf) n = sizeof buf;
            while (got < n) {
                int ch = text_getc(f);
                if (ch == EOF) break;
                buf[got++] = (unsigned char)ch;
            }
            if (got) g_write(g, addr + done, buf, got);
            done += got;
            if (got < n) break;
        }
        return !done && ferror(f->fp) ? UINT32_MAX : done;
    }
    while (done < len) {
        size_t n = len - done, got;
        if (n > sizeof buf) n = sizeof buf;
        if (writing) {
            g_read(g, addr + done, buf, n);
            got = fwrite(buf, 1, n, f->fp);
        } else {
            got = fread(buf, 1, n, f->fp);
            g_write(g, addr + done, buf, got);
        }
        done += got;
        if (got < n) break;
    }
    return !done && ferror(f->fp) ? UINT32_MAX : done;
}

static uint32_t blocks(PlayableVfs *v, uint32_t addr, uint32_t size, uint32_t count,
                       uint32_t id, int writing) {
    if (!size || count > UINT32_MAX / size) return 0;
    uint32_t n = transfer(v->g, stream(v, id), addr, size * count, writing);
    return n == UINT32_MAX ? 0 : n / size;
}
uint32_t playable_vfs_fread(PlayableVfs *v, uint32_t dst, uint32_t size, uint32_t count, uint32_t id) {
    return blocks(v, dst, size, count, id, 0);
}
uint32_t playable_vfs_fwrite(PlayableVfs *v, uint32_t src, uint32_t size, uint32_t count, uint32_t id) {
    return blocks(v, src, size, count, id, 1);
}
int playable_vfs_fseek(PlayableVfs *v, uint32_t id, int32_t offset, int origin) {
    File *f = stream(v, id);
    return f ? fseek(f->fp, offset, origin) : -1;
}
int32_t playable_vfs_ftell(PlayableVfs *v, uint32_t id) {
    File *f = stream(v, id);
    return f ? ftell(f->fp) : -1;
}
int playable_vfs_fgetc(PlayableVfs *v, uint32_t id) {
    File *f = stream(v, id);
    return f && f->readable ? text_getc(f) : EOF;
}
int playable_vfs_fputc(PlayableVfs *v, int ch, uint32_t id) {
    File *f = stream(v, id);
    return f && f->writable ? fputc(ch, f->fp) : EOF;
}
int playable_vfs_fgets(PlayableVfs *v, uint32_t dst, int max, uint32_t id) {
    File *f = stream(v, id);
    if (!f || !f->readable || max <= 0) return 0;
    int i = 0;
    while (i < max - 1) {
        int ch = text_getc(f);
        if (ch == EOF) {
            if (!i || ferror(f->fp)) return 0;
            break;
        }
        g_put_u8(v->g, dst + i++, ch);
        if (ch == '\n') break;
    }
    g_put_u8(v->g, dst + i, 0);
    return (int)dst;
}
int playable_vfs_fputs(PlayableVfs *v, const char *s, uint32_t id) {
    File *f = stream(v, id);
    return f && f->writable ? fputs(s, f->fp) : EOF;
}

int playable_vfs_read_all(PlayableVfs *v, const char *path, uint8_t **buf, size_t *size) {
    Path p;
    *buf = NULL;
    *size = 0;
    if (!resolve(v, path, &p, 0) || !p.exists || !S_ISREG(p.st.st_mode) ||
        (uint64_t)p.st.st_size >= SIZE_MAX) return 0;
    FILE *fp = fopen(visible(&p), "rb");
    if (!fp) return 0;
    size_t n = p.st.st_size;
    uint8_t *data = malloc(n + 1);
    int ok = data && fread(data, 1, n, fp) == n;
    fclose(fp);
    if (!ok) { free(data); return 0; }
    data[n] = 0;
    *buf = data;
    *size = n;
    return 1;
}

// A late close on an unlinked or replaced inode must not republish it.
static void detach(PlayableVfs *v, const char *rel, const char *replacement) {
    File *tables[] = {v->streams, v->descriptors, v->handles};
    for (unsigned t = 0; t < 3; ++t)
        for (int i = 0; i < CAP; ++i) {
            File *f = &tables[t][i];
            if (f->fp && !strcasecmp(f->rel, rel)) strcpy(f->rel, replacement);
        }
}

int playable_vfs_unlink(PlayableVfs *v, const char *name) {
    Path p;
    if (!resolve(v, name, &p, 0) || !p.exists || !S_ISREG(p.st.st_mode)) return -1;
    Metadata *meta = *metadata(v, p.rel);
    uint32_t attrs = meta ? meta->attributes : 0;
    if (p.lower && !set_metadata(v, p.rel, 0, 1)) return -1;
    if (p.upper && unlink(p.overlay)) {
        if (attrs) set_metadata(v, p.rel, attrs, 0);
        else clear_metadata(v, p.rel);
        return -1;
    }
    if (!p.lower) clear_metadata(v, p.rel);
    detach(v, p.rel, "");
    if (v->dirty) v->dirty(v->user, p.rel, 1);
    return 0;
}

static int copy_or_move(PlayableVfs *v, const char *src, const char *dst, int exclusive, int move) {
    Path a, b;
    if (!resolve(v, src, &a, 0) || !a.exists || !S_ISREG(a.st.st_mode) ||
        !resolve(v, dst, &b, 1) || !strcasecmp(a.rel, b.rel) ||
        (b.exists && (exclusive || !S_ISREG(b.st.st_mode)))) return 0;
    Metadata *source = *metadata(v, a.rel);
    uint32_t attrs = source ? source->attributes : 0;
    if (move && a.lower && !set_metadata(v, a.rel, 0, 1)) return 0;
    int ok = move && a.upper ? !rename(a.overlay, b.overlay) : copy_bytes(visible(&a), b.overlay);
    if (!ok) {
        if (move && a.lower) {
            if (attrs) set_metadata(v, a.rel, attrs, 0);
            else clear_metadata(v, a.rel);
        }
        return 0;
    }
    if (move && !a.lower) clear_metadata(v, a.rel);
    if (attrs) set_metadata(v, b.rel, attrs, 0);
    else clear_metadata(v, b.rel);
    detach(v, b.rel, "");
    if (move) detach(v, a.rel, b.rel);
    if (v->dirty) {
        v->dirty(v->user, b.rel, 0);
        if (move) v->dirty(v->user, a.rel, 1);
    }
    return 1;
}

int playable_vfs_rename(PlayableVfs *v, const char *src, const char *dst) {
    return copy_or_move(v, src, dst, 1, 1) ? 0 : -1;
}

static int matches(const char *pattern, const char *s) {
    if (!strcmp(pattern, "*.*")) return 1;
    const char *star = NULL, *retry = NULL;
    while (*s) {
        if (*pattern == '*') {
            star = ++pattern;
            retry = s;
        } else if (*pattern == '?' || tolower((unsigned char)*pattern) == tolower((unsigned char)*s)) {
            ++pattern;
            ++s;
        } else if (star) {
            pattern = star;
            s = ++retry;
        } else return 0;
    }
    while (*pattern == '*') ++pattern;
    return !*pattern;
}

static int collect(PlayableVfs *v, Search *s, const char *dir, const char *rel, const char *pattern) {
    DIR *d = opendir(dir);
    if (!d) return 0;
    struct dirent *e;
    int ok = 1;
    while ((e = readdir(d))) {
        const char *name = e->d_name;
        if (!strcmp(name, ".") || !strcmp(name, "..") || strlen(name) > 255 ||
            !matches(pattern, name)) continue;
        size_t i = 0;
        while (i < s->count && strcasecmp(name, s->entries[i].name)) ++i;
        if (i < s->count) continue;
        char path[PATH_CAP];
        strcpy(path, rel);
        if (!append(path, name)) continue;
        Metadata *meta = *metadata(v, path);
        if (meta && meta->deleted) continue;
        strcpy(path, dir);
        struct stat st;
        if (!append(path, name) || lstat(path, &st) || !(S_ISREG(st.st_mode) || S_ISDIR(st.st_mode))) continue;
        if (i % 32 == 0) {
            Entry *more = realloc(s->entries, (i + 32) * sizeof *more);
            if (!more) { ok = 0; break; }
            s->entries = more;
        }
        strcpy(s->entries[i].name, name);
        s->entries[i].st = st;
        uint32_t attrs = meta ? meta->attributes : 0;
        if (S_ISDIR(st.st_mode)) attrs |= 16;
        s->entries[i].attributes = attrs ? attrs : 32;
        ++s->count;
    }
    closedir(d);
    return ok;
}

static void put_time(GuestMem *g, uint32_t dst, time_t sec) {
    if (!dst) return;
    uint64_t ticks = ((uint64_t)sec + 11644473600ULL) * 10000000;
    g_put_u32(g, dst, ticks);
    g_put_u32(g, dst + 4, ticks >> 32);
}

static void times(GuestMem *g, const struct stat *st, uint32_t create, uint32_t access, uint32_t write) {
    put_time(g, create, st->st_ctime);
    put_time(g, access, st->st_atime);
    put_time(g, write, st->st_mtime);
}

static Search *search(PlayableVfs *v, uint32_t h) {
    unsigned off = h - SEARCH;
    if (off % 4 || off / 4 >= CAP || !v->searches[off / 4].entries) return NULL;
    return &v->searches[off / 4];
}

static int find_next(PlayableVfs *v, uint32_t h, uint32_t dst, int win) {
    Search *s = search(v, h);
    if (!s || s->next >= s->count) return 0;
    Entry *e = &s->entries[s->next++];
    struct stat *st = &e->st;
    GuestMem *g = v->g;
    static const uint8_t zero[320] = {0};
    g_write(g, dst, zero, win ? 320 : 280);
    g_put_u32(g, dst, e->attributes);
    if (win) {
        times(g, st, dst + 4, dst + 12, dst + 20);
        g_put_u32(g, dst + 28, (uint64_t)st->st_size >> 32);
        g_put_u32(g, dst + 32, st->st_size);
    } else {
        g_put_u32(g, dst + 4, st->st_ctime);
        g_put_u32(g, dst + 8, st->st_atime);
        g_put_u32(g, dst + 12, st->st_mtime);
        g_put_u32(g, dst + 16, st->st_size);
    }
    g_write(g, dst + (win ? 44 : 20), e->name, strlen(e->name) + 1);
    return 1;
}

static int find_close(PlayableVfs *v, uint32_t h) {
    Search *s = search(v, h);
    if (!s) return 0;
    free(s->entries);
    *s = (Search){0};
    return 1;
}

static uint32_t find_first(PlayableVfs *v, const char *name, uint32_t dst, int win) {
    char rel[PATH_CAP];
    if (!normalize(name, rel) || !*rel) return UINT32_MAX;
    char *pattern = strrchr(rel, '/');
    if (pattern) *pattern++ = 0;
    else pattern = rel;
    Path dir;
    if (!resolve(v, pattern == rel ? "." : rel, &dir, 0) || !dir.exists ||
        !S_ISDIR(dir.st.st_mode)) return UINT32_MAX;
    unsigned i = 0;
    while (i < CAP && v->searches[i].entries) ++i;
    if (i == CAP) return UINT32_MAX;
    Search *s = &v->searches[i];
    uint32_t h = SEARCH + 4 * i;
    if ((dir.upper && !collect(v, s, dir.overlay, dir.rel, pattern)) ||
        (dir.lower && !collect(v, s, dir.base, dir.rel, pattern)) || !find_next(v, h, dst, win)) {
        find_close(v, h);
        return UINT32_MAX;
    }
    return h;
}

static Mapping *mapping(PlayableVfs *v, uint32_t id) {
    uint32_t off = id - MAPPING;
    if (off % 4 || off / 4 >= CAP || v->maps[off / 4].fd < 0) return NULL;
    return &v->maps[off / 4];
}

static uint32_t make_mapping(PlayableVfs *v, File *f, uint32_t size) {
    struct stat st;
    if (!f || !f->readable || fstat(fileno(f->fp), &st)) return 0;
    if (!size) {
        if ((uint64_t)st.st_size > UINT32_MAX) return 0;
        size = st.st_size;
    }
    if (!size || size > st.st_size) return 0;
    for (int i = 0; i < CAP; ++i) {
        if (v->maps[i].fd >= 0) continue;
        int fd = dup(fileno(f->fp));
        if (fd < 0) return 0;
        v->maps[i] = (Mapping){fd, size};
        return MAPPING + 4 * i;
    }
    return 0;
}

static uint32_t map_view(PlayableVfs *v, uint32_t id, uint32_t offset, uint32_t len) {
    Mapping *m = mapping(v, id);
    if (!m || offset >= m->size || len > m->size - offset) return 0;
    if (!len) len = m->size - offset;
    int i = 0;
    while (i < CAP && v->views[i]) ++i;
    if (i == CAP) return 0;
    uint32_t heap = playable_heap_process_handle(v->heap);
    uint32_t addr = playable_heap_alloc(v->heap, heap, 0, len);
    if (!addr) return 0;
    unsigned char buf[4096];
    for (uint32_t n = 0; n < len;) {
        ssize_t got = pread(m->fd, buf, len - n > sizeof buf ? sizeof buf : len - n, offset + n);
        if (got <= 0) {
            playable_heap_free(v->heap, heap, 0, addr);
            return 0;
        }
        g_write(v->g, addr + n, buf, got);
        n += got;
    }
    return v->views[i] = addr;
}

static int unmap(PlayableVfs *v, uint32_t addr) {
    for (int i = 0; i < CAP; ++i) {
        if (addr && v->views[i] == addr) {
            v->views[i] = 0;
            return playable_heap_free(v->heap, playable_heap_process_handle(v->heap), 0, addr);
        }
    }
    return 0;
}

int playable_vfs_close_handle(PlayableVfs *v, uint32_t id) {
    File *f = handle(v, id);
    Mapping *m = mapping(v, id);
    if (f) finish(v, f, 1);
    else if (m) {
        close(m->fd);
        m->fd = -1;
    } else return 0;
    return 1;
}

void playable_vfs_destroy(PlayableVfs *v) {
    if (!v) return;
    for (int i = 0; i < CAP; ++i) {
        if (v->streams[i].fp) finish(v, &v->streams[i], 1);
        if (v->descriptors[i].fp) finish(v, &v->descriptors[i], 1);
        if (v->handles[i].fp) finish(v, &v->handles[i], 1);
        if (v->maps[i].fd >= 0) close(v->maps[i].fd);
        if (v->views[i]) unmap(v, v->views[i]);
        free(v->searches[i].entries);
    }
    while (v->metadata) clear_metadata(v, v->metadata->rel);
    free(v);
}

static uint32_t open_fd(PlayableVfs *v, const char *name, unsigned mode) {
    int flags = (mode & 2) ? READ | WRITE : (mode & 1) ? WRITE : READ;
    if (mode & 8) flags |= APPEND;
    if (mode & 0x100) flags |= CREATE;
    if (mode & 0x200) flags |= TRUNCATE;
    if ((mode & 0x500) == 0x500) flags |= EXCLUSIVE;
    uint32_t fd = open_file(v, v->descriptors, name, flags);
    return fd ? fd : UINT32_MAX;
}

static uint32_t create_file(PlayableVfs *v, const char *name, uint32_t access, uint32_t disposition) {
    int flags = 0;
    if (access & 0x90000001u) flags |= READ;
    if (access & 0x50000002u) flags |= WRITE;
    if (access & 4) flags |= WRITE | APPEND;
    switch (disposition) {
    case 1: flags |= CREATE | EXCLUSIVE; break;
    case 2: flags |= CREATE | TRUNCATE; break;
    case 3: break;
    case 4: flags |= CREATE; break;
    case 5: if (!(flags & WRITE)) return UINT32_MAX;
            flags |= TRUNCATE; break;
    default: return UINT32_MAX;
    }
    uint32_t h = open_file(v, v->handles, name, flags);
    return h ? h : UINT32_MAX;
}

static uint32_t position(GuestMem *g, File *f, uint32_t dist, uint32_t high, int origin) {
    int64_t offset = (int32_t)dist;
    if (high) offset = (int64_t)(int32_t)g_u32(g, high) * 4294967296LL + dist;
    if (!f || fseeko(f->fp, offset, origin)) return UINT32_MAX;
    off_t pos = ftello(f->fp);
    if (high) g_put_u32(g, high, (uint64_t)pos >> 32);
    return pos;
}

static uint32_t length(GuestMem *g, File *f, uint32_t high) {
    struct stat st;
    if (!f || fstat(fileno(f->fp), &st)) return UINT32_MAX;
    if (high) g_put_u32(g, high, (uint64_t)st.st_size >> 32);
    return st.st_size;
}

static int guest_stat(PlayableVfs *v, const char *name, uint32_t dst) {
    Path p;
    if (!resolve(v, name, &p, 0) || !p.exists) return -1;
    GuestMem *g = v->g;
    uint32_t dev = tolower((unsigned char)*name) == 'd' && name[1] == ':' ? 3 : 2;
    g_put_u32(g, dst, dev);
    g_put_u16(g, dst + 4, 0);
    Metadata *meta = *metadata(v, p.rel);
    unsigned mode = S_ISDIR(p.st.st_mode) ? 0040777 : 0100666;
    if (meta && (meta->attributes & 1)) mode &= ~0222u;
    g_put_u16(g, dst + 6, mode);
    g_put_u16(g, dst + 8, 1);
    g_put_u16(g, dst + 10, 0);
    g_put_u32(g, dst + 12, 0);
    g_put_u32(g, dst + 16, dev);
    g_put_u32(g, dst + 20, p.st.st_size);
    g_put_u32(g, dst + 24, p.st.st_atime);
    g_put_u32(g, dst + 28, p.st.st_mtime);
    g_put_u32(g, dst + 32, p.st.st_ctime);
    return 0;
}

static int drive_type(const char *root) {
    if (!*root || !strcasecmp(root, "\\")) return 3;
    if (root[1] != ':') return 1;
    switch (tolower((unsigned char)*root)) {
    case 'c': return 3;
    case 'd': return 5;
    default: return 1;
    }
}

static int volume(PlayableVfs *v, const char *root, const uint32_t *a) {
    int drive = drive_type(root);
    const char *fs = drive == 5 ? "CDFS" : "FAT";
    if (drive == 1 || (a[1] && a[2] <= strlen(v->label)) || (a[6] && a[7] <= strlen(fs))) return 0;
    if (a[1]) g_write(v->g, a[1], v->label, strlen(v->label) + 1);
    if (a[3]) g_put_u32(v->g, a[3], v->serial);
    if (a[4]) g_put_u32(v->g, a[4], 255);
    if (a[5]) g_put_u32(v->g, a[5], 0);
    if (a[6]) g_write(v->g, a[6], fs, strlen(fs) + 1);
    return 1;
}

static int guest_string(GuestMem *g, uint32_t addr, char *s) {
    if (!addr) return 0;
    for (unsigned i = 0; i < PATH_CAP; ++i)
        if (!(s[i] = g_u8(g, addr + i))) return 1;
    *s = 0;
    return 0;
}

static int guest_puts(PlayableVfs *v, uint32_t addr, uint32_t id) {
    if (!addr) return EOF;
    for (;;) {
        int ch = g_u8(v->g, addr++);
        if (!ch) return 0;
        if (playable_vfs_fputc(v, ch, id) == EOF || !addr) return EOF;
    }
}

// Keep the guest calling convention and argument count next to each registration.
#define CRT_IMPORTS(X) \
    X(fopen,2) X(fclose,1) X(fread,4) X(fwrite,4) X(fseek,3) X(ftell,1) \
    X(fgetc,1) X(getc,1) X(ungetc,2) X(fgets,3) X(fputc,2) X(fputs,2) X(fflush,1) X(setvbuf,4) \
    X(_open,2) X(_close,1) X(_read,3) X(_write,3) X(_lseek,3) X(_filelength,1) \
    X(_unlink,1) X(_access,2) X(_stat,2) X(_mkdir,1) X(rename,2) \
    X(_findfirst,2) X(_findnext,2) X(_findclose,1)
#define WIN_IMPORTS(X) \
    X(CreateFileA,7) X(ReadFile,5) X(WriteFile,5) X(SetFilePointer,4) X(GetFileSize,2) \
    X(CloseHandle,1) X(DeleteFileA,1) X(CopyFileA,3) X(SetFileAttributesA,2) X(GetFileTime,4) \
    X(CreateFileMappingA,6) X(MapViewOfFile,5) X(UnmapViewOfFile,1) \
    X(FindFirstFileA,2) X(FindNextFileA,2) X(FindClose,1) X(GetDriveTypeA,1) \
    X(GetLogicalDrives,0) X(GetLogicalDriveStringsA,2) X(GetVolumeInformationA,8) X(GetCurrentDirectoryA,2)

#define OP(name,n) OP_##name,
enum Operation { CRT_IMPORTS(OP) WIN_IMPORTS(OP) };
#undef OP
#define CRT(name,n) {#name, n, 0},
#define WIN(name,n) {#name, n, 1},
static const struct { const char *name; unsigned argc, win; } imports[] = {
    CRT_IMPORTS(CRT) WIN_IMPORTS(WIN)
};
#undef CRT
#undef WIN

static uint32_t invoke(PlayableVfs *v, enum Operation op, const uint32_t *a) {
    GuestMem *g = v->g;
    uint32_t x = a[0], y = a[1], z = a[2];
    char name[PATH_CAP] = "", other[PATH_CAP];
    Path p;
    File *f;
    struct stat st;
    static const char drives[] = "C:\\\0D:\\\0";
    static const char cwd[] = "C:\\I76";
    switch (op) {
    case OP_fopen:
        return guest_string(g, x, name) && guest_string(g, y, other) ? playable_vfs_fopen(v, name, other) : 0;
    case OP_fclose: return playable_vfs_fclose(v, x);
    case OP_fread: return playable_vfs_fread(v, x, y, z, a[3]);
    case OP_fwrite: return playable_vfs_fwrite(v, x, y, z, a[3]);
    case OP_fseek: return playable_vfs_fseek(v, x, y, z);
    case OP_ftell: return playable_vfs_ftell(v, x);
    case OP_fgetc:
    case OP_getc: return playable_vfs_fgetc(v, x);
    case OP_ungetc: {
        f = stream(v, y);
        return f && f->readable ? (uint32_t)ungetc((int)x, f->fp) : (uint32_t)EOF;
    }
    case OP_fgets: return playable_vfs_fgets(v, x, y, z);
    case OP_fputc: return playable_vfs_fputc(v, x, y);
    case OP_fputs: return guest_puts(v, x, y);
    case OP_fflush: return playable_vfs_fflush(v, x);
    case OP_setvbuf:
        f = stream(v, x);
        return f ? setvbuf(f->fp, NULL, z == 4 ? _IONBF : z == 64 ? _IOLBF : _IOFBF, a[3]) : -1;
    case OP__open:
        return guest_string(g, x, name) ? open_fd(v, name, y) : UINT32_MAX;
    case OP__close: return finish(v, descriptor(v, x), 1);
    case OP__read: case OP__write:
        return transfer(g, descriptor(v, x), y, z, op == OP__write);
    case OP__lseek: return position(g, descriptor(v, x), y, 0, z);
    case OP__filelength: return length(g, descriptor(v, x), 0);
    case OP__unlink: case OP_DeleteFileA: {
        int ok = guest_string(g, x, name) && !playable_vfs_unlink(v, name);
        return op == OP_DeleteFileA ? ok : ok - 1;
    }
    case OP__access: case OP_SetFileAttributesA: {
        int ok = guest_string(g, x, name) && resolve(v, name, &p, 0) && p.exists;
        if (op == OP__access) return ok - 1;
        return ok && set_metadata(v, p.rel, y & ~16u, 0);
    }
    case OP__stat: return guest_string(g, x, name) ? guest_stat(v, name, y) : -1;
    case OP__mkdir:
        if (!guest_string(g, x, name) || !resolve(v, name, &p, 1) || p.exists ||
            mkdir(p.overlay, 0777)) return -1;
        clear_metadata(v, p.rel);
        return 0;
    case OP_rename: case OP_CopyFileA: {
        int ok = guest_string(g, x, name) && guest_string(g, y, other) &&
            copy_or_move(v, name, other, op == OP_rename || z, op == OP_rename);
        return op == OP_rename ? ok - 1 : ok;
    }
    case OP__findfirst: case OP_FindFirstFileA:
        return guest_string(g, x, name) ? find_first(v, name, y, op == OP_FindFirstFileA) : UINT32_MAX;
    case OP__findnext: return find_next(v, x, y, 0) - 1;
    case OP_FindNextFileA: return find_next(v, x, y, 1);
    case OP__findclose: return find_close(v, x) - 1;
    case OP_FindClose: return find_close(v, x);
    case OP_CreateFileA: return guest_string(g, x, name) ? create_file(v, name, y, a[4]) : UINT32_MAX;
    case OP_ReadFile: case OP_WriteFile: {
        uint32_t n = transfer(g, handle(v, x), y, z, op == OP_WriteFile);
        if (a[3]) g_put_u32(g, a[3], n == UINT32_MAX ? 0 : n);
        return n != UINT32_MAX;
    }
    case OP_SetFilePointer: return position(g, handle(v, x), y, z, a[3]);
    case OP_GetFileSize: return length(g, handle(v, x), y);
    case OP_CloseHandle: return playable_vfs_close_handle(v, x);
    case OP_GetFileTime:
        f = handle(v, x);
        if (!f || fstat(fileno(f->fp), &st)) return 0;
        times(g, &st, y, z, a[3]);
        return 1;
    case OP_CreateFileMappingA: return a[3] ? 0 : make_mapping(v, handle(v, x), a[4]);
    case OP_MapViewOfFile: return z ? 0 : map_view(v, x, a[3], a[4]);
    case OP_UnmapViewOfFile: return unmap(v, x);
    case OP_GetDriveTypeA: return !x || guest_string(g, x, name) ? drive_type(name) : 1;
    case OP_GetLogicalDrives: return (1u << 2) | (1u << 3);
    case OP_GetLogicalDriveStringsA:
        if (x < sizeof drives || !y) return sizeof drives;
        g_write(g, y, drives, sizeof drives);
        return sizeof drives - 1;
    case OP_GetVolumeInformationA:
        return (!x || guest_string(g, x, name)) && volume(v, name, a);
    case OP_GetCurrentDirectoryA:
        if (x < sizeof cwd || !y) return sizeof cwd;
        g_write(g, y, cwd, sizeof cwd);
        return sizeof cwd - 1;
    }
    return 0;
}

#define IMPORT_COUNT (sizeof imports / sizeof imports[0])
static int dispatch(Cpu *c, PlayableRuntime *rt, const char *dll, const char *sym, uint32_t site) {
    (void)dll;
    (void)site;
    for (unsigned i = 0; i < IMPORT_COUNT; ++i) {
        if (strcmp(sym, imports[i].name)) continue;
        uint32_t args[8] = {0};
        for (unsigned j = 0; j < imports[i].argc; ++j) args[j] = playable_arg(c, j);
        uint32_t result = invoke(rt->vfs, (enum Operation)i, args);
        if (i == OP_CloseHandle && !result) return 0;
        if (imports[i].win) playable_ret_stdcall(c, result, imports[i].argc);
        else playable_ret_cdecl(c, result);
        return 1;
    }
    return 0;
}

const char *playable_vfs_last_mission(const PlayableVfs *v) {
    return (v && v->last_mission[0]) ? v->last_mission : "";
}

uint32_t playable_vfs_mission_gen(const PlayableVfs *v) {
    return v ? v->mission_gen : 0u;
}

void playable_vfs_register(PlayableRuntime *rt) {
    for (unsigned i = 0; i < IMPORT_COUNT; ++i)
        playable_iat_register(rt->dispatch, imports[i].win ? "kernel32.dll" : "msvcrt.dll",
                              imports[i].name, dispatch);
}
