#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
work=$(mktemp -d build/native.XXXXXX)
trap 'rm -rf "$work"' EXIT
flags=(-std=c11 -O2 -Wall -Wextra -Werror -DI76_PLAYABLE -DFAST_X87
       -D_XOPEN_SOURCE=700 -Isrc/native -Ithird_party/libsmacker)
if [[ ${1:-} == --sanitize ]]; then
  flags+=(-fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -no-pie)
fi
python3 -B -c 'from tools.lift.runtime_sources import PLAYABLE_SRCS
print(*PLAYABLE_SRCS, sep="\n")' > "$work/sources"
while read -r file; do
  gcc "${flags[@]}" -c "$file" -o "$work/$(basename "$file" .c).o"
done < "$work/sources"
ar rcs "$work/runtime.a" "$work"/*.o
for test in tools/{lift,net}/test_*.c; do
  gcc "${flags[@]}" "$test" "$work/runtime.a" -lm -o "$work/suite"
  "$work/suite"
done
