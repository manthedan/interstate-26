/* Single-threaded Win32 services for the browser Worker. */
#include "playable_vfs.h"
#include "playable_dsound.h"
#include "playable_ddraw.h"
#include <ctype.h>
#include <stdlib.h>

extern int playable_dispatch_has_module(PlayableDispatch *, const char *);
extern int playable_crt_print(PlayableRuntime *, uint32_t, uint32_t, uint32_t, uint32_t, int);

enum {
    WM_CREATE = 1,
    WM_DESTROY = 2,
    WM_SIZE = 5,
    WM_ACTIVATE = 6,
    WM_SETFOCUS = 7,
    WM_KILLFOCUS = 8,
    WM_PAINT = 15,
    WM_CLOSE = 16,
    WM_QUIT = 18,
    WM_ACTIVATEAPP = 28,
    WM_KEYDOWN = 256,
    WM_KEYUP,
    WM_CHAR,
    WM_SYSKEYDOWN = 260,
    WM_SYSKEYUP,
    WM_SYSCHAR,
    WM_MOUSEMOVE = 512,
    WM_LBUTTONDOWN,
    WM_LBUTTONUP,
    WM_RBUTTONDOWN,
    WM_RBUTTONUP,
    WM_MBUTTONDOWN,
    WM_MBUTTONUP,
    QSIZE = 512,
    VK_SHIFT = 16,
    VK_CTRL = 17,
    VK_ALT = 18
};
typedef struct {
    uint32_t hwnd, id, wp, lp, time, x, y;
    unsigned mods;
} Message;
typedef struct Class {
    struct Class *next;
    uint32_t atom, proc;
    char *name;
} Class;
typedef struct Long {
    struct Long *next;
    uint32_t index, value;
} Long;
typedef struct Window {
    struct Window *next;
    uint32_t hwnd, proc, width, height;
    int visible, destroying;
    Long *fields;
} Window;
typedef struct Key {
    struct Key *next, *parent;
    char *name;
    uint32_t root;
} Key;
typedef struct Value {
    struct Value *next;
    Key *key;
    char *name;
    uint32_t type, size;
    void *data;
} Value;
typedef struct Handle {
    struct Handle *next;
    uint32_t id;
    Key *key;
} Handle;
typedef struct Module {
    struct Module *next;
    uint32_t id;
    char *name;
} Module;
struct PlayableWin32 {
    uint32_t now, error, main, focus, active, cursor, buttons;
    uint32_t tick_polls, mm_polls, key_polls;
    int32_t x, y, show_count;
    int moved;
    uint8_t down[256], pressed[256], toggle[256];
    Message queue[QSIZE], last;
    unsigned head, count;
    Class *classes;
    Window *windows;
    Key *keys;
    Handle *handles;
    Value *values;
    Module *modules;
    uint32_t next;
};

static char *duplicate(const char *s) {
    char *p = malloc(strlen(s) + 1);
    return p ? strcpy(p, s) : NULL;
}
static char *string(GuestMem *g, uint32_t addr) {
    size_t n = 0;
    while (addr && n < UINT32_MAX - addr && g_u8(g, addr + n))
        n++;
    char *p = malloc(n + 1);
    if (p) {
        if (n) g_read(g, addr, p, n);
        p[n] = 0;
    }
    return p;
}
static int same(const char *a, const char *b) {
    if (!a || !b) return 0;
    while (*a && tolower((uint8_t)*a) == tolower((uint8_t)*b)) {
        a++;
        b++;
    }
    return !*a && !*b;
}
static Window *window(PlayableWin32 *w, uint32_t hwnd) {
    for (Window *p = w->windows; p; p = p->next)
        if (p->hwnd == hwnd && hwnd) return p;
    return NULL;
}
static unsigned mods(PlayableWin32 *w) {
    return w->down[VK_SHIFT] | (w->down[VK_CTRL] << 1) | (w->toggle[20] << 2);
}
static int post(PlayableWin32 *w, uint32_t hwnd, uint32_t id, uint32_t wp, uint32_t lp) {
    if (w->count == QSIZE) {
        if (id != WM_QUIT) {
            w->error = 1816;
            return 0;
        }
        w->count--;
    }
    unsigned at = (w->head + w->count++) % QSIZE;
    w->queue[at] = (Message){hwnd, id, wp, lp, w->now, w->x, w->y, mods(w)};
    return 1;
}
static uint32_t input_target(PlayableWin32 *w) {
    return w->focus ? w->focus : w->main;
}
void playable_win32_set_time_ms(PlayableWin32 *w, uint32_t t) {
    w->now = t;
    w->tick_polls = 0;
    w->mm_polls = 0;
    w->key_polls = 0;
}
uint32_t playable_win32_get_time_ms(const PlayableWin32 *w) {
    return w ? w->now : 0;
}
void playable_win32_set_last_error(PlayableWin32 *w, uint32_t e) {
    w->error = e;
}
uint32_t playable_win32_get_last_error(const PlayableWin32 *w) {
    return w ? w->error : 0;
}
uint32_t playable_win32_main_hwnd(const PlayableWin32 *w) {
    return w ? w->main : 0;
}
int playable_win32_cursor_visible(const PlayableWin32 *w) {
    return w ? (w->show_count >= 0) : 0;
}
static void key_state(PlayableWin32 *w, unsigned vk, int down) {
    if (down && !w->down[vk]) {
        w->pressed[vk] = 1;
        if (vk == 20 || vk == 144 || vk == 145) w->toggle[vk] ^= 1;
    }
    w->down[vk] = !!down;
}
void playable_win32_push_key(PlayableWin32 *w, uint32_t vk, uint32_t sc, int ext, int down) {
    if (vk >= 256) return;
    int prev = w->down[vk];
    int alt = w->down[VK_ALT];
    key_state(w, vk, down);
    if (vk >= 160 && vk <= 165) {
        unsigned pair = vk & ~1u;
        vk = VK_SHIFT + (vk - 160) / 2;
        key_state(w, vk, w->down[pair] || w->down[pair + 1]);
    }
    int sys = (alt || vk == VK_ALT || vk == 121) && !w->down[VK_CTRL];
    uint32_t lp = 1 | ((sc & 255) << 16) | ((uint32_t)!!ext << 24);
    if (sys && alt) lp |= 1u << 29;
    if (prev || !down) lp |= 1u << 30;
    if (!down) lp |= 1u << 31;
    post(w, input_target(w), (sys ? WM_SYSKEYDOWN : WM_KEYDOWN) + !down, vk, lp);
}
void playable_win32_push_char(PlayableWin32 *w, uint32_t ch) {
    post(w, input_target(w), WM_CHAR, ch, 1);
}
static uint32_t point(int32_t x, int32_t y) {
    return (uint16_t)x | ((uint32_t)y << 16);
}
static uint32_t mouse_flags(PlayableWin32 *w) {
    return w->buttons | (w->down[VK_SHIFT] ? 4 : 0) | (w->down[VK_CTRL] ? 8 : 0);
}
void playable_win32_push_mouse_move(PlayableWin32 *w, int32_t x, int32_t y, uint32_t buttons) {
    w->x = x;
    w->y = y;
    /* DOM buttons 1,2,4 map to MK_LBUTTON, MK_RBUTTON, MK_MBUTTON. */
    w->buttons = (buttons & 3) | ((buttons & 4) << 2);
    key_state(w, 1, buttons & 1);
    key_state(w, 2, buttons & 2);
    key_state(w, 4, buttons & 4);
    post(w, input_target(w), WM_MOUSEMOVE, mouse_flags(w), point(x, y));
}
void playable_win32_push_mouse_button(PlayableWin32 *w, int button, int down, int32_t x, int32_t y) {
    static const unsigned flag[] = {1, 16, 2}, vk[] = {1, 4, 2},
                          msg[] = {WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_RBUTTONDOWN};
    if ((unsigned)button >= 3) return;
    w->x = x;
    w->y = y;
    if (down)
        w->buttons |= flag[button];
    else
        w->buttons &= ~flag[button];
    key_state(w, vk[button], down);
    post(w, input_target(w), msg[button] + !down, mouse_flags(w), point(x, y));
}
void playable_win32_release_all_keys(PlayableWin32 *w) {
    for (unsigned i = 0; i < 256; i++)
        if (w->down[i]) {
            if (i == 1 || i == 2 || i == 4)
                playable_win32_push_mouse_button(w, i == 1 ? 0 : i == 2 ? 2 : 1, 0, w->x, w->y);
            else if (i < 16 || i > 18 || (!w->down[160 + 2 * (i - 16)] && !w->down[161 + 2 * (i - 16)]))
                playable_win32_push_key(w, i, 0, 0, 0);
        }
    memset(w->pressed, 0, sizeof w->pressed);
}

