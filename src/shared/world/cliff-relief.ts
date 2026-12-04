import { CLIFF_LEVEL_HEIGHT } from "./constants";
import { CLIFF_FACE_STYLE } from "./editing/cliffs/constants";
import { type GridSize, sampleBilinear, sampleSmooth } from "./grid-geometry";
import { isRampCell, isRampPoint, RAMP_CELL, RAMP_HIDDEN_WALL } from "./ramps";

/** What the relief reads: the heights, the Cliff brush's per-vertex lift and the ramps' change (absent: none). */
export interface ReliefInputs {
  cliffLift?: Float32Array;
  heights: Float32Array;
  rampDelta?: Float32Array;
}

/**
 * Height of a vertex without the Cliff brush's lift and the ramps' change (terrain tiers plan v2, 3.3): rules that
 * read absolute altitude (mountain rock, massif, snow, conifers) use it, so a raised top or a ramp up to it stays
 * ordinary land (owner 2026-12-04: a ramp reads its tiers' snow, as the shader's relief does).
 */
export const getReliefHeight = (inputs: ReliefInputs, vertex: number) =>
  inputs.heights[vertex]! - (inputs.cliffLift?.[vertex] ?? 0) - (inputs.rampDelta?.[vertex] ?? 0);

/** Height of a vertex under its tier (without the Cliff brush's lift only): what removing the tier leaves. */
export const getUnliftedHeight = (inputs: ReliefInputs, vertex: number) =>
  inputs.heights[vertex]! - (inputs.cliffLift?.[vertex] ?? 0);

/** Smooth ground height at a point without the lift (see getReliefHeight). */
export const sampleReliefHeight = (world: GridSize & ReliefInputs, x: number, z: number) => {
  const height = sampleSmooth(world, world.heights, x, z);
  const lift = world.cliffLift ? sampleBilinear(world, world.cliffLift, x, z) : 0;
  return height - lift - (world.rampDelta ? sampleBilinear(world, world.rampDelta, x, z) : 0);
};

/** The heights without the lift: the same array when the map has no cliff lift or ramp (no copy). */
export const createReliefHeights = (inputs: ReliefInputs): Float32Array => {
  const { cliffLift, heights, rampDelta } = inputs;
  if (!cliffLift && !rampDelta) return heights;
  return Float32Array.from(heights, (_, vertex) => getReliefHeight(inputs, vertex));
};

/** Whether a cell is a cliff wall (the saved mask). */
export const isCliffWallCell = (world: GridSize & { cliffWall?: Uint8Array }, cellX: number, cellZ: number) =>
  world.cliffWall?.[cellZ * world.cellsX + cellX] === 1;

type CliffLayers = GridSize & {
  cliffStyle?: Uint8Array; cliffWall?: Uint8Array; heights?: Float32Array; rampCell?: Uint8Array;
  rampDelta?: Float32Array; rampFill?: Uint8Array;
};

/**
 * Least share of a hidden wall's own rise (its corners without the ramps' change) its shoulder cell must still drop
 * to show the wall's rock: a shoulder lying almost level there would leave only a thin sliver of rock standing (owner
 * 2026-12-04: no fins; the wall ends in its blunt cap instead).
 */
const SHOULDER_WALL_SHARE = 0.5;

const readCornerRange = (heights: Float32Array, corners: readonly number[], delta?: Float32Array) => {
  const values = corners.map(vertex => heights[vertex]! - (delta?.[vertex] ?? 0));
  return Math.max(...values) - Math.min(...values);
};

/** Whether a cell's corners still drop a fair share of the wall's own rise (true without heights to read). */
const dropsLikeWall = (world: CliffLayers, cell: number) => {
  if (!world.heights) return true;
  const stride = world.cellsX + 1, corner = Math.floor(cell / world.cellsX) * stride + (cell % world.cellsX);
  const corners = [corner, corner + 1, corner + stride, corner + stride + 1];
  const ownRise = readCornerRange(world.heights, corners, world.rampDelta);
  return readCornerRange(world.heights, corners) >= Math.max(CLIFF_LEVEL_HEIGHT / 2, ownRise) * SHOULDER_WALL_SHARE;
};

/**
 * Whether a wall cell a ramp hides lies in the ramp's shoulder (not its walkable surface) and still drops like a
 * wall: the wall's rock stands there for the eye, following the shoulder's eased ground down to the ramp (it wraps
 * the ramp's side).
 */
export const isShoulderWallCell = (world: CliffLayers, cell: number) =>
  world.cliffWall?.[cell] === RAMP_HIDDEN_WALL && world.rampCell?.[cell] === RAMP_CELL.shoulder &&
  dropsLikeWall(world, cell);

