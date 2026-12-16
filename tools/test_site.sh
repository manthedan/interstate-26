#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
site=${1:-dist}
shopt -s globstar
python3 -B - "$site" <<'PYTHON'
from pathlib import Path
import sys
sys.path.insert(0, 'tools/lift')
from build_static_site import audit_output
audit_output(Path(sys.argv[1]))
PYTHON
# Exercise the shipped module graph, including the external pack loader.
node --input-type=module - "$site" <<'JS'
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const hd = resolve(process.argv[2], 'hd');
for (const name of readdirSync(hd)) {
  if (name.endsWith('.mjs')) await import(pathToFileURL(resolve(hd, name)));
}
JS
shopt -s nullglob
for file in **/*.mjs "$site"/**/*.mjs; do node --check "$file"; done
for test in tools/{lift,net}/test_*.mjs; do
  node "$test" "$site/playable_runtime.mjs"
done
grep -Fxq '  Cross-Origin-Opener-Policy: same-origin' "$site/_headers"
grep -Fxq '  Cross-Origin-Embedder-Policy: require-corp' "$site/_headers"
grep -Fq 'GNU LESSER GENERAL PUBLIC LICENSE' "$site/THIRD-PARTY-LICENSES.txt"
grep -Fq 'MIT License' "$site/THIRD-PARTY-LICENSES.txt"
python3 -m zipfile -t "$site/runtime-source.zip"