/* US layout. Printable glyphs and scan codes are independent of the
 * application's key bindings. -1 denotes a non-character key. */
static int ascii(unsigned vk, unsigned flags) {
    int shift = flags & 1, ctrl = flags & 2, caps = !!(flags & 4);
    if (vk >= 'A' && vk <= 'Z') return ctrl ? (int)vk - 64 : (int)vk + ((shift ^ caps) ? 0 : 32);
    if (ctrl) {
        switch (vk) {
        case 8:
            return 127;
        case 13:
            return 10;
        case 32:
        case '2':
            return 0;
        case 219:
            return 27;
        case 220:
            return 28;
        case 221:
            return 29;
        case '6':
            return 30;
        case 189:
            return 31;
        default:
            return -1;
        }
    }
    if (vk == 8 || vk == 9 || vk == 13 || vk == 27 || vk == 32) return vk;
    if (vk >= '0' && vk <= '9') return shift ? (int)")!@#$%^&*("[vk - '0'] : (int)vk;
    if (vk >= 96 && vk <= 111) return "0123456789*+,-./"[vk - 96];
    if (vk >= 186 && vk <= 192) return (shift ? ":+<_>?~" : ";=,-./`")[vk - 186];
    if (vk >= 219 && vk <= 222) return (shift ? "{|}\"" : "[\\]'")[vk - 219];
    if (vk == 226) return shift ? '|' : '\\';
    return -1;
}
static uint32_t map_key(uint32_t v, uint32_t mode) {
    static const uint8_t keys[] = {
        0,   27,  '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 189, 187, 8,   9,   'Q', 'W',
        'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', 219, 221, 13,  162, 'A', 'S', 'D', 'F', 'G', 'H',
        'J', 'K', 'L', 186, 222, 192, 160, 220, 'Z', 'X', 'C', 'V', 'B', 'N', 'M', 188, 190, 191,
        161, 106, 164, 32,  20,  112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 144, 145, 36,
        38,  33,  109, 37,  101, 39,  107, 35,  40,  34,  45,  46,  0,   0,   226, 122, 123};
    if (mode == 2) {
        int ch = ascii(v, 4);
        return ch < 0 ? 0 : (unsigned)ch;
    }
    if (mode == 1 || mode == 3) {
        unsigned sc = v & 255;
        if (sc >= sizeof keys) return 0;
        unsigned k = keys[sc];
        if (k >= 160 && k <= 165) return mode == 1 ? 16 + (k - 160) / 2 : k + ((v >> 8) == 224);
        return k;
    }
    if (mode != 0 && mode != 4) return 0;
    if (v >= 16 && v <= 18) v = 160 + 2 * (v - 16);
    if (v == 163 || v == 165) return (mode == 4 ? 0xe000 : 0) | (v == 163 ? 29 : 56);
    if (v >= 96 && v <= 105) return ((uint8_t[]){82, 79, 80, 81, 75, 76, 77, 71, 72, 73})[v - 96];
    if (v == 110 || v == 111) return v == 110 ? 83 : 53;
    for (unsigned i = 1; i < sizeof keys; i++)
        if (keys[i] == v) return i;
    return 0;
}

