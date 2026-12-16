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

function measure(images: (MapTile | null | undefined | "")[]) {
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

export function deriveMissionLighting(world: Partial<RoadWorld> = {}, archive: I76Archive) {
  const source = world.sky ?? {};
  const { sky, list } = artwork(world, archive);
  const tile = (name: string | undefined) => name && archive?.loadTexture?.(name, world.paletteRgb);
  const dome = measure([tile(sky)]);
  const names = list && archive.getBytes(list);
  const horizonTiles = names ? new TextDecoder().decode(names).split(/[\s,\0]+/).filter(Boolean) : [];
  const ridge = measure([...new Set(horizonTiles)].map(tile));
  const average = dome?.rgb ?? source.zenithRgb ?? [0.08, 0.26, 0.46];
  const [zenithRgb, midSkyRgb, low] = dome?.bands ?? [average, average, average];
  // A dark silhouette is not a night sky. Weight the sky heavily and
  // never substitute the generic sand-coloured horizon on a night map.
  const light = (dome?.mean ?? luminance(average)) * 0.9 + (ridge?.mean ?? luminance(low)) * 0.1;
  const day = clamp((light - 0.025) / 0.135);
  const nightFactor = 1 - day * day * (3 - 2 * day);
  const sun = 1 - nightFactor;
  // WRLD's legacy horizon mean is sRGB, unlike its linear zenith.
  const sand = source.horizonRgb?.map(c => c ** 2.2) ?? [0.94, 0.71, 0.46];
  const haze = mix(low, mix(sand, [1, 0.7, 0.4], 0.55), sun * 0.48);
  const horizonRgb = mix(scale(haze, 1 + nightFactor), ridge?.rgb ?? haze, ridge ? 0.25 : 0);
  const cloudContrast = dome?.contrast ?? 0;
  const cloudTint = mix(
    scale(average, 1.5),
    [1, 0.92, 0.82],
    sun * (0.32 + Math.min(0.5, cloudContrast * 4)),
  );

  // The parser supplies a nominal daylight direction. Preserve its bearing,
  // lowering the key light as measured sky luminance falls.
  const [x, y, z] = source.sunDir ?? [-0.61, 0.62, -0.49];
  const bearing = Math.atan2(x, z);
  const elevation = 0.09 + sun * (Math.atan2(Math.max(0, y), Math.hypot(x, z)) - 0.09);
  const sunDir = [
    Math.sin(bearing) * Math.cos(elevation),
    Math.sin(elevation),
    Math.cos(bearing) * Math.cos(elevation),
  ];
  const sunColor = mix([0.55, 0.43, 0.98], source.sunRgb ?? [1, 0.91, 0.76], sun);
  const sunIntensity = 0.12 + sun * (0.88 + 0.24 * clamp(light));
  const groundAmbientRgb = mix([0.052, 0.036, 0.091], source.ambientRgb ?? [0.32, 0.33, 0.37], sun);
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
    cloudTint,
    cloudContrast,
    headlightBoost: 1 + 3.5 * nightFactor,
    // Legacy cameraBlock consumes pre-multiplied irradiance and fog distances.
    sunRgb: scale(sunColor, sunIntensity),
    ambientRgb: groundAmbientRgb,
    fogStart: source.fogStart ?? 70,
    fogEnd,
  };
}
