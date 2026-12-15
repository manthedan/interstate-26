#!/usr/bin/env python3
"""Build the zero-install, zero-game-bytes static web app for Interstate '76.

Produces a self-contained static directory deployable to Cloudflare Pages,
Netlify, or any COOP/COEP static host. Contains ZERO copyrighted game bytes,
ZERO lifted game code, and ZERO per-binary metadata.
"""
import argparse
import re
import shutil
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

from runtime_sources import RELINK_FILES, ROOT, runtime_digest

NOTICES = ROOT / 'export/playable/overlays'
if not NOTICES.is_dir():
    NOTICES = ROOT


WEB_FILES = [
    ('web/native_worker/playable_drop.html', 'index.html'),
    ('web/native_worker/playable_page.mjs', 'playable_page.mjs'),
    ('web/native_worker/playable_worker.mjs', 'playable_worker.mjs'),
    ('web/native_worker/playable_display.mjs', 'playable_display.mjs'),
    ('web/native_worker/playable_audio.mjs', 'playable_audio.mjs'),
    ('web/native_worker/playable_audio_worklet.mjs', 'playable_audio_worklet.mjs'),
    ('web/native_worker/playable_idb.mjs', 'playable_idb.mjs'),
    ('web/native_worker/playable_music.mjs', 'playable_music.mjs'),
    ('web/native_worker/playable_intake.mjs', 'playable_intake.mjs'),
    ('web/native_worker/playable_recomp_cache.mjs', 'playable_recomp_cache.mjs'),
    ('web/native_worker/playable_hd_bridge.mjs', 'playable_hd_bridge.mjs'),
    ('web/native_worker/playable_gamepad.mjs', 'playable_gamepad.mjs'),
    ('web/native_worker/playable_controls.mjs', 'playable_controls.mjs'),
    ('web/recomp/pe32_discover.mjs', 'recomp/pe32_discover.mjs'),
    ('web/recomp/x86_decode.mjs', 'recomp/x86_decode.mjs'),
    ('web/recomp/wasm_emit.mjs', 'recomp/wasm_emit.mjs'),
    ('web/recomp/recomp_x86_wasm.mjs', 'recomp/recomp_x86_wasm.mjs'),
    ('web/hd/i76_assets.mjs', 'hd/i76_assets.mjs'),
    ('web/hd/hd_material_state.mjs', 'hd/hd_material_state.mjs'),
    ('web/hd/hd_material_tables.mjs', 'hd/hd_material_tables.mjs'),
    ('web/hd/hd_road_surface.mjs', 'hd/hd_road_surface.mjs'),
    ('web/hd/hd_tire_contacts.mjs', 'hd/hd_tire_contacts.mjs'),
    ('web/hd/hd_cockpit_view.mjs', 'hd/hd_cockpit_view.mjs'),
    ('web/hd/hd_mission_sky.mjs', 'hd/hd_mission_sky.mjs'),
    ('web/hd/hd_scene_extract.mjs', 'hd/hd_scene_extract.mjs'),
    ('web/hd/hd_net_smooth.mjs', 'hd/hd_net_smooth.mjs'),
    ('web/hd/hd_pack_loader.mjs', 'hd/hd_pack_loader.mjs'),
    ('web/hd/hd_pack_worker.mjs', 'hd/hd_pack_worker.mjs'),
    ('web/hd/hd_biome.mjs', 'hd/hd_biome.mjs'),
    ('web/hd/hd_vfx.mjs', 'hd/hd_vfx.mjs'),
    ('web/hd/hd_builtin_pack.mjs', 'hd/hd_builtin_pack.mjs'),
    ('web/hd/hd_vehicle_variants.mjs', 'hd/hd_vehicle_variants.mjs'),
    ('web/hd/hd_fleet_passenger.mjs', 'hd/hd_fleet_passenger.mjs'),
    ('web/hd/hd_fleet_coaches.mjs', 'hd/hd_fleet_coaches.mjs'),
    ('web/hd/hd_fleet_commercial.mjs', 'hd/hd_fleet_commercial.mjs'),
    ('web/hd/hd_map.mjs', 'hd/hd_map.mjs'),
    ('web/hd/hd_world_pack.mjs', 'hd/hd_world_pack.mjs'),
    ('web/hd/hd_combat_fleet_pack.mjs', 'hd/hd_combat_fleet_pack.mjs'),
    ('web/hd/hd_cutscene_director.mjs', 'hd/hd_cutscene_director.mjs'),
    ('web/hd/hd_stock_enhance.mjs', 'hd/hd_stock_enhance.mjs'),
    ('web/hd/hd_exp_voxel.mjs', 'hd/hd_exp_voxel.mjs'),
    ('web/hd/hd_exp_splat.mjs', 'hd/hd_exp_splat.mjs'),
    ('web/hd/hd_exp_raytrace.mjs', 'hd/hd_exp_raytrace.mjs'),
    ('web/hd/hd_exp_styles.mjs', 'hd/hd_exp_styles.mjs'),
    ('web/hd/hd_renderer.mjs', 'hd/hd_renderer.mjs'),
    ('web/hd/hd_hud.mjs', 'hd/hd_hud.mjs'),
    ('web/net/playable_net.mjs', 'net/playable_net.mjs'),
    ('web/net/playable_net_ui.mjs', 'net/playable_net_ui.mjs'),
]

