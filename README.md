# Interstate '26

An unofficial clean-room browser engine and WebGPU HD remaster for **Interstate '76**
and **Interstate '76: Nitro Pack**. Pick your legally owned installed game folder and
a browser worker discovers the x86 code, compiles it to WebAssembly with the v3
recompiler and links it to the clean-room runtime. The browser caches the compilation
locally. Your files stay on your device.

![One frame split down the middle: the 1997 picture on the left, the HD remaster on the right](docs/screenshots/1997-vs-hd.jpg)

*The same moment in 1997 and in HD. Press F9 to switch while you drive.*

| Interstate '76 | Nitro Pack |
|---|---|
| ![An enemy car wrapped around a telephone pole in a burst of sparks](docs/screenshots/telephone-pole.jpg) | ![A camper van fighting an armed jeep in the snow at sunset](docs/screenshots/nitro-snow.jpg) |
| **Target destroyed** | **Comic style (F7)** |
| ![A car exploding beside a desert highway](docs/screenshots/target-destroyed.jpg) | ![An orange muscle car firing its guns, drawn in a comic book style](docs/screenshots/comic-style.jpg) |

## Take it for a spin

Play now at **[interstate-26.pages.dev](https://interstate-26.pages.dev)** in a
recent desktop Chromium browser. Drop the installed folder or use the picker.
Use legally owned GOG files or compatible installed CD files. The GOG releases
are the tested targets. Raw discs, installers and other executable versions may
need conversion or may fail.

To build and run it yourself, install Python 3.10+, Node.js 22.18+, npm and an
activated Emscripten SDK (tested with 6.0.5), then run these commands from the
repository root.

```sh
python3 tools/lift/build_static_site.py --out dist
node web/native_worker/playable_server.mts --static dist 8768
```

Then open http://127.0.0.1:8768. If you already have the unpacked CI site
artifact in dist, skip the build.

- Drive with WASD, Auto-Reverse or a gamepad. Try the F1 cockpit with
  live gauges and rear-view mirror. Press M for the Road Atlas.
- **Sim: '97 20Hz** defaults to Authentic '97 driving physics. Click to switch
  to 30 Hz while driving. The browser remembers your choice. HD rendering
  interpolates between ticks at either rate.
- Use `[` and `]` for the original instruments, F7 for the next HD style
  and Backquote for the previous style.
- Switch between classic and HD with F9. Explore WebGPU and WebGL2 rendering,
  spinning .TMT wheels, .VTF liveries and opt-in 3D Labs experiments.
- **Fleet: Enhanced** applies Runtime-Enhanced Stock to your original cars,
  F1 interiors, buildings and signs with smoother geometry and 4× textures.
  Toggle **Fleet: Stock** to compare the original models under HD lighting.
- **Load HD Pack** accepts optional Blender models in `models/*.glb`, textures
  in `textures/*.png` or `*.webp`, and movies in `movies/*.webm` or `*.mp4`.
  Match the original asset name before the extension. Both fleet modes honor
  your overrides. Other cutscenes play from your original Smacker files.
- Saves stay in this browser, separate for each game. **Back Up Saves**
  downloads them as one file and **Restore Saves** replaces them from it.
  Clearing the browser's site data deletes your saves, so keep a backup.
- Play over a WebRTC peer mesh with remote motion smoothing. Direct P2P
  lets you exchange offers and answers manually. Room codes use signaling,
  which the public site doesn't run, so pair manually there.

## Publish the static site

Download the **playable-site** artifact from Actions, unzip it and upload
the directory containing index.html to Cloudflare Pages Direct Upload
or Netlify manual deploy. Keep _headers, THIRD-PARTY-LICENSES.txt and
runtime-source.zip alongside the runtime. Serve over HTTPS. Workers need
SharedArrayBuffer and cross-origin isolation. Verify the document response
has Cross-Origin-Opener-Policy set to same-origin and
Cross-Origin-Embedder-Policy set to require-corp.

The local server includes /signal. For hosted room codes, run
`node tools/net/signal_server.mts --port 8769` on a separate Node host
and route same-origin /signal WebSocket upgrades to it through a TLS
reverse proxy. A static upload alone supports manual pairing. Peers can
learn network addresses and the signaling service may relay traffic.

## Check the TypeScript contracts

From the source root, run both checks with Node and npm installed.

```sh
npx --yes --package=typescript@5.8.3 tsc --noEmit -p tsconfig.json && npx --yes --package=typescript@5.8.3 tsc --noEmit -p tsconfig.server.json
```

The first project checks the page, worker, audio worklet and rendering modules.
The second adds Node declarations for the local HTTP and signaling servers.
The build uses TypeScript 5.8.3 to emit plain JavaScript into a temporary
directory. It uses a local or cached compiler when available and otherwise
downloads it with npx. The site has no runtime npm dependencies.

## Source and credits

This independent compatibility project includes no game files, executables or
translated game binaries. Keep your files and generated guest code private.
Game names and artwork belong to their respective owners, including the
artwork in the screenshots above, which the MIT license doesn't cover.

Original project code is MIT licensed. The modified libsmacker decoder is
LGPL-2.1-or-later. See [THIRD-PARTY.md](THIRD-PARTY.md) for changes, matching
source and instructions to rebuild and relink the runtime.

Thanks to Roanish/i76, Open76 and i76-everywhere for their contributions to
the community, and to Greg Kennedy for libsmacker.
