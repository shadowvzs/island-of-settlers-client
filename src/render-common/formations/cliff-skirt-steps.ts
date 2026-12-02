import { isCliffFaceCell } from "../../shared/world/cliff-relief";
import { CLIFF_LEVEL_HEIGHT } from "../../shared/world/constants";
import {
  createSkirtGrid, type CliffWorld, sampleSkirtGrid, type SkirtGrid, type SkirtRect
} from "./cliff-skirt-grid";
import { smoothstep } from "./sdf-math";

/**
 * Nested tiers (owner 2026-12-02: a +3 on a +5, a +4 half on each): a wall whose foot stands on a lower tier's top is
 * its own step. One skirt grid reads one wall per point (the nearest face cell's foot and lip, one break line), so
 * the face cells are grouped into steps by the Cliff brush lift of their foot (their lowest corner, in whole levels)
 * and each step gets its own grid; the skirt is the union of the steps' slabs. The key is a pure function of a cell,
 * so every chunk groups alike (seamless); a world without lift (generated cliffs) keeps one grid of every face wall.
 */

/** Cells past the grid's padding searched for face cells (its wall search). */
const STEP_SEARCH = 3;

/** The step of a face cell: the lift of its lowest corner, in whole levels (0: on unlifted ground). */
export const readCliffStep = (world: CliffWorld, cell: number) => {
  if (!world.cliffLift) return 0;
  const stride = world.cellsX + 1, corner = Math.floor(cell / world.cellsX) * stride + (cell % world.cellsX);
  let lowest = corner;
  for (const vertex of [corner + 1, corner + stride, corner + stride + 1]) {
    if (world.heights[vertex]! < world.heights[lowest]!) lowest = vertex;
  }
  return Math.round(world.cliffLift[lowest]! / CLIFF_LEVEL_HEIGHT);
};

/** The steps of the face cells within reach of a rect, ascending. */
const collectSteps = (world: CliffWorld, rect: SkirtRect, reach: number) => {
  const steps = new Set<number>();
  const minX = Math.max(0, Math.floor(rect.minX - reach));
  const maxX = Math.min(world.cellsX - 1, Math.ceil(rect.maxX + reach));
  const minZ = Math.max(0, Math.floor(rect.minZ - reach));
  const maxZ = Math.min(world.cellsZ - 1, Math.ceil(rect.maxZ + reach));
  for (let z = minZ; z <= maxZ; z += 1) for (let x = minX; x <= maxX; x += 1) {
    const cell = z * world.cellsX + x;
    if (isCliffFaceCell(world, cell)) steps.add(readCliffStep(world, cell));
  }
  return [...steps].sort((a, b) => a - b);
};

/** The skirt grids of a rect: one per step of nested tiers (one of every face wall when no tier stands on another). */
export const createSkirtGrids = (world: CliffWorld, rect: SkirtRect, pad: number): SkirtGrid[] => {
  const steps = world.cliffLift ? collectSteps(world, rect, pad + STEP_SEARCH) : [];
  if (steps.length <= 1) return [createSkirtGrid(world, rect, pad)];
  return steps.map(step => createSkirtGrid(world, rect, pad,
    (inputs, cell) => isCliffFaceCell(inputs, cell) && readCliffStep(world, cell) === step));
};

/** The step of the break line nearest a point (its own wall's facts): an index into `grids`. */
export const pickNearestStep = (grids: readonly SkirtGrid[], x: number, z: number) => {
  let best = Infinity, nearest = 0;
  for (let index = 0; index < grids.length && grids.length > 1; index += 1) {
    const reach = Math.abs(sampleSkirtGrid(grids[index]!, grids[index]!.signedTop, x, z));
    if (reach < best) [best, nearest] = [reach, index];
  }
  return nearest;
};

/** Gap (cells) between a lower step's break line and the upper one's over which a ledge stops counting as narrow. */
const NARROW_LEDGE_GAP: readonly [number, number] = [2, 2.6];
/** Height difference (world units) under which a step's foot stands on another step's lip (one tier on the other). */
const LEDGE_LEVEL_TOLERANCE = 0.3;
/** Distance (cells) to both steps' face cells within which a ledge is looked for (the skirt's band). */
const LEDGE_WALL_REACH = 2.4;
/** Break distance (cells) of the lower step out to which a point can lie on a ledge. */
const LEDGE_OUTER_REACH = 0.6;
/** Least rise (world units) of the lower step under a ledge. */
const LEDGE_MIN_RISE = 0.5;

/** A narrow ledge at a point: the upper step standing on the lower one's top and how narrow the ledge is (0..1). */
export interface NarrowLedge {
  /** The upper step's break distance at the point. */
  upperBreak: number;
  upper: number;
  weight: number;
}

/**
 * The narrowest ledge at a point whose lower step is `lower` (an index into `grids`), or undefined: a ledge narrower
 * than a render quad or two cannot draw its own level ground between the lower lip and the upper foot, so the
 * upright gives it to the upper foot and the lower slab's level top carries it (rock up to the upper face).
 */
export const findNarrowLedge = (grids: readonly SkirtGrid[], lower: number, x: number, z: number) => {
  const below = grids[lower]!;
  const at = (grid: SkirtGrid, values: Float32Array) => sampleSkirtGrid(grid, values, x, z);
  if (at(below, below.wallDistance) >= LEDGE_WALL_REACH) return undefined;
  const lip = at(below, below.lip), lowerBreak = at(below, below.signedTop);
  // ledge ground may lie a little outside the lower (curved) break line, never past its lip
  if (lowerBreak > LEDGE_OUTER_REACH || lip - at(below, below.low) < LEDGE_MIN_RISE) return undefined;
  let ledge: NarrowLedge | undefined;
  for (let upper = 0; upper < grids.length; upper += 1) {
    const grid = grids[upper]!;
    if (upper === lower || at(grid, grid.wallDistance) >= LEDGE_WALL_REACH) continue;
    if (Math.abs(at(grid, grid.low) - lip) > LEDGE_LEVEL_TOLERANCE) continue;
    const upperBreak = at(grid, grid.signedTop);
    const weight = 1 - smoothstep(NARROW_LEDGE_GAP[0], NARROW_LEDGE_GAP[1], upperBreak - lowerBreak);
    if (weight > (ledge?.weight ?? 0)) ledge = { upper, upperBreak, weight };
  }
  return ledge;
};
