// Phase 4B HD Remaster Controller: bridges live GuestMem 3D scenes, I'76 ZFS/TER/GEO
// assets, drop-in Blender .glb/.png/.webm packs, dual WebGPU+WebGL2 PBR renderer,
// 60/120+ FPS SLERP interpolation, Split 97/HD wipe, and Retro-'76 Vector HUD.

async function importHd(name) {
  try {
    return await import(`./hd/${name}`);
  } catch {
    return await import(`../hd/${name}`);
  }
}

const VIEW_MODES = ['classic', 'hd', 'split'];
const VIEW_LABELS = { classic: 'Classic 1997', hd: 'HD Remaster', split: 'Split 97/HD' };
const STYLE_NAMES = {
  cinema: "'76 Cinema", comic: "'76 Funk Comic", voxel: 'Voxel Shatter',
  splat: '3D Gaussian Splats', raytrace: 'Compute Raytrace', dither: '1-Bit Obra Dinn',
  vector: 'Vector CRT', diorama: 'Tilt-Shift Diorama', clay: 'Stop-Motion Clay',
};
const RENDER_STYLES = Object.keys(STYLE_NAMES);
const CORE_STYLES = ['cinema', 'comic'];
const FLEETS = ['enhanced', 'sculpted', 'stock'];
const LIGHTING_PRESETS = ['mission', 'golden', 'sunset', 'midnight'];
const LIGHTING_LABELS = {
  mission: 'Light: Mission',
  golden: 'Light: Golden',
  sunset: 'Light: Sunset',
  midnight: 'Light: Midnight',
};
const HUD_STYLES = ['hd', 'classic', 'off'];
const HUD_LABELS = { hd: 'HUD: HD', classic: 'HUD: Classic', off: 'HUD: Clean' };

