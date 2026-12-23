import type { AssetRow, PageMessage, WorkerPort, WorkerContext, Session } from '../../types/worker';
import type { Discovery, RecompCache } from '../../types/recomp';
import { createOverlayStore, hydrateToEmscriptenFS } from './playable_idb.mts';
import { createAudioProducer, createAudioPump } from './playable_audio.mts';
import { nextSession } from './playable_session.mts';

// This entry runs in a dedicated worker, independently of the page DOM.
const port = ((self as unknown) as WorkerPort);
let session: Session = 'idle';

// SharedArrayBuffer input mailbox layout (4096 bytes):
//   Int32[0] = state (0=idle, 1=worker_waiting, 2=host_ready)
//   Int32[1] = now_ms
//   Int32[3] = full HD presentation ready for hidden software draws
//   Int32[2] = event_count (each event = 4 int32s starting at byte offset 64)
//     event kinds: 1=key(vk, scancode|(ext<<16), down), 2=char(ch,0,0),
//                  3=mouse_move(x, y, buttons), 4=mouse_btn(btn, down, (x<<16)|(y&0xffff)),
//                  5=release_all_keys(0,0,0), 6=music_ended(0,0,0)
const CTRL_WORDS = 16;
const MAX_FRAME_PIXELS = 1024 * 768;

function importRecompModule(name: 'pe32_discover.mjs'): Promise<typeof import('../recomp/pe32_discover.mts')>;
function importRecompModule(name: 'recomp_x86_wasm.mjs'): Promise<typeof import('../recomp/recomp_x86_wasm.mts')>;
function importRecompModule(name: 'x86_decode.mjs'): Promise<typeof import('../recomp/x86_decode.mts')>;
async function importRecompModule(name: string) {
  const filename = import.meta.url.endsWith('.mts') ? name.replace(/\.mjs$/, '.mts') : name;
  try {
    return await import(`./recomp/${filename}`);
  } catch {
    return await import(`../recomp/${filename}`);
  }
}

async function importHdModule(name: 'hd_scene_extract.mjs'): Promise<typeof import('../hd/hd_scene_extract.mts')> {
  const filename = import.meta.url.endsWith('.mts') ? name.replace(/\.mjs$/, '.mts') : name;
  try {
    return await import(`./hd/${filename}`);
  } catch {
    return await import(`../hd/${filename}`);
  }
}

async function importNetModule(name: 'playable_net.mjs'): Promise<typeof import('../net/playable_net.mts')> {
  const filename = import.meta.url.endsWith('.mts') ? name.replace(/\.mjs$/, '.mts') : name;
  try {
    return await import(`./net/${filename}`);
  } catch {
    return await import(`../net/${filename}`);
  }
}

function writeAssetToMemfs(mod: RuntimeModule, relPath: string, bytes: Uint8Array) {
  const dst = '/assets/' + relPath.replace(/^\/+/, '');
  const slash = dst.lastIndexOf('/');
  if (slash > 0) mod.FS.mkdirTree(dst.slice(0, slash));
  mod.FS.writeFile(dst, bytes, { canOwn: true });
}

async function compileOrLoadCached(cache: RecompCache, discoverPe32: typeof import('../recomp/pe32_discover.mts').discoverPe32, compilePe32ToWasm: typeof import('../recomp/recomp_x86_wasm.mts').compilePe32ToWasm, compilerVersion: string, name: string, bytes: Uint8Array, onStage: (text: string, fraction: number) => void, baseFrac: number, spanFrac: number, retryHash: string | null = null) {
  const t0 = performance.now();
  const sha256 = retryHash ?? await (await import('./playable_recomp_cache.mts')).sha256Hex(bytes);
  let cached;
  try {
    if (!retryHash) cached = await cache.get(compilerVersion, name, sha256);
  } catch (e) {
    port.postMessage({ kind: 'stderr', text: `Recomp cache read warning (${name}): ${e}` });
  }
  if (cached?.wasmBytes?.byteLength) {
    onStage(`Loaded cached ${name} WASM`, baseFrac + spanFrac);
    return {
      wasmBytes: cached.wasmBytes,
      hit: true,
      ms: performance.now() - t0,
      stats: cached.stats || null,
      sha256,
    };
  }
  onStage(`Analyzing ${name}…`, baseFrac + spanFrac * 0.2);
  const disc = discoverPe32(bytes);
  onStage(`Compiling ${disc.functions.length.toLocaleString()} functions in ${name} → WASM…`, baseFrac + spanFrac * 0.5);
  const compiled = compilePe32ToWasm(bytes, disc);
  onStage(`Caching ${name} WASM…`, baseFrac + spanFrac * 0.9);
  try {
    await cache.put(compilerVersion, name, sha256, compiled.wasmBytes, compiled.stats);
  } catch (e) {
    port.postMessage({ kind: 'stderr', text: `Recomp cache write warning (${name}): ${e}` });
  }
  onStage(`Compiled ${name} (${(compiled.wasmBytes.byteLength / 1e6).toFixed(2)} MB)`, baseFrac + spanFrac);
  return {
    wasmBytes: compiled.wasmBytes,
    hit: false,
    ms: performance.now() - t0,
    stats: compiled.stats,
    sha256,
  };
}

