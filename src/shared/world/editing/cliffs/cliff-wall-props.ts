import { type CellRegion, isInRegion } from "../../grid-geometry";
import { invalidatePropCellIndex } from "../../prop-cell-index";
import { BLOCKING, PROP, type WorldData } from "../../world-data";
import { removePropsWhere } from "../prop-removal";
import { isCliffProtectedVertex } from "./cliff-protection";
import { ROCK_MOVE_REACH, WALL_PROP_CLEARANCE } from "./constants";

/** Where the quarry rocks standing in a wall go: their new cells, and the rocks without a free cell. */
export interface QuarryRockPlan {
  moves: { cell: number; index: number }[];
  stuck: number[];
}

/** What clearing a wall's props did: quarry rocks moved, other props removed, quarry rocks left in place. */
export interface CliffWallPropChanges {
  moved: number[];
  removed: number[];
  stuck: number[];
}

const isWallCell = (world: WorldData, x: number, z: number) =>
  x >= 0 && z >= 0 && x < world.cellsX && z < world.cellsZ && world.cliffWall?.[z * world.cellsX + x] === 1;

/**
 * Whether a prop at (x, z) stands in a wall cell or closer than the clearance to one: the wall's rock face would
 * swallow it (the wall skirt fills its cells from the foot to the lip).
 */
export const isInCliffWallZone = (world: WorldData, x: number, z: number) => {
  const cellX = Math.floor(x), cellZ = Math.floor(z);
  const reach = WALL_PROP_CLEARANCE * WALL_PROP_CLEARANCE;
  for (let neighbourZ = cellZ - 1; neighbourZ <= cellZ + 1; neighbourZ += 1) {
    for (let neighbourX = cellX - 1; neighbourX <= cellX + 1; neighbourX += 1) {
      if (!isWallCell(world, neighbourX, neighbourZ)) continue;
      const gapX = Math.max(neighbourX - x, 0, x - neighbourX - 1);
      const gapZ = Math.max(neighbourZ - z, 0, z - neighbourZ - 1);
      if (gapX * gapX + gapZ * gapZ < reach) return true;
    }
  }
  return false;
};

/** Whether the live prop stands inside the region and in a wall's zone. */
const isWallZoneProp = (world: WorldData, cells: CellRegion, index: number) => {
  const x = world.props.x[index]!, z = world.props.z[index]!;
  return isInRegion(cells, Math.floor(x), Math.floor(z)) && isInCliffWallZone(world, x, z);
};

const isQuarryRock = (world: WorldData, index: number) => world.props.types[index] === PROP.largeRock;

/** Whether any quarry rock stands in the region (else no rock can block a wall there). */
export const hasQuarryRockIn = (world: WorldData, cells: CellRegion) => {
  const { props } = world;
  for (let index = 0; index < props.count; index += 1) {
    if (isQuarryRock(world, index) && isInRegion(cells, Math.floor(props.x[index]!), Math.floor(props.z[index]!))) {
      return true;
    }
  }
  return false;
};

/**
 * Whether a quarry rock may stand on the cell: dry, free ground off every wall (the foot or the top), no other
 * blocking prop, building, road or authored object, and no rock moved there already.
 */
const canTakeQuarryRock = (world: WorldData, protectedVertices: ReadonlySet<number>, x: number, z: number,
  reserved: ReadonlySet<number>) => {
  const cell = z * world.cellsX + x;
  if (reserved.has(cell) || world.cliffWall?.[cell] === 1 || world.blocking[cell] !== BLOCKING.free) return false;
  const stride = world.cellsX + 1, corner = z * stride + x;
  for (const vertex of [corner, corner + 1, corner + stride, corner + stride + 1]) {
    if (world.waterDepth[vertex]! > 0) return false;
  }
  for (const [cornerX, cornerZ] of [[x, z], [x + 1, z], [x, z + 1], [x + 1, z + 1]] as const) {
    if (isCliffProtectedVertex(world, protectedVertices, cornerX, cornerZ)) return false;
  }
  return true;
};

/** The nearest cell (by its centre, then row-major) within reach and the region a quarry rock may move to, or -1. */
const findQuarryRockCell = (world: WorldData, protectedVertices: ReadonlySet<number>, cells: CellRegion,
  index: number, reserved: ReadonlySet<number>) => {
  const x = world.props.x[index]!, z = world.props.z[index]!;
  const cellX = Math.floor(x), cellZ = Math.floor(z);
  let best = -1, bestDistance = Infinity;
  for (let candidateZ = cellZ - ROCK_MOVE_REACH; candidateZ <= cellZ + ROCK_MOVE_REACH; candidateZ += 1) {
    for (let candidateX = cellX - ROCK_MOVE_REACH; candidateX <= cellX + ROCK_MOVE_REACH; candidateX += 1) {
      if (!isInRegion(cells, candidateX, candidateZ)) continue;
      const distance = (candidateX + 0.5 - x) ** 2 + (candidateZ + 0.5 - z) ** 2;
      if (distance >= bestDistance) continue;
      if (!canTakeQuarryRock(world, protectedVertices, candidateX, candidateZ, reserved)) continue;
      best = candidateZ * world.cellsX + candidateX;
      bestDistance = distance;
    }
  }
  return best;
};

/**
 * Where every quarry rock in a wall's zone inside the region goes (prop order, deterministic): the nearest free
 * foot or top cell within reach; rocks without one are stuck.
 */
export const planQuarryRockMoves = (world: WorldData, protectedVertices: ReadonlySet<number>,
  cells: CellRegion): QuarryRockPlan => {
  const plan: QuarryRockPlan = { moves: [], stuck: [] };
  const reserved = new Set<number>();
  for (let index = 0; index < world.props.count; index += 1) {
    if (!isQuarryRock(world, index) || !isWallZoneProp(world, cells, index)) continue;
    const cell = findQuarryRockCell(world, protectedVertices, cells, index, reserved);
    if (cell < 0) {
      plan.stuck.push(index);
      continue;
    }
    reserved.add(cell);
    plan.moves.push({ cell, index });
  }
  return plan;
};

/** Moves the rocks to their cells' centres (the batch's terrain refresh grounds them and sets their blocking). */
const moveQuarryRocks = (world: WorldData, moves: QuarryRockPlan["moves"]) => {
  if (moves.length === 0) return;
  for (const { cell, index } of moves) {
    world.props.x[index] = (cell % world.cellsX) + 0.5;
    world.props.z[index] = Math.floor(cell / world.cellsX) + 0.5;
  }
  invalidatePropCellIndex(world);
};

/**
 * The props a Cliff brush wall would swallow, inside the region (owner 2026-12-02): quarry rocks are a resource,
 * so they move to the nearest free foot or top cell; every other prop there (small stones, pebbles, trees, plants,
 * decorations) is removed, as a mountain stamp clears its footprint. Rocks without a free cell stay (stuck).
 */
export const clearCliffWallProps = (world: WorldData, protectedVertices: ReadonlySet<number>,
  cells: CellRegion): CliffWallPropChanges => {
  const { moves, stuck } = planQuarryRockMoves(world, protectedVertices, cells);
  moveQuarryRocks(world, moves);
  const { removed } = removePropsWhere(world,
    index => !isQuarryRock(world, index),
    index => isWallZoneProp(world, cells, index));
  return { moved: moves.map(move => move.index), removed, stuck };
};
