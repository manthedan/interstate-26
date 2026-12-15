# Runtime licensing and source

The project's original code is under the MIT License (see LICENSE).
The runtime statically links **libsmacker**, Copyright (C) 2012–2021
Greg Kennedy, under the GNU Lesser General Public License, version 2.1
or (at your option) any later version (LGPL-2.1-or-later). See
LICENSES/LGPL-2.1-or-later.txt and third_party/libsmacker/COPYING.
The library comes without warranty. You may modify the work for your own
use and reverse engineer it to debug those modifications.

On 2026-12-13 this project modified smacker.c. Both the 8-bit and 16-bit
Huffman builders now consume the trailing zero bit only for present trees,
preserving the next header bit for absent trees. The 16-bit error paths
clear the freed tree pointer. Partial-open cleanup now checks nullable
tree buffers, frames, keyframes, frame types, file offsets, individual
memory chunks and chunk sizes before freeing them.

## Modify and relink

1. Download runtime-source.zip next to playable_runtime.wasm on the same
   site and extract it. It contains the matching C sources, headers,
   licenses and build scripts. A checkout of the corresponding release
   also works.
2. Activate Emscripten (tested with 6.0.5) and install Python 3.10+.
   Edit or replace third_party/libsmacker with a compatible version.
3. From the extracted root run
   `python3 tools/lift/build_runtime_wasm.py --out build/runtime`.
   This compiles the library from source and relinks playable_runtime.wasm.
4. Replace both playable_runtime.wasm and playable_runtime.mjs in your
   local site with the new pair. For redistribution, run
   `python3 tools/lift/build_static_site.py --out dist` from a full
   checkout containing your edits. Ship the whole directory together,
   including the matching archive and THIRD-PARTY-LICENSES.txt.

The ActiveNet adapter implements compatible constants and wire layouts.
No ActiveNet SDK or game DLL is bundled.