static uint32_t send(Cpu *c, PlayableRuntime *rt, uint32_t hwnd, uint32_t msg, uint32_t wp,
                     uint32_t lp) {
    Window *v = window(rt->win32, hwnd);
    if (!v || !v->proc) return 0;
    uint32_t a[] = {hwnd, msg, wp, lp};
    return playable_invoke_guest_callback(c, rt, v->proc, a, 4, 1);
}
static void focus(Cpu *c, PlayableRuntime *rt, uint32_t h) {
    PlayableWin32 *w = rt->win32;
    uint32_t prev = w->focus;
    if (prev == h) return;
    w->focus = h;
    send(c, rt, prev, WM_KILLFOCUS, h, 0);
    send(c, rt, h, WM_SETFOCUS, prev, 0);
}
static void show(Cpu *c, PlayableRuntime *rt, Window *v, int visible) {
    PlayableWin32 *w = rt->win32;
    v->visible = visible;
    uint32_t h = v->hwnd;
    if ((visible && w->active != h) || (!visible && w->active == h)) {
        uint32_t prev = w->active;
        w->active = visible ? h : 0; /* ShowWindow can re-enter on WM_ACTIVATEAPP. */
        if (prev) send(c, rt, prev, WM_ACTIVATE, 0, w->active);
        if (!prev || !visible) send(c, rt, h, WM_ACTIVATEAPP, visible, 1);
        if (visible) send(c, rt, h, WM_ACTIVATE, 1, prev);
        focus(c, rt, w->active);
    }
}
static void destroy_window(Cpu *c, PlayableRuntime *rt, Window *v) {
    PlayableWin32 *w = rt->win32;
    if (v->destroying) return;
    v->destroying = 1;
    uint32_t h = v->hwnd;
    show(c, rt, v, 0);
    if (w->focus == h) focus(c, rt, 0);
    send(c, rt, h, WM_DESTROY, 0, 0);
    v->hwnd = 0;
    if (w->main == h) w->main = 0;
}
static uint32_t register_class(PlayableWin32 *w, GuestMem *g, uint32_t a) {
    Class *cl = calloc(1, sizeof *cl);
    if (!cl) return 0;
    cl->name = string(g, g_u32(g, a + 36));
    if (!cl->name) {
        free(cl);
        return 0;
    }
    cl->proc = g_u32(g, a + 4);
    cl->atom = w->classes ? w->classes->atom + 1 : 0xc000;
    cl->next = w->classes;
    w->classes = cl;
    return cl->atom;
}
static uint32_t field(Window *v, uint32_t index, int set, uint32_t value) {
    if (!v) return 0;
    if (index == (uint32_t)-4) {
        uint32_t old = v->proc;
        if (set) v->proc = value;
        return old;
    }
    Long *p = v->fields;
    while (p && p->index != index)
        p = p->next;
    uint32_t old = p ? p->value : 0;
    if (set) {
        if (!p) {
            p = calloc(1, sizeof *p);
            if (!p) return 0;
            p->index = index;
            p->next = v->fields;
            v->fields = p;
        }
        p->value = value;
    }
    return old;
}
static uint32_t create_window(Cpu *c, PlayableRuntime *rt) {
    PlayableWin32 *w = rt->win32;
    uint32_t cs[12];
    for (unsigned i = 0; i < 12; i++)
        cs[i] = playable_arg(c, 11 - i);
    char *name = cs[10] > 0xffff ? string(rt->g, cs[10]) : NULL;
    Class *cl = w->classes;
    while (cl && cl->atom != cs[10] && !same(cl->name, name))
        cl = cl->next;
    free(name);
    Window *v = calloc(1, sizeof *v);
    if (!v) return 0;
    v->proc = cl ? cl->proc : 0;
    v->hwnd = ++w->next;
    v->next = w->windows;
    w->windows = v;
    if (!w->main) w->main = v->hwnd;
    v->width = (int32_t)cs[5] > 0 ? cs[5] : 640;
    v->height = (int32_t)cs[4] > 0 ? cs[4] : 480;
    field(v, -6, 1, cs[1]);
    field(v, -8, 1, cs[3]);
    field(v, -12, 1, cs[2]);
    field(v, -16, 1, cs[8]);
    field(v, -20, 1, cs[11]);
    uint32_t sp = c->r[SP];
    c->r[SP] -= sizeof cs;
    g_write(rt->g, c->r[SP], cs, sizeof cs);
    uint32_t ret = send(c, rt, v->hwnd, WM_CREATE, 0, c->r[SP]);
    c->r[SP] = sp;
    if (ret == UINT32_MAX) {
        destroy_window(c, rt, v);
        return 0;
    }
    send(c, rt, v->hwnd, WM_SIZE, 0, point(v->width, v->height));
    if (cs[8] & 0x10000000) show(c, rt, v, 1);
    return v->hwnd;
}
static void yield_frame(PlayableRuntime *rt) {
    if (rt->on_frame_yield) rt->on_frame_yield(rt->yield_user, rt->win32->now);
}
static int next_message(PlayableRuntime *rt, uint32_t dst, uint32_t hwnd, uint32_t low, uint32_t high,
                        int remove, int wait) {
    PlayableWin32 *w = rt->win32;
    for (;;) {
        for (unsigned i = 0; i < w->count; i++) {
            Message m = w->queue[(w->head + i) % QSIZE];
            if (m.id != WM_QUIT) {
                if (hwnd && m.hwnd != (hwnd == UINT32_MAX ? 0 : hwnd)) continue;
                if ((low || high) && (m.id < low || m.id > high)) continue;
            }
            if (remove) {
                for (unsigned j = i; j; j--)
                    w->queue[(w->head + j) % QSIZE] = w->queue[(w->head + j - 1) % QSIZE];
                w->head = (w->head + 1) % QSIZE;
                w->count--;
            }
            w->last = m;
            g_write(rt->g, dst, &m, 28);
            if (m.id == WM_PAINT) yield_frame(rt);
            return !wait || m.id != WM_QUIT;
        }
        /* A cursor that the program moved reports its place once the queue is empty.
         * The ending credits start on this message. */
        Message m = {input_target(w), WM_MOUSEMOVE, mouse_flags(w), point(w->x, w->y), w->now, w->x, w->y, mods(w)};
        if (w->moved && m.hwnd && (!hwnd || m.hwnd == hwnd) && ((!low && !high) || (low <= m.id && m.id <= high))) {
            w->moved = !remove;
            w->last = m;
            g_write(rt->g, dst, &m, 28);
            return 1;
        }
        yield_frame(rt);
        if (!wait || !rt->on_frame_yield || rt->quit_requested) return wait ? -1 : 0;
    }
}

#define IS(s) (!strcmp(sym, s))
#define A(i) playable_arg(c, i)
#define RET(n, x)                                                                                      \
    do {                                                                                               \
        uint32_t result = (x);                                                                         \
        playable_ret_stdcall(c, result, n);                                                            \
        return 1;                                                                                      \
    } while (0)
#define IMPORT(fn)                                                                                     \
    static int fn(Cpu *c, PlayableRuntime *rt, const char *dll, const char *sym, uint32_t site)
#define CONTEXT                                                                                        \
    (void)dll;                                                                                         \
    (void)site;                                                                                        \
    GuestMem *g = rt->g;                                                                               \
    PlayableWin32 *w = rt->win32