async function runInitializedModule({ mod, ctrl, evBuf, netRxSab, audioProducer, pendingEvictSmks, profile, exeName, musicTracks, recompInfo }: WorkerContext) {
  const overlayStore = createOverlayStore({ profile });
  let sceneExtractor = null;
  if (typeof mod._playable_guest_read === 'function' && typeof mod._playable_guest_info === 'function') {
    try {
      const { createSceneExtractor } = await importHdModule('hd_scene_extract.mjs');
      sceneExtractor = createSceneExtractor(mod);
    } catch (e) {
      port.postMessage({ kind: 'stderr', text: `HD scene extractor unavailable: ${e}` });
    }
  }
  let drainNetRx = null;
  if (netRxSab && typeof mod._playable_net_rx === 'function') {
    try {
      const netMod = await importNetModule('playable_net.mjs');
      drainNetRx = netMod.drainNetRxEvents;
    } catch (e) {
      port.postMessage({ kind: 'stderr', text: `Net RX ring unavailable: ${e}` });
    }
  }

  mod.onPlayableMusic = (cmd, track, volume) => {
    port.postMessage({ kind: 'music', cmd, track, volume });
  };
  mod.onPlayableAnetTx = (channel, targetPeerId, msgType, ptr, len) => {
    const bytes = len > 0 ? mod.HEAPU8.slice(ptr, ptr + len) : new Uint8Array(0);
    port.postMessage({ kind: 'anet-tx', channel, targetPeerId, msgType, bytes }, [bytes.buffer]);
  };

  let snapshot = { files: new Map(), tombstones: new Set<string>() };
  try {
    // Opening the database can fail once while the browser is still busy.
    snapshot = await overlayStore.loadAll().catch(async () => {
      await new Promise(resolve => setTimeout(resolve, 250));
      return overlayStore.loadAll();
    });
  } catch (e) {
    // The page must stop persisting this session. The guest is about to boot
    // without the player's saves and would write fresh files over them.
    port.postMessage({ kind: 'saves-unavailable', reason: String(e) });
  }
  const tombstones: string[] = [];
  hydrateToEmscriptenFS(mod.FS, '/overlay', snapshot, (rel) => tombstones.push(rel));

  // Forward dirty overlay writes immediately to the main thread so IndexedDB
  // persists them even while this Worker blocks in Atomics.wait().
  mod.onVfsDirty = (relPath, deleted) => {
    try {
      if (deleted) {
        port.postMessage({ kind: 'vfs-dirty', path: relPath, deleted: true, bytes: null });
      } else {
        const full = '/overlay/' + relPath.replace(/^\/+/, '');
        const bytes = mod.FS.readFile(full).slice();
        port.postMessage({ kind: 'vfs-dirty', path: relPath, deleted: false, bytes }, [bytes.buffer]);
      }
    } catch (e) {
      port.postMessage({ kind: 'stderr', text: `Save failed (${relPath}): ${e}` });
    }
  };

  const idxPtr = mod._malloc(MAX_FRAME_PIXELS);
  const palPtr = mod._malloc(1024);
  const metaPtr = mod._malloc(16);
  const audioStatsPtr = mod._malloc(16);
  const mediaStatsPtr = mod._malloc(32);
  const anetStatsPtr = mod._malloc(48);
  const ANET_RX_CAP = 65536;
  const anetRxPtr = mod._malloc(ANET_RX_CAP);
  const anetRxScratch = new Uint8Array(ANET_RX_CAP);
  const drainInboundNet = (nowMs: number) => {
    if (!drainNetRx || !netRxSab) return;
    drainNetRx(netRxSab, (kind, a, b, c, payload) => {
      if (kind === 1) mod._playable_net_set_link(a, b, c);
      else if (kind === 2) mod._playable_net_peer_event(a, b);
      else if (kind === 3) {
        const len = payload?.byteLength ?? 0;
        if (len > ANET_RX_CAP) return;
        if (len && payload) mod.HEAPU8.set(payload, anetRxPtr);
        mod._playable_net_rx(a, b, len ? anetRxPtr : 0, len, nowMs);
      }
    }, anetRxScratch);
  };
  const audioPump = createAudioPump(mod, audioProducer);
  mod.onPlayableAudio = audioPump.service;

  let stepStart = 0, computeMs = 0, simStepMs = 0;
  let activeGeneration: number | null = null, lastGeneration: number | null | undefined = null, fastSimActive = false;
  mod.onPlayableYield = (nowMs, frameSeq, hasFrame) => {
    if (stepStart) computeMs += performance.now() - stepStart;
    if (hasFrame) {
      simStepMs = computeMs;
      computeMs = 0;
    }
    // SmackOpen has copied the movie by now. Retain its lazy source for replay.
    for (const rel of pendingEvictSmks) {
      try { mod.FS.unlink('/assets/' + rel); } catch {}
    }
    pendingEvictSmks.length = 0;
    audioPump.tick(nowMs);
    let frameMsg = null;
    let transfer: Transferable[] = [];
    if (hasFrame) {
      const ok = mod._playable_copy_frame(idxPtr, MAX_FRAME_PIXELS, palPtr, metaPtr);
      if (ok) {
        const w = mod.HEAPU32[metaPtr >> 2];
        const h = mod.HEAPU32[(metaPtr >> 2) + 1];
        const fseq = mod.HEAPU32[(metaPtr >> 2) + 2];
        const pseq = mod.HEAPU32[(metaPtr >> 2) + 3];
        const indices = mod.HEAPU8.slice(idxPtr, idxPtr + w * h);
        const palette = mod.HEAPU8.slice(palPtr, palPtr + 1024);
        frameMsg = { width: w, height: h, frameSeq: fseq, paletteSeq: pseq, indices, palette };
        transfer = [indices.buffer, palette.buffer];
      }
    }
    mod._playable_audio_stats(audioStatsPtr);
    const aStats = {
      active: mod.HEAPU32[audioStatsPtr >> 2],
      plays: mod.HEAPU32[(audioStatsPtr >> 2) + 1],
      buffers: mod.HEAPU32[(audioStatsPtr >> 2) + 2],
      mixed: mod.HEAPU32[(audioStatsPtr >> 2) + 3],
      meter: audioProducer.getMeter(),
    };
    mod._playable_media_stats(mediaStatsPtr);
    const mBase = mediaStatsPtr >> 2;
    const activeSmack = typeof mod._playable_active_smack === 'function'
      ? mod.ccall('playable_active_smack', 'string', [], [])
      : '';
    const mediaStats = {
      smackOpens: mod.HEAPU32[mBase],
      smackFrames: mod.HEAPU32[mBase + 1],
      smackBlits: mod.HEAPU32[mBase + 2],
      smackPcmBytes: mod.HEAPU32[mBase + 3],
      mciTrack: mod.HEAPU32[mBase + 4],
      mciPlaying: mod.HEAPU32[mBase + 5] !== 0,
      mciPlays: mod.HEAPU32[mBase + 6],
      mciVolume: mod.HEAPU32[mBase + 7] / 1000,
      activeSmack,
    };
    let hdScene = null;
    if (hasFrame && sceneExtractor) {
      try {
        const missionPath = typeof mod._playable_last_mission === 'function'
          ? mod.ccall('playable_last_mission', 'string', [], [])
          : '';
        const missionGen = typeof mod._playable_mission_gen === 'function'
          ? (mod._playable_mission_gen() >>> 0)
          : 0;
        hdScene = sceneExtractor.extract(nowMs, missionPath, activeSmack, missionGen);
        if (hdScene) {
          hdScene.gdiOverlay = typeof mod._playable_has_gdi_overlay === 'function'
            ? Boolean(mod._playable_has_gdi_overlay())
            : false;
        }
      } catch (e) {
        port.postMessage({ kind: 'stderr', text: `HD extract error: ${e}` });
      }
    }
    if (hasFrame) {
      activeGeneration = hdScene?.active3d && !hdScene.gdiOverlay &&
        hdScene.missionGen === lastGeneration ? hdScene.missionGen : null;
      lastGeneration = hdScene?.missionGen;
    }
    if (activeSmack || mod._playable_has_gdi_overlay?.() ||
        activeGeneration !== (mod._playable_mission_gen?.() >>> 0)) activeGeneration = null;
    let anetStats = null;
    if (typeof mod._playable_net_stats === 'function') {
      mod._playable_net_stats(anetStatsPtr);
      const nBase = anetStatsPtr >> 2;
      anetStats = {
        connected: mod.HEAPU32[nBase] !== 0,
        localPeerId: mod.HEAPU32[nBase + 1],
        isHost: mod.HEAPU32[nBase + 2] !== 0,
        sessionOpen: mod.HEAPU32[nBase + 3] !== 0,
        peerCount: mod.HEAPU32[nBase + 4],
        playerCount: mod.HEAPU32[nBase + 5],
        localDpid: mod.HEAPU32[nBase + 6],
        txPackets: mod.HEAPU32[nBase + 7],
        rxPackets: mod.HEAPU32[nBase + 8],
        txBytes: mod.HEAPU32[nBase + 9],
        rxBytes: mod.HEAPU32[nBase + 10],
        rttMs: mod.HEAPU32[nBase + 11],
      };
    }
    Atomics.store(ctrl, 0, 1);
    port.postMessage({
      kind: 'frame', hasFrame, simStepMs, fastSimActive: fastSimActive && activeGeneration !== null,
      nowMs, frameSeq, frame: frameMsg, hdScene, audio: aStats, media: mediaStats, anet: anetStats,
    }, transfer);
    while (Atomics.load(ctrl, 0) === 1) {
      if (Atomics.wait(ctrl, 0, 1, 50) === 'timed-out') audioPump.service();
    }
    stepStart = performance.now();
    let escape = false;
    const nextMs = Atomics.load(ctrl, 1) >>> 0;
    const evCount = Atomics.load(ctrl, 2);
    mod._playable_set_time_ms(nextMs);
    drainInboundNet(nextMs);
    if (typeof mod._playable_net_tick === 'function') mod._playable_net_tick(nextMs);
    for (let i = 0; i < evCount; i++) {
      const base = i * 4;
      const k = evBuf[base];
      const a = evBuf[base + 1];
      const b = evBuf[base + 2];
      const c = evBuf[base + 3];
      if (k === 1 && a === 27 && c) escape = true;
      if (k === 1) mod._playable_push_key(a, b & 0xffff, (b >> 16) & 1, c);
      else if (k === 2) mod._playable_push_char(a);
      else if (k === 3) mod._playable_push_mouse_move(a, b, c);
      else if (k === 4) mod._playable_push_mouse_button(a, b, (c >> 16) & 0xffff, c & 0xffff);
      else if (k === 5) mod._playable_release_all_keys();
      else if (k === 6) mod._playable_music_ended();
    }
    if (escape) activeGeneration = null;
    fastSimActive = !!(recompInfo?.raster && activeGeneration !== null && Atomics.load(ctrl, 3));
    mod._playable_hide_raster?.(+fastSimActive, activeGeneration ?? 0);
    Atomics.store(ctrl, 0, 0);
  };

  const initOk = mod.ccall('playable_init', 'number', ['string', 'string', 'string'],
                           ['/assets', '/overlay', exeName || 'nitro.exe']);
  if (!initOk) {
    const err = mod.ccall('playable_last_error', 'string', [], []);
    throw new Error(`playable_init failed: ${err}`);
  }
  if (musicTracks > 0) {
    mod._playable_set_music_tracks(musicTracks);
  }
  for (const rel of tombstones) {
    mod.ccall('playable_add_tombstone', null, ['string'], [rel]);
  }
  drainInboundNet(1);
  session = nextSession(session, 'ready');
  port.postMessage({ kind: 'ready', recomp: recompInfo || null });
  stepStart = performance.now();
  const rc = mod._playable_run();
  const err = mod.ccall('playable_last_error', 'string', [], []);
  port.postMessage({ kind: 'done', code: rc, error: err || null });
}

