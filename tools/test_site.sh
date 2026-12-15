#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
site=${1:-dist}
shopt -s globstar
# Exercise the shipped module graph, including the external pack loader.
node --input-type=module - "$site" <<'JS'
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
for (const name of ['hd_renderer', 'hd_hud', 'hd_pack_loader', 'hd_stock_enhance']) {
  await import(pathToFileURL(resolve(process.argv[2], 'hd', name + '.mjs')));
}
JS
for file in **/*.mjs; do node --check "$file"; done
for test in tools/{lift,net}/test_*.mjs; do
  node "$test" "$site/playable_runtime.mjs"
done
grep -Fxq '  Cross-Origin-Opener-Policy: same-origin' "$site/_headers"
grep -Fxq '  Cross-Origin-Embedder-Policy: require-corp' "$site/_headers"
grep -Fq 'GNU LESSER GENERAL PUBLIC LICENSE' "$site/THIRD-PARTY-LICENSES.txt"
grep -Fq 'MIT License' "$site/THIRD-PARTY-LICENSES.txt"
python3 -m zipfile -t "$site/runtime-source.zip"
