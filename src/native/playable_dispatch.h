#ifndef I76_PLAYABLE_DISPATCH_H
#define I76_PLAYABLE_DISPATCH_H
/* Locked Phase 1 ABI — Slice 1B: Generic IAT + Synthetic COM Vtables +
 * Clean-Room CRT + General Win32 Platform.
 * Implemented by:
 *   - src/native/playable_dispatch.c
 *   - src/native/playable_crt.c
 *   - src/native/playable_win32.c
 */
#include "playable_core.h"
#include <stdint.h>

typedef struct PlayableDispatch PlayableDispatch;
typedef struct PlayableWin32 PlayableWin32;
typedef struct PlayableVfs PlayableVfs;
typedef struct PlayableDdraw PlayableDdraw;
typedef struct PlayableDsound PlayableDsound;
typedef struct PlayableSmack PlayableSmack;
typedef struct PlayableMci PlayableMci;
typedef struct PlayableAnet PlayableAnet;

/* Central runtime hub passed to every subsystem registration and handler. */
typedef struct PlayableRuntime {
    GuestMem *g;
    Cpu *cpu;
    PlayableHeap *heap;
    PlayableVirtual *virt;
    PlayableDispatch *dispatch;
    PlayableVfs *vfs;
    PlayableDdraw *ddraw;
    PlayableDsound *dsound;
    PlayableWin32 *win32;
    PlayableSmack *smack;
    PlayableMci *mci;
    PlayableAnet *anet;
    /* Callbacks supplied by playable_main.c for guest callbacks (WndProc, qsort,
     * EnumDisplayModes, DllMain, etc.) without hardcoding lifted function names. */
    int (*has_lifted)(uint32_t pc);
    void (*call_guest)(Cpu *c, uint32_t pc);
    /* Optional frame yield callback called when the guest polls messages or
     * presents a frame (browser Worker pushes frame+audio and reads input). */
    void (*on_frame_yield)(void *user, uint32_t now_ms);
    void *yield_user;
    /* Optional module loader hook for LoadLibraryA / GetProcAddress. */
    uint32_t (*on_load_library)(void *user, const char *dll_name);
    uint32_t (*on_get_proc_address)(void *user, uint32_t hmodule, const char *proc_name);
    void *loader_user;
    int quit_requested;
    int exit_code;
} PlayableRuntime;

/* --------------------------------------------------------------------------
 * Generic (dll, symbol) IAT + Synthetic COM Vtable Dispatcher
 * -------------------------------------------------------------------------- */

/* Import handler signature.
 * On entry: c->r[SP] points to the guest return address pushed by CALL;
 * stack args start at c->r[SP] + 4.
 * The handler is responsible for:
 *   - setting return register(s) (EAX, EDX, or x87 ST(0) for _CI* math)
 *   - popping the return address (+ stdcall args if stdcall) from c->r[SP],
 *     OR using the helper playable_ret_cdecl / playable_ret_stdcall below.
 * Returns 1 if handled, 0 if unimplemented.
 */
typedef int (*PlayableImportFn)(Cpu *c, PlayableRuntime *rt, const char *dll, const char *sym, uint32_t site_pc);

/* COM method handler signature (always stdcall with args[0] = this/obj_guest).
 * args[0..argc-1] have already been read from guest stack; return value is
 * written to EAX and return address + 4*argc bytes are popped automatically.
 */
typedef uint32_t (*PlayableComMethodFn)(
    Cpu *c, PlayableRuntime *rt, void *userdata,
    uint32_t obj_guest, uint32_t slot, const uint32_t *args, uint32_t argc);

static inline uint32_t playable_arg(Cpu *c, unsigned idx) {
    return cr(c, c->r[SP] + 4u + 4u * idx, 4);
}
static inline void playable_ret_cdecl(Cpu *c, uint32_t eax) {
    c->r[AX] = eax;
    c->r[SP] += 4u;
}
static inline void playable_ret_stdcall(Cpu *c, uint32_t eax, unsigned argc) {
    c->r[AX] = eax;
    c->r[SP] += 4u + 4u * argc;
}

PlayableDispatch *playable_dispatch_create(GuestMem *g);
void playable_dispatch_destroy(PlayableDispatch *d);

/* Register an IAT slot (from any PE/DLL: nitro.exe, nitshell.dll, i76.exe,
 * i76shell.dll) or dynamic GetProcAddress symbol.
 * Allocates a unique synthetic token in [PLAYABLE_IAT_BASE, PLAYABLE_IAT_BASE+SIZE).
 * If iat_addr != 0, also writes the token to g_put_u32(g, iat_addr, token). */
uint32_t playable_iat_bind(PlayableDispatch *d, uint32_t iat_addr, const char *dll_name, const char *sym_name);

/* Look up or create a synthetic token for (dll, sym) (used by GetProcAddress). */
uint32_t playable_iat_token_for(PlayableDispatch *d, const char *dll_name, const char *sym_name);

