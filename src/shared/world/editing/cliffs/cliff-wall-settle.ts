import { type CellRegion, expandRegion, isRegionEmpty } from "../../grid-geometry";
import type { WorldData } from "../../world-data";
import type { TerrainEditState } from "../terrain/terrain-edit-state";
import { type CliffStroke, writeVertexHeight } from "./cliff-stroke";
import {
  clearCliffWallProps, type CliffWallPropChanges, hasQuarryRockIn, planQuarryRockMoves
} from "./cliff-wall-props";
import { updateCliffWalls } from "./cliff-walls";
import { CLIFF_WALL_MARGIN, ROCK_REFUSAL_PASSES } from "./constants";

/** What a stroke's release did: the derived cells, the props it moved or removed and whether water changed. */
export interface CliffWallSettle extends CliffWallPropChanges {
  cells: CellRegion;
  waterChanged: boolean;
}

/** The wall layers as they were before the release (a refused rock cell derives the walls again from them). */
const captureWallLayers = (world: WorldData) =>
  ({ styles: world.cliffStyle?.slice(), walls: world.cliffWall?.slice() });

type WallLayers = ReturnType<typeof captureWallLayers>;

/** Writes the layers back in place (a layer the release created goes again). */
const restoreWallLayers = (world: WorldData, layers: WallLayers) => {
  if (layers.walls) world.cliffWall!.set(layers.walls);
  else world.cliffWall = undefined;
  if (layers.styles) world.cliffStyle!.set(layers.styles);
  else world.cliffStyle = undefined;
};

/**
 * The cells of the stuck quarry rocks go back to their ground (the stroke refuses them, as it refuses authored
 * buildings): every corner the stroke changed returns to its height at the stroke's start and loses that lift.
 */
const restoreRockCells = (world: WorldData, state: TerrainEditState, stroke: CliffStroke, rocks: number[]) => {
  const stride = world.cellsX + 1;
  let restored = false, waterChanged = false;
  for (const index of rocks) {
    const corner = Math.floor(world.props.z[index]!) * stride + Math.floor(world.props.x[index]!);
    for (const vertex of [corner, corner + 1, corner + stride, corner + stride + 1]) {
      const origin = stroke.origin.get(vertex);
      if (origin === undefined) continue;
      world.cliffLift![vertex] = world.cliffLift![vertex]! - (world.heights[vertex]! - origin);
      waterChanged = writeVertexHeight(world, state, vertex, origin) || waterChanged;
      stroke.origin.delete(vertex);
      stroke.changed.delete(vertex);
      restored = true;
    }
  }
  return { restored, waterChanged };
};

/**
 * While a quarry rock in the new walls has no free cell to move to, its cell goes back to the ground and the walls
 * are derived again from the layers before the release (each pass may wall in further rocks). Returns whether
 * water changed.
 */
const refuseStuckRockCells = (world: WorldData, state: TerrainEditState, stroke: CliffStroke, cells: CellRegion,
  before: WallLayers) => {
  let waterChanged = false;
  for (let pass = 0; pass < ROCK_REFUSAL_PASSES; pass += 1) {
    const { stuck } = planQuarryRockMoves(world, stroke.protectedVertices, cells);
    if (stuck.length === 0) break;
    stroke.refusal ??= "quarryRock";
    const restore = restoreRockCells(world, state, stroke, stuck);
    if (!restore.restored) break;
    waterChanged ||= restore.waterChanged;
    restoreWallLayers(world, before);
    updateCliffWalls(world, stroke);
  }
  return waterChanged;
};

/**
 * A stroke's release (the batch's last job): the wall mask of the stroke's cells is derived, then the props the new
 * walls would swallow are dealt with (cliff-wall-props.ts). A quarry rock with no free cell to move to refuses its
 * own cell: that cell's corners return to the ground and the walls are derived again around it.
 */
export const settleCliffWalls = (world: WorldData, state: TerrainEditState,
  stroke: CliffStroke): CliffWallSettle => {
  if (isRegionEmpty(stroke.region)) {
    return { cells: stroke.region, moved: [], removed: [], stuck: [], waterChanged: false };
  }
  const cells = expandRegion(world, stroke.region, CLIFF_WALL_MARGIN);
  const before = hasQuarryRockIn(world, cells) ? captureWallLayers(world) : null;
  updateCliffWalls(world, stroke);
  const waterChanged = before ? refuseStuckRockCells(world, state, stroke, cells, before) : false;
  const props = clearCliffWallProps(world, stroke.protectedVertices, cells);
  if (props.stuck.length > 0) stroke.refusal ??= "quarryRock";
  return { cells, ...props, waterChanged };
};
