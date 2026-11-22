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
  COVER.dryTuft
];

const KIND_MASK = 0x0f;
const DENSITY_SHIFT = 4;
export const MIN_PAINTED_COVER_DENSITY = 1;
/** Four bits: the editor exposes the full 1..15 range for dense authored fields. */
export const MAX_PAINTED_COVER_DENSITY = 15;
/** Old maps have no density nibble; three samples is the historical painted patch. */
export const DEFAULT_PAINTED_COVER_DENSITY = 3;

export const getPaintedCoverValue = (kind: number) => PAINTED_COVER_KINDS.indexOf(kind) + 1;

export const getPaintedCoverKind = (world: WorldData, cell: number) => {
  const value = world.coverPaint?.[cell] ?? 0;
  const kindValue = value & KIND_MASK;
  if (kindValue <= 0) return null;
  return PAINTED_COVER_KINDS[kindValue - 1] ?? null;
};

/** Density of a painted cell (1..8); legacy cells without a high nibble use the default 3. */
export const getPaintedCoverDensity = (world: WorldData, cell: number) => {
  const value = world.coverPaint?.[cell] ?? 0;
  if (value === 0) return 0;
  return (value >> DENSITY_SHIFT) || DEFAULT_PAINTED_COVER_DENSITY;
};

const ensureCoverPaint = (world: WorldData) => {
  world.coverPaint ??= new Uint8Array(world.cellsX * world.cellsZ);
  return world.coverPaint;
};

/** Paints one kind into the accepted cells; returns how many cells changed. */
export const paintCoverCells = (
  world: WorldData, cells: Iterable<number>, kind: number, density = 0
) => {
  const kindValue = getPaintedCoverValue(kind);
  if (kindValue === 0) return 0;
  const encodedDensity = density > 0
    ? Math.max(MIN_PAINTED_COVER_DENSITY, Math.min(MAX_PAINTED_COVER_DENSITY, Math.round(density)))
    : 0;
  const value = (encodedDensity << DENSITY_SHIFT) | kindValue;
  const paint = ensureCoverPaint(world);
  let changed = 0;
  for (const cell of cells) {
    if (paint[cell] === value) continue;
    paint[cell] = value;
    changed += 1;
  }
  return changed;
};

/** Clears the painted grass of a region; returns how many cells changed. */
export const clearCoverPaintRegion = (world: WorldData, region: CellRegion) => {
  const paint = world.coverPaint;
  if (!paint) return 0;
  let changed = 0;
  forEachRegionCell(world, region, (cell) => {
    if (paint[cell] === 0) return;
    paint[cell] = 0;
    changed += 1;
  });
  return changed;
};
