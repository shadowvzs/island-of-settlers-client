import { TILE_BUILDABLE, type TileBuildable } from "@shared/catalog";

import { type CellRegion, getCellCount, getCellsRegion } from "../grid-geometry";
import {
  encodeTileOverride, getCatalogTileRules, getTileRules, refreshTilePolicyRegion, TILE_ACCESS, TILE_OVERRIDE
} from "../tile-buildable";
import type { WorldData } from "../world-data";
import { type Brush, listPaintedCells } from "./brush";

/**
 * The map editor's tile rule brush values: each changes one rule of the painted cells (the others keep
 * their current value) or resets the cells to their catalog tile.
 */
export const TILE_RULE_TOOL = {
  allowBuildings: 2,
  allowFields: 7,
  allowRoads: 5,
  blockBuildings: 1,
  blockFields: 6,
  blockRoads: 4,
  mineGround: 3,
  reset: 0
} as const;

interface TileRules {
  access: number;
  buildable: TileBuildable;
}

const withAccess = (rules: TileRules, bit: number, allowed: boolean): TileRules =>
  ({ ...rules, access: allowed ? rules.access | bit : rules.access & ~bit });

/** One brush value applied to a cell's current rules. */
const applyTileRule = (rules: TileRules, tool: number): TileRules => {
  if (tool === TILE_RULE_TOOL.blockBuildings) return { ...rules, buildable: TILE_BUILDABLE.none };
  if (tool === TILE_RULE_TOOL.allowBuildings) return { ...rules, buildable: TILE_BUILDABLE.normal };
  if (tool === TILE_RULE_TOOL.mineGround) return { ...rules, buildable: TILE_BUILDABLE.mine };
  if (tool === TILE_RULE_TOOL.blockRoads) return withAccess(rules, TILE_ACCESS.road, false);
  if (tool === TILE_RULE_TOOL.allowRoads) return withAccess(rules, TILE_ACCESS.road, true);
  if (tool === TILE_RULE_TOOL.blockFields) return withAccess(rules, TILE_ACCESS.field, false);
  if (tool === TILE_RULE_TOOL.allowFields) return withAccess(rules, TILE_ACCESS.field, true);
  return rules;
};

/** The override byte for `rules`: none when they equal the catalog tile, so the cell follows later edits. */
const toOverride = (world: WorldData, cell: number, rules: TileRules) => {
  const catalog = getCatalogTileRules(world, cell);
  if (catalog.access === rules.access && catalog.buildable === rules.buildable) return TILE_OVERRIDE.none;
  return encodeTileOverride(rules.buildable, rules.access);
};

/**
 * Paints one tile rule (or the reset) under the brush. Overrides are map content: they win over the
 * catalog tile and survive every splat refresh. Returns the region of the changed cells.
 */
export const paintTileRule = (world: WorldData, brush: Brush, tool: number): CellRegion => {
  const override = world.tileOverride ??= new Uint8Array(getCellCount(world));
  const changed: number[] = [];
  for (const { cell } of listPaintedCells(world, brush)) {
    const next = tool === TILE_RULE_TOOL.reset
      ? TILE_OVERRIDE.none
      : toOverride(world, cell, applyTileRule(getTileRules(world, cell), tool));
    if (override[cell] === next) continue;
    override[cell] = next;
    changed.push(cell);
  }
  const region = getCellsRegion(world, changed);
  if (changed.length === 0) return region;
  refreshTilePolicyRegion(world, region);
  // Placement checks and road route caches key on the build revision.
  world.buildRevision = (world.buildRevision ?? 0) + 1;
  return region;
};