IMPORT(messages) {
    CONTEXT;
    uint32_t p = A(0);
    if (IS("PeekMessageA")) RET(5, next_message(rt, p, A(1), A(2), A(3), A(4) & 1, 0));
    if (IS("GetMessageA")) RET(4, next_message(rt, p, A(1), A(2), A(3), 1, 1));
    if (IS("WaitMessage")) {
        if (!w->count) yield_frame(rt);
        RET(0, 1);
    }
    if (IS("PostQuitMessage")) RET(1, post(w, 0, WM_QUIT, p, 0));
    if (IS("PostMessageA")) RET(4, post(w, p, A(1), A(2), A(3)));
    if (IS("SendMessageA")) RET(4, send(c, rt, p, A(1), A(2), A(3)));
    if (IS("DefWindowProcA")) {
        Window *v = window(w, p);
        if (A(1) == WM_CLOSE && v) destroy_window(c, rt, v);
        RET(4, A(1) == 0x81);
    }
    uint32_t h = g_u32(g, p), id = g_u32(g, p + 4), key = g_u32(g, p + 8), lp = g_u32(g, p + 12);
    if (IS("DispatchMessageA")) RET(1, send(c, rt, h, id, key, lp));
    if (id == WM_KEYDOWN || id == WM_SYSKEYDOWN) {
        unsigned state = mods(w);
        if (!memcmp(&w->last, (uint32_t[]){h, id, key, lp, g_u32(g, p + 16)}, 20)) state = w->last.mods;
        int ch = ascii(key, state);
        if (ch >= 0) post(w, h, id == WM_KEYDOWN ? WM_CHAR : WM_SYSCHAR, ch, lp);
        RET(1, 1);
    }
    RET(1, id == WM_KEYUP || id == WM_SYSKEYUP);
}
IMPORT(input) {
    CONTEXT;
    uint32_t a = A(0);
    if (IS("GetKeyboardType")) RET(1, a == 0 ? 4 : a == 2 ? 12 : 0);
    if (IS("MapVirtualKeyA")) RET(2, map_key(a, A(1)));
    if (IS("ToAscii")) {
        uint32_t p = A(2);
        unsigned flags = p ? (unsigned)((g_u8(g, p + 16) >> 7) | ((g_u8(g, p + 17) >> 7) << 1) |
                                        ((g_u8(g, p + 20) & 1) << 2))
                           : mods(w);
        int ch = ascii(a, flags);
        if (ch < 0 || (A(1) & 0x8000)) RET(5, 0);
        g_put_u16(g, A(3), ch);
        RET(5, 1);
    }
    if (IS("GetAsyncKeyState") || IS("GetKeyState")) {
        if (a >= 256) RET(1, 0);
        int async = IS("GetAsyncKeyState");
        /* Modal dialogs (e.g. Garage variant confirmation) spin on GetAsyncKeyState
         * waiting for both mouse release and the user's OK/YES/NO click without
         * calling PeekMessageA. */
        if (async && ++w->key_polls >= 64u) {
            w->key_polls = 0;
            yield_frame(rt);
        }
        uint32_t state = (w->down[a] ? 0x8000 : 0) | (async ? w->pressed[a] : w->toggle[a]);
        if (async) w->pressed[a] = 0;
        RET(1, (int32_t)(int16_t)state);
    }
    if (IS("GetCursorPos")) {
        g_put_u32(g, a, w->x);
        g_put_u32(g, a + 4, w->y);
        RET(1, 1);
    }
    if (IS("SetCursorPos")) {
        w->x = a;
        w->y = A(1);
        w->moved = 1;
        RET(2, 1);
    }
    if (IS("ShowCursor")) {
        w->show_count += a ? 1 : -1;
        RET(1, w->show_count);
    }
    if (IS("SetCursor")) {
        uint32_t old = w->cursor;
        w->cursor = a;
        RET(1, old);
    }
    if (IS("LoadCursorA")) RET(2, 0x50001);
    if (IS("LoadCursorFromFileA")) RET(1, 0x50002);
    RET(1, 1); /* ClipCursor */
}
IMPORT(windows) {
    CONTEXT;
    if (IS("GetFocus")) RET(0, w->focus);
    if (IS("GetActiveWindow")) RET(0, w->active);
    if (IS("CreateWindowExA")) RET(12, create_window(c, rt));
    uint32_t h = A(0);
    Window *v = window(w, h);
    if (IS("RegisterClassA")) RET(1, register_class(w, g, h));
    if (IS("FindWindowA")) RET(2, 0);
    if (IS("DestroyWindow")) {
        if (v) destroy_window(c, rt, v);
        RET(1, v != NULL);
    }
    if (IS("ShowWindow")) {
        int old = v && v->visible;
        if (v) show(c, rt, v, A(1) != 0);
        RET(2, old);
    }
    if (IS("SetFocus")) {
        uint32_t prev = w->focus;
        if (!h || v) focus(c, rt, h);
        RET(1, prev);
    }
    if (IS("UpdateWindow")) {
        if (v) send(c, rt, h, WM_PAINT, 0, 0);
        RET(1, v != NULL);
    }
    if (IS("IsIconic")) RET(1, 0);
    if (IS("OpenIcon") || IS("CloseWindow")) RET(1, 1);
    if (IS("SetWindowLongA")) RET(3, field(v, A(1), 1, A(2)));
    if (IS("GetWindowLongA")) RET(2, field(v, A(1), 0, 0));
    if (IS("SetWindowPos")) {
        if (v && !(A(6) & 1)) {
            v->width = A(4);
            v->height = A(5);
        }
        if (v && (A(6) & 0xc0)) show(c, rt, v, !!(A(6) & 0x40));
        RET(7, v != NULL);
    }
    if (IS("SetRect")) {
        for (unsigned i = 0; i < 4; i++)
            g_put_u32(g, h + 4 * i, A(i + 1));
        RET(5, 1);
    }
    if (IS("AdjustWindowRect")) RET(3, 1);
    if (IS("AdjustWindowRectEx")) RET(4, 1);
    if (IS("GetClientRect") || IS("GetWindowRect") || IS("GetSystemMetrics")) {
        PlayableFrameView view;
        uint32_t width = 640, height = 480;
        if (rt->ddraw && playable_ddraw_get_frame(rt->ddraw, &view) && view.width && view.height) {
            width = view.width;
            height = view.height;
        }
        if (IS("GetSystemMetrics")) {
            switch (h) {
            case 0:
            case 16:
            case 61:
            case 78:
                RET(1, width);
            case 1:
            case 17:
            case 62:
            case 79:
                RET(1, height);
            case 11:
            case 12:
            case 13:
            case 14:
                RET(1, 32);
            case 19:
            case 80:
                RET(1, 1);
            case 43:
                RET(1, 3);
            default:
                RET(1, 0);
            }
        }
        if (v) {
            width = v->width;
            height = v->height;
        }
        g_write(g, A(1), (uint32_t[]){0, 0, width, height}, 16);
        RET(2, 1);
    }
    RET(2, 1); /* ClientToScreen, ScreenToClient, ValidateRect, SetMenu */
}
IMPORT(ui) {
    CONTEXT;
    (void)w;
    if (IS("wsprintfA") || IS("wvsprintfA")) {
        uint32_t va = IS("wsprintfA") ? c->r[SP] + 12 : A(2);
        int n = playable_crt_print(rt, A(0), A(1), va, UINT32_MAX, 0);
        if (IS("wsprintfA"))
            playable_ret_cdecl(c, n);
        else
            playable_ret_stdcall(c, n, 3);
        return 1;
    }
    if (IS("MessageBoxA")) {
        char *text = string(g, A(1)), *caption = string(g, A(2));
        fprintf(stderr, "[MessageBox] %s: %s\n", caption ? caption : "", text ? text : "");
        free(text);
        free(caption);
        RET(4, 1);
    }
    if (IS("GetDlgItemTextA")) {
        if (A(3)) g_put_u8(g, A(2), 0);
        RET(4, 0);
    }
    if (IS("SetDlgItemTextA")) RET(3, 1);
    if (IS("GetDlgItem")) RET(2, 0);
    if (IS("EndDialog")) RET(2, 1);
    RET(5, (IS("DialogBoxIndirectParamA") || IS("DialogBoxParamA")) ? UINT32_MAX : 0);
}

