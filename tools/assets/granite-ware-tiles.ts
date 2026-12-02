import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { clampByte, type PhotoMap, readMap, writePng } from "./photo-tiles";

/**
 * Bakes the granite ware's photo tiles (owner 2026-12-02: a photorealistic quarried block) from the ambientCG
 * CC0 set Granite006B (2K PNG) into `granite-ware-albedo.png` (sRGB) and `granite-ware-normal.png` (OpenGL).
 * The albedo is graded in linear light from the photo's orange-red towards pink-red; nothing is painted over it.
 *
 * Usage (from island-of-settlers-client):
 *   npx tsx tools/assets/granite-ware-tiles.ts <Granite006B 2K folder> <png output folder>
 * then, in island-of-settlers-asset-tools:
 *   npm run ktx2 -- <png folder>/granite-ware-albedo.png --tier medium --mode uastc --out <ktx folder>
 *   npm run ktx2 -- <png folder>/granite-ware-normal.png --tier medium --mode uastc --normal --out <ktx folder>
 *   (the same with --tier minimal, ETC1S albedo), renamed `granite-ware-<map>.high|minimal.ktx2`:
 * High 512², Minimal 256². Raw downloads and the PNGs never enter the repository.
 */
const SIZE = 1024;
const SET = "Granite006B_2K-PNG";
/** Linear-light gain per channel: the photo's feldspar reads orange-brown; pink-red granite needs more blue. */
const GRADE = [1.18, 1.02, 1.32] as const;

const toLinear = (byte: number) => {
  const value = byte / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const toDisplay = (linear: number) => {
  const value = Math.max(0, linear);
  return 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
};

const gradeAlbedo = (albedo: PhotoMap) => {
  const out = Buffer.alloc(SIZE * SIZE * 3);
  for (let pixel = 0; pixel < SIZE * SIZE; pixel += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      const linear = toLinear(albedo.data[pixel * albedo.channels + channel]!) * GRADE[channel]!;
      out[pixel * 3 + channel] = clampByte(toDisplay(linear));
    }
  }
  return out;
};

const [sources, output] = process.argv.slice(2);
if (!sources || !output) throw new Error("usage: granite-ware-tiles.ts <Granite006B 2K folder> <png output folder>");
mkdirSync(resolve(output), { recursive: true });
const [albedo, normal] = await Promise.all(["Color", "NormalGL"]
  .map(map => readMap(join(resolve(sources), `${SET}_${map}.png`), SIZE)));
await writePng(gradeAlbedo(albedo!), SIZE, 3, join(resolve(output), "granite-ware-albedo.png"));
await writePng(normal!.data, SIZE, 3, join(resolve(output), "granite-ware-normal.png"));
writeFileSync(resolve(import.meta.dirname, "../../assets/textures/wares/SOURCES.md"), [
  "# Ware photo tiles (CC0)",
  "",
  "Baked by `tools/assets/granite-ware-tiles.ts` (graded in linear light), compressed to KTX2 per tier",
  "(High 512², Minimal 256², full mip chains).",
  "",
  "- `granite-ware`: ambientCG Granite006B, 2K PNG (https://ambientcg.com/a/Granite006B),",
  "  CC0 1.0, downloaded 2026-12-02.",
  ""
].join("\n"));
