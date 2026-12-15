/* I76_PLAYABLE unified cold-boot launcher (native Linux CLI + Emscripten WASM).
 * Loads PE32 images (nitro.exe + nitshell.dll, or i76.exe + i76shell.dll)
 * directly from user-supplied GOG assets — zero wire.bin, zero msvcrt.dll,
 * zero memory captures, zero parity-lab micro-allowlists.
 */
#define _POSIX_C_SOURCE 200809L
#include "playable_core.h"
#include "playable_dispatch.h"
#include "playable_vfs.h"
#include "playable_ddraw.h"
#include "playable_dsound.h"
#include "playable_smack.h"
#include "playable_mci.h"
#include "playable_anet.h"

#include <ctype.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

/* Generated lifted translation units (namespaced by tools/lift/playable_build.py). */
int exe_n_has_target(uint32_t pc);
void exe_n_call(Cpu *c, uint32_t pc);
int dll_n_has_target(uint32_t pc);
void dll_n_call(Cpu *c, uint32_t pc);

typedef struct LoadedPe {
    char name_lower[64];
    uint32_t image_base;
    uint32_t image_size;
    uint32_t entry_va;
    uint32_t export_dir_rva;
    uint32_t export_dir_size;
    uint8_t *image;
    int loaded;
    int attached;
    uint32_t refcount;
} LoadedPe;

static GuestMem g_mem;
static NativeCall g_call;
static Cpu g_cpu;
static PlayableRuntime g_rt;
static LoadedPe g_exe;
static LoadedPe g_dll;
static jmp_buf g_exit_jmp;
static int g_exit_armed = 0;
static int g_trace = 0;
static char g_last_error[512];

/* Clean-room CRT data addresses resolved at startup */
static uint32_t g_crt_mb_cur_max;
static uint32_t g_crt_pctype;
static uint32_t g_crt_mbctype;
static uint32_t g_crt_iob;
static uint32_t g_crt_adjust_fdiv;
static uint32_t g_crt_acmdln;
static uint32_t g_crt_strlookup_global;
static uint32_t g_boot_fmode;
static uint32_t g_boot_commode;

static uint16_t rd16(const uint8_t *p) {
    return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}