/* Registry keys outlive their handles. Resolve one component at a time so
 * opening a parent of a newly created subkey also succeeds. */
static Key *component(PlayableWin32 *w, Key *parent, uint32_t root, const char *name, int create,
                      int *fresh) {
    for (Key *k = w->keys; k; k = k->next)
        if (k->parent == parent && k->root == root && same(k->name, name)) return k;
    if (!create) return NULL;
    Key *k = calloc(1, sizeof *k);
    if (!k) return NULL;
    k->name = duplicate(name);
    if (!k->name) {
        free(k);
        return NULL;
    }
    k->parent = parent;
    k->root = root;
    k->next = w->keys;
    w->keys = k;
    if (fresh) *fresh = 1;
    return k;
}
static Key *resolve(PlayableWin32 *w, uint32_t id) {
    if (id >= 0x80000000u && id <= 0x80000006u) return component(w, NULL, id, "", 1, NULL);
    for (Handle *h = w->handles; h; h = h->next)
        if (h->id == id) return h->key;
    return NULL;
}
static Key *path(PlayableWin32 *w, Key *k, char *s, int create, int *fresh) {
    while (k && *s) {
        if (*s == '\\') {
            s++;
            continue;
        }
        char *end = strchr(s, '\\');
        if (end) *end = 0;
        k = component(w, k, 0, s, create, fresh);
        if (!end) break;
        s = end + 1;
    }
    return k;
}
static Value *find_value(PlayableWin32 *w, Key *key, const char *name) {
    for (Value *v = w->values; v; v = v->next)
        if (v->key == key && same(v->name, name)) return v;
    return NULL;
}
static int set_value(PlayableWin32 *w, Key *k, const char *name, uint32_t type, uint32_t n,
                     const void *data, GuestMem *g, uint32_t addr) {
    void *copy = malloc(n ? n : 1);
    if (!copy) return 8;
    if (n) {
        if (g)
            g_read(g, addr, copy, n);
        else
            memcpy(copy, data, n);
    }
    Value *v = find_value(w, k, name);
    if (!v) {
        v = calloc(1, sizeof *v);
        if (!v || !(v->name = duplicate(name))) {
            free(copy);
            free(v);
            return 8;
        }
        v->key = k;
        v->next = w->values;
        w->values = v;
    }
    free(v->data);
    v->data = copy;
    v->type = type;
    v->size = n;
    return 0;
}
IMPORT(registry) {
    CONTEXT;
    uint32_t id = A(0);
    Key *k = resolve(w, id);
    if (IS("RegCloseKey")) {
        Handle **p = &w->handles;
        while (*p && (*p)->id != id)
            p = &(*p)->next;
        if (*p) {
            Handle *old = *p;
            *p = old->next;
            free(old);
        }
        RET(1, k ? 0 : 6);
    }
    int create = IS("RegCreateKeyExA"), open = IS("RegOpenKeyExA");
    unsigned argc = create ? 9 : open ? 5 : 6;
    if (!k) RET(argc, 6);
    char *name = string(g, A(1));
    if (!name) RET(argc, 8);
    if (create || open) {
        int fresh = 0;
        k = path(w, k, name, create, &fresh);
        free(name);
        if (!k) RET(argc, create ? 8 : 2);
        uint32_t out = A(create ? 7 : 4);
        if (!out) RET(argc, 87);
        Handle *h = malloc(sizeof *h);
        if (!h) RET(argc, 8);
        h->key = k;
        h->id = ++w->next;
        h->next = w->handles;
        w->handles = h;
        g_put_u32(g, out, h->id);
        if (create && A(8)) g_put_u32(g, A(8), fresh ? 1 : 2);
        RET(argc, 0);
    }
    if (IS("RegSetValueExA")) {
        int err = A(5) && !A(4) ? 87 : set_value(w, k, name, A(3), A(5), NULL, g, A(4));
        free(name);
        RET(6, err);
    }
    Value *v = find_value(w, k, name);
    free(name);
    if (!v) RET(6, 2);
    if (A(4) && !A(5)) RET(6, 87);
    if (A(3)) g_put_u32(g, A(3), v->type);
    if (A(5)) {
        uint32_t cap = g_u32(g, A(5));
        g_put_u32(g, A(5), v->size);
        if (A(4) && cap < v->size) RET(6, 234);
        if (A(4) && v->size) g_write(g, A(4), v->data, v->size);
    }
    RET(6, 0);
}

