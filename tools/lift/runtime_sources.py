"""Shared source and compiler settings for the playable runtime."""
from hashlib import sha256
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

PLAYABLE_SRCS = [
    'src/native/cpu.c',
    'src/native/playable_mem.c',
    'src/native/playable_x87.c',
    'src/native/playable_heap.c',
    'src/native/playable_x86_fallback.c',
    'src/native/playable_dispatch.c',
    'src/native/playable_crt.c',
    'src/native/playable_win32.c',
    'src/native/playable_vfs.c',
    'src/native/playable_ddraw.c',
    'src/native/playable_dsound.c',
    'src/native/playable_smack.c',
    'src/native/playable_mci.c',
    'src/native/playable_anet.c',
    'src/native/playable_rollback.c',
    'src/native/playable_main.c',
]

WASM_FLAGS = [
    '-std=c11', '-ffp-contract=off', '-mbulk-memory', '-msimd128',
    '-Wall', '-Wextra', '-DI76_PLAYABLE', '-DFAST_X87',
    '-DI76_WASM_CPU_LEAVES', '-DI76_WASM_MEMORY_INLINE',
    '-D_POSIX_C_SOURCE=200809L', '-Isrc/native', '-Ithird_party/libsmacker',
]

# The exports translation unit includes the fallback to share static helpers.
WASM_SRCS = PLAYABLE_SRCS.copy()
WASM_SRCS[WASM_SRCS.index('src/native/playable_x86_fallback.c')] = 'src/native/playable_runtime_exports.c'
WASM_SRCS.append('third_party/libsmacker/smacker.c')

# Complete relink inputs, including the fallback included from the exports TU.
RELINK_FILES = sorted(set(PLAYABLE_SRCS + WASM_SRCS + [
    'tools/lift/runtime_sources.py', 'tools/lift/build_runtime_wasm.py',
    'third_party/libsmacker/COPYING', 'third_party/libsmacker/smacker.h',
    'third_party/libsmacker/smk_malloc.h',
] + [f'src/native/{name}.h' for name in (
    'cpu', 'guest_mem', 'lift', 'lift_abi', 'playable_anet', 'playable_core',
    'playable_ddraw', 'playable_dispatch', 'playable_dsound', 'playable_mci',
    'playable_rollback', 'playable_smack', 'playable_ttf', 'playable_vfs',
)]))


def runtime_digest(out: Path) -> str:
    """Detect stale or mixed prebuilt outputs before bundling matching source."""
    paths = [ROOT / name for name in RELINK_FILES]
    paths.extend(out / f'playable_runtime.{ext}' for ext in ('wasm', 'mjs'))
    return sha256(b''.join(sha256(p.read_bytes()).digest() for p in paths)).hexdigest()