static uint32_t rd32(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static int stricmp_ascii(const char *a, const char *b) {
    while (*a && *b) {
        int ca = tolower((unsigned char)*a++);
        int cb = tolower((unsigned char)*b++);
        if (ca != cb) return ca - cb;
    }
    return tolower((unsigned char)*a) - tolower((unsigned char)*b);
}

/* --------------------------------------------------------------------------
 * Generic PE32 loader: maps headers + sections into GuestMem and binds EVERY
 * data & function import dynamically via playable_iat_bind().
 * -------------------------------------------------------------------------- */
static int pe_bind_data_import(const char *dll_l, const char *sym, uint32_t *out_addr) {
    if (!strcmp(dll_l, "msvcrt.dll")) {
        if (!strcmp(sym, "__mb_cur_max")) { *out_addr = g_crt_mb_cur_max; return 1; }
        if (!strcmp(sym, "_pctype"))      { *out_addr = g_crt_pctype; return 1; }
        if (!strcmp(sym, "_mbctype"))     { *out_addr = g_crt_mbctype; return 1; }
        if (!strcmp(sym, "_iob"))         { *out_addr = g_crt_iob; return 1; }
        if (!strcmp(sym, "_adjust_fdiv")) { *out_addr = g_crt_adjust_fdiv; return 1; }
        if (!strcmp(sym, "_acmdln"))      { *out_addr = g_crt_acmdln; return 1; }
        if (!strcmp(sym, "_fmode"))       { *out_addr = g_boot_fmode; return 1; }
        if (!strcmp(sym, "_commode"))     { *out_addr = g_boot_commode; return 1; }
    }
    if (!strcmp(dll_l, "strlkup.dll") && !strcmp(sym, "StrLookup_Global_Object")) {
        *out_addr = g_crt_strlookup_global;
        return 1;
    }
    return 0;
}

static int pe_span(size_t size, uint32_t off, uint64_t len) {
    return off <= size && len <= size - off;
}

static const char *pe_string(const uint8_t *img, uint32_t size, uint32_t rva) {
    if (!rva || rva >= size || !memchr(img + rva, 0, size - rva)) return NULL;
    return (const char *)(img + rva);
}

static int load_pe_into_guest(LoadedPe *out, const char *win_path, const char *name_lower) {
    uint8_t *raw = NULL, *img = NULL;
    size_t raw_size = 0;
    if (!playable_vfs_read_all(g_rt.vfs, win_path, &raw, &raw_size) || !raw || raw_size < 0x100) {
        snprintf(g_last_error, sizeof g_last_error, "PE read failed: %s", win_path);
        free(raw);
        return 0;
    }
    if (raw[0] != 'M' || raw[1] != 'Z') {
        snprintf(g_last_error, sizeof g_last_error, "PE bad MZ header: %s", win_path);
        free(raw);
        return 0;
    }
    uint32_t pe_off = rd32(raw + 60);
    if (pe_off < 64 || !pe_span(raw_size, pe_off, 24) || memcmp(raw + pe_off, "PE\0\0", 4) != 0) {
        snprintf(g_last_error, sizeof g_last_error, "PE bad signature: %s", win_path);
        free(raw);
        return 0;
    }
    uint16_t nsec = rd16(raw + pe_off + 6);
    uint16_t opt_sz = rd16(raw + pe_off + 20);
    const uint8_t *opt = raw + pe_off + 24;
    if (opt_sz < 96 || !pe_span(raw_size, pe_off, 24u + opt_sz) || rd16(opt) != 0x10b)
        goto invalid;
    uint32_t num_rvas = rd32(opt + 92);
    if (num_rvas > (opt_sz - 96u) / 8u) goto invalid;
    uint32_t entry_rva = rd32(opt + 16);
    uint32_t img_base  = rd32(opt + 28);
    uint32_t img_size  = rd32(opt + 56);
    uint32_t hdr_size  = rd32(opt + 60);
    uint32_t exp_rva   = num_rvas > 0 ? rd32(opt + 96) : 0;
    uint32_t exp_size  = num_rvas > 0 ? rd32(opt + 100) : 0;
    uint32_t imp_rva   = num_rvas > 1 ? rd32(opt + 104) : 0;
    uint32_t imp_size  = num_rvas > 1 ? rd32(opt + 108) : 0;
    if (entry_rva >= img_size || (uint64_t)img_base + img_size > UINT64_C(0x100000000) ||
        hdr_size > raw_size || hdr_size > img_size ||
        !pe_span(hdr_size, pe_off, 24u + opt_sz + 40u * nsec) ||
        ((exp_rva || exp_size) && (!exp_rva || exp_size < 40 || !pe_span(img_size, exp_rva, exp_size))) ||
        ((imp_rva || imp_size) && (!imp_rva || imp_size < 20 || !pe_span(img_size, imp_rva, imp_size))))
        goto invalid;

    img = calloc(1, img_size);
    if (!img) {
        free(raw);
        snprintf(g_last_error, sizeof g_last_error, "PE OOM: %s", win_path);
        return 0;
    }
    memcpy(img, raw, hdr_size);

    const uint8_t *sec = opt + opt_sz;
    for (uint16_t i = 0; i < nsec; i++) {
        const uint8_t *s = sec + (size_t)i * 40u;
        uint32_t vsize = rd32(s + 8);
        uint32_t vaddr = rd32(s + 12);
        uint32_t rsize = rd32(s + 16);
        uint32_t rptr  = rd32(s + 20);
        if (!pe_span(raw_size, rptr, rsize) || !pe_span(img_size, vaddr, vsize) ||
            !pe_span(img_size, vaddr, rsize)) goto invalid;
        if (rsize) memcpy(img + vaddr, raw + rptr, rsize);
    }
    free(raw);
    raw = NULL;

    /* Copy full mapped image into GuestMem */
    g_seed(&g_mem, img_base, img, img_size);

    /* Both the descriptor list and each thunk list need a terminator. */
    if (imp_rva) {
        uint32_t end = imp_rva + imp_size;
        for (uint32_t off = imp_rva; ; off += 20) {
            if (!pe_span(end, off, 20)) goto invalid;
            uint32_t oft = rd32(img + off);
            uint32_t name_rva = rd32(img + off + 12);
            uint32_t ft = rd32(img + off + 16);
            if (!oft && !name_rva && !ft && !rd32(img + off + 4) && !rd32(img + off + 8)) break;
            char dll_l[64];
            const char *dll = pe_string(img, img_size, name_rva);
            if (!ft || !dll || !*dll || strlen(dll) >= sizeof dll_l) goto invalid;
            size_t dl = 0;
            while (dll[dl]) {
                dll_l[dl] = (char)tolower((unsigned char)dll[dl]);
                dl++;
            }
            dll_l[dl] = '\0';
            for (uint32_t lookup = oft ? oft : ft; ; lookup += 4, ft += 4) {
                if (!pe_span(img_size, lookup, 4) || !pe_span(img_size, ft, 4)) goto invalid;
                uint32_t thunk = rd32(img + lookup);
                if (!thunk) break;
                uint32_t slot = img_base + ft;
                char ordinal[24];
                const char *sym;
                if (thunk & 0x80000000u) {
                    snprintf(ordinal, sizeof ordinal, "ordinal:%u", thunk & 0xffffu);
                    sym = ordinal;
                } else {
                    sym = pe_string(img, img_size, thunk + 2);
                    if (!sym || !*sym) goto invalid;
                }
                uint32_t data_ptr = 0;
                if (pe_bind_data_import(dll_l, sym, &data_ptr)) {
                    g_put_u32(&g_mem, slot, data_ptr);
                } else {
                    (void)playable_iat_bind(g_rt.dispatch, slot, dll_l, sym);
                }
            }
        }
    }

    memset(out, 0, sizeof *out);
    snprintf(out->name_lower, sizeof out->name_lower, "%s", name_lower);
    out->image_base = img_base;
    out->image_size = img_size;
    out->entry_va = img_base + entry_rva;
    out->export_dir_rva = exp_rva;
    out->export_dir_size = exp_size;
    out->image = img;
    out->loaded = 1;
    return 1;

invalid:
    free(img);
    free(raw);
    snprintf(g_last_error, sizeof g_last_error, "PE invalid image layout: %s", win_path);
    return 0;
}

static uint32_t pe_find_export(const LoadedPe *pe, const char *proc_name) {
    if (!pe || !pe->loaded || !pe->image || !pe->export_dir_rva || pe->export_dir_size < 40 ||
        !pe_span(pe->image_size, pe->export_dir_rva, pe->export_dir_size))
        return 0;
    const uint8_t *ed = pe->image + pe->export_dir_rva;
    uint32_t ord_base = rd32(ed + 16);
    uint32_t n_funcs  = rd32(ed + 20);
    uint32_t n_names  = rd32(ed + 24);
    uint32_t rva_funcs = rd32(ed + 28);
    uint32_t rva_names = rd32(ed + 32);
    uint32_t rva_ords  = rd32(ed + 36);
    if (!rva_funcs || !pe_span(pe->image_size, rva_funcs, 4ull * n_funcs) ||
        (n_names && (!rva_names || !rva_ords ||
                     !pe_span(pe->image_size, rva_names, 4ull * n_names) ||
                     !pe_span(pe->image_size, rva_ords, 2ull * n_names)))) return 0;

    if (((uintptr_t)proc_name >> 16) == 0) {
        /* Ordinal lookup encoded directly in pointer low 16 bits */
        uint32_t ord = (uint32_t)(uintptr_t)proc_name;
        if (ord < ord_base || ord - ord_base >= n_funcs) return 0;
        uint32_t fn_rva = rd32(pe->image + rva_funcs + 4u * (ord - ord_base));
        return fn_rva && fn_rva < pe->image_size ? pe->image_base + fn_rva : 0;
    }
    for (uint32_t i = 0; i < n_names; i++) {
        uint32_t nrva = rd32(pe->image + rva_names + 4u * i);
        const char *ename = pe_string(pe->image, pe->image_size, nrva);
        if (ename && !strcmp(ename, proc_name)) {
            uint16_t ord_idx = rd16(pe->image + rva_ords + 2u * i);
            if (ord_idx >= n_funcs) return 0;
            uint32_t fn_rva = rd32(pe->image + rva_funcs + 4u * ord_idx);
            return fn_rva && fn_rva < pe->image_size ? pe->image_base + fn_rva : 0;
        }
    }
    return 0;
}

/* --------------------------------------------------------------------------
 * Unified lifted + fallback + synthetic IAT/COM dispatcher
 * -------------------------------------------------------------------------- */
/* Optional browser-compiled module of caller-clean software draw functions.
 * Keep guest memory and the normal EXE/DLL ABI untouched. */
static PlayableHasLiftedFn raster_has;
static PlayableCallLiftedFn raster_call;
static int raster_hidden;
static uint32_t raster_generation;

#ifdef __EMSCRIPTEN__
EMSCRIPTEN_KEEPALIVE
void playable_register_raster(PlayableHasLiftedFn has, PlayableCallLiftedFn call) {
    raster_has = has;
    raster_call = call;
    raster_hidden = 0;
}

EMSCRIPTEN_KEEPALIVE
void playable_hide_raster(int hidden, uint32_t generation) {
    raster_hidden = hidden;
    raster_generation = generation;
}
#endif

int n_has_target(uint32_t pc) {
    return exe_n_has_target(pc) || dll_n_has_target(pc) || (raster_has && raster_has(pc));
}

void playable_unlifted_call(Cpu *c, uint32_t pc) {
    if (playable_dispatch_is_synthetic(g_rt.dispatch, pc)) {
        if (!playable_dispatch_invoke(g_rt.dispatch, c, &g_rt, 0, pc)) {
            snprintf(g_last_error, sizeof g_last_error, "unhandled synthetic call %08x", pc);
            if (g_exit_armed) longjmp(g_exit_jmp, 2);
            cpu_fail(g_last_error, pc);
        }
        return;
    }
    if (raster_has && raster_has(pc)) {
        if (raster_hidden && raster_generation == playable_vfs_mission_gen(g_rt.vfs)
            && !playable_ddraw_has_gdi_overlay(g_rt.ddraw)
            && !playable_win32_cursor_visible(g_rt.win32)
            && !*playable_smack_active_name(g_rt.smack)) {
            /* False selects the guest's empty-terrain path. The other
             * draw calls have no result. RET leaves arguments to the caller. */
            c->r[AX] = 0;
            c->r[SP] += 4;
        } else {
            raster_call(c, pc);
        }
        return;
    }
    if (exe_n_has_target(pc)) { exe_n_call(c, pc); return; }
    if (dll_n_has_target(pc)) { dll_n_call(c, pc); return; }
    const char *err = NULL;
    if (!playable_x86_exec_until_lifted(c, pc, n_has_target, n_call, n_indirect, &err)) {
        snprintf(g_last_error, sizeof g_last_error, "x86 fallback failed at %08x: %s",
                 pc, err ? err : "unknown");
        fprintf(stderr, "%s\n", g_last_error);
        if (g_exit_armed) longjmp(g_exit_jmp, 3);
        cpu_fail(g_last_error, pc);
    }
}

void n_call(Cpu *c, uint32_t pc) {
    if (g_rt.quit_requested && g_exit_armed) longjmp(g_exit_jmp, 1);
    if (playable_dispatch_is_synthetic(g_rt.dispatch, pc)) {
        if (!playable_dispatch_invoke(g_rt.dispatch, c, &g_rt, 0, pc)) {
            snprintf(g_last_error, sizeof g_last_error, "unhandled synthetic n_call %08x", pc);
            if (g_exit_armed) longjmp(g_exit_jmp, 2);
            cpu_fail(g_last_error, pc);
        }
        return;
    }
    if (exe_n_has_target(pc)) { exe_n_call(c, pc); return; }
    if (dll_n_has_target(pc)) { dll_n_call(c, pc); return; }
    playable_unlifted_call(c, pc);
}

/* Loading a mission can spend much longer than the audio ring duration
 * between presents. Service the mixer at dispatch boundaries without
 * advancing the guest clock or synthesizing input/frame yields. */
#ifdef __EMSCRIPTEN__
EM_JS(void, js_service_audio, (void), {
    if (Module.onPlayableAudio) Module.onPlayableAudio();
});
static void service_audio(void) {
    static unsigned calls;
    if (!(++calls & 63u)) js_service_audio();
}
#else
static void service_audio(void) {}
#endif

void cpu_import(Cpu *c, uint32_t iat, uint32_t target) {
    service_audio();
    if (g_rt.quit_requested && g_exit_armed) longjmp(g_exit_jmp, 1);
    if (!playable_dispatch_invoke(g_rt.dispatch, c, &g_rt, iat, target)) {
        snprintf(g_last_error, sizeof g_last_error, "unhandled import iat=%08x target=%08x", iat, target);
        fprintf(stderr, "%s\n", g_last_error);
        if (g_exit_armed) longjmp(g_exit_jmp, 2);
        cpu_fail(g_last_error, iat);
    }
    if (g_rt.quit_requested && g_exit_armed) longjmp(g_exit_jmp, 1);
}

void n_indirect(Cpu *c, uint32_t site, uint32_t target) {
    service_audio();
    if (g_rt.quit_requested && g_exit_armed) longjmp(g_exit_jmp, 1);
    if (!target) {
        snprintf(g_last_error, sizeof g_last_error, "NULL indirect call at site=%08x eax=%08x ecx=%08x edx=%08x esp=%08x",
                 site, c->r[AX], c->r[CX], c->r[DX], c->r[SP]);
        fprintf(stderr, "%s\n", g_last_error);
        if (g_exit_armed) longjmp(g_exit_jmp, 4);
        cpu_fail(g_last_error, site);
    }
    if (playable_dispatch_is_synthetic(g_rt.dispatch, target)) {
        if (g_trace) fprintf(stderr, "[COM/IAT] site=%08x target=%08x arg0=%08x arg1=%08x arg2=%08x\n",
                             site, target, playable_arg(c, 0), playable_arg(c, 1), playable_arg(c, 2));
        if (!playable_dispatch_invoke(g_rt.dispatch, c, &g_rt, site, target)) {
            snprintf(g_last_error, sizeof g_last_error, "unhandled indirect synthetic site=%08x target=%08x", site, target);
            fprintf(stderr, "%s\n", g_last_error);
            if (g_exit_armed) longjmp(g_exit_jmp, 2);
            cpu_fail(g_last_error, site);
        }
        if (g_trace) fprintf(stderr, "   -> eax=%08x\n", c->r[AX]);
        if (g_rt.quit_requested && g_exit_armed) longjmp(g_exit_jmp, 1);
        return;
    }
    n_call(c, target);
}

/* --------------------------------------------------------------------------
 * Dynamic module loading hook for LoadLibraryA / GetProcAddress
 * -------------------------------------------------------------------------- */
static uint32_t on_load_library(void *user, const char *dll_name) {
    (void)user;
    if (!dll_name || !*dll_name) return 0;
    const char *base = dll_name;
    for (const char *p = dll_name; *p; p++) {
        if (*p == '\\' || *p == '/') base = p + 1;
    }
    if (!stricmp_ascii(base, "i7_sfrce.dll")) return 0; /* No force-feedback DLL */
    if (!stricmp_ascii(base, "nitshell.dll") || !stricmp_ascii(base, "i76shell.dll")) {
        if (!g_dll.loaded) {
            if (!load_pe_into_guest(&g_dll, base, base)) return 0;
        }
        if (!g_dll.attached) {
            g_dll.attached = 1;
            uint32_t args[3] = { g_dll.image_base, 1u /* DLL_PROCESS_ATTACH */, 0u };
            (void)playable_invoke_guest_callback(&g_cpu, &g_rt, g_dll.entry_va, args, 3, 1);
        }
        g_dll.refcount++;
        return g_dll.image_base;
    }
    /* Known system DLLs return non-zero pseudo-HMODULEs for GetProcAddress */
    if (!stricmp_ascii(base, "ddraw.dll")) return 0x7c010000u;
    if (!stricmp_ascii(base, "dsound.dll")) return 0x7c020000u;
    if (!stricmp_ascii(base, "kernel32.dll")) return 0x7c030000u;
    if (!stricmp_ascii(base, "user32.dll")) return 0x7c040000u;
    if (!stricmp_ascii(base, "winmm.dll") || !stricmp_ascii(base, "win32.dll")) return 0x7c050000u;
    fprintf(stderr, "[playable] LoadLibraryA unknown DLL: %s\n", dll_name);
    return 0;
}

static uint32_t on_get_proc_address(void *user, uint32_t hmodule, const char *proc_name) {
    (void)user;
    if (g_dll.loaded && hmodule == g_dll.image_base) {
        return pe_find_export(&g_dll, proc_name);
    }
    const char *sys_dll = NULL;
    if (hmodule == 0x7c010000u) sys_dll = "ddraw.dll";
    else if (hmodule == 0x7c020000u) sys_dll = "dsound.dll";
    else if (hmodule == 0x7c030000u) sys_dll = "kernel32.dll";
    else if (hmodule == 0x7c040000u) sys_dll = "user32.dll";
    else if (hmodule == 0x7c050000u) sys_dll = "winmm.dll";
    if (sys_dll && ((uintptr_t)proc_name >> 16) != 0) {
        return playable_iat_token_for(g_rt.dispatch, sys_dll, proc_name);
    }
    return 0;
}

/* --------------------------------------------------------------------------
 * Browser Worker vs Native CLI Frame Yield & Lifecycle
 * -------------------------------------------------------------------------- */
static uint32_t g_yield_count = 0;
#ifndef __EMSCRIPTEN__
static uint32_t g_present_count = 0;
#endif

#ifdef __EMSCRIPTEN__
EM_JS(void, js_playable_yield, (uint32_t now_ms, uint32_t frame_seq, int has_frame), {
    if (typeof Module.onPlayableYield === 'function') {
        Module.onPlayableYield(now_ms, frame_seq, has_frame);
    }
});
EM_JS(void, js_playable_vfs_dirty, (const char *rel_path, int deleted), {
    if (typeof Module.onVfsDirty === 'function') {
        Module.onVfsDirty(UTF8ToString(rel_path), deleted !== 0);
    }
});
EM_JS(void, js_playable_music, (int cmd, uint32_t track, float volume), {
    if (typeof Module.onPlayableMusic === 'function') {
        Module.onPlayableMusic(cmd, track >>> 0, volume);
    }
});
EM_JS(void, js_playable_anet_tx, (int ch, uint32_t target_peer, int msg_type, const uint8_t *ptr, uint32_t len), {
    if (typeof Module.onPlayableAnetTx === 'function') {
        Module.onPlayableAnetTx(ch, target_peer >>> 0, msg_type, ptr >>> 0, len >>> 0);
    }
});

static void browser_vfs_dirty_cb(void *user, const char *rel_path, int deleted) {
    (void)user;
    js_playable_vfs_dirty(rel_path, deleted);
}

static void browser_music_cb(void *user, PlayableMusicCmd cmd, uint32_t track, float volume) {
    (void)user;
    js_playable_music((int)cmd, track, volume);
}

static void browser_anet_tx_cb(
    void *user, PlayableAnetChannel ch, uint32_t target_peer,
    PlayableAnetWireType msg_type, const uint8_t *payload, uint32_t len) {
    (void)user;
    js_playable_anet_tx((int)ch, target_peer, (int)msg_type, payload, len);
}

static uint32_t g_last_yield_ms = 0;
static uint32_t g_last_published_seq = 0;

static void browser_frame_yield(void *user, uint32_t now_ms) {
    (void)user;
    if (g_rt.anet) playable_anet_tick(g_rt.anet, now_ms);
    PlayableFrameView view;
    int has = playable_ddraw_get_frame(g_rt.ddraw, &view);
    uint32_t seq = has ? view.frame_seq : 0;
    int is_new = (has && seq != g_last_published_seq);
    /* Yield on new presented frame or periodically during message/idle polling */
    if (is_new || (++g_yield_count & 15u) == 0u || now_ms >= g_last_yield_ms + 16u) {
        g_last_published_seq = seq;
        g_last_yield_ms = now_ms;
        js_playable_yield(now_ms, seq, is_new);
    }
}

static void browser_present_cb(void *user, const PlayableFrameView *view) {
    (void)user;
    uint32_t now_ms = playable_win32_get_time_ms(g_rt.win32);
    g_last_published_seq = view->frame_seq;
    g_last_yield_ms = now_ms;
    js_playable_yield(now_ms, view->frame_seq, 1);
}
#else
static uint32_t g_cli_max_frames = 0;
static uint32_t g_cli_step_ms = 33;
static const char *g_cli_dump_ppm = NULL;
static const char *g_cli_dump_wav = NULL;
static float *g_cli_audio_buf = NULL;
static size_t g_cli_audio_frames = 0;
static size_t g_cli_audio_cap = 0;

typedef struct CliAction {
    uint32_t frame;
    char kind; /* 'C'=click, 'K'=key, 'S'=shot */
    int a, b, c, d;
    char path[256];
} CliAction;
static CliAction g_cli_actions[256];
static int g_cli_action_count = 0;
static void dump_ppm(const char *path);

static void cli_parse_script(const char *spec) {
    char buf[4096];
    snprintf(buf, sizeof buf, "%s", spec);
    for (char *tok = strtok(buf, ";"); tok && g_cli_action_count < 256; tok = strtok(NULL, ";")) {
        CliAction *act = &g_cli_actions[g_cli_action_count];
        memset(act, 0, sizeof *act);
        if (sscanf(tok, "click:%u:%d:%d", &act->frame, &act->a, &act->b) == 3) {
            act->kind = 'C';
            g_cli_action_count++;
        } else if (sscanf(tok, "key:%u:%x:%x:%d:%d", &act->frame, (unsigned *)&act->a,
                          (unsigned *)&act->b, &act->c, &act->d) == 5) {
            act->kind = 'K';
            g_cli_action_count++;
        } else if (sscanf(tok, "shot:%u:%255s", &act->frame, act->path) == 2) {
            act->kind = 'S';
            g_cli_action_count++;
        }
    }
}

static void cli_record_audio_slice(uint32_t dt_ms) {
    if (!g_cli_dump_wav || !g_rt.dsound) return;
    uint32_t n = (dt_ms * 44100u) / 1000u;
    if (!n) n = 1470u;
    if (g_cli_audio_frames + n > g_cli_audio_cap) {
        size_t ncap = g_cli_audio_cap ? g_cli_audio_cap * 2u : 65536u;
        while (ncap < g_cli_audio_frames + n) ncap *= 2u;
        float *nb = realloc(g_cli_audio_buf, ncap * 2u * sizeof(float));
        if (!nb) return;
        g_cli_audio_buf = nb;
        g_cli_audio_cap = ncap;
    }
    playable_dsound_mix_f32(g_rt.dsound, g_cli_audio_buf + g_cli_audio_frames * 2u, n);
    g_cli_audio_frames += n;
}

static void cli_frame_yield(void *user, uint32_t now_ms) {
    (void)user;
    g_yield_count++;
    playable_win32_set_time_ms(g_rt.win32, now_ms + g_cli_step_ms);
    cli_record_audio_slice(g_cli_step_ms);
    for (int i = 0; i < g_cli_action_count; i++) {
        const CliAction *act = &g_cli_actions[i];
        if (act->kind == 'C') {
            if (g_yield_count == act->frame) {
                playable_win32_push_mouse_move(g_rt.win32, act->a, act->b, 0);
            } else if (g_yield_count == act->frame + 2u) {
                playable_win32_push_mouse_button(g_rt.win32, 0, 1, act->a, act->b);
            } else if (g_yield_count == act->frame + 5u) {
                playable_win32_push_mouse_button(g_rt.win32, 0, 0, act->a, act->b);
            }
        } else if (act->kind == 'K' && g_yield_count == act->frame) {
            playable_win32_push_key(g_rt.win32, (uint32_t)act->a, (uint32_t)act->b, act->c, act->d);
        } else if (act->kind == 'S' && g_yield_count == act->frame) {
            dump_ppm(act->path);
        }
    }
    if (g_cli_max_frames && g_yield_count >= g_cli_max_frames) {
        g_rt.quit_requested = 1;
    }
}

static void cli_present_cb(void *user, const PlayableFrameView *view) {
    (void)user;
    (void)view;
    g_present_count++;
}
#endif

static int playable_runtime_init(const char *base_dir, const char *overlay_dir, const char *exe_name) {
    const char *trace_env = getenv("I76_TRACE");
    g_trace = (trace_env && trace_env[0] == '1');
    memset(&g_mem, 0, sizeof g_mem);
    memset(&g_call, 0, sizeof g_call);
    memset(&g_cpu, 0, sizeof g_cpu);
    memset(&g_rt, 0, sizeof g_rt);
    memset(&g_exe, 0, sizeof g_exe);
    memset(&g_dll, 0, sizeof g_dll);
    g_last_error[0] = '\0';

    g_init(&g_mem);
    g_call.g = &g_mem;
    g_cpu.call = &g_call;
    g_cpu.cw = 0x037fu;
    g_cpu.flags = 0x0002u;
    g_cpu.flags_defined = 0x0cd5u;
    g_cpu.stack_low = PLAYABLE_STACK_BASE;
    g_cpu.r[SP] = PLAYABLE_STACK_BASE + PLAYABLE_STACK_SIZE - 256u;
    g_cpu.entry_sp = g_cpu.r[SP];
    g_stack_bounds(&g_mem, PLAYABLE_STACK_BASE, (uint64_t)PLAYABLE_STACK_BASE + PLAYABLE_STACK_SIZE);
    g_put_u32(&g_mem, g_cpu.r[SP], PLAYABLE_CALLBACK_RET);
    g_put_u32(&g_mem, CPU_FS_BASE, 0xffffffffu); /* Empty SEH chain */

    g_rt.g = &g_mem;
    g_rt.cpu = &g_cpu;
    g_rt.has_lifted = n_has_target;
    g_rt.call_guest = n_call;
    g_rt.on_load_library = on_load_library;
    g_rt.on_get_proc_address = on_get_proc_address;

    g_rt.heap = playable_heap_create_arena(&g_mem, PLAYABLE_HEAP_BASE, PLAYABLE_HEAP_SIZE);
    g_rt.virt = playable_virtual_create(&g_mem, PLAYABLE_VIRTUAL_BASE, PLAYABLE_VIRTUAL_SIZE);
    g_rt.dispatch = playable_dispatch_create(&g_mem);
    g_rt.vfs = playable_vfs_create(&g_mem, g_rt.heap, base_dir, overlay_dir);
    g_rt.win32 = playable_win32_create(&g_rt);
    g_rt.ddraw = playable_ddraw_create(&g_rt, PLAYABLE_DDRAW_BASE, PLAYABLE_DDRAW_SIZE);
    g_rt.dsound = playable_dsound_create(&g_rt, PLAYABLE_DSOUND_BASE, PLAYABLE_DSOUND_SIZE, 44100u);
    g_rt.smack = playable_smack_create(&g_rt);
    g_rt.mci = playable_mci_create(&g_rt);
    g_rt.anet = playable_anet_create(&g_rt);

    if (!g_rt.heap || !g_rt.virt || !g_rt.dispatch || !g_rt.vfs ||
        !g_rt.win32 || !g_rt.ddraw || !g_rt.dsound || !g_rt.smack || !g_rt.mci || !g_rt.anet) {
        snprintf(g_last_error, sizeof g_last_error, "playable subsystem init failed");
        return 0;
    }

    /* Seed clean-room CRT data exports (ZERO msvcrt.dll!) */
    playable_crt_seed_data(&g_mem, PLAYABLE_CRT_DATA_BASE,
        &g_crt_mb_cur_max, &g_crt_pctype, &g_crt_mbctype, &g_crt_iob,
        &g_crt_adjust_fdiv, &g_crt_acmdln, &g_crt_strlookup_global);
    g_boot_fmode = PLAYABLE_BOOT_BASE + 0x10u;
    g_boot_commode = PLAYABLE_BOOT_BASE + 0x14u;
    g_put_u32(&g_mem, g_boot_fmode, 0u);
    g_put_u32(&g_mem, g_boot_commode, 0u);

    /* Register all subsystems on the generic (dll, symbol) + COM dispatcher.
     * Register smack, mci, and anet AFTER win32 so they override Phase 1 stubs cleanly. */
    playable_crt_register(&g_rt);
    playable_win32_register(&g_rt);
    playable_vfs_register(&g_rt);
    playable_ddraw_register(&g_rt);
    playable_dsound_register(&g_rt);
    playable_smack_register(&g_rt);
    playable_mci_register(&g_rt);
    playable_anet_register(&g_rt);

    if (!stricmp_ascii(exe_name, "i76.exe")) {
        playable_vfs_set_volume(g_rt.vfs, "I76_CD", 0x19761997u);
    } else {
        playable_vfs_set_volume(g_rt.vfs, "NITRO", 0x19761998u);
    }
#ifdef __EMSCRIPTEN__
    playable_vfs_set_dirty_cb(g_rt.vfs, browser_vfs_dirty_cb, NULL);
    playable_ddraw_set_present_cb(g_rt.ddraw, browser_present_cb, NULL);
    playable_mci_set_cb(g_rt.mci, browser_music_cb, NULL);
    playable_anet_set_tx_cb(g_rt.anet, browser_anet_tx_cb, NULL);
    g_rt.on_frame_yield = browser_frame_yield;
#else
    playable_ddraw_set_present_cb(g_rt.ddraw, cli_present_cb, NULL);
    g_rt.on_frame_yield = cli_frame_yield;
#endif

    if (!load_pe_into_guest(&g_exe, exe_name, exe_name)) return 0;
    return 1;
}

static int playable_runtime_run(void) {
    g_exit_armed = 1;
    int rc = setjmp(g_exit_jmp);
    if (rc == 0) {
        n_call(&g_cpu, g_exe.entry_va);
    }
    g_exit_armed = 0;
    return rc == 0 || rc == 1 ? g_rt.exit_code : rc;
}

#ifdef __EMSCRIPTEN__
EMSCRIPTEN_KEEPALIVE
int playable_init(const char *base_dir, const char *overlay_dir, const char *exe_name) {
    return playable_runtime_init(base_dir, overlay_dir, exe_name && *exe_name ? exe_name : "nitro.exe");
}
EMSCRIPTEN_KEEPALIVE
int playable_run(void) {
    return playable_runtime_run();
}
EMSCRIPTEN_KEEPALIVE
const char *playable_last_error(void) { return g_last_error; }
EMSCRIPTEN_KEEPALIVE
void playable_set_time_ms(uint32_t ms) {
    if (g_rt.win32) playable_win32_set_time_ms(g_rt.win32, ms);
}
EMSCRIPTEN_KEEPALIVE
void playable_push_key(uint32_t vk, uint32_t scancode, int extended, int down) {
    if (g_rt.win32) playable_win32_push_key(g_rt.win32, vk, scancode, extended, down);
}
EMSCRIPTEN_KEEPALIVE
void playable_push_char(uint32_t ch) {
    if (g_rt.win32) playable_win32_push_char(g_rt.win32, ch);
}
EMSCRIPTEN_KEEPALIVE
void playable_push_mouse_move(int32_t x, int32_t y, uint32_t buttons) {
    if (g_rt.win32) playable_win32_push_mouse_move(g_rt.win32, x, y, buttons);
}
EMSCRIPTEN_KEEPALIVE
void playable_push_mouse_button(int button, int down, int32_t x, int32_t y) {
    if (g_rt.win32) playable_win32_push_mouse_button(g_rt.win32, button, down, x, y);
}
EMSCRIPTEN_KEEPALIVE
void playable_release_all_keys(void) {
    if (g_rt.win32) playable_win32_release_all_keys(g_rt.win32);
}
EMSCRIPTEN_KEEPALIVE
int playable_copy_frame(uint8_t *dst_idx, uint32_t cap, uint8_t *dst_rgba, uint32_t *meta4) {
    if (!g_rt.ddraw) return 0;
    uint32_t w = 0, h = 0, fseq = 0, pseq = 0;
    int ok = playable_ddraw_copy_frame(g_rt.ddraw, dst_idx, cap, dst_rgba, &w, &h, &fseq, &pseq);
    if (meta4) { meta4[0] = w; meta4[1] = h; meta4[2] = fseq; meta4[3] = pseq; }
    return ok;
}
EMSCRIPTEN_KEEPALIVE
uint32_t playable_mix_audio(float *out_stereo, uint32_t frames) {
    if (!g_rt.dsound) { memset(out_stereo, 0, (size_t)frames * 8u); return frames; }
    return playable_dsound_mix_f32(g_rt.dsound, out_stereo, frames);
}
EMSCRIPTEN_KEEPALIVE
void playable_audio_stats(uint32_t *out4) {
    uint32_t active = 0, plays = 0, bufs = 0;
    uint64_t mixed = 0;
    if (g_rt.dsound) playable_dsound_stats(g_rt.dsound, &active, &plays, &bufs, &mixed);
    out4[0] = active; out4[1] = plays; out4[2] = bufs; out4[3] = (uint32_t)mixed;
}
EMSCRIPTEN_KEEPALIVE
void playable_add_tombstone(const char *rel_path) {
    if (g_rt.vfs && rel_path) playable_vfs_add_tombstone(g_rt.vfs, rel_path);
}
EMSCRIPTEN_KEEPALIVE
void playable_set_music_tracks(uint32_t count) {
    if (g_rt.mci && count >= 2u) playable_mci_set_track_count(g_rt.mci, count);
}
EMSCRIPTEN_KEEPALIVE
void playable_music_ended(void) {
    if (g_rt.mci) playable_mci_notify_ended(g_rt.mci);
}
EMSCRIPTEN_KEEPALIVE
void playable_media_stats(uint32_t *out8) {
    uint32_t opens = 0, frames = 0, blits = 0, track = 0, mplays = 0;
    uint64_t pcm_bytes = 0;
    int mplaying = 0, mpaused = 0;
    float mvol = 1.0f;
    if (g_rt.smack) playable_smack_stats(g_rt.smack, &opens, &frames, &blits, &pcm_bytes);
    if (g_rt.mci) playable_mci_stats(g_rt.mci, &track, &mplaying, &mpaused, &mvol, &mplays);
    out8[0] = opens; out8[1] = frames; out8[2] = blits; out8[3] = (uint32_t)pcm_bytes;
    out8[4] = track; out8[5] = (uint32_t)mplaying; out8[6] = mplays; out8[7] = (uint32_t)(mvol * 1000.0f);
}
EMSCRIPTEN_KEEPALIVE
int playable_guest_read(uint32_t addr, uint32_t len, uint8_t *out) {
    if (!out || !len || !g_mem.chunks) return 0;
    g_read(&g_mem, addr, out, len);
    return 1;
}
EMSCRIPTEN_KEEPALIVE
void playable_guest_info(uint32_t *out4) {
    if (!out4) return;
    out4[0] = g_exe.loaded ? g_exe.image_base : 0u;
    out4[1] = g_exe.loaded ? g_exe.image_size : 0u;
    out4[2] = g_dll.loaded ? g_dll.image_base : 0u;
    out4[3] = g_dll.loaded ? g_dll.image_size : 0u;
}
EMSCRIPTEN_KEEPALIVE
const char *playable_last_mission(void) {
    return playable_vfs_last_mission(g_rt.vfs);
}
EMSCRIPTEN_KEEPALIVE
uint32_t playable_mission_gen(void) {
    return playable_vfs_mission_gen(g_rt.vfs);
}
EMSCRIPTEN_KEEPALIVE
int playable_has_gdi_overlay(void) {
    return playable_ddraw_has_gdi_overlay(g_rt.ddraw) || playable_win32_cursor_visible(g_rt.win32);
}
EMSCRIPTEN_KEEPALIVE
const char *playable_active_smack(void) {
    return playable_smack_active_name(g_rt.smack);
}
EMSCRIPTEN_KEEPALIVE
void playable_net_set_link(int connected, uint32_t local_peer_id, int is_room_host) {
    if (g_rt.anet) playable_anet_set_link(g_rt.anet, connected, local_peer_id, is_room_host);
}
EMSCRIPTEN_KEEPALIVE
void playable_net_peer_event(uint32_t peer_id, int joined) {
    if (g_rt.anet) playable_anet_peer_event(g_rt.anet, peer_id, joined);
}
EMSCRIPTEN_KEEPALIVE
void playable_net_rx(uint32_t from_peer_id, int msg_type, const uint8_t *payload, uint32_t len, uint32_t now_ms) {
    if (g_rt.anet) playable_anet_rx(g_rt.anet, from_peer_id, (PlayableAnetWireType)msg_type, payload, len, now_ms);
}
EMSCRIPTEN_KEEPALIVE
void playable_net_tick(uint32_t now_ms) {
    if (g_rt.anet) playable_anet_tick(g_rt.anet, now_ms);
}
EMSCRIPTEN_KEEPALIVE
void playable_net_stats(uint32_t *out12) {
    if (!out12) return;
    PlayableAnetStats st;
    memset(&st, 0, sizeof st);
    if (g_rt.anet) playable_anet_stats(g_rt.anet, &st);
    out12[0] = st.connected; out12[1] = st.local_peer_id; out12[2] = st.is_host;
    out12[3] = st.session_open; out12[4] = st.peer_count; out12[5] = st.player_count;
    out12[6] = st.local_dpid; out12[7] = st.tx_packets; out12[8] = st.rx_packets;
    out12[9] = st.tx_bytes; out12[10] = st.rx_bytes; out12[11] = st.rtt_ms;
}
#else
static void dump_ppm(const char *path) {
    PlayableFrameView view;
    if (!playable_ddraw_get_frame(g_rt.ddraw, &view) || !view.valid) return;
    FILE *f = fopen(path, "wb");
    if (!f) return;
    fprintf(f, "P6\n%u %u\n255\n", view.width, view.height);
    for (uint32_t y = 0; y < view.height; y++) {
        const uint8_t *row = view.pixels + (size_t)y * view.pitch;
        for (uint32_t x = 0; x < view.width; x++) {
            const uint8_t *c = view.palette_rgba + (size_t)row[x] * 4u;
            fwrite(c, 1, 3, f);
        }
    }
    fclose(f);
}

static void dump_wav(const char *path) {
    if (!g_cli_audio_buf || !g_cli_audio_frames) return;
    FILE *f = fopen(path, "wb");
    if (!f) return;
    uint32_t data_bytes = (uint32_t)(g_cli_audio_frames * 4u);
    uint32_t riff_size = 36u + data_bytes;
    uint8_t hdr[44] = {
        'R','I','F','F', 0,0,0,0, 'W','A','V','E',
        'f','m','t',' ', 16,0,0,0, 1,0, 2,0,
        0x44,0xac,0,0, 0x10,0xb1,2,0, 4,0, 16,0,
        'd','a','t','a', 0,0,0,0
    };
    memcpy(hdr + 4, &riff_size, 4);
    memcpy(hdr + 40, &data_bytes, 4);
    fwrite(hdr, 1, 44, f);
    for (size_t i = 0; i < g_cli_audio_frames * 2u; i++) {
        float s = g_cli_audio_buf[i];
        if (s > 1.0f) s = 1.0f;
        if (s < -1.0f) s = -1.0f;
        int16_t pcm = (int16_t)(s * 32767.0f);
        fwrite(&pcm, 2, 1, f);
    }
    fclose(f);
}

int main(int argc, char **argv) {
    const char *base_dir = NULL;
    const char *overlay_dir = "/tmp/i76-playable-overlay";
    const char *exe_name = "nitro.exe";
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--overlay") && i + 1 < argc) overlay_dir = argv[++i];
        else if (!strcmp(argv[i], "--exe") && i + 1 < argc) exe_name = argv[++i];
        else if (!strcmp(argv[i], "--max-frames") && i + 1 < argc) g_cli_max_frames = (uint32_t)strtoul(argv[++i], NULL, 10);
        else if (!strcmp(argv[i], "--dump-ppm") && i + 1 < argc) g_cli_dump_ppm = argv[++i];
        else if (!strcmp(argv[i], "--dump-wav") && i + 1 < argc) g_cli_dump_wav = argv[++i];
        else if (!strcmp(argv[i], "--script") && i + 1 < argc) cli_parse_script(argv[++i]);
        else if (!base_dir) base_dir = argv[i];
    }
    if (!base_dir) {
        fprintf(stderr, "usage: playable_host <assets_dir> [--overlay DIR] [--exe nitro.exe] [--max-frames N] [--dump-ppm F] [--dump-wav F]\n");
        return 2;
    }
    mkdir(overlay_dir, 0755);
    if (!playable_runtime_init(base_dir, overlay_dir, exe_name)) {
        fprintf(stderr, "INIT FAILED: %s\n", g_last_error);
        return 1;
    }
    int rc = playable_runtime_run();
    if (g_cli_dump_ppm) dump_ppm(g_cli_dump_ppm);
    if (g_cli_dump_wav) dump_wav(g_cli_dump_wav);
    uint32_t active = 0, plays = 0, bufs = 0;
    uint64_t mixed = 0;
    playable_dsound_stats(g_rt.dsound, &active, &plays, &bufs, &mixed);
    uint32_t h_blocks = 0, h_live = 0, h_free = 0;
    playable_heap_stats(g_rt.heap, &h_blocks, &h_live, &h_free);
    uint32_t sm_opens = 0, sm_frames = 0, sm_blits = 0;
    uint64_t sm_pcm = 0;
    playable_smack_stats(g_rt.smack, &sm_opens, &sm_frames, &sm_blits, &sm_pcm);
    uint32_t mci_track = 0, mci_plays = 0;
    int mci_playing = 0, mci_paused = 0;
    float mci_vol = 1.0f;
    playable_mci_stats(g_rt.mci, &mci_track, &mci_playing, &mci_paused, &mci_vol, &mci_plays);
    fprintf(stderr, "[playable_host] exit=%d yields=%u presents=%u dsound(bufs=%u plays=%u active=%u mixed=%llu) smack(opens=%u frames=%u blits=%u pcm=%llu) mci(track=%u playing=%d plays=%u) heap(blocks=%u live=%u free=%u) err=%s\n",
            rc, g_yield_count, g_present_count, bufs, plays, active, (unsigned long long)mixed,
            sm_opens, sm_frames, sm_blits, (unsigned long long)sm_pcm,
            mci_track, mci_playing, mci_plays,
            h_blocks, h_live, h_free, g_last_error[0] ? g_last_error : "none");
    free(g_cli_audio_buf);
    free(g_exe.image);
    free(g_dll.image);
    return rc;
}
#endif
