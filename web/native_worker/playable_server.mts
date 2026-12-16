import type { FileEntry } from '../../types/intake';
// Local COOP/COEP server for I76_PLAYABLE dist + user's local GOG assets,
// OR pure zero-asset static mode: playable_server.mts --static DIST [PORT]
// OR dev-assets static mode:      playable_server.mts --dev-assets DIST [PORT] [--nitro DIR] [--base DIR]
import http from 'node:http';
import path from 'node:path';
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { attachSignalServer } from '../../tools/net/signal_server.mts';
import { collectFilesFromList } from './playable_intake.mts';

const gzipAsync = promisify(gzip);
const COMPRESSIBLE_EXT = new Set([
  '.html', '.mjs', '.js', '.wasm', '.json', '.css',
  '.ter', '.msn', '.cbt', '.rac', '.cfg', '.def', '.txt', '.fnt', '.inf',
]);

const args = process.argv.slice(2);
const staticOnly = args[0] === '--static';
const devAssetsMode = args[0] === '--dev-assets';

let distArg = null;
let assetsArg = null;
let portArg = '8768';
const devGameDirs = new Map<string, string>();

if (devAssetsMode) {
  distArg = args[1] || null;
  let i = 2;
  if (args[i] && /^\d+$/.test(args[i])) {
    portArg = args[i++];
  }
  while (i < args.length) {
    const flag = args[i++];
    if ((flag === '--nitro' || flag === '--base') && args[i]) {
      devGameDirs.set(flag.slice(2), args[i++]);
    } else if (flag === '--port' && args[i]) {
      portArg = args[i++];
    } else {
      throw new Error(`unknown --dev-assets option: ${flag}`);
    }
  }
} else {
  distArg = staticOnly ? args[1] : args[0];
  assetsArg = staticOnly ? null : args[1];
  portArg = args[2] || '8768';
}

if (!distArg || (!staticOnly && !devAssetsMode && !assetsArg) || !/^\d+$/.test(portArg) || +portArg > 65535) {
  throw new Error(
    'usage: playable_server.mts DIST ASSETS [PORT]'
    + ' | playable_server.mts --static DIST [PORT]'
    + ' | playable_server.mts --dev-assets DIST [PORT] [--nitro DIR] [--base DIR]'
  );
}
const dist = await realpath(distArg);
const assets = assetsArg ? await realpath(assetsArg) : null;

async function walkDir(root: string, prefix = ''): Promise<FileEntry<{name: string, size: number, ver: string, relPath: string}>[]> {
  const out = [];
  const entries = await readdir(path.join(root, prefix), { withFileTypes: true });
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...await walkDir(root, rel));
    } else if (entry.isFile()) {
      const info = await stat(path.join(root, rel));
      const ver = `${info.size}-${Math.trunc(info.mtimeMs)}`;
      out.push({ relPath: rel, file: { name: entry.name, size: info.size, relPath: rel, ver }, size: info.size, ver });
    }
  }
  return out;
}

function encodeAssetUrl(game: string, relPath: string) {
  return `/dev-assets/${game}/` + relPath.split('/').map(encodeURIComponent).join('/');
}

