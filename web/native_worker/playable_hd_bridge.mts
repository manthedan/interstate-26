import type { I76Archive, HdPack, HdRenderer, HdHud, RoadAtlas, SceneInterpolator, RoadWorld, ControllerOptions, ControllerState, HdScene, HdModules, GuestSurface, Presentation } from '../../types/hd';
import type { Selection, GamepadState } from '../../types/worker';
import type { FileEntry } from '../../types/intake';
async function importHd<K extends keyof HdModules>(name: K): Promise<HdModules[K]> {
  const filename = import.meta.url.endsWith('.mts') ? name.replace(/\.mjs$/, '.mts') : name;
  try {
    return await import(`./hd/${filename}`);
  } catch {
    return await import(`../hd/${filename}`);
  }
}

const VIEW_MODES = ['classic', 'hd', 'split'];
const VIEW_LABELS: Record<string, string> = { classic: 'Classic 1997', hd: 'HD Remaster', split: 'Split 97/HD' };
const STYLE_NAMES: Record<string, string> = {
  cinema: "'76 Cinema", comic: "'76 Funk Comic", voxel: 'Voxel Shatter',
  splat: '3D Gaussian Splats', raytrace: 'Compute Raytrace', dither: '1-Bit Obra Dinn',
  vector: 'Vector CRT', diorama: 'Tilt-Shift Diorama', clay: 'Stop-Motion Clay',
};
const RENDER_STYLES = Object.keys(STYLE_NAMES);
const CORE_STYLES = ['cinema', 'comic'];
const FLEETS = ['enhanced', 'stock'];
const LIGHTING_PRESETS = ['mission', 'golden', 'sunset', 'midnight'];
const LIGHTING_LABELS: Record<string, string> = {
  mission: 'Lighting: Mission',
  golden: 'Lighting: Golden',
  sunset: 'Lighting: Sunset',
  midnight: 'Lighting: Midnight',
};
const HUD_STYLES = ['hd', 'classic', 'off'];
const HUD_LABELS: Record<string, string> = { hd: 'HUD mode: HD', classic: 'HUD mode: Classic', off: 'HUD mode: Clean' };

function needsArchiveFile(relPath: string) {
  const low = relPath.toLowerCase();
  return (
    low.endsWith('.zfs') ||
    low.endsWith('.vdf') ||
    low.endsWith('.vcf') ||
    low.endsWith('.msn') ||
    low.endsWith('.cbt') ||
    low.endsWith('.rac') ||
    low.endsWith('.ter') ||
    low.endsWith('.act') ||
    low.endsWith('.map') ||
    low.endsWith('.m16') ||
    low.endsWith('.geo') ||
    low.endsWith('.pcx') ||
    low.endsWith('.vqm') ||
    low.endsWith('.pix') ||
    low.endsWith('.pak')
  );
}

// Split and the optional classic HUD both sample the original canvas.
export function canHideSoftwareFrame(hd: ControllerState) {
  return hd.mode === 'hd' && hd.renderingHd && hd.active3d &&
    hd.hudStyle !== 'classic' && !hd.mapOpen && !hd.mapPending && !hd.error;
}

export function nextRenderer(phase: string, event: 'init'|'destroy'|'ready'|'fail'|'lose') {
  if (event === 'destroy') return 'destroyed';
  switch (phase) {
    case 'idle': return event === 'init' ? 'initializing' : phase;
    case 'initializing':
      if (event === 'fail') return 'error';
      return event === 'ready' ? 'ready' : phase;
    case 'ready': return event === 'lose' ? 'idle' : phase;
    case 'error':
    case 'destroyed': return phase;
    default: throw new Error('Unknown renderer phase ' + phase);
  }
}

// The guest owns the surface, independently of the user's view preference.
// A media-only yield may supersede the last extracted 3D scene.
export function guestSurface(scene: HdScene | null, smack: string): GuestSurface {
  if (smack) return 'movie';
  if (!scene?.active3d) return 'menu';
  if (scene.gdiOverlay) return 'pause-peek';
  return scene.mapOpen ? 'map' : 'drive';
}

export function presentation(surface: GuestSurface, mode: string, ready: boolean, atlasReady: boolean, override: unknown, paused: boolean): Presentation {
  switch (surface) {
    case 'movie': return !override ? 'classic' : paused ? 'movie-paused' : 'movie';
    case 'menu':
    case 'pause-peek': return 'classic';
    case 'map': return ready && mode !== 'classic' && atlasReady ? 'hd-map' : 'classic';
    case 'drive': return !ready || mode === 'classic' ? 'classic' : mode === 'hd' ? 'hd-3d' : 'hd-split';
    default: throw new Error('Unknown guest surface ' + surface);
  }
}

