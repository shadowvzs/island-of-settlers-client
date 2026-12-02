import type { CellRegion } from "../grid-geometry";
import { createFormationFootprint } from "../rock-formation-footprint";
import type { WorldData } from "../world-data";
import { createEditGround, refreshBuildLayers } from "./build-refresh";
import { applyCellTerrain } from "./terrain/terrain-apply";

/**
 * Cells a formation may cover: its largest radius plus satellites and the foot flare (radius 12 with satellites
 * reaching about 1.6 middle radii out; the widest arch reaches about 18), with margin for facets.
 */
export const FORMATION_REACH = 26;

const regionAround = (world: WorldData, points: readonly { x: number; z: number }[]): CellRegion => ({
  maxX: Math.min(world.cellsX - 1, Math.ceil(Math.max(...points.map(({ x }) => x)) + FORMATION_REACH)),
  maxZ: Math.min(world.cellsZ - 1, Math.ceil(Math.max(...points.map(({ z }) => z)) + FORMATION_REACH)),
  minX: Math.max(0, Math.floor(Math.min(...points.map(({ x }) => x)) - FORMATION_REACH)),
  minZ: Math.max(0, Math.floor(Math.min(...points.map(({ z }) => z)) - FORMATION_REACH))
});

/**
 * After formations were placed, changed, moved or removed (map editor, undo/redo): the footprint layer is
 * derived again and the cells around the changed formations get their blocking, walk cost, terrain cap and
 * build class anew (plan v2, 4.3: formations block walking, building and roads like a cliff).
 */
export const refreshFormationGameplay = (world: WorldData, changed: readonly { x: number; z: number }[]) => {
  world.formationFootprint = createFormationFootprint(world);
  if (changed.length === 0) return;
  const region = regionAround(world, changed);
  applyCellTerrain(world, region);
  refreshBuildLayers(world, createEditGround(world), region);
  world.buildRevision = (world.buildRevision ?? 0) + 1;
};
