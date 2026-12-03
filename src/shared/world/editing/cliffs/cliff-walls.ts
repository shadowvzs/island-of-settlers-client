import { type CellRegion, expandRegion, forEachRegionCell, isInRegion, isRegionEmpty } from "../../grid-geometry";
import { RAMP_HIDDEN_WALL } from "../../ramps";
import type { WorldData } from "../../world-data";
import type { CliffStroke } from "./cliff-stroke";
import {
  CLIFF_MIN_DROP, CLIFF_SHORE_HEIGHT, CLIFF_STYLES, CLIFF_WALL_MARGIN, CLIFF_WALL_RISE, LIFT_EPSILON
} from "./constants";

/** Lowest and highest corner and whether a corner is wet, of one cell. */
export const readCorners = (world: WorldData, x: number, z: number) => {
  const stride = world.cellsX + 1, corner = z * stride + x;
  const vertices = [corner, corner + 1, corner + stride, corner + stride + 1];
  let low = Infinity, high = -Infinity, wet = false;
  for (const vertex of vertices) {
    const height = world.heights[vertex]!;
    low = Math.min(low, height);
    high = Math.max(high, height);
    wet ||= world.waterDepth[vertex]! > 0;
  }
  return { high, low, vertices, wet };
};

/** Highest minus lowest ground within `reach` cells of the cell: the drop across the slope it sits on. */
const getLocalDrop = (world: WorldData, x: number, z: number) => {
  const stride = world.cellsX + 1, reach = CLIFF_MIN_DROP.reach;
  let low = Infinity, high = -Infinity;
  for (let vertexZ = Math.max(0, z - reach); vertexZ <= Math.min(world.cellsZ, z + 1 + reach); vertexZ += 1) {
    for (let vertexX = Math.max(0, x - reach); vertexX <= Math.min(world.cellsX, x + 1 + reach); vertexX += 1) {
      const height = world.heights[vertexZ * stride + vertexX]!;
      low = Math.min(low, height);
      high = Math.max(high, height);
    }
  }
  return high - low;
};

/**
 * Auto cliff's rule for one cell: beaches never; a corner rise of at least 1.2 over a local drop of at least the
 * minimum drop (lower on the coast: a cell touching water or below sea level + 1) becomes a wall.
 */
const isAutoWall = (world: WorldData, x: number, z: number) => {
  const { high, low, wet } = readCorners(world, x, z);
  if (high - low < CLIFF_WALL_RISE.auto) return false;
  if (low <= world.seaLevel + CLIFF_SHORE_HEIGHT.beach) return false;
  const coastal = wet || low <= world.seaLevel + CLIFF_SHORE_HEIGHT.coast;
  const minimumDrop = coastal ? CLIFF_MIN_DROP.coast : CLIFF_MIN_DROP.inland;
  return getLocalDrop(world, x, z) >= minimumDrop;
};

/** How a vertex ended the stroke against its start: 1 moved up, -1 moved down, 0 where it began. */
const readStrokeMove = (world: WorldData, stroke: CliffStroke, vertex: number) => {
  const start = stroke.origin.get(vertex);
  if (start === undefined || !stroke.changed.has(vertex)) return 0;
  const move = world.heights[vertex]! - start;
  if (Math.abs(move) <= LIFT_EPSILON) return 0;
  return Math.sign(move);
};

/**
 * Sheer's rule for one cell: on the stroke's outline (a corner it moved and one it did not move the same way: a ledge
 * tip the ledge rule dropped beside a lifted corner too) with a corner rise of at least 1.0. Natural steps inside the
 * painted area stay ordinary ground (they are not the stroke's wall).
 */
const isSheerWall = (world: WorldData, stroke: CliffStroke, x: number, z: number) => {
  const { high, low, vertices } = readCorners(world, x, z);
  if (high - low < CLIFF_WALL_RISE.sheer) return false;
  const moves = vertices.map(vertex => readStrokeMove(world, stroke, vertex));
  const up = moves.filter(move => move > 0).length, down = moves.filter(move => move < 0).length;
  if (up + down === 0) return false;
  return up < vertices.length && down < vertices.length;
};

/** A wall cell stays a wall (hysteresis) until its corner rise falls below 0.9. */
const keepsWall = (world: WorldData, x: number, z: number) => {
  const { high, low } = readCorners(world, x, z);
  return high - low >= CLIFF_WALL_RISE.keep;
};

const isNewWall = (world: WorldData, stroke: CliffStroke, x: number, z: number) =>
  stroke.settings.mode === "sheer" ? isSheerWall(world, stroke, x, z) : isAutoWall(world, x, z);

/**
 * The style of a cell after the stroke: new walls and walls the dabs touched take the stroke's style, other walls
 * keep theirs, ground without a wall goes back to 0 (cliff).
 */
const getWallStyle = (stroke: CliffStroke, wasWall: boolean, wall: boolean, previous: number, x: number,
  z: number) => {
  if (!wall) return 0;
  if (wasWall && !isInRegion(stroke.region, x, z)) return previous;
  return CLIFF_STYLES.indexOf(stroke.settings.style);
};

/**
 * On stroke release (never while brushing): the wall mask of the stroke's cells plus a margin, in a fixed
 * row-major scan (deterministic), and the wall style of those cells. Returns the derived cells (empty when the
 * stroke changed nothing).
 */
export const updateCliffWalls = (world: WorldData, stroke: CliffStroke): CellRegion => {
  if (isRegionEmpty(stroke.region)) return stroke.region;
  const cells = expandRegion(world, stroke.region, CLIFF_WALL_MARGIN);
  const walls = (world.cliffWall ??= new Uint8Array(world.cellsX * world.cellsZ));
  const styles = (world.cliffStyle ??= new Uint8Array(world.cellsX * world.cellsZ));
  forEachRegionCell(world, cells, (cell, x, z) => {
    if (walls[cell] === RAMP_HIDDEN_WALL) return;
    const wasWall = walls[cell] === 1;
    const wall = wasWall ? keepsWall(world, x, z) : isNewWall(world, stroke, x, z);
    walls[cell] = wall ? 1 : 0;
    styles[cell] = getWallStyle(stroke, wasWall, wall, styles[cell]!, x, z);
  });
  return cells;
};
