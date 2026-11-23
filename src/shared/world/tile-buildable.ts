import { TILE_BUILDABLE, type TileBuildable,tileMaterialEntries } from "@shared/catalog";

import { type CellRegion, forEachRegionCell, getCellCount, type GridSize } from "./grid-geometry";
import { tileMaterialCode } from "./tile-materials";
import { MATERIAL_COUNT, type WorldData } from "./world-data";

/**
 * Derived terrain building policy per cell (TILE_BUILDABLE): the catalog `buildable` value of the dominant splat
 * material. Splat data is per vertex; a cell's dominant material is the material with the largest summed weight
 * over its four corners, so a boundary cell follows the ground covering most of it.
 *
 * Render-only ground variants (coarse stones, moss, …) have no splat channel: they inherit the base material's
 * policy automatically. The layer is derived from the saved splat and never stored in a map file.
 */
const BUILDABLE_BY_MATERIAL = new Uint8Array(MATERIAL_COUNT);
for (const entry of tileMaterialEntries()) {
  BUILDABLE_BY_MATERIAL[tileMaterialCode(entry.tile.material)] = entry.tile.buildable;
}

/** The catalog build policy of a client material byte (0 when the material is outside the catalog). */
export const tileBuildableForMaterial = (material: number): TileBuildable =>
  (BUILDABLE_BY_MATERIAL[material] ?? TILE_BUILDABLE.none) as TileBuildable;

/**
 * Whether a cell's catalog policy allows this foundation class: ordinary buildings need `normal` ground;
 * a mine needs any buildable ground (mine-class or normal, its deposit is checked separately). A world
 * without the derived layer (absent `policy`) leaves the decision to the build class.
 */
export const tileAllowsFoundation = (policy: number | undefined, mine: boolean) => {
  if (policy === undefined) return true;
  return mine ? policy !== TILE_BUILDABLE.none : policy === TILE_BUILDABLE.normal;
};

/** The dominant ground material of a cell, summed over its four splat corners. */
export const getCellMaterial = (world: Pick<WorldData, "cellsX" | "splat">, cell: number) => {
  const cellX = cell % world.cellsX;
  const cellZ = (cell - cellX) / world.cellsX;
  const stride = world.cellsX + 1;
  const corner = cellZ * stride + cellX;
  const top = corner * MATERIAL_COUNT;
  const bottom = (corner + stride) * MATERIAL_COUNT;
  let dominant = 0;
  let best = -1;
  for (let material = 0; material < MATERIAL_COUNT; material += 1) {
    const weight = world.splat[top + material]! + world.splat[top + MATERIAL_COUNT + material]! +
      world.splat[bottom + material]! + world.splat[bottom + MATERIAL_COUNT + material]!;
    if (weight > best) {
      best = weight;
      dominant = material;
    }
  }
  return dominant;
};

const deriveCell = (world: Pick<WorldData, "cellsX" | "splat">, cell: number) =>
  tileBuildableForMaterial(getCellMaterial(world, cell));

/** The whole-cell buildable layer of a world. */
export const createTileBuildable = (world: Pick<WorldData, "cellsX" | "splat"> & GridSize) => {
  const layer = new Uint8Array(getCellCount(world));
  for (let cell = 0; cell < layer.length; cell += 1) layer[cell] = deriveCell(world, cell);
  return layer;
};

/** Recomputes the layer for every cell (a map load, a theme retheme or an undo without a bounded region). */
export const refreshTileBuildable = (world: WorldData) => {
  if (!world.tileBuildable) return;
  for (let cell = 0; cell < world.tileBuildable.length; cell += 1) {
    world.tileBuildable[cell] = deriveCell(world, cell);
  }
};

/** Recomputes the layer for the cells whose splat corners an edit changed. */
export const refreshTileBuildableRegion = (world: WorldData, region: CellRegion) => {
  if (!world.tileBuildable) return;
  forEachRegionCell(world, region, (cell) => {
    world.tileBuildable![cell] = deriveCell(world, cell);
  });
};