const devRoots = new Map<string, string>();
const devManifest: {games: Array<{game: string, exeUrl: string, dllUrl: string} & Record<string, unknown>>} = { games: [] };
if (devAssetsMode) {
  for (const [gameKey, rawDir] of devGameDirs) {
    let dir;
    try {
      dir = await realpath(rawDir);
      const info = await stat(dir);
      if (!info.isDirectory()) continue;
    } catch {
      continue;
    }
    const entries = await walkDir(dir);
    const { packages } = collectFilesFromList(entries);
    const pkg = packages.find((p) => p.game === gameKey) || packages[0];
    if (!pkg) continue;
    const prefix = pkg.rootPrefix || '';
    const pkgRoot = prefix ? await realpath(path.join(dir, prefix)) : dir;
    devRoots.set(pkg.game, pkgRoot);
    const musicUrls: Record<number, string> = {};
    for (const [track, file] of pkg.musicFiles) {
      const rel = file.relPath ? file.relPath.slice(prefix.length) : `music/${file.name}`;
      musicUrls[track] = encodeAssetUrl(pkg.game, rel);
    }
    const exeRel = pkg.exeFile?.relPath ? pkg.exeFile.relPath.slice(prefix.length) : pkg.exeName;
    const dllRel = pkg.dllFile?.relPath ? pkg.dllFile.relPath.slice(prefix.length) : pkg.dllName;
    const exeUrl = encodeAssetUrl(pkg.game, exeRel);
    const dllUrl = encodeAssetUrl(pkg.game, dllRel);
    const preloadFiles = pkg.preloadFiles.map((row) => {
      const url = encodeAssetUrl(pkg.game, row.path);
      const ver = row.file?.ver || String(row.size);
      return { path: row.path, url, cacheKey: `${url}?v=${ver}`, size: row.size };
    });
    const lazyFiles = pkg.lazyFiles.map((row) => {
      const url = encodeAssetUrl(pkg.game, row.path);
      const ver = row.file?.ver || String(row.size);
      return { path: row.path, url, cacheKey: `${url}?v=${ver}`, size: row.size };
    });
    const preloadBytes = preloadFiles.reduce((acc, r) => acc + r.size, 0);
    const lazyBytes = lazyFiles.reduce((acc, r) => acc + r.size, 0);
    devManifest.games.push({
      game: pkg.game,
      label: pkg.label,
      exeName: pkg.exeName,
      dllName: pkg.dllName,
      exeUrl,
      dllUrl,
      exeSize: pkg.exeFile?.size || 0,
      dllSize: pkg.dllFile?.size || 0,
      exeCacheKey: `${exeUrl}?v=${pkg.exeFile?.ver || pkg.exeFile?.size || 0}`,
      dllCacheKey: `${dllUrl}?v=${pkg.dllFile?.ver || pkg.dllFile?.size || 0}`,
      preloadFiles,
      lazyFiles,
      remasterFiles: [],
      musicUrls,
      musicTracks: pkg.musicTracks,
      preloadBytes,
      lazyBytes,
    });
  }
}

