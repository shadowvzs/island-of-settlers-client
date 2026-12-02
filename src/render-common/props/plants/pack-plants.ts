import type { Random } from "../../../shared/world/rng";
import { createFern } from "./forest-plants";
import { createPackMinimalMesh, createPackPlantMesh, type PackPlantStyle } from "./pack-plant-model";

/** Procedural fern shapes kept as the untextured stand-in (the three original world variants). */
const PROCEDURAL_FERN_VARIANTS = 3;

/**
 * Pack fern heights (cells) by variant, about 0.6 cells per source metre: three upright clumps
 * and one low, spreading fern (variant 2).
 */
const FERN_HEIGHTS = [0.39, 0.48, 0.2, 0.5] as const;

const getFernStyle = (variant: number): PackPlantStyle => ({
  flex: 0.45,
  flutter: 0.6,
  height: FERN_HEIGHTS[variant % FERN_HEIGHTS.length]!,
  shade: { floor: 0.5, reach: 0.2 }
});

/**
 * World fern: the pack fern cards on High (alpha-tested fronds, every variant its own pack fern);
 * the procedural fern of the same seed as the untextured stand-in (Minimal, far impostors).
 */
export const createWorldFern = (random: Random, variant: number) => {
  const standIn = createFern(random, variant % PROCEDURAL_FERN_VARIANTS);
  return createPackPlantMesh("fern", variant, random, getFernStyle(variant), standIn);
};

/**
 * Taro heights (cells) by variant: a tall clump of arrow leaves on long petioles, a medium clump
 * and a young plant (variant 2), roughly 0.9, 0.7 and 0.45 m at the settlers' scale.
 */
const TARO_HEIGHTS = [0.6, 0.48, 0.3] as const;

const getTaroStyle = (variant: number): PackPlantStyle => ({
  flex: 0.3,
  flutter: 0.45,
  height: TARO_HEIGHTS[variant % TARO_HEIGHTS.length]!,
  shade: { floor: 0.55, reach: 0.2 }
});

/** Taro / elephant ear: textured pack clump on High, its vertex coloured Minimal level elsewhere. */
export const createWorldTaro = (random: Random, variant: number) =>
  createPackPlantMesh("taro", variant, random, getTaroStyle(variant));

/** Broadleaf herb heights (cells) by variant: a tall and a low clump, about 0.55 and 0.4 m. */
const HERB_HEIGHTS = [0.36, 0.27] as const;
/** The jungle cover's herb copies: grass-height clumps, about a third of a metre. */
const COVER_HERB_HEIGHTS = [0.22, 0.18] as const;

const getHerbStyle = (height: number): PackPlantStyle => ({
  flex: 0.35,
  flutter: 0.55,
  height,
  shade: { floor: 0.55, reach: 0.2 }
});

/** Broadleaf herb: textured pack clump on High, its vertex coloured Minimal level elsewhere. */
export const createWorldHerb = (random: Random, variant: number) =>
  createPackPlantMesh("herb", variant, random, getHerbStyle(HERB_HEIGHTS[variant % HERB_HEIGHTS.length]!));

/**
 * The broadleaf herb as jungle field cover: its untextured Minimal level only (the cover is drawn
 * at grass density with the field-cover material, which samples no pack atlas).
 */
export const createCoverHerb = (random: Random, variant: number) =>
  createPackMinimalMesh("herb", variant, random,
    getHerbStyle(COVER_HERB_HEIGHTS[variant % COVER_HERB_HEIGHTS.length]!));
