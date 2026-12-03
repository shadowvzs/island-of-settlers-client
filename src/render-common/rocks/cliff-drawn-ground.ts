import {
  hasCliffCells, isBesideOpenRamp, isCliffFaceCell, measureCliffDistance
} from "../../shared/world/cliff-relief";
import { CLIFF_LEVEL_HEIGHT } from "../../shared/world/constants";
import { sampleSmooth } from "../../shared/world/grid-geometry";
import { isRampPoint } from "../../shared/world/ramps";
import type { WorldData } from "../../shared/world/world-data";
import { sampleSkirtGrid, type SkirtGrid } from "../formations/cliff-skirt-grid";
import { createSkirtGrids } from "../formations/cliff-skirt-steps";
import { EDGE_REACH, NESTED_SPAN, TOP_OFFSET, UPRIGHT_REACH } from "./cliff-upright";

/**
 * The ground as the cliff upright draws it near Cliff brush face walls (cliff-upright.ts), for what grows on it
 * (owner 2026-12-02: grass blades and tufts up to the lip, never out of the rock face). The heightfield of a face
 * cell runs down inside the wall skirt; the drawn top runs level out to the lip instead.
 */

/** Cells around a point searched for a face wall: farther ground is drawn as the heightfield. */
const WALL_REACH = 2.5;
/** Cells per cached grid block (its skirt grid is built once, on the first point that needs it). */
const BLOCK_CELLS = 16;
/** Cells the block grids reach past their block (the skirt grid's filters: values agree with every chunk's). */
const BLOCK_PAD = 6;

/** Ground near a face wall: the drawn top's level and whether anything grows there. */
export interface CliffDrawnPoint {
  /**
   * False in the wall skirt past the top's moved edge row (the lip's roll, the face and the foot under it): nothing
   * grows there.
   */
  grows: boolean;
  /**
   * The drawn ground's level: the top's out to its moved edge row; over the hidden skirt the level of the side it
   * lies nearer (the top's near the lip, the foot's near the foot), so what fades toward it stays on its own ground
   * instead of rising up the face from the foot.
   */
  level: number;
}

/** The drawn ground at a point (one reused record), or undefined far from face walls (the heightfield). */
export type CliffDrawnGround = (x: number, z: number) => CliffDrawnPoint | undefined;

const createBlockGrids = (world: WorldData) => {
  const blocks = new Map<number, SkirtGrid[]>();
  const blocksX = Math.ceil(world.cellsX / BLOCK_CELLS);
  return (x: number, z: number) => {
    const blockX = Math.floor(x / BLOCK_CELLS), blockZ = Math.floor(z / BLOCK_CELLS);
    const key = blockZ * blocksX + blockX;
    const cached = blocks.get(key);
    if (cached) return cached;
    const minX = blockX * BLOCK_CELLS, minZ = blockZ * BLOCK_CELLS;
    const rect = { maxX: minX + BLOCK_CELLS, maxZ: minZ + BLOCK_CELLS, minX, minZ };
    const grids = createSkirtGrids(world, rect, BLOCK_PAD);
    blocks.set(key, grids);
    return grids;
  };
};

/** Height (world units) from a step's lip and foot within which ground stands on neither (a middle tier's). */
const LOWER_TIER_DROP = CLIFF_LEVEL_HEIGHT * 0.5;

/** Whether a cell has a corner on a tier between a step's foot and its lip (a three-tier junction cell). */
const hasMiddleTierCorner = (world: WorldData, x: number, z: number, low: number, lip: number) => {
  const stride = world.cellsX + 1, cellX = Math.min(world.cellsX - 1, Math.floor(x));
  const corner = Math.min(world.cellsZ - 1, Math.floor(z)) * stride + cellX;
  return [corner, corner + 1, corner + stride, corner + stride + 1].some(vertex =>
    world.heights[vertex]! > low + LOWER_TIER_DROP && world.heights[vertex]! < lip - LOWER_TIER_DROP);
};

/**
 * Whether ground inside a step's break line belongs to a three-tier junction (a lower tier's strip runs into the
 * step's corner): off the step's face cells its own top stands at its lip, never a tier under it; in a face cell
 * with a corner on the middle tier the corner rock's lip rolls over it.
 */
const isJunctionGround = (world: WorldData, grid: SkirtGrid, x: number, z: number, height: number,
  levels: { lip: number; low: number }) => {
  if (sampleSkirtGrid(grid, grid.wallDistance, x, z) > 0) return height < levels.lip - LOWER_TIER_DROP;
  return hasMiddleTierCorner(world, x, z, levels.low, levels.lip);
};

/**
 * The drawn ground of a world (a pure function of it: create a new one after map edits). Top ground out to the
 * top's moved edge row stands at the drawn top level; past it to the end of the moved foot it is hidden.
 */
export const createCliffDrawnGround = (world: WorldData): CliffDrawnGround => {
  if (!hasCliffCells(world, isCliffFaceCell)) return () => undefined;
  const gridsAt = createBlockGrids(world);
  const point: CliffDrawnPoint = { grows: true, level: 0 };
  return (x, z) => {
    if (measureCliffDistance(world, x, z, WALL_REACH, isCliffFaceCell) >= WALL_REACH) return undefined;
    // a ramp's ground beside a wall's end and the quads sloping down to it: bare, its heightfield (the wall's
    // blunt end stands beside it, its block over the shoulder)
    if (isRampPoint(world, x, z) || isBesideOpenRamp(world, x, z)) {
      point.grows = false;
      point.level = sampleSmooth(world, world.heights, x, z);
      return point;
    }
    const grids = gridsAt(x, z), height = grids.length > 1 ? sampleSmooth(world, world.heights, x, z) : 0;
    // nested tiers: a step's hidden skirt hides the point whatever the others draw there (a narrow ledge's ground
    // at the upper foot), else the top of the step whose break line lies nearest; ground well under a step's foot
    // or over its lip is another step's (the upright's rule)
    let nearest = Infinity, found = false;
    for (const grid of grids) {
      const breakDistance = sampleSkirtGrid(grid, grid.signedTop, x, z);
      if (breakDistance <= -EDGE_REACH || breakDistance > UPRIGHT_REACH[1]) continue;
      const low = sampleSkirtGrid(grid, grid.low, x, z), high = sampleSkirtGrid(grid, grid.high, x, z);
      if (grids.length > 1 && (height < low - NESTED_SPAN || height > high + NESTED_SPAN)) continue;
      const lip = sampleSkirtGrid(grid, grid.lip, x, z);
      // a lower tier's ground in a step's corner (a three-tier junction): the step's corner rock may stand over it,
      // so nothing grows there (no blade in the rock, none floating at the step's lip)
      const junction = grids.length > 1 && breakDistance <= TOP_OFFSET &&
        isJunctionGround(world, grid, x, z, height, { lip, low });
      if (junction) {
        nearest = 0;
        found = true;
        point.grows = false;
        point.level = height;
        continue;
      }
      const grows = breakDistance <= TOP_OFFSET, hidden = found && !point.grows;
      if (grows && (hidden || Math.abs(breakDistance) >= nearest)) continue;
      nearest = Math.abs(breakDistance);
      found = true;
      point.grows = grows;
      // over the hidden skirt: the level of the side it lies nearer (the top's near the lip, the foot's near the
      // foot), so blades fading toward it stay on their own ground
      const nearFoot = !grows && breakDistance > (TOP_OFFSET + UPRIGHT_REACH[1]) / 2;
      point.level = nearFoot ? low : lip;
    }
    return found ? point : undefined;
  };
};
