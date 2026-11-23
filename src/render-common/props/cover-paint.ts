import { coverMixEntries, coverPlantEntries, type PropCoverData } from "@shared/catalog";

import type { CellRegion } from "../../shared/world/grid-geometry";
import { forEachRegionCell } from "../../shared/world/grid-geometry";
import type { WorldData } from "../../shared/world/world-data";

/**
 * Map-editor painted grass, two cell layers: `WorldData.coverPaint` holds the catalog paint byte of a cover
 * plant (`prop.cover.paintValue`) or of a cover mix (`coverMix.paintValue`); 0 keeps the island's own biome
 * mix and 255 marks an authored grass-free cell. `WorldData.coverDensity` holds the painted tufts per cell.
 * The paint byte is catalog data, so a new paintable plant or mix needs only its catalog entry.
 */
const SUPPRESSED_COVER = 255;
export const MIN_PAINTED_COVER_DENSITY = 1;
export const MAX_PAINTED_COVER_DENSITY = 50;
/** Tufts of a painted cell without a stored density (a stroke painted with the default). */
export const DEFAULT_PAINTED_COVER_DENSITY = 3;

/** What a painted cell grows: one cover plant, or a mix whose tufts pick a member by weight. */
export interface PaintedCover {
  /** Cumulative member shares (the last is 1). */
  cumulative: readonly number[];
  kinds: readonly number[];
  /** Most tufts per cell: the single plant's catalog cap, a mix the editor maximum. */
  maxDensity: number;
}

const COVER_BY_KIND = new Map<number, PropCoverData>();
const PAINTED_COVERS = new Map<number, PaintedCover>();
const KIND_BY_PLANT_ID = new Map<string, number>();
for (const entry of coverPlantEntries()) {
  const { cover } = entry.prop;
  COVER_BY_KIND.set(entry.code, cover);
  KIND_BY_PLANT_ID.set(entry.id, entry.code);
  PAINTED_COVERS.set(cover.paintValue, {
    cumulative: [1], kinds: [entry.code], maxDensity: cover.maxPaintedDensity ?? MAX_PAINTED_COVER_DENSITY
  });
}
for (const entry of coverMixEntries()) {
  const members = entry.coverMix.plants.filter(({ plant }) => KIND_BY_PLANT_ID.has(plant));
  const total = members.reduce((sum, { weight }) => sum + weight, 0);
  let share = 0;
  PAINTED_COVERS.set(entry.coverMix.paintValue, {
    cumulative: members.map(({ weight }) => (share += weight / total)),
    kinds: members.map(({ plant }) => KIND_BY_PLANT_ID.get(plant)!),
    maxDensity: MAX_PAINTED_COVER_DENSITY
  });
}

/** The cover a paint byte grows; undefined for 0, the grass-free mark or an unknown byte. */
export const getPaintedCoverOfValue = (value: number) => PAINTED_COVERS.get(value);

/** The painted cover of a cell; null where the island's own mix grows. */
export const getPaintedCover = (world: WorldData, cell: number) =>
  PAINTED_COVERS.get(world.coverPaint?.[cell] ?? 0) ?? null;

/** The member kind of a painted cover for a 0..1 roll (a single plant ignores the roll). */
export const pickPaintedCoverKind = (cover: PaintedCover, roll: number) => {
  for (let index = 0; index < cover.kinds.length - 1; index += 1)
    if (roll < cover.cumulative[index]!) return cover.kinds[index]!;
  return cover.kinds[cover.kinds.length - 1]!;
};

/** Field model scale of a cover kind over its authored mesh (catalog `fieldScale`, default 1). */
export const getCoverFieldScale = (kind: number) => COVER_BY_KIND.get(kind)?.fieldScale ?? 1;

/** Scale of a painted tuft: the field scale times the catalog `paintedScale`. */
export const getPaintedCoverScale = (kind: number) =>
  getCoverFieldScale(kind) * (COVER_BY_KIND.get(kind)?.paintedScale ?? 1);

/** Density of a painted cell, clamped to 1..50 (a damaged byte never multiplies the tufts); 0 unpainted. */
export const getPaintedCoverDensity = (world: WorldData, cell: number) => {
  if (getPaintedCover(world, cell) === null) return 0;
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

/** Paints a cover plant or mix (its catalog paint byte) into the accepted cells; returns how many changed. */
export const paintCoverCells = (
  world: WorldData, cells: Iterable<number>, value: number, density = 0
) => {
  if (!PAINTED_COVERS.has(value)) return 0;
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
