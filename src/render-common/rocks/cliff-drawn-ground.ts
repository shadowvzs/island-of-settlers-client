import { hasCliffCells, isCliffFaceCell, measureCliffDistance } from "../../shared/world/cliff-relief";
import type { WorldData } from "../../shared/world/world-data";
import { sampleSkirtGrid, type SkirtGrid } from "../formations/cliff-skirt-grid";
import { createSkirtGrids, pickNearestStep } from "../formations/cliff-skirt-steps";
import { EDGE_REACH, TOP_OFFSET, UPRIGHT_REACH } from "./cliff-upright";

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
  /** The drawn top's level (also over the hidden skirt: what fades toward it stays on the top). */
  topLevel: number;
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

/**
 * The drawn ground of a world (a pure function of it: create a new one after map edits). Top ground out to the
 * top's moved edge row stands at the drawn top level; past it to the end of the moved foot it is hidden.
 */
export const createCliffDrawnGround = (world: WorldData): CliffDrawnGround => {
  if (!hasCliffCells(world, isCliffFaceCell)) return () => undefined;
  const gridsAt = createBlockGrids(world);
  const point: CliffDrawnPoint = { grows: true, topLevel: 0 };
  return (x, z) => {
    if (measureCliffDistance(world, x, z, WALL_REACH, isCliffFaceCell) >= WALL_REACH) return undefined;
    // nested tiers: the step whose break line lies nearest (the upright's choice)
    const grids = gridsAt(x, z), grid = grids[pickNearestStep(grids, x, z)]!;
    const breakDistance = sampleSkirtGrid(grid, grid.signedTop, x, z);
    if (breakDistance <= -EDGE_REACH || breakDistance > UPRIGHT_REACH[1]) return undefined;
    point.grows = breakDistance <= TOP_OFFSET;
    point.topLevel = sampleSkirtGrid(grid, grid.lip, x, z);
    return point;
  };
};
