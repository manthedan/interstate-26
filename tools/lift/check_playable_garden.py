#!/usr/bin/env python3
"""Check the playable source graph in the engine or a clean public export."""
import ast
import json
import re
import subprocess
import sys

from build_static_site import WEB_FILES, PRIVATE
from runtime_sources import PLAYABLE_SRCS, RELINK_FILES, ROOT


def inventory():
    manifest = ROOT / 'export/playable/manifest.json'
    if manifest.exists():
        files = set(json.loads(manifest.read_text())['sources'])
    else:
        files = set((ROOT / 'PUBLIC_FILES.txt').read_text().splitlines())
    web = dict(WEB_FILES)
    if len(web) != len(WEB_FILES) or len(set(web.values())) != len(web):
        raise SystemExit('Duplicate browser source or destination in WEB_FILES')
    expected = set(web) | {'web/native_worker/playable_server.mts'}
    delta = expected ^ {p for p in files if p.startswith('web/')}
    if delta:
        raise SystemExit(f'Browser export mismatch: {sorted(delta)}')
    server = {'web/native_worker/playable_server.mts', 'tools/net/signal_server.mts'}
    browser = {src for src in web if src.endswith('.mts')}
    for config, modules in [('tsconfig.json', browser), ('tsconfig.server.json', server)]:
        roots = json.loads((ROOT / config).read_text())['files']
        delta = modules ^ {p for p in roots if p.endswith(('.mts', '.mjs'))}
        if delta:
            raise SystemExit(f'{config} module mismatch: {sorted(delta)}')
    native = {p for p in files if p.startswith('src/native/')}
    delta = (native - set(RELINK_FILES)) | (set(RELINK_FILES) - files)
    for path in (ROOT / 'src/native').glob('playable_*.[ch]'):
        if path.relative_to(ROOT).as_posix() not in native:
            delta.add(path.name)
    if delta:
        raise SystemExit(f'Runtime relink mismatch: {sorted(delta)}')
    return web


def main():
    web = inventory()
    if sys.argv[1:] == ['--inventory']:
        return
    for name in RELINK_FILES:
        if name.startswith('src/native/') and re.search(
                rb'^\s*#\s*pragma\s+(?:GCC|clang)\s+diagnostic\s+ignored\b',
                (ROOT / name).read_bytes(), re.M):
            raise SystemExit(f'Fix the warning instead of suppressing it: {name}')
    sources = set(web)
    for folder in ('hd', 'recomp', 'net', 'native_worker'):
        pattern = 'playable*' if folder == 'native_worker' else '*'
        for path in (ROOT / 'web' / folder).rglob(pattern):
            if path.suffix in ('.mts', '.mjs', '.js', '.html') and path.name != 'playable_server.mts':
                sources.add(path.relative_to(ROOT).as_posix())
    for name in sources:
        if PRIVATE.search((ROOT / name).read_bytes()):
            raise SystemExit(f'Private marker: {name}')
    config = dict(web=web, sources=sorted(sources))
    builder = ROOT / 'tools/lift/playable_build.py'
    if builder.exists():
        for node in ast.parse(builder.read_text()).body:
            if isinstance(node, ast.Assign) and any(
                    isinstance(t, ast.Name) and t.id == 'SKIP_ASSET_EXACT' for t in node.targets):
                config['skip'] = sorted(ast.literal_eval(node.value))
                break
        else:
            raise SystemExit('Missing SKIP_ASSET_EXACT in playable_build.py')
    subprocess.run(['node', '--expose-internals', 'tools/lift/check_browser.mjs'],
                   cwd=ROOT, input=json.dumps(config), text=True, check=True)
    subprocess.run(['gcc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O2',
                    '-DI76_PLAYABLE', '-DFAST_X87', '-D_XOPEN_SOURCE=700', '-Isrc/native',
                    '-Ithird_party/libsmacker', '-fsyntax-only', *PLAYABLE_SRCS], cwd=ROOT, check=True)
    print(f'PASS {len(sources)} browser files, {len(PLAYABLE_SRCS)} native units and export inventory')


if __name__ == '__main__':
    main()
