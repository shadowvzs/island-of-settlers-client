import { isAnyCliffWallCell, measureCliffDistance } from "../../cliff-relief";
import { type CellRegion, isInRegion } from "../../grid-geometry";
import { invalidatePropCellIndex } from "../../prop-cell-index";
import { BLOCKING, PROP, PROP_REMOVED, type WorldData } from "../../world-data";
import { type ClearedObjects, countClearedProps } from "../footprint-clearing";
import { removePropsAt } from "../prop-removal";
import { nativeFeatureStoneRadius } from "../terrain/generated-feature-prop-bounds";
import { createCliffProtectedVertices, isCliffProtectedVertex } from "./cliff-protection";
import {
  ROCK_FOOTPRINT_BOUND, ROCK_FOOTPRINT_PROPS, ROCK_MOVE_REACH, ROCK_SIDE_LIFT_TOLERANCE, UNCLEAR_ROCK_CELL_RANK,
  WALL_PROP_CLEARANCE
} from "./constants";

/** Where the quarry rocks standing in a wall go: their new cells, and the rocks without a free cell. */
export interface QuarryRockPlan {
  moves: { cell: number; index: number }[];
  stuck: number[];
}

/** What clearing a wall's props did: quarry rocks moved, the other props removed (counted by kind). */
export interface CliffWallPropChanges {
  cleared: ClearedObjects;
  moved: number[];
  removed: number[];
}

/** Distance (cells) from (x, z) to the nearest wall cell, `reach` when none lies closer. */
const getWallDistance = (world: WorldData, x: number, z: number, reach: number) =>
  measureCliffDistance(world, x, z, reach, isAnyCliffWallCell);

/**
 * Whether a prop at (x, z) whose footprint reaches `footprint` cells from its centre crosses a wall cell or
 * comes closer than the clearance to one: the wall's rock face would swallow it, or it would hang over the
 * break line (the wall skirt fills its cells from the foot to the lip).
 */
export const isInCliffWallZone = (world: WorldData, x: number, z: number, footprint = 0) => {
  const reach = footprint + WALL_PROP_CLEARANCE;
  return getWallDistance(world, x, z, reach) < reach;
};

/**
 * The horizontal footprint radius of a prop (owner 2026-12-02 review): rock props measure their stones (the
 * renderer's own recipe; position-independent), other props count from their trunk or stem point. Memoised
 * per prop for one release.
 */
const createFootprintReader = (world: WorldData) => {
  const radii = new Map<number, number>();
  return (index: number) => {
    if (!ROCK_FOOTPRINT_PROPS.has(world.props.types[index]!)) return 0;
    let radius = radii.get(index);
    if (radius === undefined) {
      radius = nativeFeatureStoneRadius(world, index);
      radii.set(index, radius);
    }
    return radius;
  };
};

type FootprintReader = ReturnType<typeof createFootprintReader>;

/** Whether the live prop stands inside the region and its footprint in a wall's zone (cheap bound first). */
const isWallZoneProp = (world: WorldData, cells: CellRegion, footprintOf: FootprintReader, index: number) => {
  const x = world.props.x[index]!, z = world.props.z[index]!;
  if (!isInRegion(cells, Math.floor(x), Math.floor(z))) return false;
  if (isInCliffWallZone(world, x, z)) return true;
  if (!ROCK_FOOTPRINT_PROPS.has(world.props.types[index]!)) return false;
  if (!isInCliffWallZone(world, x, z, ROCK_FOOTPRINT_BOUND * world.props.scale[index]!)) return false;
  return isInCliffWallZone(world, x, z, footprintOf(index));
};

const isQuarryRock = (world: WorldData, index: number) => world.props.types[index] === PROP.largeRock;

/**
 * Whether a quarry rock may stand on the cell: dry, free ground off every wall (the foot or the top), no
 * other blocking prop, building, road or authored object, and no rock moved there already.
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

/** Mean Cliff brush lift of a cell's corners: which side of a wall (top or foot) the cell is on. */
const getCellLift = (world: WorldData, x: number, z: number) => {
  if (!world.cliffLift) return 0;
  const stride = world.cellsX + 1, corner = z * stride + x;
  const corners = [corner, corner + 1, corner + stride, corner + stride + 1];
  return corners.reduce((sum, vertex) => sum + world.cliffLift![vertex]!, 0) / corners.length;
};

/** Where a quarry rock looks for a new cell, and how much room from the walls its footprint needs. */
interface RockSearch {
  cells: CellRegion;
  index: number;
  protectedVertices: ReadonlySet<number>;
  reach: number;
  reserved: ReadonlySet<number>;
  /**
   * The lift of the rock's own side, or null when it stands in the face (then the foot or the top will do).
   */
  side: number | null;
}

/**
 * Ranks a candidate cell: clear of the walls by its nearness, else after every clear cell by its shortfall.
 */
const rankRockCell = (world: WorldData, search: RockSearch, candidateX: number, candidateZ: number) => {
  const x = candidateX + 0.5, z = candidateZ + 0.5;
  const shortfall = search.reach - getWallDistance(world, x, z, search.reach);
  if (shortfall <= 0) return (x - world.props.x[search.index]!) ** 2 + (z - world.props.z[search.index]!) ** 2;
  return UNCLEAR_ROCK_CELL_RANK + shortfall;
};

const isOnRockSide = (world: WorldData, search: RockSearch, candidateX: number, candidateZ: number) =>
  search.side === null ||
  Math.abs(getCellLift(world, candidateX, candidateZ) - search.side) <= ROCK_SIDE_LIFT_TOLERANCE;

