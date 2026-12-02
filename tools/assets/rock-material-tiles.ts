import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import manifest from "../../assets/textures/rocks/rock-materials.json";
import { clampByte, type PhotoMap, readMap, writePng } from "./photo-tiles";

/**
 * Bakes the rock material tiles (terrain tiers plan v2, Q19) from Poly Haven CC0 sets into two RGBA maps per
 * material, then the KTX2 step compresses them per quality tier:
 * - `<id>-albedo.png`: display colour (exposure `gain` in linear light, `saturation` lift), A = height;
 * - `<id>-surface.png`: R normal x, G normal y (OpenGL, y up), B ambient occlusion, A roughness.
 *
 * Usage (from island-of-settlers-client):
 *   npx tsx tools/assets/rock-material-tiles.ts <sources folder> <png output folder>
 * The sources folder holds one sub-folder per Poly Haven set as downloaded (1k PNG: `<set>_diff_1k.png`,
 * `_nor_gl_1k.png`, `_arm_1k.png`, `_disp_1k.png`). Raw downloads and the PNGs never enter the repository; then
 *   npm run ktx2 -- <png folder>/*-albedo.png --tier high --mode uastc --out <ktx folder>
 *   npm run ktx2 -- <png folder>/*-albedo.png --tier medium --out <ktx folder>
 *   npm run ktx2 -- <png folder>/*-surface.png --linear --mode uastc --tier high|medium --out <ktx folder>
 * (in island-of-settlers-asset-tools). The game's Minimal tier is the 512² `medium` output renamed to
 * `<id>-<map>.minimal.ktx2` (owner 2026-12-02: photo rock stays sharp up close on Minimal too).
 */
const SIZE = 1024;

interface RockMaterialSource {
  gain: number;
  id: string;
  saturation: number;
  set: string;
}

const toLinear = (byte: number) => {
  const value = byte / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const toDisplay = (linear: number) => {
  const value = Math.max(0, linear);
  return 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
};

/** Exposure and saturation in linear light (the comparison sheet's grade), height in alpha. */
const gradeAlbedo = (albedo: PhotoMap, height: PhotoMap, source: RockMaterialSource) => {
  const out = Buffer.alloc(SIZE * SIZE * 4);
  for (let pixel = 0; pixel < SIZE * SIZE; pixel += 1) {
    const rgb = [0, 1, 2].map(channel => toLinear(albedo.data[pixel * albedo.channels + channel]!) * source.gain);
    const luminance = 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;
    for (let channel = 0; channel < 3; channel += 1) {
      out[pixel * 4 + channel] = clampByte(toDisplay(luminance + (rgb[channel]! - luminance) * source.saturation));
    }
    out[pixel * 4 + 3] = height.data[pixel * height.channels]!;
  }
  return out;
};

const packSurface = (normal: PhotoMap, arm: PhotoMap) => {
  const out = Buffer.alloc(SIZE * SIZE * 4);
  for (let pixel = 0; pixel < SIZE * SIZE; pixel += 1) {
    out[pixel * 4] = normal.data[pixel * normal.channels]!;
    out[pixel * 4 + 1] = normal.data[pixel * normal.channels + 1]!;
    out[pixel * 4 + 2] = arm.data[pixel * arm.channels]!;
    out[pixel * 4 + 3] = arm.data[pixel * arm.channels + 1]!;
  }
  return out;
};

const bake = async (sources: string, output: string, source: RockMaterialSource) => {
  const file = (suffix: string) => join(sources, source.set, `${source.set}_${suffix}_1k.png`);
  const [albedo, height, normal, arm] = await Promise.all(
    ["diff", "disp", "nor_gl", "arm"].map(suffix => readMap(file(suffix), SIZE)));
  await writePng(gradeAlbedo(albedo!, height!, source), SIZE, 4, join(output, `${source.id}-albedo.png`));
  await writePng(packSurface(normal!, arm!), SIZE, 4, join(output, `${source.id}-surface.png`));
  console.log(`${source.id}: ${source.set}`);
};

const [sources, output] = process.argv.slice(2);
if (!sources || !output) throw new Error("usage: rock-material-tiles.ts <sources folder> <png output folder>");
mkdirSync(resolve(output), { recursive: true });
for (const source of manifest.materials) await bake(resolve(sources), resolve(output), source);
writeFileSync(resolve(import.meta.dirname, "../../assets/textures/rocks/SOURCES.md"), [
  "# Rock material tiles (CC0)",
  "",
  "Baked by `tools/assets/rock-material-tiles.ts` (1024², graded in linear light), compressed to KTX2 per tier.",
  "Sources, all Poly Haven, CC0 1.0 (downloaded 2026-12-02):",
  "",
  ...manifest.materials.map(({ id, set }) => `- \`${id}\`: Poly Haven ${set} (https://polyhaven.com/a/${set})`),
  ""
].join("\n"));
