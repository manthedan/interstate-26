#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
site=${1:-dist}
shopt -s globstar
for file in **/*.mjs; do node --check "$file"; done
for test in tools/{lift,net}/test_*.mjs; do
  node "$test" "$site/playable_runtime.mjs"
done
grep -Fxq '  Cross-Origin-Opener-Policy: same-origin' "$site/_headers"
grep -Fxq '  Cross-Origin-Embedder-Policy: require-corp' "$site/_headers"
grep -Fq 'GNU LESSER GENERAL PUBLIC LICENSE' "$site/THIRD-PARTY-LICENSES.txt"
grep -Fq 'MIT License' "$site/THIRD-PARTY-LICENSES.txt"
python3 -m zipfile -t "$site/runtime-source.zip"