/**
 * Least corner range (world units) of a ramp's shoulder cell drawn as rock: steeper than an earth shoulder ever grades
 * (its eased peak stays near 0.6), so only a retaining step (between a switchback's legs, along a raised or cut
 * ramp's side) or the short shoulder beside a wall's end reaches it.
 */
export const RAMP_ROCK_DROP = CLIFF_LEVEL_HEIGHT;

const isRampRockDrop = (world: CliffLayers, cell: number) => {
  if (world.rampCell?.[cell] !== RAMP_CELL.shoulder || world.cliffWall?.[cell] || !world.heights) return false;
  const stride = world.cellsX + 1, corner = Math.floor(cell / world.cellsX) * stride + (cell % world.cellsX);
  return readCornerRange(world.heights, [corner, corner + 1, corner + stride, corner + stride + 1]) >= RAMP_ROCK_DROP;
};

/**
 * Whether a ramp's shoulder cell (no wall under it) is a rock retaining wall (owner 2026-12-04: a ramp cut into rock,
 * the cliff's own rock between a switchback's legs and along its drops): it drops at least RAMP_ROCK_DROP and so does
 * a cell beside it (a lone steep cell would stand as a rock spike or sink as a rock pit).
 */
export const isRampRockCell = (world: CliffLayers, cell: number) => {
  if (!isRampRockDrop(world, cell)) return false;
  const x = cell % world.cellsX, z = Math.floor(cell / world.cellsX);
  return (x > 0 && isRampRockDrop(world, cell - 1)) || (x < world.cellsX - 1 && isRampRockDrop(world, cell + 1)) ||
    (z > 0 && isRampRockDrop(world, cell - world.cellsX)) ||
    (z < world.cellsZ - 1 && isRampRockDrop(world, cell + world.cellsX));
};

/**
 * Whether a cell is drawn as a continuous rock face (the wall skirt), not as a boulder band: a cliff wall, a hidden
 * wall in a ramp's shoulder or a ramp's rock retaining wall (render only: gameplay reads the saved wall mask).
 */
export const isCliffFaceCell = (world: CliffLayers, cell: number) =>
  isRampRockCell(world, cell) || ((world.cliffWall?.[cell] === 1 || isShoulderWallCell(world, cell)) &&
  (world.cliffStyle?.[cell] ?? CLIFF_FACE_STYLE) === CLIFF_FACE_STYLE);


/** A cell's lowest and highest corner heights. */
const readCornerSpan = (world: CliffLayers, heights: Float32Array, cell: number) => {
  const stride = world.cellsX + 1, corner = Math.floor(cell / world.cellsX) * stride + (cell % world.cellsX);
  const corners = [corner, corner + 1, corner + stride, corner + stride + 1].map(vertex => heights[vertex]!);
  return { highest: Math.max(...corners), lowest: Math.min(...corners) };
};

/** Whether a cell lies at a ramp rock wall's foot (a corner below the rock's mid height). */
const isAtRockFoot = (world: CliffLayers, cell: number, rock: number) => {
  if (!world.heights) return false;
  const { highest, lowest } = readCornerSpan(world, world.heights, rock);
  return readCornerSpan(world, world.heights, cell).lowest < (highest + lowest) / 2;
};

/** The cells along a cell's edges (none past the map's border). */
const listEdgeCells = (world: CliffLayers, cell: number) => {
  const x = cell % world.cellsX, z = Math.floor(cell / world.cellsX), cells: number[] = [];
  if (x > 0) cells.push(cell - 1);
  if (x < world.cellsX - 1) cells.push(cell + 1);
  if (z > 0) cells.push(cell - world.cellsX);
  if (z < world.cellsZ - 1) cells.push(cell + world.cellsX);
  return cells;
};

/**
 * Whether a shoulder cell beside a bend fill's ramp rock wall belongs to the rock rather than the ramp's own ground:
 * its foot, or its top away from the walkable surface (a landing filled up to a plateau's corner, the rock running on
 * from a cliff wall). They are drawn with the wall's edge like a cliff, not kept open; the shoulder strip between the
 * surface and the rock's top stays the ramp's ground. Only where the fill raised the cell or the rock.
 */
const isRampRockEdge = (world: CliffLayers, fill: Uint8Array, cell: number) => {
  const edgeCells = listEdgeCells(world, cell);
  const rocks = edgeCells.filter(edge => (fill[cell] === 1 || fill[edge] === 1) && isRampRockCell(world, edge));
  if (rocks.length === 0) return false;
  if (rocks.some(rock => isAtRockFoot(world, cell, rock))) return true;
  return edgeCells.every(edge => world.rampCell?.[edge] !== RAMP_CELL.surface);
};

