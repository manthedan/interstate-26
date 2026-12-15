#include "playable_dispatch.h"
#include <ctype.h>
#include <stdlib.h>

enum { BUCKETS = 1024, OBJECTS = PLAYABLE_COM_BASE + 0x20000, SLOTS = 0x20000 / 8 };

typedef struct Import {
    struct Import *next;
    char *dll, *sym;
    PlayableImportFn fn;
    uint32_t token;
} Import;

typedef struct {
    uint32_t vtable;
    PlayableComMethodFn fn;
    void *user;
} Class;

typedef struct {
    uint16_t id, slot;
    uint8_t argc;
} Method;

struct PlayableDispatch {
    GuestMem *g;
    Import *buckets[BUCKETS], **tokens;
    uint32_t count, capacity;
    /* Equal halves for vtable words and their corresponding stubs. */
    Class classes[SLOTS + 1];
    Method methods[SLOTS];
    uint32_t nclasses, nslots, next_obj;
};

PlayableDispatch *playable_dispatch_create(GuestMem *g) {
    PlayableDispatch *d = calloc(1, sizeof *d);
    if (d) {
        d->g = g;
        d->next_obj = OBJECTS;
    }
    return d;
}
void playable_dispatch_destroy(PlayableDispatch *d) {
    if (!d) return;
    for (unsigned i = 0; i < BUCKETS; i++) {
        Import *p = d->buckets[i];
        while (p) {
            Import *next = p->next;
            free(p);
            p = next;
        }
    }
    free(d->tokens);
    free(d);
}

static Import *lookup(PlayableDispatch *d, const char *dll, const char *sym, int create) {
    uint32_t h = 0;
    for (const char *s = dll; *s; s++)
        h = h * 33 + (unsigned char)*s;
    if (sym)
        for (const char *s = sym; *s; s++)
            h = h * 33 + (unsigned char)*s;
    Import **head = &d->buckets[h % BUCKETS];
    for (Import *p = *head; p; p = p->next)
        if (!strcmp(dll, p->dll) && (!sym ? !p->sym : p->sym && !strcmp(sym, p->sym))) return p;
    if (!create) return NULL;
    size_t len = strlen(dll) + 1;
    Import *p = calloc(1, sizeof *p + len + (sym ? strlen(sym) + 1 : 0));
    if (p) {
        p->dll = strcpy((char *)(p + 1), dll);
        if (sym) p->sym = strcpy(p->dll + len, sym);
        p->next = *head;
        *head = p;
    }
    return p;
}

static Import *intern(PlayableDispatch *d, const char *dll, const char *sym) {
    if (!d || !dll) return NULL;
    char *name = malloc(strlen(dll) + 1);
    if (!name) return NULL;
    size_t i = 0;
    for (; dll[i]; i++)
        name[i] = (char)tolower((unsigned char)dll[i]);
    name[i] = 0;
    Import *p = lookup(d, !strcmp(name, "win32.dll") ? "winmm.dll" : name, sym, 1);
    free(name);
    return p;
}
/* Used by GetModuleHandleA to distinguish linked imports from optional
 * libraries that were never loaded. No token is created by a query. */
