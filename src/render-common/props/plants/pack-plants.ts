import type { Random } from "../../../shared/world/rng";
import { createFern } from "./forest-plants";
import { createPackPlantMesh, type PackPlantStyle } from "./pack-plant-model";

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