const DEV_BOOTSTRAP_JS = `// Dev-server quick-launch helper (injected only in --dev-assets mode).
const drop = window.playableDrop;
const picker = document.getElementById('game-picker');
const notice = document.getElementById('notice');
if (drop && picker) {
  const params = new URLSearchParams(location.search);
  const autoGame = (params.get('game') || '').toLowerCase();
  const includeMovies = params.get('movies') === '1';
  const chooseDev = (pkg) => drop.choose({ ...pkg, skipRemoteMovies: !includeMovies });
  const clearGameAndReload = () => {
    const next = new URL(location.href);
    next.searchParams.delete('game');
    location.href = next.toString();
  };
  const btnChange = document.getElementById('btn-change-game');
  if (btnChange) btnChange.onclick = clearGameAndReload;

  try {
    const res = await fetch('/dev-assets/manifest.json', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw Error('HTTP ' + res.status);
    const { games = [] } = await res.json();
    if (games.length) {
      const renderDevChoices = (keepNotice = false) => {
        if (!keepNotice) notice.textContent = 'Choose a game or drop a local GOG folder above.';
        picker.replaceChildren();
        for (const pkg of games) {
          const card = document.createElement('button');
          card.type = 'button';
          card.dataset.devGame = pkg.game;
          const detail = document.createElement('small');
          const mb = (pkg.preloadBytes / 1e6).toFixed(0);
          detail.textContent = \`Dev server · \${mb} MB preload · \${pkg.musicTracks} MP3 tracks · skips FMVs unless ?movies=1\`;
          card.append(\`Play \${pkg.label}\`, detail);
          card.onclick = () => chooseDev(pkg);
          picker.append(card);
        }
      };
      drop.setFallbackChoices?.(renderDevChoices);
      if (!drop.revision) {
        const autoPkg = autoGame && games.find(g => g.game === autoGame);
        renderDevChoices(false);
        if (autoPkg) chooseDev(autoPkg);
      }
    }
  } catch (err) {
    if (!drop.revision) notice.textContent = 'Dev assets unavailable. Open a local folder or reload to retry.';
  }
}
`;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.css': 'text/css; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); res.end(); return; }
    const route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);

    if (devAssetsMode && route === '/dev-assets/manifest.json') {
      const body = Buffer.from(JSON.stringify(devManifest), 'utf8');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Length', String(body.length));
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(body);
      return;
    }

    if (devAssetsMode && route === '/__dev_assets.mjs') {
      const body = Buffer.from(DEV_BOOTSTRAP_JS, 'utf8');
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Content-Length', String(body.length));
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(body);
      return;
    }

    const isDevAsset = devAssetsMode && route.startsWith('/dev-assets/');
    const isAsset = !staticOnly && !devAssetsMode && route.startsWith('/assets/');
    if ((staticOnly || devAssetsMode) && route.startsWith('/assets/')) {
      throw new Error('no assets route in static mode');
    }

    let root: string | undefined = dist;
    let rel = '';
    if (isDevAsset) {
      const rest = route.slice('/dev-assets/'.length);
      const slash = rest.indexOf('/');
      if (slash <= 0) throw new Error('bad dev asset path');
      const gameKey = rest.slice(0, slash);
      root = devRoots.get(gameKey);
      if (!root) throw new Error('unknown dev game');
      rel = rest.slice(slash + 1);
    } else if (isAsset) {
      if (!assets) throw Error('missing asset root');
      root = assets;
      rel = route.slice(8);
    } else {
      const defaultIndex = (staticOnly || devAssetsMode) ? 'index.html' : 'playable.html';
      rel = route === '/' ? defaultIndex : route.slice(1);
    }

    if (!rel || rel.includes('\\') || rel.split('/').some((p) => p === '..' || p === '.') || path.isAbsolute(rel)) {
      throw new Error('bad path');
    }
    const full = await realpath(path.resolve(root, rel));
    if (!full.startsWith(root + path.sep)) throw new Error('escape');
    const info = await stat(full);
    if (!info.isFile()) throw new Error('not file');
    const ext = path.extname(full).toLowerCase();
    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
    res.setHeader('Accept-Ranges', 'bytes');

    if (devAssetsMode && !isDevAsset && (route === '/' || route === '/index.html')) {
      const html = (await readFile(full, 'utf8')).replace(
        '</body>',
        '<script type="module" src="/__dev_assets.mjs"></script>\n</body>'
      );
      const body = Buffer.from(html, 'utf8');
      res.setHeader('Content-Length', String(body.length));
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(body);
      return;
    }

    if (isDevAsset) {
      const etag = `"${info.size}-${Math.trunc(info.mtimeMs)}"`;
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag && !req.headers.range) {
        res.writeHead(304);
        res.end();
        return;
      }
    }

    const range = req.headers.range;
    if (range && info.size > 0) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m) {
        res.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
        res.end();
        return;
      }
      let start = m[1] ? Number(m[1]) : 0;
      let end = m[2] ? Number(m[2]) : info.size - 1;
      if (!m[1] && m[2]) {
        start = Math.max(0, info.size - Number(m[2]));
        end = info.size - 1;
      }
      if (start >= info.size || end >= info.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
        res.end();
        return;
      }
      const len = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${info.size}`,
        'Content-Length': String(len),
      });
      if (req.method === 'HEAD') { res.end(); return; }
      const fh = await open(full, 'r');
      try {
        const buf = Buffer.allocUnsafe(len);
        const { bytesRead } = await fh.read(buf, 0, len, start);
        res.end(buf.subarray(0, bytesRead));
      } finally {
        await fh.close();
      }
      return;
    }

    const acceptGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
    const data = await readFile(full);
    if (acceptGzip && COMPRESSIBLE_EXT.has(ext) && data.length >= 512) {
      const zipped = await gzipAsync(data, { level: 6 });
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', String(zipped.length));
      if (req.method === 'HEAD') { res.end(); return; }
      res.end(zipped);
      return;
    }
    res.setHeader('Content-Length', String(data.length));
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end();
  }
});

attachSignalServer(server, { path: '/signal', allowRelay: true });

server.listen(+portArg, '127.0.0.1', () => {
  const gamesSummary = devAssetsMode
    ? ` [dev-assets: ${devManifest.games.map((g) => g.game).join(', ') || 'none'}]`
    : '';
  console.log(`I76_PLAYABLE ready at http://127.0.0.1:${server.address().port}/${gamesSummary} (WebRTC room signaling on /signal, Ctrl-C to stop)`);
});
