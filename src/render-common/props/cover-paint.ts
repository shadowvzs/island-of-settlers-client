import { coverPlantEntries, type PropCoverData } from "@shared/catalog";

import type { CellRegion } from "../../shared/world/grid-geometry";
import { forEachRegionCell } from "../../shared/world/grid-geometry";
import type { WorldData } from "../../shared/world/world-data";

/**
 * Map-editor painted grass, two cell layers: `WorldData.coverPaint` holds the cover plant's catalog paint
 * byte (`prop.cover.paintValue`; 0 keeps the island's own biome mix, 255 marks an authored grass-free
 * cell) and `WorldData.coverDensity` the painted tufts per cell. The paint byte is catalog data, so a new
 * paintable plant needs only its catalog entry, and reordering the editor never changes a saved map.
 */
const SUPPRESSED_COVER = 255;
export const MIN_PAINTED_COVER_DENSITY = 1;
export const MAX_PAINTED_COVER_DENSITY = 50;
/** Tufts of a painted cell without a stored density (a stroke painted with the default). */
export const DEFAULT_PAINTED_COVER_DENSITY = 3;

const KIND_BY_PAINT_VALUE = new Map<number, number>();
const PAINT_VALUE_BY_KIND = new Map<number, number>();
const COVER_BY_KIND = new Map<number, PropCoverData>();
for (const entry of coverPlantEntries()) {
  KIND_BY_PAINT_VALUE.set(entry.prop.cover.paintValue, entry.code);
  PAINT_VALUE_BY_KIND.set(entry.code, entry.prop.cover.paintValue);
  COVER_BY_KIND.set(entry.code, entry.prop.cover);
}

/** Field model scale of a cover kind over its authored mesh (catalog `fieldScale`, default 1). */
export const getCoverFieldScale = (kind: number) => COVER_BY_KIND.get(kind)?.fieldScale ?? 1;

/** Scale of a painted tuft: the field scale times the catalog `paintedScale`. */
export const getPaintedCoverScale = (kind: number) =>
  getCoverFieldScale(kind) * (COVER_BY_KIND.get(kind)?.paintedScale ?? 1);

/** Most painted tufts per cell of a kind (catalog `maxPaintedDensity`, else the editor maximum). */
export const getMaxPaintedCoverDensity = (kind: number) =>
  COVER_BY_KIND.get(kind)?.maxPaintedDensity ?? MAX_PAINTED_COVER_DENSITY;

/** The paint byte of a cover kind; 0 when the catalog does not offer it for painting. */
export const getPaintedCoverValue = (kind: number) => PAINT_VALUE_BY_KIND.get(kind) ?? 0;

export const getPaintedCoverKind = (world: WorldData, cell: number) =>
  KIND_BY_PAINT_VALUE.get(world.coverPaint?.[cell] ?? 0) ?? null;

/** Density of a painted cell, clamped to 1..50 (a damaged byte never multiplies the tufts); 0 unpainted. */
export const getPaintedCoverDensity = (world: WorldData, cell: number) => {
  if (getPaintedCoverKind(world, cell) === null) return 0;
  const density = world.coverDensity?.[cell] || DEFAULT_PAINTED_COVER_DENSITY;
  return Math.min(MAX_PAINTED_COVER_DENSITY, density);
};

/** True where the map author has explicitly cleared every kind of cover. */
export const isCoverSuppressed = (world: WorldData, cell: number) =>
  world.coverPaint?.[cell] === SUPPRESSED_COVER;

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
  const value = getPaintedCoverValue(kind);
  if (value === 0) return 0;
  const authoredDensity = density > 0
    ? Math.max(MIN_PAINTED_COVER_DENSITY, Math.min(MAX_PAINTED_COVER_DENSITY, Math.round(density)))
    : 0;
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
    if (paint[cell] === SUPPRESSED_COVER && densities[cell] === 0) return;
    paint[cell] = SUPPRESSED_COVER;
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