async function startLegacyServerMode(data: Extract<PageMessage, {kind: 'start'}>) {
  const { inputSab, audioSab, netRxSab, profile = 'nitro' } = data;
  const ctrl = new Int32Array(inputSab);
  const evBuf = new Int32Array(inputSab, CTRL_WORDS * 4);
  const audioProducer = createAudioProducer(audioSab);

  const metaRes = await fetch('./meta.json');
  if (!metaRes.ok) throw new Error('meta.json unavailable');
  const meta = await metaRes.json();

  const { default: PlayableCore } = await import('./playable.mjs');
  const mod = await PlayableCore({
    locateFile: (p: string) => new URL(p, import.meta.url).href,
    print: (t: unknown) => port.postMessage({ kind: 'stdout', text: String(t) }),
    printErr: (t: unknown) => port.postMessage({ kind: 'stderr', text: String(t) }),
  });

  mod.FS.mkdirTree('/assets');
  mod.FS.mkdirTree('/overlay');

  for (let i = 0; i < meta.assets.length; i++) {
    const row = meta.assets[i];
    const url = '/assets/' + row.path.split('/').map(encodeURIComponent).join('/');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`asset fetch failed: ${row.path}`);
    writeAssetToMemfs(mod, row.path, new Uint8Array(await res.arrayBuffer()));
    if ((i & 7) === 0 || i + 1 === meta.assets.length) {
      port.postMessage({ kind: 'load', loaded: i + 1, total: meta.assets.length });
    }
  }

  const pendingEvictSmks: string[] = [];
  const lazyMap = new Map<string, string>();
  for (const row of meta.lazyAssets || []) {
    lazyMap.set(row.path.toLowerCase(), row.path);
  }
  mod.onVfsEnsure = (relPath) => {
    const key = String(relPath || '').replace(/^\/+/, '').replace(/\\/g, '/').toLowerCase();
    const actual = lazyMap.get(key);
    if (!actual) return false;
    try {
      const url = '/assets/' + actual.split('/').map(encodeURIComponent).join('/');
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, false);
      xhr.responseType = 'arraybuffer';
      xhr.send();
      if (xhr.status < 200 || xhr.status >= 300 || !xhr.response) return false;
      writeAssetToMemfs(mod, actual, new Uint8Array(xhr.response));
      if (key.endsWith('.smk')) pendingEvictSmks.push(actual);
      else lazyMap.delete(key);
      return true;
    } catch (e) {
      port.postMessage({ kind: 'stderr', text: `Lazy asset load error (${actual}): ${e}` });
      return false;
    }
  };

  await runInitializedModule({
    mod, ctrl, evBuf, netRxSab, audioProducer, pendingEvictSmks, profile,
    exeName: meta.exe || 'nitro.exe',
    musicTracks: meta.musicTracks || 0,
    recompInfo: null,
  });
}

