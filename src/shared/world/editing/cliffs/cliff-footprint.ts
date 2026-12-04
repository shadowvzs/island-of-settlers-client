import { type CellRegion, isInRegion } from "../../grid-geometry";
import type { WorldData } from "../../world-data";
import { addClearedObjects, type ClearedObjects, clearFootprintObjects } from "../footprint-clearing";
import { clearCliffWallProps, type CliffWallPropChanges } from "./cliff-wall-props";

/** Whether a corner of the cell is one of the vertices the stroke moved. */
const hasChangedCorner = (world: WorldData, changed: ReadonlySet<number>, cellX: number, cellZ: number) => {
  const stride = world.cellsX + 1, corner = cellZ * stride + cellX;
  return changed.has(corner) || changed.has(corner + 1) || changed.has(corner + stride) ||
    changed.has(corner + stride + 1);
};

const isWallCell = (world: WorldData, cellX: number, cellZ: number) =>
  world.cliffWall?.[cellZ * world.cellsX + cellX] === 1;

/**
 * A Cliff brush or Remove stroke's release clears its footprint (owner Q22, 2026-12-04: no refusal, one
 * undo step restores it): authored buildings and roads on ground the stroke moved or on a wall, units, map
 * decorations and stone deposits on a wall cell of the region, and the props the walls would swallow
 * (cliff-wall-props.ts). Objects on a top that only moved stay on it. Returns the count and the removed props.
 */
export const clearCliffFootprint = (world: WorldData, changed: ReadonlySet<number>,
  cells: CellRegion): CliffWallPropChanges => {
  const standing = (cellX: number, cellZ: number) =>
    isInRegion(cells, cellX, cellZ) && isWallCell(world, cellX, cellZ);
  const ground = (cellX: number, cellZ: number) =>
    hasChangedCorner(world, changed, cellX, cellZ) || standing(cellX, cellZ);
  const objects = clearFootprintObjects(world, { ground, standing });
  if (!world.cliffWall) return { cleared: objects.cleared, moved: [], removed: [] };
  const props = clearCliffWallProps(world, cells);
  const cleared: ClearedObjects = addClearedObjects(objects.cleared, props.cleared);
  return { cleared, moved: props.moved, removed: props.removed };
};