/**
 * The best cell within reach and the region a quarry rock may move to (by `rankRockCell`, then row-major),
 * or -1; `clear` tells whether its footprint keeps the clearance there.
 */
const findQuarryRockCell = (world: WorldData, search: RockSearch) => {
  const cellX = Math.floor(world.props.x[search.index]!), cellZ = Math.floor(world.props.z[search.index]!);
  let cell = -1, bestRank = Infinity;
  for (let candidateZ = cellZ - ROCK_MOVE_REACH; candidateZ <= cellZ + ROCK_MOVE_REACH; candidateZ += 1) {
    for (let candidateX = cellX - ROCK_MOVE_REACH; candidateX <= cellX + ROCK_MOVE_REACH; candidateX += 1) {
      if (!isInRegion(search.cells, candidateX, candidateZ)) continue;
      if (!isOnRockSide(world, search, candidateX, candidateZ)) continue;
      const rank = rankRockCell(world, search, candidateX, candidateZ);
      if (rank >= bestRank) continue;
      if (!canTakeQuarryRock(world, search.protectedVertices, candidateX, candidateZ, search.reserved)) continue;
      cell = candidateZ * world.cellsX + candidateX;
      bestRank = rank;
    }
  }
  return { cell, clear: bestRank < UNCLEAR_ROCK_CELL_RANK, rank: bestRank };
};

/** How far the rock's footprint falls short of the clearance where it stands now (0 when clear). */
const getRockShortfall = (world: WorldData, index: number, reach: number) => {
  const x = world.props.x[index]!, z = world.props.z[index]!;
  return Math.max(0, reach - getWallDistance(world, x, z, reach));
};

/**
 * Where one quarry rock goes: a rock in the face takes the best free cell on either side or is stuck (-1);
 * a rock that only overhangs the break line moves inward on its own side, and stays when no cell there
 * improves on it.
 */
const planQuarryRock = (world: WorldData, protectedVertices: ReadonlySet<number>, cells: CellRegion,
  footprintOf: FootprintReader, index: number, reserved: ReadonlySet<number>) => {
  const x = world.props.x[index]!, z = world.props.z[index]!;
  const inFace = isInCliffWallZone(world, x, z);
  const reach = footprintOf(index) + WALL_PROP_CLEARANCE;
  const side = inFace ? null : getCellLift(world, Math.floor(x), Math.floor(z));
  const found = findQuarryRockCell(world, { cells, index, protectedVertices, reach, reserved, side });
  if (inFace || found.clear || found.cell < 0) return found.cell;
  const improves = found.rank - UNCLEAR_ROCK_CELL_RANK < getRockShortfall(world, index, reach);
  return improves ? found.cell : null;
};

/**
 * Where every quarry rock whose footprint is in a wall's zone inside the region goes (prop order,
 * deterministic): the nearest cell its footprint keeps clear of the walls (inward on its own side when it
 * only overhangs the break line). Rocks in the face without a free cell are stuck; overhanging rocks
 * without a better cell stay.
 */
const planQuarryRockMoves = (world: WorldData, protectedVertices: ReadonlySet<number>,
  cells: CellRegion, footprintOf = createFootprintReader(world)): QuarryRockPlan => {
  const plan: QuarryRockPlan = { moves: [], stuck: [] };
  const reserved = new Set<number>();
  for (let index = 0; index < world.props.count; index += 1) {
    if (!isQuarryRock(world, index) || !isWallZoneProp(world, cells, footprintOf, index)) continue;
    const cell = planQuarryRock(world, protectedVertices, cells, footprintOf, index, reserved);
    if (cell === null) continue;
    if (cell < 0) {
      plan.stuck.push(index);
      continue;
    }
    reserved.add(cell);
    plan.moves.push({ cell, index });
  }
  return plan;
};

/**
 * Moves the rocks to their cells' centres (the batch's terrain refresh grounds them and sets their
 * blocking).
 */
const moveQuarryRocks = (world: WorldData, moves: QuarryRockPlan["moves"]) => {
  if (moves.length === 0) return;
  for (const { cell, index } of moves) {
    world.props.x[index] = (cell % world.cellsX) + 0.5;
    world.props.z[index] = Math.floor(cell / world.cellsX) + 0.5;
  }
  invalidatePropCellIndex(world);
};

/**
 * The props a Cliff brush wall would swallow or leave hanging over its break line, inside the region (owner
 * 2026-12-02): quarry rocks are a resource, so they move to the nearest cell their footprint keeps clear of
 * the walls (never onto an authored or live object); every other prop there (small stones, pebbles, trees,
 * plants, decorations) is removed, as a mountain stamp clears its footprint, and so is a quarry rock in the
 * face without a free cell (owner Q22: the edit clears its footprint). Rock props count their whole stone
 * footprint.
 */
export const clearCliffWallProps = (world: WorldData, cells: CellRegion): CliffWallPropChanges => {
  const footprintOf = createFootprintReader(world);
  const authored = createCliffProtectedVertices(world);
  const { moves, stuck } = planQuarryRockMoves(world, authored, cells, footprintOf);
  moveQuarryRocks(world, moves);
  const removed = [...stuck];
  for (let index = 0; index < world.props.count; index += 1) {
    if (world.props.types[index] === PROP_REMOVED || isQuarryRock(world, index)) continue;
    if (isWallZoneProp(world, cells, footprintOf, index)) removed.push(index);
  }
  const cleared = countClearedProps(world, removed);
  removePropsAt(world, removed);
  return { cleared, moved: moves.map(move => move.index), removed };
};