COOP_COEP_HEADERS = """/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: same-origin
"""

LEAK_RE = re.compile(
    rb'/(?:home|Users)/(?!web_user\b)|tail[n]et|\.ts\.net\b|'
    rb'yu' rb'kon|dd' rb'bb|game-data[/]extracted|interstate76[-]wt|'
    rb'WORKLOG|HANDOFF|ghidra[-]proj-|'
    rb'\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b'
)


def audit_output(out_dir: Path) -> tuple[int, int]:
    file_count = 0
    total_bytes = 0
    for p in sorted(out_dir.rglob('*')):
        if not p.is_file():
            continue
        file_count += 1
        data = p.read_bytes()
        total_bytes += len(data)
        rel = p.relative_to(out_dir).as_posix()
        if rel.lower().endswith(('.exe', '.dll', '.zfs', '.zix', '.smk', '.mp3', '.bin')):
            raise SystemExit(f'AUDIT FAIL: forbidden game/binary file in static site: {rel}')
        if p.suffix != '.zip':
            hit = LEAK_RE.search(data)
            if hit or b'/tmp/' b'i76' in data:
                raise SystemExit(f'AUDIT FAIL: private marker in {rel}')
    return file_count, total_bytes


def write_notices(out: Path) -> None:
    notices = {name: (NOTICES / name).read_bytes() for name in (
        'LICENSE', 'THIRD-PARTY.md', 'LICENSES/LGPL-2.1-or-later.txt')}
    (out / 'THIRD-PARTY-LICENSES.txt').write_bytes(b'\n'.join(notices.values()))
    with ZipFile(out / 'runtime-source.zip', 'w') as archive:
        for name in [*RELINK_FILES, *notices]:
            data = notices[name] if name in notices else (ROOT / name).read_bytes()
            if LEAK_RE.search(data) or b'\0' in data:
                raise SystemExit(f'Unsafe relink input: {name}')
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)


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
    (out / 'recomp').mkdir(parents=True, exist_ok=True)

    if args.runtime_dir:
        shutil.copy2(args.runtime_dir / 'playable_runtime.mjs', out / 'playable_runtime.mjs')
        shutil.copy2(args.runtime_dir / 'playable_runtime.wasm', out / 'playable_runtime.wasm')
    else:
        subprocess.run([
            sys.executable, '-B', str(ROOT / 'tools/lift/build_runtime_wasm.py'),
            '--out', str(out),
        ], cwd=ROOT, check=True)

        (out / 'runtime.sha256').unlink()

    for src_rel, dst_rel in WEB_FILES:
        src = ROOT / src_rel
        if not src.is_file():
            raise SystemExit(f'Missing source file: {src}')
        dst = out / dst_rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)

    (out / '_headers').write_text(COOP_COEP_HEADERS)

    write_notices(out)
    count, total = audit_output(out)
    print(f'PASS build_static_site -> {out} ({count} files, {total:,} bytes, 0 game bytes, 0 leaks)')


if __name__ == '__main__':
    main()