/* Register a C handler for (dll_lower, sym). Passing sym == NULL sets a
 * per-DLL fallback handler (e.g., for anet2.dll / smackw32.dll stubs). */
void playable_iat_register(PlayableDispatch *d, const char *dll_lower, const char *sym, PlayableImportFn fn);

/* Register a synthetic COM vtable class in [PLAYABLE_COM_BASE, PLAYABLE_COM_BASE+SIZE).
 * Writes `num_slots` unique stub pointers into guest memory for the class vtable.
 * `slot_argcs[i]` is the stdcall argument count INCLUDING `this` (e.g., Release=1,
 * QueryInterface=3). Returns class_id >= 1, or 0 on failure. */
uint32_t playable_com_register_class(
    PlayableDispatch *d, const char *class_name,
    uint32_t num_slots, const uint8_t *slot_argcs,
    PlayableComMethodFn handler, void *userdata);

/* Allocate a guest COM object whose dword[0] is the registered class vtable ptr.
 * `extra_bytes` (aligned to 4) is zeroed space immediately after the vtable ptr. */
uint32_t playable_com_alloc_object(PlayableDispatch *d, uint32_t class_id, uint32_t extra_bytes);

/* True if `target` lies in the synthetic IAT or COM trampoline address ranges. */
int playable_dispatch_is_synthetic(const PlayableDispatch *d, uint32_t target);

/* Invoke a synthetic IAT token or synthetic COM method stub.
 * Returns 1 if dispatched, 0 if target is unknown/unregistered. */
int playable_dispatch_invoke(PlayableDispatch *d, Cpu *c, PlayableRuntime *rt, uint32_t site_pc, uint32_t target);

/* Helper: invoke a guest callback function (cdecl or stdcall) re-entrantly.
 * Pushes a sentinel return address and calls rt->call_guest(c, fn_pc).
 * Returns EAX after the callback returns. */
#define PLAYABLE_CALLBACK_RET 0xf76f0001u
uint32_t playable_invoke_guest_callback(
    Cpu *c, PlayableRuntime *rt, uint32_t fn_pc,
    const uint32_t *args, uint32_t argc, int is_stdcall);

/* --------------------------------------------------------------------------
 * Clean-Room CRT (playable_crt.c) — ZERO msvcrt.dll dependency
 * -------------------------------------------------------------------------- */
/* Seed standard C-locale CRT data exports into guest memory at `base` (4 KiB):
 *   __mb_cur_max (1), _pctype (ptr to 257-word table), _mbctype (257 zeros),
 *   _iob (640 bytes = 20 MSVC FILE structs), _adjust_fdiv (0), _acmdln (ptr),
 *   StrLookup_Global_Object (0). */
void playable_crt_seed_data(
    GuestMem *g, uint32_t base,
    uint32_t *out_mb_cur_max, uint32_t *out_pctype,
    uint32_t *out_mbctype, uint32_t *out_iob,
    uint32_t *out_adjust_fdiv, uint32_t *out_acmdln,
    uint32_t *out_strlookup_global);

/* Register all msvcrt.dll and strlkup.dll functions on rt->dispatch. */
void playable_crt_register(PlayableRuntime *rt);

/* --------------------------------------------------------------------------
 * General Win32 Platform (playable_win32.c)
 * -------------------------------------------------------------------------- */
PlayableWin32 *playable_win32_create(PlayableRuntime *rt);
void playable_win32_destroy(PlayableWin32 *w);

/* Register kernel32.dll, user32.dll, advapi32.dll, winmm.dll/win32.dll,
 * ole32.dll, imm32.dll, anet2.dll, and Phase-1 smackw32.dll stubs. */
void playable_win32_register(PlayableRuntime *rt);

/* Host / browser Worker input & clock push API */
void playable_win32_set_time_ms(PlayableWin32 *w, uint32_t now_ms);
uint32_t playable_win32_get_time_ms(const PlayableWin32 *w);
void playable_win32_push_key(PlayableWin32 *w, uint32_t vk, uint32_t scancode, int extended, int down);
void playable_win32_push_char(PlayableWin32 *w, uint32_t ch);
void playable_win32_push_mouse_move(PlayableWin32 *w, int32_t x, int32_t y, uint32_t buttons);
void playable_win32_push_mouse_button(PlayableWin32 *w, int button, int down, int32_t x, int32_t y);
void playable_win32_release_all_keys(PlayableWin32 *w);
uint32_t playable_win32_main_hwnd(const PlayableWin32 *w);
int playable_win32_cursor_visible(const PlayableWin32 *w);
void playable_win32_set_last_error(PlayableWin32 *w, uint32_t err);
uint32_t playable_win32_get_last_error(const PlayableWin32 *w);

#endif /* I76_PLAYABLE_DISPATCH_H */
