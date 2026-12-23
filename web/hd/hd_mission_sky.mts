import type { MapTile, RoadWorld, I76Archive } from '../../types/hd';
// Sample once at setWorld. The same indexed cloud tile can be a daylight
// sky or a night sky depending on the active ACT. All output RGB is linear.
const linear = Array.from({ length: 256 }, (_, i) => (i / 255) ** 2.2);
const luminance = ([r, g, b]: number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const scale = (rgb: number[], k: number) => rgb.map((c) => c * k);
const mix = (a: number[], b: number[], t: number) => a.map((c, i) => c + (b[i] - c) * t);

// parseMission currently retains the palette and mean colours, but not
// the two WRLD filenames. Walk only bounded BWD2 chunks, including WDEF.
function artwork(world: Partial<RoadWorld>, archive: I76Archive): { sky?: string, list?: string } {
  const bytes = world.missionPath && archive?.getBytes?.(world.missionPath);
  if (!bytes || bytes.length < 8) return {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const decoder = new TextDecoder();
  const field = (p: number, n: number) =>
    decoder
      .decode(bytes.subarray(p, p + n))
      .split('\0')[0]
      .trim();
  function find(p: number, end: number, nested = false): { sky: string, list: string } | undefined {
    while (p + 8 <= end) {
      const tag = field(p, 4),
        size = view.getUint32(p + 4, true);
      if (size < 8 || p + size > end || tag === 'EXIT') break;
      if (tag === 'WRLD' && size >= 155) {
        return { sky: field(p + 90, 13), list: field(p + 142, 13) };
      }
      if (!nested && tag === 'WDEF') {
        const result = find(p + 8, p + size, true);
        if (result) return result;
      }
      p += size;
    }
  }
  return find(8, bytes.length) ?? find(28, bytes.length) ?? {};
}

// Zero for a gray, one from a fifth of full saturation.
export function chroma(rgb: number[]) {
  const max = Math.max(...rgb);
  return max > 0 ? clamp(5 * (max - Math.min(...rgb)) / max) : 0;
}
export function measure(images: (MapTile | null | undefined | "")[]) {
  const bands = Array.from({ length: 3 }, () => [0, 0, 0, 0]);
  let sum = 0,
    squares = 0,
    count = 0;
  for (const image of images) {
    if (!image || !image.rgba) continue;
    const { rgba, width, height } = image;
    for (let y = 0; y < height; y++) {
      const band = bands[Math.floor((3 * y) / height)];
      for (let i = y * width * 4; i < (y + 1) * width * 4; i += 4) {
        if (!rgba[i + 3]) continue;
        const r = linear[rgba[i]],
          g = linear[rgba[i + 1]],
          b = linear[rgba[i + 2]];
        band[0] += r;
        band[1] += g;
        band[2] += b;
        band[3]++;
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        sum += l;
        squares += l * l;
        count++;
      }
    }
  }
  if (!count) return null;
  const mean = sum / count;
  const rgb = [0, 1, 2].map((i) => bands.reduce((s, row) => s + row[i], 0) / count);
  return {
    rgb,
    mean,
    contrast: Math.sqrt(Math.max(0, squares / count - mean * mean)),
    bands: bands.map((row) => (row[3] ? scale(row.slice(0, 3), 1 / row[3]) : rgb)),
  };
}

// A mean over the cloud tile muddies both colors: indigo and orange make red.
// Clear sky is its darkest two fifths and cloud its brightest fifth.
function skyColors(image: MapTile | null | undefined | "") {
  const texels: number[][] = [];
  for (let i = 0; image && i < image.rgba.length; i += 4)
    if (image.rgba[i + 3]) texels.push([0, 1, 2].map((c) => linear[image.rgba[i + c]]));
  if (!texels.length) return null;
  texels.sort((a, b) => luminance(a) - luminance(b));
  const mean = (part: number[][]) => [0, 1, 2].map((c) => part.reduce((sum, rgb) => sum + rgb[c], 0) / part.length);
  return { clear: mean(texels.slice(0, Math.ceil(texels.length * 0.4))), cloud: mean(texels.slice(Math.floor(texels.length * 0.8))) };
}

// Sixteen authored tiles form a full turn of distant hills, starting at +Z and
// turning toward +X. The first texel row is the foot. Join them into one strip.
export function missionHorizon(world: Partial<RoadWorld> = {}, archive: I76Archive): MapTile | null {
  const { list } = artwork(world, archive);
  const bytes = list && archive.getBytes(list);
  const names = bytes ? new TextDecoder().decode(bytes).split(/[\s,\0]+/).filter(Boolean).slice(0, 16) : [];
  const tiles = names.map((name) => archive.loadTexture(name, world.paletteRgb));
  const size = tiles[0]?.width;
  // Like the game, show no hills at all unless every tile loads.
  if (!size || tiles.length < 16 || tiles.some((t) => t?.width !== size || t.height !== size)) return null;
  const width = size * tiles.length, rgba = new Uint8Array(width * size * 4);
  tiles.forEach((tile, i) => {
    for (let y = 0; y < size; y++) {
      const row = (y * width + i * size) * 4;
      rgba.set(tile!.rgba.subarray(y * size * 4, (y + 1) * size * 4), row);
      // Carry the ridge color upward so filtering cannot fringe the outline.
      if (y) for (let p = row; p < row + size * 4; p += 4)
        if (!rgba[p + 3]) rgba.copyWithin(p, p - width * 4, p - width * 4 + 3);
    }
  });
  return { width, height: size, rgba };
}

export function deriveMissionLighting(world: Partial<RoadWorld> = {}, archive: I76Archive) {
  const source = world.sky ?? {};
  const { sky, list } = artwork(world, archive);
  const tile = (name: string | undefined) => name && archive?.loadTexture?.(name, world.paletteRgb);
  const dome = measure([tile(sky)]);
  const names = list && archive.getBytes(list);
  const horizonTiles = names ? new TextDecoder().decode(names).split(/[\s,\0]+/).filter(Boolean) : [];
  const ridge = measure([...new Set(horizonTiles)].map(tile));
  const average = dome?.rgb ?? source.zenithRgb ?? [0.08, 0.26, 0.46];
  const [, midSkyRgb, low] = dome?.bands ?? [average, average, average];
  const colors = skyColors(tile(sky));
  const zenithRgb = colors?.clear ?? average;
  // A dark silhouette is not a night sky. Weight the sky heavily and
  // never substitute the generic sand-coloured horizon on a night map.
  const light = (dome?.mean ?? luminance(average)) * 0.9 + (ridge?.mean ?? luminance(low)) * 0.1;
  const day = clamp((light - 0.025) / 0.135);
  const dusk = 1 - day * day * (3 - 2 * day);
  // A dark sky with the sun still up is a sunset: no stars and no moon.
  const nightFactor = source.moon == null ? dusk : source.moon ? 1 : Math.min(dusk, 0.45);
  const sun = 1 - nightFactor;
  // WRLD's legacy horizon mean is sRGB, unlike its linear zenith.
  const sand = source.horizonRgb?.map(c => c ** 2.2) ?? [0.94, 0.71, 0.46];
  // Overcast maps and the black-and-white flashback have no golden light.
  const warmth = sun * chroma(zenithRgb);
  const haze = mix(low, mix(sand, [1, 0.7, 0.4], 0.55), warmth * 0.48);
  const horizonRgb = mix(scale(haze, 1 + nightFactor), ridge?.rgb ?? haze, ridge ? 0.25 : 0);
  const cloudContrast = dome?.contrast ?? 0;
  const [x, y, z] = source.sunDir ?? [-0.61, 0.62, -0.49];
  const length = Math.hypot(x, y, z) || 1;
  const sunDir = [x / length, y / length, z / length];
  const sunColor = mix([0.55, 0.43, 0.98], mix([0.9, 0.9, 0.9], source.sunRgb ?? [1, 0.91, 0.76], chroma(zenithRgb)), sun);
  // Level ground catches little of a low sun. Raise its beam so that evening
  // missions stay readable without moving it away from the authored angle.
  const slant = clamp((0.6 - sunDir[1]) / 0.4);
  const sunIntensity = 0.24 - 0.12 * sun + sun * (0.88 + 0.24 * clamp(light)) * (1 + 0.6 * slant);
  const groundAmbientRgb = mix([0.11, 0.085, 0.16], source.ambientRgb ?? [0.32, 0.33, 0.37], sun);
  const ambientIntensity = luminance(groundAmbientRgb);
  const fogColor = mix(horizonRgb, midSkyRgb, 0.18);
  const fogEnd = (source.fogEnd ?? 1600) * (1 - nightFactor * 0.42);
  return {
    zenithRgb,
    midSkyRgb,
    horizonRgb,
    groundAmbientRgb,
    sunDir,
    sunColor,
    sunIntensity,
    ambientIntensity,
    fogColor,
    fogDensity: 1 / fogEnd,
    nightFactor,
    groundRgb: measure([world.terrainTexRgba])?.rgb,
    cloudRgb: colors?.cloud,
    cloudContrast,
    headlightBoost: 1 + (source.moon ? 20 : 3.5) * nightFactor,
    // Legacy cameraBlock consumes pre-multiplied irradiance and fog distances.
    sunRgb: scale(sunColor, sunIntensity),
    ambientRgb: groundAmbientRgb,
    fogStart: source.fogStart ?? 70,
    fogEnd,
  };
}