PlayableWin32 *playable_win32_create(PlayableRuntime *rt) {
    PlayableWin32 *w = calloc(1, sizeof *w);
    if (!w) return NULL;
    w->next = 0x51000000;
    w->toggle[144] = 1;
    w->x = 320;
    w->y = 240;
    char game[] = "Software\\Activision\\Interstate '76 Nitro Pack";
    Key *k = path(w, resolve(w, 0x80000002), game, 1, NULL);
    uint32_t enabled = 1;
    if (!k || set_value(w, k, "Minimum", 1, 2, "0", NULL, 0) ||
        set_value(w, k, "InstallPath", 1, 7, "C:\\I76", NULL, 0) ||
        set_value(w, k, "CDDrive", 1, 4, "D:\\", NULL, 0) ||
        set_value(w, k, "Sound", 4, 4, &enabled, NULL, 0) ||
        set_value(w, k, "SoundEnabled", 4, 4, &enabled, NULL, 0)) {
        playable_win32_destroy(w);
        return NULL;
    }
    rt->win32 = w;
    return w;
}
void playable_win32_destroy(PlayableWin32 *w) {
    if (!w) return;
#define CLEAR(type, list, cleanup)                                                                     \
    while (list) {                                                                                     \
        type *p = list;                                                                                \
        list = p->next;                                                                                \
        cleanup;                                                                                       \
        free(p);                                                                                       \
    }
    CLEAR(Class, w->classes, free(p->name))
    CLEAR(Key, w->keys, free(p->name))
    CLEAR(Value, w->values, free(p->data); free(p->name))
    CLEAR(Handle, w->handles, (void)0)
    CLEAR(Module, w->modules, free(p->name))
    while (w->windows) {
        Window *v = w->windows;
        w->windows = v->next;
        CLEAR(Long, v->fields, (void)0)
        free(v);
    }
#undef CLEAR
    free(w);
}

IMPORT(memory) {
    CONTEXT;
    (void)w;
    PlayableHeap *h = rt->heap;
    if (IS("GetProcessHeap")) RET(0, playable_heap_process_handle(h));
    if (IS("HeapCreate")) RET(3, playable_heap_create(h, A(0), A(1), A(2)));
    if (IS("HeapDestroy")) RET(1, playable_heap_destroy_handle(h, A(0)));
    if (IS("HeapAlloc")) RET(3, playable_heap_alloc(h, A(0), A(1), A(2)));
    if (IS("HeapReAlloc")) RET(4, playable_heap_realloc(h, A(0), A(1), A(2), A(3)));
    if (IS("HeapFree")) RET(3, playable_heap_free(h, A(0), A(1), A(2)));
    if (IS("HeapSize")) RET(3, playable_heap_size(h, A(0), A(1), A(2)));
    if (IS("HeapCompact")) RET(2, playable_heap_compact(h, A(0), A(1)));
    if (IS("VirtualAlloc")) RET(4, playable_virtual_alloc(rt->virt, A(0), A(1), A(2), A(3)));
    if (IS("VirtualFree")) RET(3, playable_virtual_free(rt->virt, A(0), A(1), A(2)));
    if (IS("VirtualQuery")) RET(3, A(2) < 28 ? 0 : playable_virtual_query(rt->virt, A(0), A(1)));
    uint32_t old;
    int ok = A(3) && playable_virtual_protect(rt->virt, A(0), A(1), A(2), &old);
    if (ok) g_put_u32(g, A(3), old);
    RET(4, ok);
}
static uint32_t load(PlayableRuntime *rt, uint32_t addr, int query) {
    if (!addr) return query ? 0x400000 : 0;
    char *s = string(rt->g, addr);
    if (!s) return 0;
    const char *base = s;
    for (char *p = s; *p; p++)
        if (*p == '/' || *p == '\\') base = p + 1;
    PlayableWin32 *w = rt->win32;
    char *name = malloc(strlen(base) + 5);
    if (!name) {
        free(s);
        return 0;
    }
    strcpy(name, base);
    if (!strchr(base, '.')) strcat(name, ".dll");
    for (char *p = name; *p; p++)
        *p = (char)tolower((uint8_t)*p);
    uint32_t id = 0;
    if (same(name, "nitro.exe") || same(name, "i76.exe")) {
        id = 0x400000;
        goto done;
    }
    for (Module *m = w->modules; m; m = m->next)
        if (same(m->name, name)) {
            id = m->id;
            goto done;
        }
    int known = playable_dispatch_has_module(rt->dispatch, name);
    if (!query && rt->on_load_library)
        id = rt->on_load_library(rt->loader_user, s);
    else if (known)
        id = ++w->next;
    if (id) {
        Module *m = calloc(1, sizeof *m);
        if (!m) {
            id = 0;
            goto done;
        }
        m->name = name;
        name = NULL;
        m->id = id;
        m->next = w->modules;
        w->modules = m;
    }
done:
    if (!id) w->error = 126;
    free(name);
    free(s);
    return id;
}
static uint32_t proc(PlayableRuntime *rt, uint32_t id, uint32_t addr) {
    char ordinal[32], *name = NULL;
    if (addr <= 65535)
        snprintf(ordinal, sizeof ordinal, "ordinal:%u", addr);
    else if (!(name = string(rt->g, addr)))
        return 0;
    const char *symbol = name ? name : ordinal;
    uint32_t result = 0;
    if (rt->on_get_proc_address)
        result = rt->on_get_proc_address(rt->loader_user, id, symbol);
    else
        for (Module *m = rt->win32->modules; m; m = m->next)
            if (m->id == id) {
                result = playable_iat_token_for(rt->dispatch, m->name, symbol);
                break;
            }
    free(name);
    return result;
}

/* CP_ACP in this US environment is Windows-1252. Decode UTF-8 too for
 * explicit CP_UTF8 calls and count UTF-16 code units, including NUL for -1. */
