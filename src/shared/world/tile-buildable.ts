import { TILE_BUILDABLE, type TileBuildable,tileMaterialEntries } from "@shared/catalog";

import { type CellRegion, forEachRegionCell, getCellCount, type GridSize } from "./grid-geometry";
import { RAMP_CELL, RAMP_RISE } from "./ramps";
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

/** Mine-class ground (catalog `buildable: 2`, mine gravel): painting it makes mine land. */
export const isMineGroundMaterial = (material: number) => tileBuildableForMaterial(material) === TILE_BUILDABLE.mine;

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

/**
 * Per-cell catalog access bits (`WorldData.tileAccess`) of the dominant material: roads (`road`) and farm
 * fields (`field`) may use the cell. A world without the layer allows both.
 */
export const TILE_ACCESS = { field: 2, road: 1 } as const;

const ACCESS_BY_MATERIAL = new Uint8Array(MATERIAL_COUNT);
for (const entry of tileMaterialEntries()) {
  const { field, road } = entry.tile;
  ACCESS_BY_MATERIAL[tileMaterialCode(entry.tile.material)] =
    (road === false ? 0 : TILE_ACCESS.road) | (field === false ? 0 : TILE_ACCESS.field);
}

/** Whether the cell's catalog tile allows `access` (a road or a farm field). */
export const tileAllowsAccess = (world: Pick<WorldData, "tileAccess">, cell: number, access: number) =>
  !world.tileAccess || (world.tileAccess[cell]! & access) !== 0;

/**
 * Map-editor tile rule override per cell (`WorldData.tileOverride`, saved map content): 0 follows the
 * catalog tile; otherwise `TILE_OVERRIDE.set` plus the cell's own buildable value (low two bits) and
 * access bits (`TILE_ACCESS` shifted by `TILE_OVERRIDE.accessShift`). It wins over the catalog, so a
 * splat refresh keeps it.
 */
export const TILE_OVERRIDE = { accessShift: 2, buildableMask: 3, none: 0, set: 0x80 } as const;

/** The override byte of a cell's full rule set. */
export const encodeTileOverride = (buildable: TileBuildable, access: number) =>
  TILE_OVERRIDE.set | buildable | (access << TILE_OVERRIDE.accessShift);

/** The catalog rules of a cell's dominant material, before any override. */
export const getCatalogTileRules = (world: Pick<WorldData, "cellsX" | "splat">, cell: number) => {
  const material = getCellMaterial(world, cell);
  return { access: ACCESS_BY_MATERIAL[material]!, buildable: tileBuildableForMaterial(material) };
};

/** The effective rules of a cell: its override when it has one, else its catalog tile. */
export const getTileRules = (world: Pick<WorldData, "cellsX" | "splat" | "tileOverride">, cell: number) => {
  const override = world.tileOverride?.[cell] ?? TILE_OVERRIDE.none;
  if ((override & TILE_OVERRIDE.set) === 0) return getCatalogTileRules(world, cell);
  return {
    access: (override >> TILE_OVERRIDE.accessShift) & (TILE_ACCESS.road | TILE_ACCESS.field),
    buildable: (override & TILE_OVERRIDE.buildableMask) as TileBuildable
  };
};

/** Highest minus lowest corner height of a cell. */
const getCellRise = (world: Pick<WorldData, "cellsX" | "heights">, cell: number) => {
  const stride = world.cellsX + 1, corner = Math.floor(cell / world.cellsX) * stride + (cell % world.cellsX);
  const corners = [corner, corner + 1, corner + stride, corner + stride + 1].map(vertex => world.heights[vertex]!);
  return Math.max(...corners) - Math.min(...corners);
};

/**
 * A ramp surface cell steeper than 20 deg is road-only (plan 3.3: a hard cap, never relaxed by a painted rule):
 * no buildings, no fields; roads as its tile allows.
 */
const capRampCell = (world: WorldData, cell: number, rules: ReturnType<typeof getTileRules>) => {
  if (world.rampCell?.[cell] !== RAMP_CELL.surface || getCellRise(world, cell) <= RAMP_RISE.buildable) return rules;
  return { access: rules.access & TILE_ACCESS.road, buildable: TILE_BUILDABLE.none };
};

/** Writes both policy layers of one cell: its override, else its dominant material's catalog rules. */
const refreshCell = (world: WorldData, cell: number) => {
  const { access, buildable } = capRampCell(world, cell, getTileRules(world, cell));
  if (world.tileBuildable) world.tileBuildable[cell] = buildable;
  if (world.tileAccess) world.tileAccess[cell] = access;
};

/**
 * Creates the derived catalog policy layers (buildable and access) of a world from its splat: on
 * generation and map load. They are never stored in a map file.
 */
export const assignTilePolicies = (world: WorldData) => {
  const count = getCellCount(world);
  world.tileBuildable = new Uint8Array(count);
  world.tileAccess = new Uint8Array(count);
  for (let cell = 0; cell < count; cell += 1) refreshCell(world, cell);
};

/** Recomputes the policy layers for every cell (a theme retheme or an undo without a bounded region). */
export const refreshTilePolicies = (world: WorldData) => {
  if (!world.tileBuildable && !world.tileAccess) return;
  const count = getCellCount(world);
  for (let cell = 0; cell < count; cell += 1) refreshCell(world, cell);
};

/** Recomputes the policy layers for the cells whose splat corners an edit changed. */
export const refreshTilePolicyRegion = (world: WorldData, region: CellRegion) => {
  if (!world.tileBuildable && !world.tileAccess) return;
  forEachRegionCell(world, region, (cell) => refreshCell(world, cell));
};