async function startLocalRecompMode(data: Extract<PageMessage, {kind: 'start-local'}>) {
  const tTotal0 = performance.now();
  const { inputSab, audioSab, netRxSab, profile = 'nitro', pkg } = data;
  const ctrl = new Int32Array(inputSab);
  const evBuf = new Int32Array(inputSab, CTRL_WORDS * 4);
  const audioProducer = createAudioProducer(audioSab);
  const progress = (stage: string, fraction: number | null) => port.postMessage({ kind: 'progress', stage, fraction });

  progress('Loading WASM runtime modules…', 0.04);
  const [
    { default: PlayableRuntimeCore },
    { discoverPe32 },
    { COMPILER_VERSION, compilePe32ToWasm },
    { createRecompCache },
  ] = await Promise.all([
    import('./playable_runtime.mjs'),
    importRecompModule('pe32_discover.mjs'),
    importRecompModule('recomp_x86_wasm.mjs'),
    import('./playable_recomp_cache.mts'),
  ]);

  let devCache: Cache | null = null;
  try {
    if (typeof caches !== 'undefined') devCache = await caches.open('i76-dev-assets-v1');
  } catch {}

  function fmtBytes(n: number) {
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
    if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
    return `${n} B`;
  }
  function fmtSpeed(bps: number) {
    if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} MB/s`;
    if (bps >= 1e3) return `${Math.round(bps / 1e3)} KB/s`;
    return `${Math.round(bps)} B/s`;
  }
  function fmtEta(sec: number) {
    if (!Number.isFinite(sec) || sec <= 0) return '';
    const s = Math.ceil(sec);
    return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
  }

  async function streamResponseBytes(res: Response, onDelta: (n: number, isNet: boolean) => void) {
    if (!res.body?.getReader) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (onDelta) onDelta(bytes.byteLength, true);
      return bytes;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.byteLength) {
        chunks.push(value);
        total += value.byteLength;
        if (onDelta) onDelta(value.byteLength, true);
      }
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    return out;
  }

  async function fetchParallelRange(url: string, size: number, onDelta: (n: number, isNet: boolean) => void) {
    const parts = 6;
    const chunkSize = Math.ceil(size / parts);
    const ranges = [];
    for (let start = 0; start < size; start += chunkSize) {
      ranges.push([start, Math.min(size - 1, start + chunkSize - 1)]);
    }
    const out = new Uint8Array(size);
    let fallbackToSingle = false;
    await Promise.all(ranges.map(async ([start, end]) => {
      const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
      if (res.status === 200) {
        res.body?.cancel?.().catch(() => {});
        fallbackToSingle = true;
        return;
      }
      if (res.status !== 206) throw new Error(`range fetch failed (${res.status}): ${url}`);
      const part = await streamResponseBytes(res, onDelta);
      if (part.byteLength !== end - start + 1) {
        throw new Error(`range size mismatch (${part.byteLength} != ${end - start + 1}): ${url}`);
      }
      out.set(part, start);
    }));
    return fallbackToSingle ? null : out;
  }

  async function readEntryBytes({ file, url, cacheKey, size = 0, label }: Omit<AssetRow, "path" | "size"> & {size?: number, label: string}, onDelta: (n: number, isNet: boolean) => void) {
    if (!url) {
      const bytes = new Uint8Array(await file!.arrayBuffer());
      if (onDelta) onDelta(bytes.byteLength, false);
      return bytes;
    }
    const key = cacheKey || url;
    if (devCache) {
      try {
        const hit = await devCache.match(key);
        if (hit) {
          const bytes = new Uint8Array(await hit.arrayBuffer());
          if (onDelta) onDelta(bytes.byteLength, false);
          return bytes;
        }
      } catch {}
    }
    let bytes = null;
    if (size >= 8 * 1024 * 1024) {
      let rangedBytes = 0;
      try {
        bytes = await fetchParallelRange(url, size, (n: number, isNet: boolean) => {
          rangedBytes += n;
          if (onDelta) onDelta(n, isNet);
        });
      } catch {
        bytes = null;
      }
      if (!bytes && rangedBytes > 0 && onDelta) {
        onDelta(-rangedBytes, true);
      }
    }
    if (!bytes) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`asset fetch failed (${res.status}): ${label}`);
      bytes = await streamResponseBytes(res, onDelta);
    }
    if (devCache && bytes.byteLength >= 256 * 1024) {
      try {
        await devCache.put(key, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
      } catch {}
    }
    return bytes;
  }

  const cache = createRecompCache();
  const binTotal = (pkg.exeSize || pkg.exeFile?.size || 0) + (pkg.dllSize || pkg.dllFile?.size || 0);
  const binStartMs = performance.now();
  let binLoaded = 0;
  let binNetLoaded = 0;
  let lastBinReport = 0;
  const onBinDelta = (n: number, isNet: boolean) => {
    binLoaded += n;
    if (isNet) binNetLoaded += n;
    const now = performance.now();
    if (now - lastBinReport < 120 && binLoaded < binTotal) return;
    lastBinReport = now;
    const frac = binTotal > 0 ? Math.min(1, binLoaded / binTotal) : 0.5;
    const elapsedSec = Math.max(0.05, (now - binStartMs) / 1000);
    const speed = binNetLoaded > 0 ? ` · ${fmtSpeed(binNetLoaded / elapsedSec)}` : '';
    const verb = pkg.exeUrl ? 'Downloading' : 'Reading';
    const sizeInfo = binTotal > 0 ? ` (${fmtBytes(binLoaded)} / ${fmtBytes(binTotal)}${speed})` : '';
    progress(`${verb} ${pkg.exeName} & ${pkg.dllName}${sizeInfo}…`, 0.05 + 0.05 * frac);
  };
  progress(`${pkg.exeUrl ? 'Downloading' : 'Reading'} ${pkg.exeName} & ${pkg.dllName}…`, 0.05);
  const [exeBytes, dllBytes] = await Promise.all([
    readEntryBytes({ file: pkg.exeFile, url: pkg.exeUrl, cacheKey: pkg.exeCacheKey, size: pkg.exeSize || 0, label: pkg.exeName }, onBinDelta),
    readEntryBytes({ file: pkg.dllFile, url: pkg.dllUrl, cacheKey: pkg.dllCacheKey, size: pkg.dllSize || 0, label: pkg.dllName }, onBinDelta),
  ]);

  const [{ compileHdGuest, linkHdRaster }, { decodeX86 }] = await Promise.all([
    importHdModule('hd_scene_extract.mjs'), importRecompModule('x86_decode.mjs'),
  ]);
  const compileExe = (bytes: Uint8Array, pe: Discovery) => compileHdGuest(bytes, pe, compilePe32ToWasm, decodeX86);
  const exeVersion = COMPILER_VERSION + '-raster-v2';
  const exeRes = await compileOrLoadCached(
    cache, discoverPe32, compileExe, exeVersion,
    pkg.exeName, exeBytes, progress, 0.10, 0.35
  );
  const dllRes = await compileOrLoadCached(
    cache, discoverPe32, compilePe32ToWasm, COMPILER_VERSION,
    pkg.dllName, dllBytes, progress, 0.45, 0.20
  );

  progress('Linking WASM modules…', 0.68);
  const mod = await PlayableRuntimeCore({
    locateFile: (p: string) => new URL(p, import.meta.url).href,
    print: (t: unknown) => port.postMessage({ kind: 'stdout', text: String(t) }),
    printErr: (t: unknown) => port.postMessage({ kind: 'stderr', text: String(t) }),
  });

  const envImports: WebAssembly.ModuleImports = { memory: mod.wasmMemory };
  for (const [k, v] of Object.entries(mod.wasmExports)) {
    if (k.startsWith('rt_')) envImports[k] = v;
  }
  async function instantiate(res: Awaited<ReturnType<typeof compileOrLoadCached>>, name: string, bytes: Uint8Array) {
    async function link() {
      const guest = await WebAssembly.instantiate(res.wasmBytes, { env: envImports });
      if (res === exeRes && res.stats?.rasterWasm) await linkHdRaster(mod, envImports, res.stats.rasterWasm);
      return guest;
    }
    try {
      return await link();
    } catch (e) {
      if (!res.hit) throw e;
      port.postMessage({ kind: 'stderr', text: `Invalid cached WASM (${name}), recompiling: ${e}` });
      Object.assign(res, await compileOrLoadCached(cache, discoverPe32, res === exeRes ? compileExe : compilePe32ToWasm,
        res === exeRes ? exeVersion : COMPILER_VERSION, name, bytes, progress, 0.68, 0, res.sha256));
      return link();
    }
  }
  const [{ instance: exeInst }, { instance: dllInst }] = await Promise.all([
    instantiate(exeRes, pkg.exeName, exeBytes),
    instantiate(dllRes, pkg.dllName, dllBytes),
  ]);
  const slot = mod.wasmTable.grow(4);
  mod.wasmTable.set(slot + 0, exeInst.exports.has_target);
  mod.wasmTable.set(slot + 1, exeInst.exports.call_pc);
  mod.wasmTable.set(slot + 2, dllInst.exports.has_target);
  mod.wasmTable.set(slot + 3, dllInst.exports.call_pc);
  mod._rt_register_guest_module(0, slot + 0, slot + 1);
  mod._rt_register_guest_module(1, slot + 2, slot + 3);

  mod.FS.mkdirTree('/assets');
  mod.FS.mkdirTree('/overlay');

  const totalPreload = pkg.preloadFiles.length;
  const totalPreloadBytes = pkg.preloadFiles.reduce((acc, r) => acc + (r.size || r.file?.size || 0), 0);
  const hasUrlPreload = pkg.preloadFiles.some((row) => row.url);
  const stageStartMs = performance.now();
  let preloadBytesDone = 0;
  let preloadNetBytes = 0;
  let preloadFilesDone = 0;
  let lastStageReport = 0;
  const reportPreload = (force = false) => {
    const now = performance.now();
    if (!force && now - lastStageReport < 140) return;
    lastStageReport = now;
    const frac = totalPreloadBytes > 0
      ? Math.min(1, preloadBytesDone / totalPreloadBytes)
      : (preloadFilesDone / Math.max(1, totalPreload));
    const elapsedSec = Math.max(0.05, (now - stageStartMs) / 1000);
    if (hasUrlPreload) {
      const rate = preloadNetBytes / elapsedSec;
      const remainBytes = Math.max(0, totalPreloadBytes - preloadBytesDone);
      const eta = preloadNetBytes > 16384 && rate > 100 ? ` · ~${fmtEta(remainBytes / rate)}` : '';
      const speed = preloadNetBytes > 0 ? ` · ${fmtSpeed(rate)}${eta}` : ' · cached';
      const verb = preloadNetBytes > 0 ? 'Downloading assets' : 'Loading cached assets';
      progress(`${verb} (${fmtBytes(preloadBytesDone)} / ${fmtBytes(totalPreloadBytes)}${speed})…`, 0.70 + 0.26 * frac);
    } else {
      progress(`Mounting local assets (${fmtBytes(preloadBytesDone)} / ${fmtBytes(totalPreloadBytes)} · ${preloadFilesDone}/${totalPreload})…`, 0.70 + 0.26 * frac);
    }
  };
  const onPreloadDelta = (n: number, isNet: boolean) => {
    preloadBytesDone += n;
    if (isNet) preloadNetBytes += n;
    reportPreload(false);
  };

  if (hasUrlPreload && totalPreload > 0) {
    reportPreload(true);
    // Download small files with 8-way concurrency; large files (>= 8 MB) already
    // run 6-way parallel Range streams, so kick off largest files first for max pipe fill.
    const ordered = [...pkg.preloadFiles].sort((a, b) => (b.size || 0) - (a.size || 0));
    let nextIdx = 0;
    const concurrency = Math.min(6, totalPreload);
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (nextIdx < totalPreload) {
        const row = ordered[nextIdx++];
        const bytes = await readEntryBytes({
          file: row.file, url: row.url, cacheKey: row.cacheKey, size: row.size || 0, label: row.path,
        }, onPreloadDelta);
        writeAssetToMemfs(mod, row.path, bytes);
        preloadFilesDone++;
        reportPreload(preloadFilesDone === totalPreload);
      }
    }));
  } else {
    for (let i = 0; i < totalPreload; i++) {
      const row = pkg.preloadFiles[i];
      if (!row.file) throw Error(`Missing local file: ${row.path}`);
      const bytes = new Uint8Array(await row.file.arrayBuffer());
      writeAssetToMemfs(mod, row.path, bytes);
      preloadBytesDone += bytes.byteLength;
      preloadFilesDone++;
      if ((i & 7) === 0 || i + 1 === totalPreload) reportPreload(i + 1 === totalPreload);
    }
  }

  // Lazy large assets (smk/*.SMK, miss16/*, splash/*) read synchronously on demand
  // via FileReaderSync (or sync XHR when URL-backed) so boot stays lean.
  const pendingEvictSmks: string[] = [];
  const lazyMap = new Map<string, (typeof pkg.lazyFiles)[number]>();
  for (const row of pkg.lazyFiles || []) {
    lazyMap.set(row.path.toLowerCase(), row);
  }
  const syncReader = new FileReaderSync();
  mod.onVfsEnsure = (relPath) => {
    const key = String(relPath || '').replace(/^\/+/, '').replace(/\\/g, '/').toLowerCase();
    const row = lazyMap.get(key);
    if (!row) return false;
    if (row.url && key.endsWith('.smk') && pkg.skipRemoteMovies) return false;
    try {
      let bytes;
      if (row.url) {
        const mb = row.size ? ` (${fmtBytes(row.size)})` : '';
        progress(`Loading ${row.path}${mb}…`, null);
        const xhr = new XMLHttpRequest();
        xhr.open('GET', row.url, false);
        xhr.responseType = 'arraybuffer';
        xhr.send();
        if (xhr.status < 200 || xhr.status >= 300 || !xhr.response) return false;
        bytes = new Uint8Array(xhr.response);
        progress('Running', 1);
      } else {
        const file = row.file!;
        const chunk = 8 * 1024 * 1024;
        if (file.size <= chunk) {
          bytes = new Uint8Array(syncReader.readAsArrayBuffer(file));
        } else {
          // FileReaderSync can block for hundreds of ms on large movies.
          bytes = new Uint8Array(file.size);
          for (let offset = 0; offset < bytes.length; offset += chunk) {
            const part = file.slice(offset, offset + chunk);
            bytes.set(new Uint8Array(syncReader.readAsArrayBuffer(part)), offset);
            mod.onPlayableAudio();
          }
        }
      }
      writeAssetToMemfs(mod, row.path, bytes);
      if (key.endsWith('.smk')) pendingEvictSmks.push(row.path);
      else lazyMap.delete(key);
      return true;
    } catch (e) {
      port.postMessage({ kind: 'stderr', text: `Local lazy read error (${row.path}): ${e}` });
      return false;
    }
  };

  progress('Booting game…', 0.98);
  const recompInfo = {
    compilerVersion: COMPILER_VERSION,
    raster: Boolean(exeRes.stats?.rasterWasm),
    exeHit: exeRes.hit,
    dllHit: dllRes.hit,
    exeMs: Math.round(exeRes.ms),
    dllMs: Math.round(dllRes.ms),
    totalMs: Math.round(performance.now() - tTotal0),
    exeWasmBytes: exeRes.wasmBytes.byteLength,
    dllWasmBytes: dllRes.wasmBytes.byteLength,
    exeCompiled: exeRes.stats?.compiledFunctions ?? null,
    dllCompiled: dllRes.stats?.compiledFunctions ?? null,
  };

  await runInitializedModule({
    mod, ctrl, evBuf, netRxSab, audioProducer, pendingEvictSmks, profile,
    exeName: pkg.exeName,
    musicTracks: pkg.musicTracks || 0,
    recompInfo,
  });
}

port.onmessage = async ({ data }: MessageEvent<PageMessage>) => {
  if (data?.kind !== 'start' && data?.kind !== 'start-local') return;
  // Ignore duplicate starts even while the first start is awaiting I/O.
  const next = nextSession(session, 'start');
  if (next === session) return;
  session = next;
  try {
    if (!crossOriginIsolated) throw new Error('COOP/COEP crossOriginIsolated required');
    if (data.kind === 'start-local') {
      await startLocalRecompMode(data);
    } else {
      await startLegacyServerMode(data);
    }
  } catch (error) {
    port.postMessage({ kind: 'error', message: error instanceof Error ? error.stack || error.message : String(error) });
  } finally {
    session = nextSession(session, 'end');
  }
};
