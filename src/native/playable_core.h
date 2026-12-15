#ifndef I76_PLAYABLE_CORE_H
#define I76_PLAYABLE_CORE_H
/* Locked Phase 1 ABI — Slice 1A: Fast Runtime Core
 * Implemented by:
 *   - src/native/playable_mem.c          (64 KiB chunk GuestMem from guest_mem.h)
 *   - src/native/playable_x87.c          (portable IEEE double FAST_X87 + trans)
 *   - src/native/playable_heap.c         (coalescing free-list Heap + VirtualAlloc)
 *   - src/native/playable_x86_fallback.c (compact 32-bit x86 interpreter fallback)
 */
#include "cpu.h"
#include <stddef.h>
#include <stdint.h>

/* --------------------------------------------------------------------------
 * Guest Address Layout for I76_PLAYABLE
 *   0x00400000 .. 0x00800000 : nitro.exe / i76.exe PE image
 *   0x10000000 .. 0x10400000 : nitshell.dll / i76shell.dll PE image
 *   0x60000000 .. 0x68000000 : 128 MiB coalescing free-list Heap arena
 *   0x6fe00000 .. 0x6fe01000 : Guest TIB / SEH page (CPU_FS_BASE)
 *   0x70000000 .. 0x70200000 : 2 MiB Guest stack
 *   0x72000000 .. 0x72100000 : Boot process cells & Clean-room CRT data page
 *   0x74000000 .. 0x78000000 : 64 MiB VirtualAlloc page-bitmap arena
 *   0x78000000 .. 0x79000000 : 16 MiB DirectDraw / GDI surface arena
 *   0x79000000 .. 0x7a000000 : 16 MiB DirectSound guest lock-buffer arena
 *   0x7e000000 .. 0x7e100000 : Synthetic COM objects & vtable trampolines
 *   0x7f000000 .. 0x7f100000 : Synthetic (dll, symbol) IAT dispatch tokens
 * -------------------------------------------------------------------------- */

#define PLAYABLE_HEAP_BASE       0x60000000u
#define PLAYABLE_HEAP_SIZE       (128u * 1024u * 1024u)
#define PLAYABLE_STACK_BASE      0x70000000u
#define PLAYABLE_STACK_SIZE      (2u * 1024u * 1024u)
#define PLAYABLE_BOOT_BASE       0x72000000u
#define PLAYABLE_CRT_DATA_BASE   0x72010000u
#define PLAYABLE_VIRTUAL_BASE    0x74000000u
#define PLAYABLE_VIRTUAL_SIZE    (64u * 1024u * 1024u)
#define PLAYABLE_DDRAW_BASE      0x78000000u
#define PLAYABLE_DDRAW_SIZE      (16u * 1024u * 1024u)
#define PLAYABLE_DSOUND_BASE     0x79000000u
#define PLAYABLE_DSOUND_SIZE     (16u * 1024u * 1024u)
#define PLAYABLE_COM_BASE        0x7e000000u
#define PLAYABLE_COM_SIZE        (1u * 1024u * 1024u)
#define PLAYABLE_IAT_BASE        0x7f000000u
#define PLAYABLE_IAT_SIZE        (1u * 1024u * 1024u)

/* Win32 Heap / VirtualAlloc constants */
#define PLAYABLE_HEAP_ZERO_MEMORY 0x00000008u
#define PLAYABLE_MEM_COMMIT       0x00001000u
#define PLAYABLE_MEM_RESERVE      0x00002000u
#define PLAYABLE_MEM_DECOMMIT     0x00004000u
#define PLAYABLE_MEM_RELEASE      0x00008000u
#define PLAYABLE_MEM_FREE         0x00010000u
#define PLAYABLE_MEM_PRIVATE      0x00020000u
#define PLAYABLE_PAGE_NOACCESS    0x00000001u
#define PLAYABLE_PAGE_READONLY    0x00000002u
#define PLAYABLE_PAGE_READWRITE   0x00000004u

/* --------------------------------------------------------------------------
 * Coalescing Free-List Heap Allocator (playable_heap.c)
 * -------------------------------------------------------------------------- */
typedef struct PlayableHeap PlayableHeap;

PlayableHeap *playable_heap_create_arena(GuestMem *g, uint32_t arena_base, uint32_t arena_size);
void playable_heap_destroy_arena(PlayableHeap *h);
uint32_t playable_heap_process_handle(const PlayableHeap *h);

/* Win32 Heap* and CRT malloc/calloc/realloc/free/_msize primitives */
uint32_t playable_heap_create(PlayableHeap *h, uint32_t flags, uint32_t init_size, uint32_t max_size);
int playable_heap_destroy_handle(PlayableHeap *h, uint32_t handle);
uint32_t playable_heap_alloc(PlayableHeap *h, uint32_t handle, uint32_t flags, uint32_t size);
uint32_t playable_heap_realloc(PlayableHeap *h, uint32_t handle, uint32_t flags, uint32_t ptr, uint32_t size);
int playable_heap_free(PlayableHeap *h, uint32_t handle, uint32_t flags, uint32_t ptr);
uint32_t playable_heap_size(PlayableHeap *h, uint32_t handle, uint32_t flags, uint32_t ptr);
uint32_t playable_heap_compact(PlayableHeap *h, uint32_t handle, uint32_t flags);
void playable_heap_stats(const PlayableHeap *h, uint32_t *live_blocks, uint32_t *live_bytes, uint32_t *free_bytes);

/* --------------------------------------------------------------------------
 * Page-Bitmap VirtualAlloc / VirtualFree Allocator (playable_heap.c)
 * -------------------------------------------------------------------------- */
typedef struct PlayableVirtual PlayableVirtual;

PlayableVirtual *playable_virtual_create(GuestMem *g, uint32_t base, uint32_t size);
void playable_virtual_destroy(PlayableVirtual *v);
uint32_t playable_virtual_alloc(PlayableVirtual *v, uint32_t addr, uint32_t size, uint32_t alloc_type, uint32_t protect);
int playable_virtual_free(PlayableVirtual *v, uint32_t addr, uint32_t size, uint32_t free_type);
int playable_virtual_protect(PlayableVirtual *v, uint32_t addr, uint32_t size, uint32_t new_protect, uint32_t *old_protect);
/* Writes 28-byte Win32 MEMORY_BASIC_INFORMATION to mbi_guest; returns 28 or 0. */
uint32_t playable_virtual_query(PlayableVirtual *v, uint32_t addr, uint32_t mbi_guest);

/* --------------------------------------------------------------------------
 * Compact x86-32 Fallback Interpreter (playable_x86_fallback.c)
 * Invoked ONLY when an indirect call/jump hits a non-lifted guest .text PC.
 * Logs each unique un-lifted PC once to stderr, executes instructions from
 * c->call->g until returning past entry_ret_sp or transferring to a lifted
 * function (checked via has_lifted).
 * Returns 1 on clean return/transfer, 0 on fatal decode error (sets *err).
 * -------------------------------------------------------------------------- */
typedef int (*PlayableHasLiftedFn)(uint32_t pc);
typedef void (*PlayableCallLiftedFn)(Cpu *c, uint32_t pc);
typedef void (*PlayableCallIndirectFn)(Cpu *c, uint32_t site_pc, uint32_t target);

int playable_x86_exec_until_lifted(
    Cpu *c,
    uint32_t start_pc,
    PlayableHasLiftedFn has_lifted,
    PlayableCallLiftedFn call_lifted,
    PlayableCallIndirectFn call_indirect,
    const char **err_out);

#endif /* I76_PLAYABLE_CORE_H */
