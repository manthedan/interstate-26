#!/usr/bin/env python3
"""Build the self-contained browser player for a COOP/COEP host."""
import argparse
import json
from tempfile import TemporaryDirectory
from time import perf_counter
import runpy
import shutil
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

from runtime_sources import RELINK_FILES, ROOT, runtime_digest

NOTICES = ROOT / 'export/playable/overlays'
if not NOTICES.is_dir():
    NOTICES = ROOT


def browser_source(dest):
    if dest == 'index.html':
        return 'web/native_worker/playable_drop.html'
    dest = dest.removesuffix('.mjs') + '.mts'
    return 'web/' + dest if '/' in dest else 'web/native_worker/' + dest


WEB_FILES = [(browser_source(dest), dest) for dest in (
    'index.html',
    'playable_page.mjs',
    'playable_layout.mjs',
    'playable_worker.mjs',
    'playable_display.mjs',
    'playable_audio.mjs',
    'playable_audio_worklet.mjs',
    'playable_idb.mjs',
    'playable_music.mjs',
    'playable_intake.mjs',
    'playable_recomp_cache.mjs',
    'playable_hd_bridge.mjs',
    'playable_gamepad.mjs',
    'playable_controls.mjs',
    'playable_session.mjs',
    'recomp/pe32_discover.mjs',
    'recomp/x86_decode.mjs',
    'recomp/wasm_emit.mjs',
    'recomp/recomp_x86_wasm.mjs',
    'hd/i76_assets.mjs',
    'hd/hd_material_state.mjs',
    'hd/hd_material_tables.mjs',
    'hd/hd_road_surface.mjs',
    'hd/hd_tire_contacts.mjs',
    'hd/hd_cockpit_view.mjs',
    'hd/hd_mission_sky.mjs',
    'hd/hd_scene_extract.mjs',
    'hd/hd_net_smooth.mjs',
    'hd/hd_pack_loader.mjs',
    'hd/hd_biome.mjs',
    'hd/hd_vfx.mjs',
    'hd/hd_map.mjs',
    'hd/hd_stock_enhance.mjs',
    'hd/hd_exp_voxel.mjs',
    'hd/hd_exp_splat.mjs',
    'hd/hd_exp_raytrace.mjs',
    'hd/hd_exp_styles.mjs',
    'hd/hd_renderer.mjs',
    'hd/hd_hud.mjs',
    'net/playable_net.mjs',
    'net/playable_net_ui.mjs',
)]

COOP_COEP_HEADERS = """/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
"""

PRIVATE = runpy.run_path(str(NOTICES / 'tools/check_playable_public.py'))['PRIVATE']
NOTICE_FILES = ('LICENSE', 'THIRD-PARTY.md', 'LICENSES/LGPL-2.1-or-later.txt')


def relink_inputs():
    for name in [*RELINK_FILES, *NOTICE_FILES]:
        base = NOTICES if name in NOTICE_FILES else ROOT
        data = (base / name).read_bytes()
        if PRIVATE.search(name.encode()) or PRIVATE.search(data) or b'\0' in data:
            raise SystemExit(f'Unsafe relink input: {name}')
        yield name, data


def audit_output(out_dir: Path) -> tuple[int, int]:
    expected = {'playable_runtime.mjs', 'playable_runtime.wasm', '_headers',
                'THIRD-PARTY-LICENSES.txt', 'runtime-source.zip'}
    expected.update(dest for _, dest in WEB_FILES)
    actual = set()
    total = 0
    for path in out_dir.rglob('*'):
        name = path.relative_to(out_dir).as_posix()
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise SystemExit(f'Unsafe site entry: {name}')
        if path.is_dir():
            continue
        actual.add(name)
        total += path.stat().st_size
        if name == 'runtime-source.zip':
            with ZipFile(path) as archive:
                if archive.namelist() != [*RELINK_FILES, *NOTICE_FILES]:
                    raise SystemExit('Unexpected relink archive inventory')
                for member, source in relink_inputs():
                    if archive.read(member) != source:
                        raise SystemExit(f'Relink source mismatch: {member}')
            continue
        data = path.read_bytes()
        if name == 'playable_runtime.mjs':
            # Emscripten creates this virtual home even in an empty MEMFS.
            data = data.replace(b'"/home' b'/web_user"', b'""')
        if PRIVATE.search(data) or PRIVATE.search(name.encode()):
            raise SystemExit(f'Private marker in site: {name}')
    if actual != expected:
        raise SystemExit(f'Unexpected or missing site files: {actual ^ expected}')
    return len(actual), total


def write_notices(out: Path) -> None:
    notices = b'\n'.join((NOTICES / name).read_bytes() for name in NOTICE_FILES)
    (out / 'THIRD-PARTY-LICENSES.txt').write_bytes(notices)
    with ZipFile(out / 'runtime-source.zip', 'w') as archive:
        for name, data in relink_inputs():
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)


def compiler():
    version = '5.8.3'
    cache = Path.home() / '.npm/_npx'
    for folder in [ROOT / 'node_modules/typescript', *cache.glob('*/node_modules/typescript')]:
        try:
            if (json.loads((folder / 'package.json').read_text()).get('version') == version
                    and (folder / 'bin/tsc').is_file()):
                return ['node', str(folder / 'bin/tsc')]
        except (OSError, ValueError):
            continue
    return ['npx', '--yes', '--package=typescript@' + version, 'tsc']


def emit_browser_files(out, files):
    with TemporaryDirectory() as temp:
        start = perf_counter()
        subprocess.run([*compiler(), '-p', 'tsconfig.emit.json', '--outDir', temp],
                       cwd=ROOT, check=True)
        print(f'Browser TypeScript emit: {perf_counter() - start:.2f}s')
        for source, dest in files:
            src = ROOT / source
            if src.suffix == '.mts':
                src = Path(temp) / src.relative_to(ROOT / 'web').with_suffix('.mjs')
            target = out / dest
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, target)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--out', type=Path, default=ROOT / 'dist')
    ap.add_argument('--runtime-dir', type=Path, default=None,
                    help='Optional pre-built playable_runtime.{mjs,wasm} dir to reuse')
    args = ap.parse_args()

    out = args.out.resolve()
    if args.out.is_symlink() or ROOT.is_relative_to(out) or (out / '.git').exists():
        ap.error('select a dedicated output directory')
    if args.runtime_dir:
        stamp = args.runtime_dir / 'runtime.sha256'
        if not stamp.is_file() or stamp.read_text() != runtime_digest(args.runtime_dir):
            ap.error('rebuild the runtime from these sources before using --runtime-dir')
        if args.runtime_dir.resolve().is_relative_to(out):
            ap.error('keep --runtime-dir outside --out')
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)

    if args.runtime_dir:
        shutil.copy2(args.runtime_dir / 'playable_runtime.mjs', out / 'playable_runtime.mjs')
        shutil.copy2(args.runtime_dir / 'playable_runtime.wasm', out / 'playable_runtime.wasm')
    else:
        subprocess.run([
            sys.executable, '-B', str(ROOT / 'tools/lift/build_runtime_wasm.py'),
            '--out', str(out),
        ], cwd=ROOT, check=True)

        (out / 'runtime.sha256').unlink()

    emit_browser_files(out, WEB_FILES)

    (out / '_headers').write_text(COOP_COEP_HEADERS)

    write_notices(out)
    count, total = audit_output(out)
    print(f'PASS build_static_site -> {out} ({count} files, {total:,} bytes, inventory and marker checks passed)')


if __name__ == '__main__':
    main()