function needsArchiveFile(relPath) {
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
export function canHideSoftwareFrame(hd) {
  return hd.mode === 'hd' && hd.renderingHd && hd.active3d &&
    hd.hudStyle !== 'classic' && !hd.mapOpen && !hd.mapPending && !hd.error;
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
  btnBuiltinPack,
  btnHudStyle,
  btnHdPack,
  inputHdPack,
  initialMode = 'classic',
  initialRenderStyle = 'cinema',
  initialLighting = 'mission',
  initialBuiltinPack = false,
  initialFleetMode = initialBuiltinPack ? 'sculpted' : 'enhanced',
  onLog = () => {},
  onStateChange = () => {},
}) {
  let viewMode = VIEW_MODES.includes(initialMode) ? initialMode : 'classic';
  let renderStyle = RENDER_STYLES.includes(initialRenderStyle) ? initialRenderStyle : 'cinema';
  let lightingPreset = LIGHTING_PRESETS.includes(initialLighting) ? initialLighting : 'mission';
  let fleetMode = FLEETS.includes(initialFleetMode) ? initialFleetMode : 'enhanced';
  let scenery, sculpted, loadingScenery, loadingSculpted;
  let customPackFiles = [];
  let hudStyle = 'hd';
  let splitRatio = 0.5;
  let draggingSplit = false;
  let enabled = false;
  let initializing = null;
  let destroyed = false;

  let archive = null;
  let archiveReady = false;
  let archivePromise = null;
  let pack = null;
  let renderer = null;
  let hud = null, atlas = null;
  let interpolator = null;

  let loadedMissionPath = '';
  let lastMissionGen = 0;
  let currentWorld = null;
  let lazyTerrainRows = new Map();
  let loadingTerrainKeys = new Set();
  let latestScene = null;
  let lastEyeKey = '';
  let pausePeek = false;
  let pausePeekSince = 0;
  let pausePeekFrames = 0;
  let pauseResumeMoves = 0;
  let activeMovieKey = '';
  let liveActiveSmack = '';
  let rafId = 0;
  let toastState = null;
  let gamepadStatus = { connected: false, id: '', activeButtons: [] };
  let mpActive = false;
  let mpRttMs = 0;
  let cutsceneMod = null;
  let cutsceneWorld = null;
  let cutscenePack = null;
  let cutsceneInit = null;
  let cutsceneDirector = null;
  let cutsceneKey = '';
  let paused = false;
  let pausedAtMs = 0;
  let cutsceneStartWallMs = 0;
  let cutsceneStartSimMs = null;
  let cutsceneSimMs = null;
  let rendererInCutscene = false;

  function showToast(title, subtitle = '', durationMs = 1900) {
    toastState = { title, subtitle, expiresAt: performance.now() + durationMs };
  }

  function currentToast(now) {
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

  const state = {
    mode: viewMode,
    labsEnabled,
    cameraMode,
    renderStyle,
    lightingPreset,
    fleetMode,
    builtinPack: fleetMode === 'sculpted',
    hudStyle,
    splitRatio,
    backend: null,
    active3d: false,
    mapOpen: false,
    mapPending: 0,
    renderingHd: false,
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
        ? 'Cinema and Comic only. Other styles require WebGPU.' : 'Next style (F7 or ]), previous style ([)';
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
    if (btnBuiltinPack) {
      btnBuiltinPack.hidden = viewMode === 'classic';
      btnBuiltinPack.textContent = 'Fleet: ' + fleetMode[0].toUpperCase() + fleetMode.slice(1);
      if (fleetMode === 'sculpted' && !sculpted) btnBuiltinPack.textContent += '…';
      btnBuiltinPack.classList.toggle('active', fleetMode !== 'stock');
    }
    if (btnHudStyle) {
      btnHudStyle.hidden = viewMode === 'classic';
      btnHudStyle.textContent = HUD_LABELS[hudStyle];
    }
    if (btnHdPack) {
      const p = state.packStats;
      const count = p.models + p.textures + p.movies;
      btnHdPack.textContent = count > 0 ? `HD Pack (${count})` : 'Load HD Pack';
      btnHdPack.classList.toggle('active', count > 0);
    }
  }

  function applyVisibility(showHd3d, showHdMovie) {
    const useWide = showHd3d && viewMode === 'hd';
    stageEl?.classList.toggle('hd-active', useWide);
    if (hdCanvas) hdCanvas.hidden = !showHd3d;
    if (hdHudCanvas) hdHudCanvas.hidden = !showHd3d;
    if (classicCanvas) classicCanvas.hidden = showHd3d || showHdMovie;
    if (hdMovieEl) hdMovieEl.hidden = !showHdMovie;
    state.renderingHd = showHd3d;
  }

  function stopHdMovie() {
    if (!hdMovieEl) return;
    if (activeMovieKey) {
      hdMovieEl.pause();
      hdMovieEl.removeAttribute('src');
      hdMovieEl.load();
      activeMovieKey = '';
    }
    hdMovieEl.hidden = true;
  }

  function syncHdMovie(activeSmack) {
    if (!hdMovieEl || !pack || !activeSmack) {
      stopHdMovie();
      return false;
    }
    const url = pack.getMovieOverrideUrl(activeSmack);
    if (!url) {
      stopHdMovie();
      return false;
    }
    const key = activeSmack.toLowerCase();
    if (activeMovieKey !== key) {
      activeMovieKey = key;
      hdMovieEl.src = url;
      hdMovieEl.currentTime = 0;
      if (!paused) hdMovieEl.play().catch(() => {});
    }
    return true;
  }

  async function ensureInitialized() {
    if (renderer && hud && interpolator && pack) return true;
    if (initializing) return initializing;
    initializing = (async () => {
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
        if (!archive) archive = assetsMod.createAssetArchive();
        if (!pack) pack = packMod.createRemasterPack();
        if (!interpolator) {
          const baseInterp = extractMod.createSceneInterpolator();
          interpolator = smoothMod?.createNetSceneSmoother
            ? smoothMod.createNetSceneSmoother(baseInterp)
            : baseInterp;
          interpolator.setMultiplayer?.(mpActive, mpRttMs);
        }
        if (!renderer && hdCanvas) {
          renderer = await rendMod.createHdRenderer(hdCanvas, { preferWebGpu: true });
          renderer.setCameraMode?.(state.cameraMode);
          renderer.setAssets(archive, pack);
          if (currentWorld) renderer.setWorld(currentWorld);
          state.backend = renderer.backend;
          if (state.backend === 'webgl2' && !CORE_STYLES.includes(renderStyle))
            setRenderStyle('cinema');
          syncButtons();
        }
        if (!hud && hdHudCanvas) {
          atlas = mapMod.createRoadAtlas(path => archive.getBytes(path));
          hud = hudMod.createHdHudOverlay(hdHudCanvas, atlas);
        }
        onStateChange({ ...state });
        return true;
      } catch (err) {
        state.error = String(err?.message || err);
        onLog(`HD Remaster init failed: ${state.error}`);
        onStateChange({ ...state });
        return false;
      }
    })();
    return initializing;
  }

  async function readUrlCached(url, cacheKey) {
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

  async function populateFromLocalPackage(pkg) {
    if (archivePromise) return archivePromise;
    archivePromise = (async () => {
      try {
        const [assetsMod, packMod] = await Promise.all([
          importHd('i76_assets.mjs'),
          importHd('hd_pack_loader.mjs'),
        ]);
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
            bytes = new Uint8Array(await row.file.arrayBuffer());
          }
          if (row.path.toLowerCase().endsWith('.zfs')) {
            archive.addZfs(row.path, bytes);
          } else {
            archive.addLoose(row.path, bytes);
          }
        }
        if (pkg.remasterFiles?.length) {
          customPackFiles = Array.from(pkg.remasterFiles);
          await pack.loadEntries(customPackFiles);
          state.packStats = pack.getStats();
          syncButtons();
        }
        archiveReady = true;
        state.archiveReady = true;
        if (renderer && !rendererInCutscene) renderer.setAssets(archive, pack);
        if (latestScene?.missionPath) ensureMissionLoaded(latestScene.missionPath);
        onStateChange({ ...state });
      } catch (err) {
        onLog(`HD asset archive warning: ${err}`);
      }
    })();
    return archivePromise;
  }

  async function populateFromServerMeta(meta) {
    if (archivePromise) return archivePromise;
    archivePromise = (async () => {
      try {
        const [assetsMod, packMod] = await Promise.all([
          importHd('i76_assets.mjs'),
          importHd('hd_pack_loader.mjs'),
        ]);
        if (!archive) archive = assetsMod.createAssetArchive();
        if (!pack) pack = packMod.createRemasterPack();
        const assets = meta?.assets || [];
        for (const row of assets) {
          if (!needsArchiveFile(row.path)) continue;
          const url = '/assets/' + row.path.split('/').map(encodeURIComponent).join('/');
          const res = await fetch(url);
          if (!res.ok) continue;
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (row.path.toLowerCase().endsWith('.zfs')) {
            archive.addZfs(row.path, bytes);
          } else {
            archive.addLoose(row.path, bytes);
          }
        }
        archiveReady = true;
        state.archiveReady = true;
        if (renderer && !rendererInCutscene) renderer.setAssets(archive, pack);
        if (latestScene?.missionPath) ensureMissionLoaded(latestScene.missionPath);
        onStateChange({ ...state });
      } catch (err) {
        onLog(`HD server asset archive warning: ${err}`);
      }
    })();
    return archivePromise;
  }

  function ensureMissionLoaded(missionPath) {
    if (!archiveReady || !archive || !missionPath) return;
    if (missionPath === loadedMissionPath && currentWorld) return;
    try {
      const world = archive.loadMission(missionPath);
      if (world) {
        loadedMissionPath = missionPath;
        currentWorld = world;
        state.mission = missionPath;
        state.worldLoaded = true;
        if (renderer && !rendererInCutscene) renderer.setWorld(world);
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
                  : new Uint8Array(await row.file.arrayBuffer());
                if (!bytes || destroyed) return;
                archive.addLoose(row.path, bytes);
                if (loadedMissionPath === missionPath) {
                  const updated = archive.loadMission(missionPath);
                  if (updated) {
                    currentWorld = updated;
                    if (renderer && !rendererInCutscene) renderer.setWorld(updated);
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

  function ensureCutsceneAssets() {
    if (cutsceneMod && cutsceneWorld && cutscenePack) return true;
    if (!cutsceneInit) {
      cutsceneInit = (async () => {
        try {
          const [dirMod, packMod, fleetMod, worldMod] = await Promise.all([
            importHd('hd_cutscene_director.mjs'),
            importHd('hd_pack_loader.mjs'),
            importHd('hd_builtin_pack.mjs'),
            importHd('hd_world_pack.mjs'),
          ]);
          const basePack = packMod.createRemasterPack();
          const entries = [
            ...fleetMod.buildBuiltinPackEntries(),
            ...worldMod.buildWorldPackEntries(),
          ].map((item) => ({
            relPath: item.relPath,
            file: new File([item.bytes], item.name + '.glb', { type: 'model/gltf-binary' }),
            size: item.bytes.byteLength,
          }));
          await basePack.loadEntries(entries);
          if (typeof createImageBitmap === 'function') {
            for (const name of basePack.getStats().modelNames) {
              for (const batch of basePack.getModelOverride(name)?.batches || []) {
                const tex = batch.embeddedTexture;
                if (!tex?.bytes) continue;
                tex.bitmap = await createImageBitmap(new Blob([tex.bytes], { type: tex.mimeType }));
                delete tex.bytes;
              }
            }
          }
          cutsceneMod = dirMod;
          cutsceneWorld = dirMod.createCutsceneWorld();
          cutscenePack = dirMod.createCutscenePack(basePack);
        } catch (err) {
          onLog(`HD 3D cutscene init warning: ${err}`);
        }
      })();
    }
    return false;
  }

  function exitCutsceneRenderer() {
    if (!rendererInCutscene) return;
    rendererInCutscene = false;
    cutsceneDirector = null;
    cutsceneKey = '';
    if (renderer) {
      renderer.setAssets(archive, pack);
      if (currentWorld) renderer.setWorld(currentWorld);
    }
  }

  function renderLoop(now) {
    if (destroyed) return;
    rafId = requestAnimationFrame(renderLoop);
    if (!enabled || viewMode === 'classic') {
      exitCutsceneRenderer();
      return;
    }

    const activeSmack = liveActiveSmack || '';
    const showMovie = syncHdMovie(activeSmack);
    if (showMovie) {
      exitCutsceneRenderer();
      applyVisibility(false, true);
      return;
    }

    // Live real-time 3D WebGPU animated cutscene remake (synced to GOG SMK audio!)
    if (activeSmack && paused) return;
    if (activeSmack && renderer && !pausePeek) {
      if (ensureCutsceneAssets()) {
        const key = activeSmack.toLowerCase();
        if (!rendererInCutscene || cutsceneKey !== key) {
          cutsceneKey = key;
          cutsceneDirector = cutsceneMod.createCutsceneDirector(activeSmack, { style: renderStyle });
          if (!rendererInCutscene) {
            rendererInCutscene = true;
            renderer.setAssets(null, cutscenePack);
            renderer.setWorld(cutsceneWorld);
          }
        }
        applyVisibility(true, false);
        if (renderer.isBusy?.()) return;
        const rect = stageEl.getBoundingClientRect();
        const cssW = Math.max(320, Math.round(rect.width || 960));
        const cssH = Math.max(180, Math.round(rect.height || 540));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        renderer.resize(cssW, cssH, dpr);
        const elapsedMs = cutsceneSimMs == null
          ? now - cutsceneStartWallMs : cutsceneSimMs - cutsceneStartSimMs;
        const tSec = Math.max(0, elapsedMs * 0.001);
        const shot = cutsceneDirector.sample(tSec);
        renderer.render(shot.scene, now, { ...shot.options, style: renderStyle === 'comic' ? 'comic' : 'cinema', split: false });
        const hdStats = renderer.getStats();
        if (hdHudCanvas) {
          if (hdHudCanvas.width !== hdStats.width) hdHudCanvas.width = hdStats.width;
          if (hdHudCanvas.height !== hdStats.height) hdHudCanvas.height = hdStats.height;
          const ctx = hdHudCanvas.getContext('2d');
          ctx.clearRect(0, 0, hdHudCanvas.width, hdHudCanvas.height);
          cutsceneDirector.renderOverlay(ctx, hdHudCanvas.width, hdHudCanvas.height, shot.overlay, tSec);
        }
        state.stats = hdStats;
        onStateChange({ ...state });
        return;
      }
      applyVisibility(false, false);
      return;
    }
    exitCutsceneRenderer();

    const canShow3d = Boolean(
      renderer && hud && interpolator &&
      latestScene?.active3d &&
      !pausePeek &&
      archiveReady
    );
    if (!canShow3d) {
      applyVisibility(false, false);
      return;
    }

    if (latestScene.missionPath && latestScene.missionPath !== loadedMissionPath) {
      ensureMissionLoaded(latestScene.missionPath);
    }

    if (state.mapOpen && (hudStyle === 'classic' || !currentWorld || loadedMissionPath !== latestScene.missionPath)) {
      applyVisibility(false, false);
      return;
    }
    applyVisibility(true, false);
    if (!state.mapOpen && renderer.isBusy?.()) return;
    const rect = stageEl.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width || 960));
    const cssH = Math.max(180, Math.round(rect.height || 540));
    const maxScale = Math.min(1920 / cssW, 1080 / cssH);
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 1.5, maxScale));
    // The single-player guest sleeps after presenting its atlas. Keep the
    // last 3D view underneath it without submitting any new GPU work.
    if (state.mapOpen) {
      hud.render({
        width: Math.round(cssW * dpr), height: Math.round(cssH * dpr),
        mode: viewMode, splitRatio, classicCanvas, scene: latestScene,
        mapWorld: currentWorld, hdStats: { renderStyle },
      });
      return;
    }
    renderer.resize(cssW, cssH, dpr);

    const sampled = interpolator.sample(now) || latestScene;
    renderer.render(sampled, now, {
      split: viewMode === 'split',
      style: renderStyle,
      fleetMode,
      builtin: fleetMode === 'sculpted' ? sculpted ?? scenery : scenery,
      lightingPreset,
      bloom: true,
      biome: true,
    });
    const hdStats = renderer.getStats();
    hud.render({
      width: hdStats.width,
      height: hdStats.height,
      mode: viewMode,
      splitRatio,
      classicCanvas,
      scene: sampled,
      getVehicleName: archive.getVehicleName,
      hdStats,
      packStats: state.packStats,
      hudStyle,
      toast: currentToast(now),
      gamepad: gamepadStatus,
    });
    state.stats = hdStats;
    onStateChange({ ...state });
  }

  async function setViewMode(nextMode) {
    if (!VIEW_MODES.includes(nextMode)) return;
    viewMode = nextMode;
    state.mode = viewMode;
    pausePeek = Boolean(latestScene?.gdiOverlay);
    syncButtons();
    if (viewMode === 'classic') {
      exitCutsceneRenderer();
      stopHdMovie();
      applyVisibility(false, false);
    } else {
      enabled = true;
      const ok = await ensureInitialized();
      if (ok) {
        void ensureBuiltin();
        if (fleetMode === 'sculpted') void ensureBuiltin(true);
      }
      if (ok && latestScene?.missionPath) ensureMissionLoaded(latestScene.missionPath);
      if (!rafId) rafId = requestAnimationFrame(renderLoop);
    }
    onStateChange({ ...state });
  }

  function cycleViewMode() {
    const idx = VIEW_MODES.indexOf(viewMode);
    return setViewMode(VIEW_MODES[(idx + 1) % VIEW_MODES.length]);
  }

  function setRenderStyle(next) {
    if (!RENDER_STYLES.includes(next)) return;
    if (state.backend === 'webgl2' && !CORE_STYLES.includes(next)) {
      showToast('STYLE · WEBGPU REQUIRED');
      return;
    }
    if (!CORE_STYLES.includes(next)) state.labsEnabled = true;
    renderStyle = state.renderStyle = next;
    showToast('STYLE · ' + STYLE_NAMES[next].toUpperCase());
    syncButtons();
    onStateChange({ ...state });
  }

  function cycleRenderStyle(direction = 1) {
    const styles = state.labsEnabled && state.backend !== 'webgl2' ? RENDER_STYLES : CORE_STYLES;
    setRenderStyle(styles[(styles.indexOf(renderStyle) + direction + styles.length) % styles.length]);
  }

  function setLabsEnabled(enabled) {
    state.labsEnabled = Boolean(enabled);
    try { localStorage.setItem('i76-labs', String(state.labsEnabled)); } catch {}
    if (!state.labsEnabled && !CORE_STYLES.includes(renderStyle)) return setRenderStyle('cinema');
    syncButtons();
    onStateChange({ ...state });
  }

  function setCameraMode(mode) {
    if (mode !== 'modern' && mode !== 'classic') return;
    state.cameraMode = mode;
    try { localStorage.setItem('i76-camera', mode); } catch {}
    renderer?.setCameraMode?.(mode);
    syncButtons();
    onStateChange({ ...state });
  }

  function cycleCameraMode() {
    setCameraMode(state.cameraMode === 'modern' ? 'classic' : 'modern');
  }

  function setLightingPreset(next) {
    if (!LIGHTING_PRESETS.includes(next)) return;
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
    const idx = HUD_STYLES.indexOf(hudStyle);
    hudStyle = HUD_STYLES[(idx + 1) % HUD_STYLES.length];
    state.hudStyle = hudStyle;
    syncButtons();
    onStateChange({ ...state });
  }

  async function rebuildActivePack() {
    await ensureInitialized();
    if (!pack) return state.packStats;
    pack.clear();
    if (customPackFiles.length) {
      await pack.loadEntries(customPackFiles);
    }
    state.packStats = pack.getStats();
    if (renderer && archive && !rendererInCutscene) renderer.setAssets(archive, pack);
    syncButtons();
    onStateChange({ ...state });
    return state.packStats;
  }

  // A late worker result cannot change the selected mode or replace a
  // custom asset. Only a sculpted selection starts the full fleet build.
  function ensureBuiltin(full = false) {
    async function load() {
      try {
        const mod = await importHd('hd_pack_loader.mjs');
        const entries = await (full ? mod.loadBuiltinSculptedPack() : mod.loadBuiltinScenery());
        if (destroyed) return;
        const catalog = mod.createRemasterPack();
        catalog.loadRawModelBuffers(entries);
        if (full) sculpted = catalog;
        else scenery = catalog;
        syncButtons();
      } catch (err) {
        if (full) loadingSculpted = null;
        else loadingScenery = null;
        onLog('Built-in HD generation failed: ' + err);
        if (full && fleetMode === 'sculpted') setFleetMode('enhanced');
      }
    }
    if (full) return loadingSculpted ??= load();
    return loadingScenery ??= load();
  }

  async function setFleetMode(next) {
    if (!FLEETS.includes(next)) return;
    fleetMode = state.fleetMode = next;
    state.builtinPack = next === 'sculpted';
    try { localStorage.setItem('i76-fleet', next); } catch {}
    showToast('FLEET · ' + (next === 'enhanced' ? 'ENHANCED STOCK' : next.toUpperCase()));
    syncButtons();
    onStateChange({ ...state });
    if (next === 'sculpted') {
      await ensureBuiltin(true);
      return sculpted?.getStats() ?? state.packStats;
    }
    return state.packStats;
  }

  function cycleFleetMode() {
    return setFleetMode(FLEETS[(FLEETS.indexOf(fleetMode) + 1) % FLEETS.length]);
  }

  function setBuiltinPack(enabled) {
    return setFleetMode(enabled ? 'sculpted' : 'stock');
  }

  function toggleBuiltinPack() {
    return setBuiltinPack(!state.builtinPack);
  }

  async function loadPackFiles(fileEntries) {
    await ensureInitialized();
    if (!pack) return state.packStats;
    customPackFiles = Array.from(fileEntries || []);
    const stats = await rebuildActivePack();
    const total = stats.models + stats.textures + stats.movies;
    if (total > 0) showToast(`HD PACK LOADED (${total})`, 'CUSTOM MODELS · TEXTURES · MOVIES');
    return stats;
  }

  function setPaused(p) {
    if (paused === p) return;
    paused = p;
    if (paused) {
      pausedAtMs = performance.now();
      if (activeMovieKey) hdMovieEl.pause();
    } else {
      cutsceneStartWallMs += performance.now() - pausedAtMs;
      if (activeMovieKey && !hdMovieEl.ended) hdMovieEl.play().catch(() => {});
    }
  }

  function setActiveSmack(name, timestampMs, wallMs = performance.now()) {
    const next = String(name || '');
    // Anchor before async asset initialization, including media-only yields.
    const wall = paused ? pausedAtMs : wallMs;
    if (next !== liveActiveSmack) {
      cutsceneStartWallMs = wall;
      cutsceneStartSimMs = null;
    }
    cutsceneSimMs = timestampMs;
    if (timestampMs != null && cutsceneStartSimMs == null) {
      cutsceneStartSimMs = timestampMs - (wall - cutsceneStartWallMs);
    }
    liveActiveSmack = next;
    if (!liveActiveSmack) {
      if (activeMovieKey) {
        stopHdMovie();
        if (viewMode === 'classic') applyVisibility(false, false);
      }
      if (rendererInCutscene) {
        exitCutsceneRenderer();
        if (!latestScene?.active3d) applyVisibility(false, false);
      }
    }
  }

  function onSceneFrame(scene, wallMs) {
    if (!scene) return;
    if (scene.missionGen && scene.missionGen !== lastMissionGen) {
      lastMissionGen = scene.missionGen;
      atlas?.reset();
      state.mapPending = 0;
      pausePeek = false;
      pausePeekFrames = 0;
      pauseResumeMoves = 0;
      lastEyeKey = '';
      interpolator?.reset?.();
    }
    state.mapOpen = Boolean(scene.active3d && !scene.gdiOverlay && !scene.activeSmack && scene.mapOpen);
    state.mapPending = state.mapOpen || !scene.active3d ? 0 : Math.max(0, state.mapPending - 1);
    if (!state.mapOpen && latestScene?.mapOpen) atlas?.close();
    latestScene = scene;
    setActiveSmack(scene.activeSmack, scene.timestampMs, wallMs);
    state.active3d = Boolean(scene.active3d);
    if (scene.missionPath) state.mission = scene.missionPath;
    if (scene.entities?.length) {
      const unique = new Set();
      for (const e of scene.entities) {
        if (e.asset) unique.add(e.asset.replace(/\.geo$/i, ''));
      }
      state.activeAssets = Array.from(unique).sort();
    } else {
      state.activeAssets = [];
    }
    // Show the classic 640x480 canvas automatically whenever the game draws a Win32 GDI
    // overlay (Spanner's Cafe pause receipt, Options, Graphic/Audio dialogs, debrief)
    // and snap right back to HD 3D on the first pure 3D frame after Resume.
    if (scene.active3d) {
      if (scene.gdiOverlay !== undefined) {
        pausePeek = Boolean(scene.gdiOverlay);
        if (pausePeek) applyVisibility(false, false);
      }
      lastEyeKey = scene.camera?.eye ? scene.camera.eye.map((v) => v.toFixed(3)).join(',') : '';
    } else {
      pausePeek = false;
      pausePeekFrames = 0;
      pauseResumeMoves = 0;
      lastEyeKey = '';
    }
    if (interpolator) interpolator.push(scene, wallMs);
    if (archiveReady && scene.missionPath && scene.missionPath !== loadedMissionPath) {
      ensureMissionLoaded(scene.missionPath);
    }
    // Check HD cutscene override even in Classic mode if user loaded a movie override!
    if (scene.activeSmack && pack?.getMovieOverrideUrl(scene.activeSmack)) {
      if (syncHdMovie(scene.activeSmack)) applyVisibility(false, true);
    } else if (activeMovieKey) {
      stopHdMovie();
      if (viewMode === 'classic') applyVisibility(false, false);
    }
    onStateChange({ ...state });
  }

  function onKeyDown(code) {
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

  // Interactive draggable vertical wipe divider in Split 97/HD mode!
  function handleSplitPointer(e, type) {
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
  function primeMap(e) {
    if (e.repeat || !state.active3d || state.mapOpen || pausePeek) return;
    if (e.code === 'KeyM' || e.code === window.playableState?.controls?.bindings?.map) state.mapPending = 4;
  }
  function zoomMap(e) {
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
  if (btnBuiltinPack) btnBuiltinPack.onclick = () => cycleFleetMode();
  if (btnHudStyle) btnHudStyle.onclick = () => cycleHudStyle();
  if (btnHdPack && inputHdPack) {
    btnHdPack.onclick = async () => {
      if (window.showDirectoryPicker) {
        try {
          const { readDirectoryHandle } = await import('./playable_intake.mjs');
          const handle = await window.showDirectoryPicker({ mode: 'read' });
          const entries = await readDirectoryHandle(handle);
          await loadPackFiles(entries);
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }
      inputHdPack.click();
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
    setBuiltinPack,
    toggleBuiltinPack,
    setHudStyle(next) {
      if (!HUD_STYLES.includes(next)) return;
      hudStyle = next;
      state.hudStyle = hudStyle;
      syncButtons();
      onStateChange({ ...state });
    },
    setSplitRatio(r) {
      splitRatio = Math.max(0.05, Math.min(0.95, Number(r) || 0.5));
      state.splitRatio = splitRatio;
    },
    setGamepadStatus(st) {
      const prev = gamepadStatus.connected;
      gamepadStatus = st || { connected: false, id: '', activeButtons: [] };
      if (gamepadStatus.connected && !prev) {
        showToast('CONTROLLER CONNECTED', (gamepadStatus.id || 'STANDARD GAMEPAD').slice(0, 38).toUpperCase());
      } else if (!gamepadStatus.connected && prev) {
        showToast('CONTROLLER DISCONNECTED', 'KEYBOARD & MOUSE ACTIVE');
      }
    },
    setMultiplayer(active, rttMs = 0) {
      mpActive = Boolean(active);
      mpRttMs = Math.max(0, Number(rttMs) || 0);
      interpolator?.setMultiplayer?.(mpActive, mpRttMs);
    },
    getNetSmoothStats() {
      return interpolator?.getStats?.() || null;
    },
    showToast,
    isPausePeek: () => pausePeek,
    getLatestScene: () => latestScene,
    loadPackFiles,
    getState: () => ({ ...state }),
    destroy() {
      destroyed = true;
      if (typeof window !== 'undefined') window.removeEventListener('keydown', primeMap);
      hdHudCanvas?.removeEventListener('wheel', zoomMap);
      if (rafId) cancelAnimationFrame(rafId);
      stopHdMovie();
      renderer?.destroy();
      scenery?.clear();
      sculpted?.clear();
      pack?.clear();
    },
  };
}