/**
 * Whether a point lies on a ramp's own ground (its surface or a shoulder cell without wall rock): the drawn terrain
 * keeps the ramp's heightfield there; a wall's rock ends bluntly beside it.
 */
export const isOpenRampPoint = (world: CliffLayers, x: number, z: number) => {
  if (!isRampPoint(world, x, z)) return false;
  const cellX = Math.min(world.cellsX - 1, Math.max(0, Math.floor(x)));
  const cellZ = Math.min(world.cellsZ - 1, Math.max(0, Math.floor(z)));
  const cell = cellZ * world.cellsX + cellX;
  if (isShoulderWallCell(world, cell) || isRampRockCell(world, cell)) return false;
  if (!world.rampFill || world.rampCell?.[cell] === RAMP_CELL.surface) return true;
  return !isRampRockEdge(world, world.rampFill, cell);
};

/** Offsets (cells) to the corners of the render quads around a point. */
const QUAD_CORNERS = [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]] as const;

/** Whether a render quad around a point has a corner on a ramp's own ground (drawn at its heightfield). */
export const isBesideOpenRamp = (world: CliffLayers, x: number, z: number) =>
  QUAD_CORNERS.some(([dx, dz]) => isOpenRampPoint(world, x + dx, z + dz));

/** Whether a cell is a cliff wall drawn as a band of boulders. */
export const isCliffBoulderCell = (world: CliffLayers, cell: number) =>
  world.cliffWall?.[cell] === 1 && !isCliffFaceCell(world, cell);

/** Whether a cell is a cliff wall of either style. */
export const isAnyCliffWallCell = (world: CliffLayers, cell: number) => world.cliffWall?.[cell] === 1;

export type CliffCellTest = (world: CliffLayers, cell: number) => boolean;

/** Whether the map has any wall cell the test accepts. */
export const hasCliffCells = (world: CliffLayers, accepts: CliffCellTest) => {
  const walls = world.cliffWall;
  if (!walls) return false;
  for (let cell = 0; cell < walls.length; cell += 1) if (accepts(world, cell)) return true;
  return false;
};

/** Distance (cells) from a point to the nearest accepted wall cell's square, `reach` when none lies closer. */
export const measureCliffDistance = (world: CliffLayers, x: number, z: number, reach: number,
  accepts: CliffCellTest) => {
  if (!world.cliffWall) return reach;
  let best = reach;
  const minX = Math.max(0, Math.floor(x - reach)), maxX = Math.min(world.cellsX - 1, Math.floor(x + reach));
  const minZ = Math.max(0, Math.floor(z - reach)), maxZ = Math.min(world.cellsZ - 1, Math.floor(z + reach));
  for (let cellZ = minZ; cellZ <= maxZ; cellZ += 1) {
    const dz = Math.max(cellZ - z, 0, z - cellZ - 1);
    if (dz >= best) continue;
    for (let cellX = minX; cellX <= maxX; cellX += 1) {
      if (!accepts(world, cellZ * world.cellsX + cellX)) continue;
      best = Math.min(best, Math.hypot(Math.max(cellX - x, 0, x - cellX - 1), dz));
    }
  }
  return best;
};

/** Whether an accepted wall cell lies closer than `reach` cells to a point. */
export const isNearCliffWall = (world: CliffLayers, x: number, z: number, reach: number,
  accepts: CliffCellTest = isAnyCliffWallCell) => measureCliffDistance(world, x, z, reach, accepts) < reach;

type ShapedLayers = GridSize & { cliffWall?: Uint8Array; rampCell?: Uint8Array };

/** Whether a cell is a cliff wall or part of a ramp: ground the Terrain-tab brushes never reshape (plan v2 Q1). */
const isShapedCell = (world: ShapedLayers, cellX: number, cellZ: number) =>
  isCliffWallCell(world, cellX, cellZ) || isRampCell(world, cellZ * world.cellsX + cellX);

/** Whether a vertex is a corner of a cliff wall or ramp cell (Terrain-tab brushes leave those vertices alone). */
export const isCliffWallVertex = (world: ShapedLayers, x: number, z: number) => {
  if (!world.cliffWall && !world.rampCell) return false;
  for (let cellZ = z - 1; cellZ <= z; cellZ += 1) {
    if (cellZ < 0 || cellZ >= world.cellsZ) continue;
    for (let cellX = x - 1; cellX <= x; cellX += 1) {
      if (cellX >= 0 && cellX < world.cellsX && isShapedCell(world, cellX, cellZ)) return true;
    }
  }
  return false;
};