static int wide(GuestMem *g, uint32_t cp, uint32_t src, int32_t n, uint32_t dst, int32_t cap) {
    static const uint16_t high[] = {0x20ac, 129,    0x201a, 0x192,  0x201e, 0x2026, 0x2020, 0x2021,
                                    0x2c6,  0x2030, 0x160,  0x2039, 0x152,  141,    0x17d,  143,
                                    144,    0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
                                    0x2dc,  0x2122, 0x161,  0x203a, 0x153,  157,    0x17e,  0x178};
    if (!src || !n || n < -1 || cap < 0 || (!dst && cap)) return 0;
    int count = 0;
    while (n != 0) {
        unsigned ch = g_u8(g, src++);
        if (n > 0) n--;
        if (cp == 65001 && ch >= 128) {
            int more = ch < 194 || ch > 244 ? 0 : ch < 224 ? 1 : ch < 240 ? 2 : 3;
            unsigned min = more == 1 ? 128 : more == 2 ? 2048 : 65536;
            ch = more ? ch & (0x7f >> (more + 1)) : 0xfffd;
            while (more && n && (g_u8(g, src) & 192) == 128) {
                ch = (ch << 6) | (g_u8(g, src++) & 63);
                if (n > 0) n--;
                more--;
            }
            if (more || ch < min || ch > 0x10ffff || (ch >= 0xd800 && ch <= 0xdfff)) ch = 0xfffd;
        } else if (ch >= 128 && ch < 160)
            ch = high[ch - 128];
        if (ch > 65535) {
            if (cap && count >= cap) return 0;
            if (cap) g_put_u16(g, dst + 2u * count, 0xd800 + ((ch - 65536) >> 10));
            count++;
            ch = 0xdc00 + (ch & 1023);
        }
        if (cap && count >= cap) return 0;
        if (cap) g_put_u16(g, dst + 2u * count, ch);
        count++;
        if (n == -1 && !ch) break;
    }
    return count;
}
IMPORT(kernel_fallback);
IMPORT(kernel) {
    CONTEXT;
    if (IS("GetTickCount")) {
        /* Prevent busy-wait loops on GetTickCount from starving frame yields. */
        if (++w->tick_polls >= 64u) { w->tick_polls = 0; yield_frame(rt); }
        RET(0, playable_win32_get_time_ms(w));
    }
    if (IS("QueryPerformanceCounter")) {
        if (++w->tick_polls >= 64u) { w->tick_polls = 0; yield_frame(rt); }
        uint64_t us = (uint64_t)playable_win32_get_time_ms(w) * 1000ull;
        if (A(0)) {
            g_put_u32(g, A(0), (uint32_t)us);
            g_put_u32(g, A(0) + 4u, (uint32_t)(us >> 32));
        }
        RET(1, 1);
    }
    if (IS("QueryPerformanceFrequency")) {
        if (A(0)) {
            g_put_u32(g, A(0), 1000000u);
            g_put_u32(g, A(0) + 4u, 0u);
        }
        RET(1, 1);
    }
    if (IS("GetLastError")) RET(0, w->error);
    if (IS("SetLastError")) {
        w->error = A(0);
        RET(1, 0);
    }
    if (IS("GetSystemDefaultLCID")) RET(0, 0x409);
    if (IS("GetCurrentProcess")) RET(0, UINT32_MAX);
    if (IS("SetPriorityClass")) RET(2, 1);
    if (IS("DisableThreadLibraryCalls") || IS("FreeLibrary")) RET(1, 1);
    if (IS("GetModuleHandleA") || IS("LoadLibraryA")) RET(1, load(rt, A(0), IS("GetModuleHandleA")));
    if (IS("GetProcAddress")) RET(2, proc(rt, A(0), A(1)));
    if (IS("GetSystemInfo")) {
        /* Report processor type/level=0 so nitro.exe takes its safe timing
         * fallback instead of attempting privileged ring-0 CLI/PIT port I/O. */
        uint32_t info[] = {0, 4096, 0x10000, 0x7ffeffff, 1, 1, 0, 65536, 0};
        g_write(g, A(0), info, sizeof info);
        RET(1, 0);
    }
    if (IS("GlobalMemoryStatus")) {
        uint32_t mb = 1u << 20;
        uint32_t info[] = {32, 50, 128 * mb, 64 * mb, 256 * mb, 128 * mb, 0x7ffe0000, 512 * mb};
        g_write(g, A(0), info, sizeof info);
        RET(1, 0);
    }
    if (IS("GetStartupInfoA")) {
        g_write(g, A(0), (uint32_t[17]){68}, 68);
        RET(1, 0);
    }
    if (IS("GetWindowsDirectoryA")) {
        static const char dir[] = "C:\\WINDOWS";
        if (A(1) < sizeof dir) RET(2, sizeof dir);
        g_write(g, A(0), dir, sizeof dir);
        RET(2, sizeof dir - 1);
    }
    if (IS("lstrcpyA") || IS("lstrcatA")) {
        uint32_t dst = A(0), src = A(1), start = dst;
        if (IS("lstrcatA"))
            while (g_u8(g, dst))
                dst++;
        unsigned ch;
        do {
            ch = g_u8(g, src++);
            g_put_u8(g, dst++, ch);
        } while (ch);
        RET(2, start);
    }
    if (IS("MultiByteToWideChar")) RET(6, wide(g, A(0), A(2), A(3), A(4), A(5)));
    if (IS("OutputDebugStringA")) {
        char *s = string(g, A(0));
        if (s) {
            fputs(s, stderr);
            free(s);
        }
        RET(1, 0);
    }
    if (IS("Sleep")) {
        yield_frame(rt);
        RET(1, 0);
    }
    if (IS("CloseHandle")) {
        uint32_t h = A(0);
        if (rt->vfs && playable_vfs_close_handle(rt->vfs, h)) RET(1, 1);
        return kernel_fallback(c, rt, dll, sym, site);
    }
    fprintf(stderr, "[Win32] %s unavailable in Worker\n", sym);
    w->error = 120;
    if (IS("WaitForSingleObject")) RET(2, UINT32_MAX);
    if (IS("LoadModule")) RET(2, 2);
    if (IS("CreateThread")) RET(6, 0);
    RET(10, 0);
}

/* If VFS owns the exact CloseHandle registration, it returns unhandled
 * for non-file handles. Preserve platform handle closure in either order. */