int playable_dispatch_has_module(PlayableDispatch *d, const char *lower) {
    if (!strcmp(lower, "win32.dll")) lower = "winmm.dll";
    for (unsigned i = 0; i < BUCKETS; i++)
        for (Import *p = d->buckets[i]; p; p = p->next)
            if (!strcmp(p->dll, lower)) return 1;
    return 0;
}
void playable_iat_register(PlayableDispatch *d, const char *dll, const char *sym, PlayableImportFn fn) {
    Import *p = intern(d, dll, sym);
    if (p) p->fn = fn;
}
uint32_t playable_iat_bind(PlayableDispatch *d, uint32_t addr, const char *dll, const char *sym) {
    Import *p = sym ? intern(d, dll, sym) : NULL;
    if (!p) return 0;
    if (!p->token) {
        if (d->count == PLAYABLE_IAT_SIZE / 4) return 0;
        if (d->count == d->capacity) {
            unsigned n = d->capacity ? 2 * d->capacity : 256;
            Import **v = realloc(d->tokens, n * sizeof *v);
            if (!v) return 0;
            d->tokens = v;
            d->capacity = n;
        }
        p->token = PLAYABLE_IAT_BASE + 4 * d->count;
        d->tokens[d->count++] = p;
    }
    if (addr) g_put_u32(d->g, addr, p->token);
    return p->token;
}
uint32_t playable_iat_token_for(PlayableDispatch *d, const char *dll, const char *sym) {
    return playable_iat_bind(d, 0, dll, sym);
}
#define STUB_BASE (PLAYABLE_COM_BASE + 4 * SLOTS)
uint32_t playable_com_register_class(PlayableDispatch *d, const char *name, uint32_t n,
                                     const uint8_t *argc, PlayableComMethodFn fn, void *user) {
    (void)name;
    if (!d || !fn || !argc || !n || n > SLOTS - d->nslots) return 0;
    for (unsigned i = 0; i < n; i++)
        if (!argc[i]) return 0;
    uint32_t id = ++d->nclasses;
    uint32_t vt = PLAYABLE_COM_BASE + 4 * d->nslots;
    d->classes[id] = (Class){vt, fn, user};
    for (unsigned i = 0; i < n; i++) {
        uint32_t j = d->nslots++;
        d->methods[j] = (Method){id, i, argc[i]};
        g_put_u32(d->g, vt + 4 * i, STUB_BASE + 4 * j);
    }
    return id;
}
uint32_t playable_com_alloc_object(PlayableDispatch *d, uint32_t id, uint32_t extra) {
    if (!d || !id || id > d->nclasses) return 0;
    uint32_t addr = d->next_obj;
    if ((uint64_t)addr + 4 + extra > PLAYABLE_COM_BASE + PLAYABLE_COM_SIZE) return 0;
    d->next_obj = addr + 4 + ((extra + 3) & ~3u);
    g_put_u32(d->g, addr, d->classes[id].vtable);
    for (uint32_t i = addr + 4; i < d->next_obj; i += 4)
        g_put_u32(d->g, i, 0);
    return addr;
}
int playable_dispatch_is_synthetic(const PlayableDispatch *d, uint32_t target) {
    (void)d;
    return target - PLAYABLE_IAT_BASE < PLAYABLE_IAT_SIZE ||
           target - PLAYABLE_COM_BASE < PLAYABLE_COM_SIZE;
}
int playable_dispatch_invoke(PlayableDispatch *d, Cpu *c, PlayableRuntime *rt, uint32_t site,
                             uint32_t target) {
    if (!d || (target & 3)) return 0;
    uint32_t idx = (target - STUB_BASE) / 4;
    if (idx < d->nslots) {
        Method m = d->methods[idx];
        Class *cl = &d->classes[m.id];
        uint32_t args[UINT8_MAX];
        for (unsigned i = 0; i < m.argc; i++)
            args[i] = playable_arg(c, i);
        uint32_t ret = cl->fn(c, rt, cl->user, args[0], m.slot, args, m.argc);
        playable_ret_stdcall(c, ret, m.argc);
        return 1;
    }
    idx = (target - PLAYABLE_IAT_BASE) / 4;
    if (idx >= d->count) return 0;
    Import *p = d->tokens[idx];
    if (p->fn && p->fn(c, rt, p->dll, p->sym, site)) return 1;
    Import *fallback = lookup(d, p->dll, NULL, 0);
    if (fallback && fallback->fn && fallback->fn(c, rt, p->dll, p->sym, site)) return 1;
    fprintf(stderr, "[UNHANDLED IMPORT] dll=%s sym=%s site=%08x\n", p->dll, p->sym, site);
    return 0;
}
uint32_t playable_invoke_guest_callback(Cpu *c, PlayableRuntime *rt, uint32_t pc, const uint32_t *args,
                                        uint32_t argc, int stdcall) {
    if (!pc || !rt->call_guest) return 0;
    uint32_t sp = c->r[SP];
    for (unsigned i = argc; i; i--)
        push(c, args[i - 1]);
    push(c, PLAYABLE_CALLBACK_RET);
    rt->call_guest(c, pc);
    if (!stdcall) c->r[SP] = sp;
    return c->r[AX];
}