export function createHdController({
  stageEl,
  classicCanvas,
  hdCanvas,
  hdHudCanvas,
  hdMovieEl,
  btnViewMode,
  btnRenderStyle,
  styleSelect,
  btnLabs,
  btnCamera,
  btnLighting,
  btnFleet,
  btnHudStyle,
  btnHdPack,
  inputHdPack,
  initialMode = 'classic',
  initialRenderStyle = 'cinema',
  initialLighting = 'mission',
  initialFleetMode = 'enhanced',
  onLog = () => {},
  onNotice = onLog,
  saveSetting = () => {},
  onStateChange = () => {},
}: ControllerOptions) {
  let viewMode = VIEW_MODES.includes(initialMode) ? initialMode : 'classic';
  let renderStyle = RENDER_STYLES.includes(initialRenderStyle) ? initialRenderStyle : 'cinema';
  let lightingPreset = LIGHTING_PRESETS.includes(initialLighting) ? initialLighting : 'mission';
  let fleetMode = initialFleetMode && FLEETS.includes(initialFleetMode) ? initialFleetMode : 'enhanced';
  let packRequest: AbortController | null | undefined, modeRequest = 0, styleRequest = 0;
  let validStyle = 'cinema', validating = false;
  let hudStyle = 'hd';
  let splitRatio = 0.5;
  let draggingSplit = false;
  let phase = 'idle', initialization: Promise<boolean> | undefined;
  let screen = 'classic';
  let renderErrors = 0;
  let losses: number[] = [], recovering = false;
  const destroyed = () => phase === 'destroyed';

  let archive: I76Archive | null = null;
  let archivePromise: Promise<unknown> | null = null;
  let pack: HdPack | null = null;
  let renderer: HdRenderer | null = null;
  let hud: HdHud | null = null, atlas: RoadAtlas | null = null;
  let interpolator: SceneInterpolator & Partial<import('../../types/net').NetSceneSmoother> | null = null;

  let loadedMissionPath = '';
  let lastMissionGen = 0;
  let currentWorld: RoadWorld | null = null;
  let lazyTerrainRows = new Map();
  let loadingTerrainKeys = new Set();
  let latestScene: HdScene | null = null;
  let surface: GuestSurface = 'menu';
  let smack = '', movieUrl = '';
  let rafId = 0;
  let toastState: {title: string, subtitle: string, expiresAt: number} | null = null;
  let gamepadStatus: GamepadState = { connected: false, id: '', activeButtons: [] };
  let mpActive = false;
  let mpRttMs = 0;
  let paused = false;

  function showToast(title: string, subtitle = '', durationMs = 1900) {
    if (destroyed()) return;
    toastState = { title, subtitle, expiresAt: performance.now() + durationMs };
  }

  function currentToast(now: number) {
    if (!toastState) return null;
    const remainingMs = toastState.expiresAt - now;
    if (remainingMs <= 0) {
      toastState = null;
      return null;
    }
    return { title: toastState.title, subtitle: toastState.subtitle, remainingMs };
  }

  // An explicit ?style= experiment opts in for this session only.
  let labsEnabled = !CORE_STYLES.includes(renderStyle);
  let cameraMode = 'modern';
  try {
    labsEnabled ||= localStorage.getItem('i76-labs') === 'true';
    if (localStorage.getItem('i76-camera') === 'classic') cameraMode = 'classic';
  } catch {}

  const state: ControllerState = {
    get mode() { return viewMode; },
    get phase() { return phase; },
    get presentation() { return screen; },
    labsEnabled,
    cameraMode,
    renderStyle,
    lightingPreset,
    fleetMode,
    hudStyle,
    splitRatio,
    backend: null,
    get active3d() { return surface === 'drive' || surface === 'map' || surface === 'pause-peek'; },
    get mapOpen() { return surface === 'map'; },
    mapPending: 0,
    get renderingHd() { return screen === 'hd-3d' || screen === 'hd-split' || screen === 'hd-map'; },
    mission: '',
    worldLoaded: false,
    archiveReady: false,
    stats: null,
    packStats: { models: 0, textures: 0, movies: 0, modelNames: [], textureNames: [], movieNames: [] },
    activeAssets: [],
    error: null,
  };

  function syncButtons() {
    if (btnViewMode) {
      btnViewMode.textContent = VIEW_LABELS[viewMode];
      btnViewMode.classList.toggle('active', viewMode !== 'classic');
    }
    if (btnRenderStyle) {
      btnRenderStyle.hidden = viewMode === 'classic';
      btnRenderStyle.textContent = 'Style: ' + STYLE_NAMES[renderStyle];
      btnRenderStyle.classList.toggle('active', renderStyle !== 'cinema');
      btnRenderStyle.title = state.backend === 'webgl2'
        ? 'Cinema and Comic only. Other styles require WebGPU.' : 'Next style (F7), previous style (Backquote)';
    }
    if (styleSelect) {
      styleSelect.hidden = viewMode === 'classic';
      const styles = state.labsEnabled ? RENDER_STYLES : CORE_STYLES;
      if (styleSelect.options.length !== styles.length)
        styleSelect.replaceChildren(...styles.map(key => new Option(STYLE_NAMES[key], key)));
      styleSelect.value = renderStyle;
      for (const option of styleSelect.options)
        option.disabled = state.backend === 'webgl2' && !CORE_STYLES.includes(option.value);
    }
    if (btnLabs) {
      btnLabs.hidden = viewMode === 'classic';
      btnLabs.classList.toggle('active', state.labsEnabled);
      btnLabs.setAttribute('aria-pressed', String(state.labsEnabled));
    }
    if (btnCamera) {
      btnCamera.hidden = viewMode === 'classic';
      btnCamera.textContent = state.cameraMode === 'classic' ? 'Chase: Classic' : 'Chase: Modern';
    }
    if (btnLighting) {
      btnLighting.hidden = viewMode === 'classic';
      btnLighting.textContent = LIGHTING_LABELS[lightingPreset];
      btnLighting.classList.toggle('active', lightingPreset !== 'mission');
    }
    if (btnFleet) {
      btnFleet.hidden = viewMode === 'classic';
      btnFleet.textContent = 'Fleet: ' + fleetMode[0].toUpperCase() + fleetMode.slice(1);
      btnFleet.classList.toggle('active', fleetMode !== 'stock');
    }
    if (btnHudStyle) {
      btnHudStyle.hidden = viewMode === 'classic';
      btnHudStyle.textContent = HUD_LABELS[hudStyle];
    }
    if (btnHdPack) {
      const p = state.packStats;
      const count = p.models + p.textures + p.movies;
      btnHdPack.textContent = packRequest ? 'Loading… Cancel' : count > 0 ? `HD Pack (${count})` : 'Load HD Pack';
      btnHdPack.classList.toggle('active', count > 0);
    }
  }

  function present() {
    // Custom movies also override Classic. A missing override always shows
    // the stock Smacker frame, even when the last scene was a 3D frame.
    const url = smack && hdMovieEl && pack?.getMovieOverrideUrl(smack) || '';
    const next = presentation(surface, viewMode,
      phase === 'ready' && !!renderer && !!hud && state.archiveReady,
      hudStyle !== 'classic' && !!currentWorld && loadedMissionPath === latestScene?.missionPath,
      url, paused);
    if (next === screen && url === movieUrl && next !== 'hd-map') return;
    if (movieUrl && !url) {
      hdMovieEl.pause();
      hdMovieEl.removeAttribute('src');
      hdMovieEl.load();
    } else if (url) {
      if (movieUrl !== url) {
        hdMovieEl.src = url;
        hdMovieEl.currentTime = 0;
      }
      if (next === 'movie-paused') hdMovieEl.pause();
      else if (!hdMovieEl.ended) hdMovieEl.play().catch(() => {});
    }
    movieUrl = url;
    screen = next;
    if (viewMode !== 'split' || !state.renderingHd) draggingSplit = false;
    stageEl?.classList.toggle('hd-active', state.renderingHd && viewMode === 'hd');
    if (hdCanvas) hdCanvas.hidden = !state.renderingHd;
    if (hdHudCanvas) hdHudCanvas.hidden = !state.renderingHd;
    const hadClassicFocus = classicCanvas && globalThis.document?.activeElement === classicCanvas;
    if (classicCanvas) classicCanvas.hidden = screen !== 'classic';
    if (hadClassicFocus && classicCanvas.hidden && stageEl) {
      if (!stageEl.hasAttribute?.('tabindex')) stageEl.tabIndex = -1;
      stageEl.focus?.({ preventScroll: true });
    }
    if (hdMovieEl) hdMovieEl.hidden = !url;
  }

  async function ensureInitialized() {
    switch (phase) {
      case 'ready': return true;
      case 'initializing': return initialization;
      case 'error': phase = 'idle'; break;
      case 'destroyed': return false;
      case 'idle': break;
      default: throw new Error('Unknown renderer phase ' + phase);
    }
    state.error = null;
    phase = nextRenderer(phase, 'init');
    initialization = (async () => {
      try {
        const [assetsMod, extractMod, smoothMod, packMod, rendMod, hudMod, mapMod] = await Promise.all([
          importHd('i76_assets.mjs'),
          importHd('hd_scene_extract.mjs'),
          importHd('hd_net_smooth.mjs').catch(() => null),
          importHd('hd_pack_loader.mjs'),
          importHd('hd_renderer.mjs'),
          importHd('hd_hud.mjs'),
          importHd('hd_map.mjs'),
        ]);
        if (destroyed()) return false;
        if (!archive) archive = assetsMod.createAssetArchive();
        if (!pack) pack = packMod.createRemasterPack();
        if (!interpolator) {
          const baseInterp = extractMod.createSceneInterpolator();
          interpolator = smoothMod?.createNetSceneSmoother
            ? smoothMod.createNetSceneSmoother(baseInterp)
            : baseInterp;
          interpolator!.setMultiplayer?.(mpActive, mpRttMs);
        }
        if (!renderer && hdCanvas) {
          const created = await rendMod.createHdRenderer(hdCanvas, { preferWebGpu: true, onLog });
          if (destroyed()) {
            created.destroy();
            return false;
          }
          renderer = created;
          created.lost.then(reason => dropRenderer(created, reason));
          renderer.setCameraMode?.(state.cameraMode);
          renderer!.setAssets(archive!, pack!);
          if (currentWorld) renderer.setWorld(currentWorld);
          state.backend = renderer.backend;
          if (state.backend === 'webgl2' && !CORE_STYLES.includes(renderStyle))
            setRenderStyle('cinema');
          syncButtons();
        }
        if (!hud && hdHudCanvas) {
          atlas = mapMod.createRoadAtlas(path => archive!.getBytes(path));
          hud = hudMod.createHdHudOverlay(hdHudCanvas, atlas);
        }
        phase = nextRenderer(phase, 'ready');
        onStateChange({ ...state });
        return true;
      } catch (err) {
        if (destroyed()) return false;
        phase = nextRenderer(phase, 'fail');
        state.error = err instanceof Error ? err.message : String(err);
        renderer?.destroy();
        renderer = null;
        onStateChange({ ...state });
        return false;
      }
    })();
    return initialization;
  }

  // The GPU process can crash or the driver can reset at any time. Every
  // object made from the old device is dead, so rebuild instead of drawing
  // into nothing. Classic shows meanwhile because the phase is not ready.
  function dropRenderer(dead: HdRenderer, reason: string) {
    if (destroyed() || renderer !== dead) return;
    renderer = null;
    phase = nextRenderer(phase, 'lose');
    try { dead.destroy(); } catch {}
    onLog(`HD graphics lost: ${reason}`);
    renderErrors = 0;
    state.backend = state.stats = null;
    // The replacement has not compiled any optional style yet.
    styleRequest++;
    validating = false;
    validStyle = 'cinema';
    present();
    onStateChange({ ...state });
    if (viewMode !== 'classic') recover();
  }

  async function recover() {
    const id = modeRequest, now = performance.now();
    losses = losses.filter(t => now - t < 60000);
    losses.push(now);
    recovering = true;
    onNotice('Graphics reset. Restoring HD…');
    // The browser may need a moment before it offers a new GPU process.
    // Stop after repeated losses, which usually means HD itself causes them.
    for (const delay of losses.length > 3 ? [] : [0, 500, 2000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      const ok = await ensureInitialized();
      // A newer view change or another loss owns the outcome now.
      if (destroyed() || id !== modeRequest || losses.at(-1) !== now) return;
      if (!ok) continue;
      recovering = false;
      return onNotice('');
    }
    modeRequest++;
    recovering = false;
    viewMode = 'classic';
    syncButtons();
    present();
    onNotice('HD stopped after a graphics reset. Restored Classic. Try again.');
    onStateChange({ ...state });
  }

  async function readUrlCached(url: string, cacheKey?: string) {
    let cache = null;
    try {
      if (typeof caches !== 'undefined') cache = await caches.open('i76-dev-assets-v1');
    } catch {}
    const key = cacheKey || url;
    if (cache) {
      try {
        const hit = await cache.match(key);
        if (hit) return new Uint8Array(await hit.arrayBuffer());
      } catch {}
    }
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (cache && bytes.byteLength >= 1024 * 1024) {
      try {
        await cache.put(key, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
      } catch {}
    }
    return bytes;
  }

  async function populateFromLocalPackage(pkg: Selection) {
    if (destroyed() || archivePromise) return archivePromise;
    archivePromise = (async () => {
      try {
        const [assetsMod, packMod] = await Promise.all([
          importHd('i76_assets.mjs'),
          importHd('hd_pack_loader.mjs'),
        ]);
        if (destroyed()) return false;
        if (!archive) archive = assetsMod.createAssetArchive();
        if (!pack) pack = packMod.createRemasterPack();
        lazyTerrainRows = new Map();
        for (const row of pkg.lazyFiles || []) {
          const low = String(row.path || '').replaceAll('\\', '/').toLowerCase();
          if (!low.endsWith('.ter')) continue;
          lazyTerrainRows.set(low, row);
          const base = low.slice(low.lastIndexOf('/') + 1);
          if (!lazyTerrainRows.has(base) || low.startsWith('miss8/')) {
            lazyTerrainRows.set(base, row);
          }
        }
        const files = pkg.preloadFiles || [];
        for (const row of files) {
          if (!needsArchiveFile(row.path)) continue;
          let bytes;
          if (row.url) {
            bytes = await readUrlCached(row.url, row.cacheKey);
            if (!bytes) continue;
          } else {
            bytes = new Uint8Array(await row.file!.arrayBuffer());
          }
          if (destroyed()) return;
          if (row.path.toLowerCase().endsWith('.zfs')) {
            archive.addZfs(row.path, bytes);
          } else {
            archive.addLoose(row.path, bytes);
          }
        }
        if (pkg.remasterFiles?.length && !packRequest && !customPack) {
          await loadPackFiles(pkg.remasterFiles);
          if (destroyed()) return;
        }
        state.archiveReady = true;
        if (renderer) renderer!.setAssets(archive!, pack!);
        if (latestScene?.missionPath) ensureMissionLoaded(latestScene.missionPath);
        onStateChange({ ...state });
      } catch (err) {
        onLog(`HD asset archive warning: ${err}`);
      }
    })();
    return archivePromise;
  }

  async function populateFromServerMeta(meta: {game: string, assets?: {path: string}[]}) {
    if (destroyed() || archivePromise) return archivePromise;
    archivePromise = (async () => {
      try {
        const [assetsMod, packMod] = await Promise.all([
          importHd('i76_assets.mjs'),
          importHd('hd_pack_loader.mjs'),
        ]);
        if (destroyed()) return false;
        if (!archive) archive = assetsMod.createAssetArchive();
        if (!pack) pack = packMod.createRemasterPack();
        const assets = meta?.assets || [];
        for (const row of assets) {
          if (!needsArchiveFile(row.path)) continue;
          const url = '/assets/' + row.path.split('/').map(encodeURIComponent).join('/');
          const res = await fetch(url);
          if (!res.ok) continue;
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (destroyed()) return;
          if (row.path.toLowerCase().endsWith('.zfs')) {
            archive.addZfs(row.path, bytes);
          } else {
            archive.addLoose(row.path, bytes);
          }
        }
        state.archiveReady = true;
        if (renderer) renderer!.setAssets(archive!, pack!);
        if (latestScene?.missionPath) ensureMissionLoaded(latestScene.missionPath);
        onStateChange({ ...state });
      } catch (err) {
        onLog(`HD server asset archive warning: ${err}`);
      }
    })();
    return archivePromise;
  }

  function ensureMissionLoaded(missionPath: string) {
    if (!state.archiveReady || !archive || !missionPath) return;
    if (missionPath === loadedMissionPath && currentWorld) return;
    try {
      const world = archive.loadMission(missionPath);
      if (world) {
        loadedMissionPath = missionPath;
        currentWorld = world;
        state.mission = missionPath;
        state.worldLoaded = true;
        if (renderer) renderer.setWorld(world);
        if (world.terName && !world.terrain && lazyTerrainRows.size) {
          const dir = String(missionPath).replaceAll('\\', '/').replace(/[^/]*$/, '').toLowerCase();
          const terLower = world.terName.toLowerCase();
          const row = lazyTerrainRows.get(dir + terLower) || lazyTerrainRows.get(terLower);
          const loadKey = row?.path?.toLowerCase();
          if (row && loadKey && !loadingTerrainKeys.has(loadKey)) {
            loadingTerrainKeys.add(loadKey);
            (async () => {
              try {
                const bytes = row.url
                  ? await readUrlCached(row.url, row.cacheKey)
                  : new Uint8Array(await row.file!.arrayBuffer());
                if (!bytes || destroyed()) return;
                archive.addLoose(row.path, bytes);
                if (loadedMissionPath === missionPath) {
                  const updated = archive.loadMission(missionPath);
                  if (updated) {
                    currentWorld = updated;
                    if (renderer) renderer.setWorld(updated);
                    onStateChange({ ...state });
                  }
                }
              } catch (err) {
                onLog(`HD lazy terrain load warning (${row.path}): ${err}`);
              } finally {
                loadingTerrainKeys.delete(loadKey);
              }
            })();
          }
        }
      }
    } catch (err) {
      onLog(`HD mission load warning (${missionPath}): ${err}`);
    }
  }

  function renderLoop(now: number) {
    if (destroyed()) return;
    rafId = requestAnimationFrame(renderLoop);
    if (viewMode === 'classic') return;
    if (latestScene?.missionPath && latestScene.missionPath !== loadedMissionPath) {
      ensureMissionLoaded(latestScene.missionPath);
    }
    present();
    if (!state.renderingHd) return;
    if (!state.mapOpen && renderer!.isBusy?.()) return;
    const rect = stageEl.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width || 960));
    const cssH = Math.max(180, Math.round(rect.height || 540));
    const maxScale = Math.min(1920 / cssW, 1080 / cssH);
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 1.5, maxScale));
    // The single-player guest sleeps after presenting its atlas. Keep the
    // last 3D view underneath it without submitting any new GPU work.
    if (state.mapOpen) {
      hud!.render({
        width: Math.round(cssW * dpr), height: Math.round(cssH * dpr),
        mode: viewMode, splitRatio, classicCanvas, scene: latestScene,
        mapWorld: currentWorld, hdStats: { renderStyle },
      });
      return;
    }
    renderer!.resize(cssW, cssH, dpr);

    const sampled = (interpolator!.sample(now) || latestScene)!;
    const options = {
      split: viewMode === 'split',
      style: renderStyle,
      fleetMode,
      lightingPreset,
      bloom: true,
      biome: true,
    };
    if (validating) return;
    if (renderStyle !== validStyle) {
      const id = styleRequest;
      validating = true;
      renderer!.validateStyle(sampled, now, options).then(() => {
        if (id === styleRequest) validStyle = options.style;
      }, () => {
        if (destroyed() || id !== styleRequest) return;
        renderStyle = state.renderStyle = validStyle;
        toastState = null;
        syncButtons();
        onNotice('Style unavailable. Restored ' + STYLE_NAMES[validStyle] + '.');
        onStateChange({ ...state });
      }).finally(() => { if (id === styleRequest) validating = false; });
      return;
    }
    try {
      renderer!.render(sampled, now, options);
      renderErrors = 0;
    } catch (err) {
      // A dead device can keep throwing without reporting a loss. One bad
      // frame is not worth a rebuild, but a run of them is a black screen.
      if (++renderErrors < 10) throw err;
      return dropRenderer(renderer!, String(err));
    }
    const hdStats = renderer!.getStats();
    hud!.render({
      width: hdStats.width,
      height: hdStats.height,
      mode: viewMode,
      splitRatio,
      classicCanvas,
      scene: sampled,
      getVehicleName: archive!.getVehicleName,
      hdStats,
      packStats: state.packStats,
      hudStyle,
      toast: currentToast(now),
      gamepad: gamepadStatus,
    });
    state.stats = hdStats;
    onStateChange({ ...state });
  }

  async function setViewMode(nextMode: string) {
    if (destroyed() || !VIEW_MODES.includes(nextMode)) return;
    if (nextMode === 'classic' && validating) {
      styleRequest++;
      validating = false;
      renderStyle = state.renderStyle = validStyle;
    }
    const id = ++modeRequest;
    if (recovering) {
      recovering = false;
      onNotice('');
    }
    viewMode = nextMode;
    draggingSplit = false;
    syncButtons();
    present();
    if (viewMode !== 'classic') {
      const ok = await ensureInitialized();
      if (destroyed() || id !== modeRequest) return;
      if (!ok) {
        viewMode = 'classic';
        syncButtons();
        present();
        onNotice('HD unavailable. Restored Classic. Try again.');
      }
      if (ok && latestScene?.missionPath) ensureMissionLoaded(latestScene.missionPath);
      if (ok && !rafId) rafId = requestAnimationFrame(renderLoop);
    }
    onStateChange({ ...state });
  }

  function cycleViewMode() {
    const idx = VIEW_MODES.indexOf(viewMode);
    return setViewMode(VIEW_MODES[(idx + 1) % VIEW_MODES.length]);
  }

  function setRenderStyle(next: string) {
    if (destroyed() || !RENDER_STYLES.includes(next)) return;
    if (state.backend === 'webgl2' && !CORE_STYLES.includes(next)) {
      showToast('STYLE · WEBGPU REQUIRED');
      return;
    }
    if (!CORE_STYLES.includes(next)) state.labsEnabled = true;
    styleRequest++;
    validating = false;
    renderStyle = state.renderStyle = next;
    showToast('STYLE · ' + STYLE_NAMES[next].toUpperCase());
    syncButtons();
    onStateChange({ ...state });
  }

  function cycleRenderStyle(direction = 1) {
    const styles = state.labsEnabled && state.backend !== 'webgl2' ? RENDER_STYLES : CORE_STYLES;
    setRenderStyle(styles[(styles.indexOf(renderStyle) + direction + styles.length) % styles.length]);
  }

  function setLabsEnabled(enabled: boolean) {
    if (destroyed()) return;
    state.labsEnabled = Boolean(enabled);
    saveSetting('i76-labs', String(state.labsEnabled));
    if (!state.labsEnabled && !CORE_STYLES.includes(validStyle)) validStyle = 'cinema';
    if (!state.labsEnabled && !CORE_STYLES.includes(renderStyle)) return setRenderStyle('cinema');
    syncButtons();
    onStateChange({ ...state });
  }

  function setCameraMode(mode: string) {
    if (destroyed()) return;
    if (mode !== 'modern' && mode !== 'classic') return;
    state.cameraMode = mode;
    saveSetting('i76-camera', mode);
    renderer?.setCameraMode?.(mode);
    syncButtons();
    onStateChange({ ...state });
  }

  function cycleCameraMode() {
    setCameraMode(state.cameraMode === 'modern' ? 'classic' : 'modern');
  }

  function setLightingPreset(next: string) {
    if (destroyed() || !LIGHTING_PRESETS.includes(next)) return;
    lightingPreset = next;
    state.lightingPreset = lightingPreset;
    const sub = {
      mission: 'ORIGINAL DESERT PALETTE',
      golden: 'LOW AFTERNOON SUN · LONG SHADOWS',
      sunset: 'CRIMSON TWILIGHT · HEADLIGHTS ACTIVE',
      midnight: 'STARFIELD · TWIN HALOGEN BEAMS',
    }[lightingPreset];
    showToast(LIGHTING_LABELS[lightingPreset].toUpperCase(), sub);
    syncButtons();
    onStateChange({ ...state });
  }

  function cycleLightingPreset() {
    const idx = LIGHTING_PRESETS.indexOf(lightingPreset);
    setLightingPreset(LIGHTING_PRESETS[(idx + 1) % LIGHTING_PRESETS.length]);
  }

  function cycleHudStyle() {
    if (destroyed()) return;
    const idx = HUD_STYLES.indexOf(hudStyle);
    setHudStyle(HUD_STYLES[(idx + 1) % HUD_STYLES.length]);
  }

  function setHudStyle(next: string) {
    if (destroyed() || !HUD_STYLES.includes(next)) return;
    hudStyle = next;
    state.hudStyle = hudStyle;
    present();
    syncButtons();
    onStateChange({ ...state });
  }

  async function setFleetMode(next: string) {
    if (destroyed() || !FLEETS.includes(next)) return;
    fleetMode = state.fleetMode = next;
    saveSetting('i76-fleet', next);
    showToast('FLEET · ' + (next === 'enhanced' ? 'ENHANCED STOCK' : next.toUpperCase()));
    syncButtons();
    onStateChange({ ...state });
    return state.packStats;
  }

  function cycleFleetMode() {
    return setFleetMode(FLEETS[(FLEETS.indexOf(fleetMode) + 1) % FLEETS.length]);
  }

  let customPack = false;
  function cancelPack() {
    packRequest?.abort();
    packRequest = null;
    syncButtons();
  }
  async function loadPackFiles(entries: File[] | FileEntry<File>[] | ((signal: AbortSignal) => Promise<FileEntry<File>[]>)) {
    if (destroyed()) return state.packStats;
    packRequest?.abort();
    const request = packRequest = new AbortController();
    const { signal } = request;
    onNotice('');
    syncButtons();
    const timer = setTimeout(() => {
      if (signal.aborted) return;
      cancelPack();
      onNotice('Pack timed out. Previous assets kept.');
    }, 60000);
    let candidate: HdPack | undefined;
    try {
      const files = typeof entries === 'function' ? await entries(signal) : entries;
      if (signal.aborted) return state.packStats;
      const { createRemasterPack } = await importHd('hd_pack_loader.mjs');
      if (signal.aborted) return state.packStats;
      candidate = createRemasterPack();
      signal.addEventListener('abort', () => candidate!.clear(), { once: true });
      const errors = await candidate.loadEntries(files);
      if (signal.aborted) return state.packStats;
      const stats = candidate.getStats();
      const total = stats.models + stats.textures + stats.movies;
      if (errors.length || !total) throw new Error(errors[0]?.message || 'No supported files');
      try { renderer?.setAssets(archive!, candidate); }
      catch (err) {
        renderer!.setAssets(archive!, pack!);
        throw err;
      }
      const previous = pack;
      pack = candidate;
      customPack = true;
      state.packStats = stats;
      previous?.clear();
      present();
      onNotice(`HD pack loaded (${total})`);
      onStateChange({ ...state });
    } catch (err) {
      if (!signal.aborted) {
        candidate?.clear();
        if (!(err instanceof Error && err.name === 'AbortError'))
          onNotice('Pack unchanged: ' + (err instanceof Error ? err.message : String(err)));
      }
    } finally {
      clearTimeout(timer);
      if (packRequest === request) {
        packRequest = null;
        syncButtons();
      }
    }
    return state.packStats;
  }

  function setPaused(p: boolean) {
    if (destroyed() || paused === p) return;
    paused = p;
    present();
    onStateChange({ ...state });
  }

  function setActiveSmack(name: string) {
    if (destroyed() || smack === (name || '')) return;
    updateSurface(name);
    onStateChange({ ...state });
  }

  function updateSurface(name: string) {
    smack = String(name || '');
    surface = guestSurface(latestScene, smack);
    present();
  }

  function onSceneFrame(scene: HdScene, wallMs: number) {
    if (destroyed() || !scene) return;
    if (scene.missionGen && scene.missionGen !== lastMissionGen) {
      lastMissionGen = scene.missionGen;
      atlas?.reset();
      state.mapPending = 0;
      interpolator?.reset?.();
    }
    const wasMap = state.mapOpen;
    latestScene = scene;
    updateSurface(scene.activeSmack);
    state.mapPending = surface === 'drive' ? Math.max(0, state.mapPending - 1) : 0;
    if (wasMap && !state.mapOpen) atlas?.close();
    if (scene.missionPath) state.mission = scene.missionPath;
    if (scene.entities?.length) {
      const unique = new Set<string>();
      for (const e of scene.entities) {
        if (e.asset) unique.add(e.asset.replace(/\.geo$/i, ''));
      }
      state.activeAssets = Array.from(unique).sort();
    } else {
      state.activeAssets = [];
    }
    if (interpolator) interpolator.push(scene, wallMs);
    if (state.archiveReady && scene.missionPath && scene.missionPath !== loadedMissionPath) {
      ensureMissionLoaded(scene.missionPath);
    }
    onStateChange({ ...state });
  }

  function onKeyDown(code: string) {
    if (code === 'F7' && viewMode !== 'classic') {
      cycleRenderStyle();
      return true;
    }
    if (code === 'F8' && viewMode !== 'classic') {
      cycleLightingPreset();
      return true;
    }
    if (code === 'F9') {
      cycleViewMode();
      return true;
    }
    if (code === 'F10' && viewMode !== 'classic') {
      cycleHudStyle();
      return true;
    }
    return false;
  }

  function handleSplitPointer(e: PointerEvent, type: string) {
    if (viewMode !== 'split' || !state.renderingHd || !hdHudCanvas) return false;
    const r = hdHudCanvas.getBoundingClientRect();
    const frac = Math.max(0.05, Math.min(0.95, (e.clientX - r.left) / Math.max(1, r.width)));
    if (type === 'down') {
      if (Math.abs(frac - splitRatio) < 0.035) {
        draggingSplit = true;
        splitRatio = frac;
        state.splitRatio = splitRatio;
        return true;
      }
      return false;
    }
    if (type === 'move' && draggingSplit) {
      splitRatio = frac;
      state.splitRatio = splitRatio;
      return true;
    }
    if (type === 'up' && draggingSplit) {
      draggingSplit = false;
      return true;
    }
    return false;
  }

  // The page decides whether to upload a software frame *before* it
  // receives that frame's scene. Prime the stock canvas for the one-shot
  // map present so an immediate switch to Classic/Split has a valid image.
  // Only the guest surface decides whether the atlas is actually open.
  function primeMap(e: KeyboardEvent) {
    if (e.repeat || surface !== 'drive') return;
    if (e.code === 'KeyM' || e.code === window.playableState?.controls?.bindings?.map) state.mapPending = 4;
  }
  function zoomMap(e: WheelEvent) {
    if (!state.mapOpen || !state.renderingHd || !atlas || !e.deltaY || e.ctrlKey) return;
    e.preventDefault();
    atlas.zoom(-Math.sign(e.deltaY));
  }
  if (typeof window !== 'undefined') window.addEventListener('keydown', primeMap);
  hdHudCanvas?.addEventListener('wheel', zoomMap, { passive: false });

  if (btnViewMode) btnViewMode.onclick = () => cycleViewMode();
  if (styleSelect) {
    styleSelect.onchange = () => {
      setRenderStyle(styleSelect.value);
      styleSelect.blur();
    };
  }
  if (btnRenderStyle) btnRenderStyle.onclick = () => cycleRenderStyle();
  if (btnLabs) btnLabs.onclick = () => setLabsEnabled(!state.labsEnabled);
  if (btnCamera) btnCamera.onclick = cycleCameraMode;
  if (btnLighting) btnLighting.onclick = () => cycleLightingPreset();
  if (btnFleet) btnFleet.onclick = () => cycleFleetMode();
  if (btnHudStyle) btnHudStyle.onclick = () => cycleHudStyle();
  if (btnHdPack && inputHdPack) {
    btnHdPack.onclick = () => {
      if (packRequest) return cancelPack();
      const pick = window.showDirectoryPicker?.bind(window);
      if (!pick) return inputHdPack.click();
      return loadPackFiles(async signal => {
        let handle;
        try { handle = await pick({ mode: 'read' }); }
        catch (err) {
          if (!(err instanceof Error && err.name === 'AbortError') && !signal.aborted) {
            cancelPack();
            inputHdPack.click();
          }
          throw err;
        }
        const { readDirectoryHandle } = await import('./playable_intake.mts');
        return readDirectoryHandle(handle, signal);
      });
    };
    inputHdPack.onchange = async () => {
      const files = Array.from(inputHdPack.files || []);
      inputHdPack.value = '';
      if (files.length) await loadPackFiles(files);
    };
  }

  syncButtons();
  if (viewMode !== 'classic') {
    setViewMode(viewMode);
  }

  return {
    populateFromLocalPackage,
    populateFromServerMeta,
    setActiveSmack,
    setPaused,
    onSceneFrame,
    onKeyDown,
    handleSplitPointer,
    setViewMode,
    cycleViewMode,
    setRenderStyle,
    cycleRenderStyle,
    setLabsEnabled,
    setCameraMode,
    cycleCameraMode,
    setLightingPreset,
    cycleLightingPreset,
    setFleetMode,
    cycleFleetMode,
    setHudStyle,
    setSplitRatio(r: number) {
      if (destroyed()) return;
      splitRatio = Math.max(0.05, Math.min(0.95, Number(r) || 0.5));
      state.splitRatio = splitRatio;
    },
    setGamepadStatus(st: GamepadState) {
      if (destroyed()) return;
      const prev = gamepadStatus.connected;
      gamepadStatus = st || { connected: false, id: '', activeButtons: [] };
      if (gamepadStatus.connected && !prev) {
        showToast('CONTROLLER CONNECTED', (gamepadStatus.id || 'STANDARD GAMEPAD').slice(0, 38).toUpperCase());
      } else if (!gamepadStatus.connected && prev) {
        showToast('CONTROLLER DISCONNECTED', 'KEYBOARD & MOUSE ACTIVE');
      }
    },
    setMultiplayer(active: boolean, rttMs = 0) {
      if (destroyed()) return;
      mpActive = Boolean(active);
      mpRttMs = Math.max(0, Number(rttMs) || 0);
      interpolator?.setMultiplayer?.(mpActive, mpRttMs);
    },
    getNetSmoothStats() {
      return interpolator?.getStats?.() || null;
    },
    showToast,
    confirmInput: (text: string) => hud?.confirmInput(text),
    isPausePeek: () => surface === 'pause-peek',
    cancelSplitDrag() { draggingSplit = false; },
    getLatestScene: () => latestScene,
    loadPackFiles,
    getState: () => ({ ...state }),
    destroy() {
      if (destroyed()) return;
      packRequest?.abort();
      phase = nextRenderer(phase, 'destroy');
      surface = 'menu';
      state.mapPending = 0;
      smack = '';
      present();
      if (typeof window !== 'undefined') window.removeEventListener('keydown', primeMap);
      hdHudCanvas?.removeEventListener('wheel', zoomMap);
      if (rafId) cancelAnimationFrame(rafId);
      renderer?.destroy();
      pack?.clear();
    },
  };
}