IMPORT(kernel_fallback) {
    if (!IS("CloseHandle")) return 0;
    (void)site;
    (void)dll;
    uint32_t h = A(0);
    if (h && h != UINT32_MAX) RET(1, 1);
    rt->win32->error = 6;
    RET(1, 0);
}
IMPORT(multimedia) {
    CONTEXT;
    if (IS("timeGetTime")) {
        if (++w->mm_polls >= 64u) { w->mm_polls = 0; yield_frame(rt); }
        RET(0, playable_win32_get_time_ms(w));
    }
    if (IS("joyGetNumDevs") || IS("auxGetNumDevs")) RET(0, 0);
    if (IS("joyGetDevCapsA")) RET(3, 6);
    if (IS("joyGetPos") || IS("joyGetPosEx")) RET(2, 6);
    if (IS("auxGetDevCapsA")) RET(3, 0);
    if (IS("auxSetVolume")) RET(2, 0);
    if (IS("mciSendCommandA")) RET(4, 274); /* MCIERR_BASE + 18 */
    static const char msg[] = "Unsupported function";
    if (!A(1) || !A(2)) RET(3, 0);
    uint32_t n = A(2) < sizeof msg ? A(2) : sizeof msg;
    g_write(g, A(1), msg, n);
    g_put_u8(g, A(1) + n - 1, 0);
    RET(3, 1);
}
IMPORT(com) {
    CONTEXT;
    (void)w;
    if (IS("ImmAssociateContext")) RET(2, 0);
    if (IS("CoInitialize")) RET(1, 0);
    if (IS("CoUninitialize")) RET(0, 0);
    uint32_t out = 0;
    if (!A(4)) RET(5, 0x80004003);
    uint32_t hr = rt->dsound ? playable_dsound_co_create(rt->dsound, A(0), A(3), &out) : 0x80040154u;
    g_put_u32(g, A(4), out);
    RET(5, hr);
}
IMPORT(unavailable) {
    (void)site;
    (void)rt;
    /* anet is cdecl. Smacker's ordinal imports are stdcall. Keep the
     * published export arities even when no decoder is installed. */
    const char *suffix = strrchr(sym, '@');
    if (suffix && isdigit((uint8_t)suffix[1])) RET(strtoul(suffix + 1, NULL, 10) / 4, 0);
    if (!strcmp(dll, "smackw32.dll")) {
        static const uint8_t argc[] = {0, 2, 6, 8, 1, 3, 1, 1, 2, 1, 8, 9, 4, 3, 3, 1, 1, 2, 1, 1,
                                       2, 1, 6, 7, 2, 4, 3, 2, 2, 2, 4, 0, 1, 1, 3, 5, 5, 1, 1, 0};
        const char *p = !strncmp(sym, "ordinal:", 8) ? sym + 8 : *sym == '#' ? sym + 1 : sym;
        unsigned long ord = strtoul(p, NULL, 10);
        if (ord < sizeof argc) RET(argc[ord], 0);
    }
    playable_ret_cdecl(c, 0);
    return 1;
}

void playable_win32_register(PlayableRuntime *rt) {
#define GROUP(lib, fn, ...)                                                                            \
    do {                                                                                               \
        static const char *const names[] = {__VA_ARGS__};                                              \
        for (size_t i = 0; i < sizeof names / sizeof *names; i++)                                      \
            playable_iat_register(rt->dispatch, lib ".dll", names[i], fn);                             \
    } while (0)
    GROUP("kernel32", memory, "GetProcessHeap", "HeapCreate", "HeapDestroy", "HeapAlloc", "HeapReAlloc",
          "HeapFree", "HeapSize", "HeapCompact", "VirtualAlloc", "VirtualFree", "VirtualProtect",
          "VirtualQuery");
    GROUP("kernel32", kernel, "GetTickCount", "QueryPerformanceCounter", "QueryPerformanceFrequency",
          "GetSystemInfo", "GlobalMemoryStatus", "GetModuleHandleA",
          "LoadLibraryA", "GetProcAddress", "FreeLibrary", "DisableThreadLibraryCalls",
          "GetStartupInfoA", "GetCurrentProcess", "SetPriorityClass", "GetSystemDefaultLCID",
          "GetLastError", "SetLastError", "GetWindowsDirectoryA", "lstrcpyA", "lstrcatA",
          "MultiByteToWideChar", "OutputDebugStringA", "Sleep", "CloseHandle", "CreateThread",
          "WaitForSingleObject", "CreateProcessA", "LoadModule");
    GROUP("user32", windows, "RegisterClassA", "CreateWindowExA", "DestroyWindow", "ShowWindow",
          "UpdateWindow", "SetFocus", "GetFocus", "GetActiveWindow", "IsIconic", "OpenIcon",
          "CloseWindow", "FindWindowA", "SetWindowLongA", "GetWindowLongA", "SetWindowPos",
          "GetClientRect", "GetWindowRect", "AdjustWindowRect", "AdjustWindowRectEx", "ClientToScreen",
          "ScreenToClient", "SetRect", "ValidateRect", "SetMenu", "GetSystemMetrics");
    GROUP("user32", input, "LoadCursorA", "LoadCursorFromFileA", "SetCursor", "ShowCursor",
          "ClipCursor", "SetCursorPos", "GetCursorPos", "GetKeyboardType", "MapVirtualKeyA", "ToAscii",
          "GetKeyState", "GetAsyncKeyState");
    GROUP("user32", messages, "PeekMessageA", "GetMessageA", "WaitMessage", "TranslateMessage",
          "DispatchMessageA", "PostMessageA", "PostQuitMessage", "SendMessageA", "DefWindowProcA");
    GROUP("user32", ui, "wsprintfA", "wvsprintfA", "MessageBoxA", "DialogBoxIndirectParamA",
          "DialogBoxParamA", "EndDialog", "GetDlgItem", "GetDlgItemTextA", "SetDlgItemTextA",
          "SendDlgItemMessageA");
    GROUP("advapi32", registry, "RegCreateKeyExA", "RegOpenKeyExA", "RegQueryValueExA",
          "RegSetValueExA", "RegCloseKey");
    GROUP("winmm", multimedia, "timeGetTime", "joyGetNumDevs", "joyGetDevCapsA", "joyGetPos",
          "joyGetPosEx", "auxGetNumDevs", "auxGetDevCapsA", "auxSetVolume", "mciSendCommandA",
          "mciGetErrorStringA");
    GROUP("ole32", com, "CoInitialize", "CoUninitialize", "CoCreateInstance");
    GROUP("imm32", com, "ImmAssociateContext");
#undef GROUP
    playable_iat_register(rt->dispatch, "kernel32.dll", NULL, kernel_fallback);
    playable_iat_register(rt->dispatch, "anet2.dll", NULL, unavailable);
    playable_iat_register(rt->dispatch, "anetdll.dll", NULL, unavailable);
    playable_iat_register(rt->dispatch, "smackw32.dll", NULL, unavailable);
}
