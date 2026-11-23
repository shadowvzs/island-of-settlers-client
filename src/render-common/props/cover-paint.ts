import type { CellRegion } from "../../shared/world/grid-geometry";
import { forEachRegionCell } from "../../shared/world/grid-geometry";
import type { WorldData } from "../../shared/world/world-data";
import { COVER } from "./prop-mesh-layout";

/**
 * Map-editor painted grass (one byte per cell, `WorldData.coverPaint`): 0 keeps the island's own
 * biome mix, the low nibble forces one cover kind. The high nibble is the painted density 1..15;
 * 0 is the legacy/default density. Values are independent of the runtime kind bytes so the
 * append-only COVER table never changes a saved map.
 */
const PAINTED_COVER_KINDS: readonly number[] = [
  COVER.savannaGrass,
  COVER.jungleGrass,
  COVER.forestGrass,
  COVER.shortGrass,
  COVER.tallGrass,
  COVER.dryTuft,
  COVER.seedGrass,
  COVER.clover,
  COVER.fieldWeed,
  COVER.yellowFlower,
  COVER.whiteFlower,
  COVER.pinkFlower,
  COVER.thistle
];

const KIND_MASK = 0x0f;
const LEGACY_DENSITY_MAX = 0x0f;
const DENSITY_SHIFT = 4;
/** Low-nibble sentinel for a map-authored grass-free brush area. */
const SUPPRESSED_COVER_KIND = 0x0f;
export const MIN_PAINTED_COVER_DENSITY = 1;
/** Authored density per cell; the separate map layer keeps values above the legacy nibble. */
export const MAX_PAINTED_COVER_DENSITY = 50;
/** Old maps have no density nibble; three samples is the historical painted patch. */
export const DEFAULT_PAINTED_COVER_DENSITY = 3;

export const getPaintedCoverValue = (kind: number) => PAINTED_COVER_KINDS.indexOf(kind) + 1;

export const getPaintedCoverKind = (world: WorldData, cell: number) => {
  const value = world.coverPaint?.[cell] ?? 0;
  const kindValue = value & KIND_MASK;
  if (kindValue <= 0) return null;
  return PAINTED_COVER_KINDS[kindValue - 1] ?? null;
};

/** Density of a painted cell, clamped to 1..50 (a damaged byte never multiplies the tufts). */
export const getPaintedCoverDensity = (world: WorldData, cell: number) => {
  const value = world.coverPaint?.[cell] ?? 0;
  if (value === 0 || (value & KIND_MASK) === SUPPRESSED_COVER_KIND) return 0;
  const density = world.coverDensity?.[cell] || (value >> DENSITY_SHIFT) || DEFAULT_PAINTED_COVER_DENSITY;
  return Math.min(MAX_PAINTED_COVER_DENSITY, density);
};

/** True where the map author has explicitly cleared every kind of cover. */
export const isCoverSuppressed = (world: WorldData, cell: number) =>
  ((world.coverPaint?.[cell] ?? 0) & KIND_MASK) === SUPPRESSED_COVER_KIND;

const ensureCoverPaint = (world: WorldData) => {
  world.coverPaint ??= new Uint8Array(world.cellsX * world.cellsZ);
  return world.coverPaint;
};

const ensureCoverDensity = (world: WorldData) => {
  world.coverDensity ??= new Uint8Array(world.cellsX * world.cellsZ);
  return world.coverDensity;
};

/** Paints one kind into the accepted cells; returns how many cells changed. */
export const paintCoverCells = (
  world: WorldData, cells: Iterable<number>, kind: number, density = 0
) => {
  const kindValue = getPaintedCoverValue(kind);
  if (kindValue === 0) return 0;
  const authoredDensity = density > 0
    ? Math.max(MIN_PAINTED_COVER_DENSITY, Math.min(MAX_PAINTED_COVER_DENSITY, Math.round(density)))
    : 0;
  // Keep the low/high nibble byte readable by older builds; the density layer keeps the full value.
  const value = (Math.min(LEGACY_DENSITY_MAX, authoredDensity) << DENSITY_SHIFT) | kindValue;
  const paint = ensureCoverPaint(world);
  const densities = ensureCoverDensity(world);
  let changed = 0;
  for (const cell of cells) {
    if (paint[cell] === value && densities[cell] === authoredDensity) continue;
    paint[cell] = value;
    densities[cell] = authoredDensity;
    changed += 1;
  }
  return changed;
};

/** Removes all cover (natural and painted) under a brush; returns how many cells changed. */
export const suppressCoverRegion = (world: WorldData, region: CellRegion) => {
  const paint = ensureCoverPaint(world);
  const densities = ensureCoverDensity(world);
  let changed = 0;
  forEachRegionCell(world, region, (cell) => {
    if (paint[cell] === SUPPRESSED_COVER_KIND && densities[cell] === 0) return;
    paint[cell] = SUPPRESSED_COVER_KIND;
    densities[cell] = 0;
    changed += 1;
  });
  return changed;
};

/** Clears the painted grass of a region; returns how many cells changed. */
export const clearCoverPaintRegion = (world: WorldData, region: CellRegion) => {
  const paint = world.coverPaint;
  if (!paint) return 0;
  const densities = world.coverDensity;
  let changed = 0;
  forEachRegionCell(world, region, (cell) => {
    const density = densities?.[cell] ?? 0;
    if (paint[cell] === 0 && density === 0) return;
    paint[cell] = 0;
    if (densities) densities[cell] = 0;
    changed += 1;
  });
  return changed;
};
