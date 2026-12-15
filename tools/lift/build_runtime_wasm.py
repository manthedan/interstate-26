#!/usr/bin/env python3
"""Build the standalone browser runtime without generating or reading guest code."""
import argparse
from pathlib import Path
import shutil
import subprocess

from runtime_sources import ROOT, WASM_FLAGS, WASM_SRCS, runtime_digest


def build(out: Path) -> None:
    emcc = shutil.which('emcc') or Path.home() / 'emsdk/upstream/emscripten/emcc'
    if not Path(emcc).is_file():
        raise SystemExit('emcc not found on PATH or in ~/emsdk/upstream/emscripten')
    out = out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    subprocess.run([
        emcc, *WASM_FLAGS, '-Werror', '-O2', *WASM_SRCS,
        '--no-entry', '-sENVIRONMENT=worker,node', '-sMODULARIZE=1', '-sEXPORT_ES6=1',
        '-sEXPORT_NAME=PlayableRuntimeCore', '-sALLOW_MEMORY_GROWTH=1',
        '-sINITIAL_MEMORY=134217728', '-sMAXIMUM_MEMORY=1073741824', '-sSTACK_SIZE=8388608',
        '-sALLOW_TABLE_GROWTH=1', '-sEXPORTED_FUNCTIONS=_malloc,_free',
        '-sEXPORTED_RUNTIME_METHODS=ccall,cwrap,FS,HEAPU8,HEAPU32,HEAPF32,'
        'UTF8ToString,stringToUTF8,wasmMemory,wasmTable,wasmExports',
        '-lm', '-o', out / 'playable_runtime.mjs',
    ], cwd=ROOT, check=True)
    (out / 'runtime.sha256').write_text(runtime_digest(out))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=ROOT / 'build/runtime')
    build(parser.parse_args().out)
