import {
  type CliffCellTest, isCliffFaceCell, isOpenRampPoint, isRampRockCell, measureCliffDistance, RAMP_ROCK_DROP
} from "../../shared/world/cliff-relief";
import { type GridSize, sampleSmooth } from "../../shared/world/grid-geometry";
import { isRampSurfacePoint, RAMP_CELL } from "../../shared/world/ramps";
import { deriveSeed } from "../../shared/world/rng";
import { valueNoise2 } from "./sdf-math";

/**
 * The 2D ground facts the cliff wall skirt reads per column (terrain tiers plan v2, 3.5): distance to the nearest
 * cliff-face wall cell, the rendered ground's gradient and the local foot and lip levels, sampled on a fine grid
 * around one terrain chunk. Every value is a pure function of the world at that point, so neighbouring chunks
 * agree wherever their grids overlap (seamless chunk joins).
 */

/** Grid spacing (cells). */
export const SKIRT_GRID_STEP = 0.25;
/** Cells searched around a point for face cells: farther points read this distance (outside every skirt). */
const SKIRT_WALL_SEARCH = 3;
/** Share of a wall's rise under its lip level that still counts as the top (the break of the edge). */
export const BREAK_SHARE = 0.06;
/** Grid steps searched for the break line around a point. */
const BREAK_SEARCH = 10;
/** Radius (cells) the wall direction is averaged over. */
const WALL_RADIUS = 1;
/** Radius (cells) over which the top's inward reach is read (past the face's widest relief and foot flare). */
const TOP_REACH_RADIUS = 2;

export interface SkirtRect {
  maxX: number;
  maxZ: number;
  minX: number;
  minZ: number;
}

export interface SkirtGrid {
  /** The face cells this grid's walls are made of (one step of nested tiers: cliff-skirt-steps.ts). */
  accepts: CliffCellTest;
  columns: number;
  /**
   * The level where the drawn ground in front of a face meets it, from which the face stands on its foot plinth: the
   * foot (`low`, the same array when nothing raises it), or a ramp's own ground in front of a wall the ramp's shoulder
   * buried (it keeps its heightfield over the wall's foot), so the face's relief never overhangs that ground.
   */
  contact: Float32Array;
  /**
   * Ground gradient averaged over WALL_RADIUS: across a wall it is the wall's own uphill direction and rise (the
   * skirt shifts the ground along it), on open ground it stays small.
   */
  wallX: Float32Array;
  wallZ: Float32Array;
  /** Ground gradient (rise per cell). */
  gradientX: Float32Array;
  /** The heightfield (the top's own ground inside the break line, where its level may differ from the lip). */
  ground: Float32Array;
  gradientZ: Float32Array;
  /**
   * The lip and foot levels of a wall there: the highest and lowest corner of the nearest face cell (the heights keep
   * within their vertices next to Cliff brush walls, so these are the true top and foot); the ground elsewhere.
   */
  high: Float32Array;
  /**
   * The drawn lip level: `high`, but never over the top's own ground just inside the edge (capLipByTop). The drawn
   * top, the slab's top and what grows on it stand at it; the wall's shape and the top test keep `high`.
   */
  lip: Float32Array;
  low: Float32Array;
  /** Distance (cells) to the nearest ramp surface cell, capped at RAMP_GAP_SEARCH: a wall's rock ends before it. */
  rampGap: Float32Array;
  rows: number;
  /**
   * Signed horizontal distance (cells) to the break line of a face wall: negative on the top (ground at the lip
   * level), positive over the wall and its foot; ±BREAK_SEARCH far from any break line.
   */
  signedTop: Float32Array;
  /**
   * The deepest the top reaches inside its break line within TOP_REACH_RADIUS (cells): small at a thin nose or a
   * one-vertex corner of a top, where the face's relief would cut through the slab.
   */
  topReach: Float32Array;
  /** Distance (cells) to the nearest face cell, capped at SKIRT_WALL_SEARCH. */
  wallDistance: Float32Array;
  x0: number;
  z0: number;
}

/** A face cell's foot and lip levels for one grid: [lowest, highest]. */
export type CellLevels = (world: CliffWorld, cellX: number, cellZ: number) => readonly [number, number];

export type CliffWorld = GridSize & {
  cliffLift?: Float32Array;
  cliffStyle?: Uint8Array;
  cliffWall?: Uint8Array;
  heights: Float32Array;
  rampCell?: Uint8Array;
  rampDelta?: Float32Array;
  seed: number;
};

/** How a square window folds its values (the mean). */
interface WindowFold {
  finish: (folded: number, count: number) => number;
  fold: (folded: number, value: number) => number;
  start: number;
}

const MEAN: WindowFold = {
  finish: (folded, count) => folded / count, fold: (folded, value) => folded + value, start: 0
};
const MAX: WindowFold = { finish: folded => folded, fold: Math.max, start: -Infinity };
const MIN: WindowFold = { finish: folded => folded, fold: Math.min, start: Infinity };

/** Grid steps of the top mask's closing: pits and notches of the outline narrower than about a cell are bridged. */
const MIN_FEATURE = 2;

/** One pass of a sliding window along rows (`step` 1) or columns (`step` = columns). */
const foldPass = (values: Float32Array, columns: number, rows: number, radius: number, along: "row" | "column",
  window: WindowFold) => {
  const result = new Float32Array(values.length);
  const size = along === "row" ? columns : rows, step = along === "row" ? 1 : columns;
  for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
    const position = along === "row" ? column : row, base = row * columns + column - position * step;
    let folded = window.start, count = 0;
    for (let offset = Math.max(0, position - radius); offset <= Math.min(size - 1, position + radius); offset += 1) {
      folded = window.fold(folded, values[base + offset * step]!);
      count += 1;
    }
    result[row * columns + column] = window.finish(folded, count);
  }
  return result;
};

/** Square window filter (separable: rows, then columns). */
const filterWindow = (values: Float32Array, columns: number, rows: number, radius: number, window: WindowFold) =>
  foldPass(foldPass(values, columns, rows, radius, "row", window), columns, rows, radius, "column", window);

/** Central differences of the ground on the grid (one-sided at its border). */
const createGradients = (ground: Float32Array, columns: number, rows: number) => {
  const gradientX = new Float32Array(ground.length), gradientZ = new Float32Array(ground.length);
  for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
    const left = Math.max(0, column - 1), right = Math.min(columns - 1, column + 1);
    const up = Math.max(0, row - 1), down = Math.min(rows - 1, row + 1);
    const index = row * columns + column;
    const riseX = ground[row * columns + right]! - ground[row * columns + left]!;
    const riseZ = ground[down * columns + column]! - ground[up * columns + column]!;
    gradientX[index] = riseX / ((right - left) * SKIRT_GRID_STEP);
    gradientZ[index] = riseZ / ((down - up) * SKIRT_GRID_STEP);
  }
  return { gradientX, gradientZ };
};

/**
 * The grid over `rect` grown by `pad` cells, aligned to the world grid step, of the face walls `accepts` takes (one
 * step of nested tiers, cliff-skirt-steps.ts; every face wall by default).
 */
export const createSkirtGrid = (world: CliffWorld, rect: SkirtRect, pad: number,
  accepts: CliffCellTest = isCliffFaceCell, levelsOf: CellLevels = cellLevels): SkirtGrid => {
  const x0 = Math.floor((rect.minX - pad) / SKIRT_GRID_STEP) * SKIRT_GRID_STEP;
  const z0 = Math.floor((rect.minZ - pad) / SKIRT_GRID_STEP) * SKIRT_GRID_STEP;
  const columns = Math.ceil((rect.maxX + pad - x0) / SKIRT_GRID_STEP) + 1;
  const rows = Math.ceil((rect.maxZ + pad - z0) / SKIRT_GRID_STEP) + 1;
  const ground = new Float32Array(columns * rows), wallDistance = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
    const x = x0 + column * SKIRT_GRID_STEP, z = z0 + row * SKIRT_GRID_STEP;
    ground[row * columns + column] = sampleSmooth(world, world.heights, x, z);
    wallDistance[row * columns + column] = measureCliffDistance(world, x, z, SKIRT_WALL_SEARCH, accepts);
  }
  const wallRadius = Math.round(WALL_RADIUS / SKIRT_GRID_STEP);
  const { gradientX, gradientZ } = createGradients(ground, columns, rows);
  const grid: SkirtGrid = {
    accepts, columns, contact: ground, gradientX, gradientZ, ground, high: ground, lip: ground, low: ground, rampGap: ground, rows,
    signedTop: ground,
    topReach: ground,
    wallX: filterWindow(gradientX, columns, rows, wallRadius, MEAN),
    wallZ: filterWindow(gradientZ, columns, rows, wallRadius, MEAN),
    wallDistance, x0, z0
  };
  const levels = readWallLevels(world, grid, ground, { accepts, levelsOf });
  const signedTop = shapeBreakLine(grid, measureBreakDistance(grid, readOwnGround(world, grid, levels.rock), levels),
    world.seed);
  const inward = signedTop.map(breakDistance => Math.max(0, -breakDistance));
  const topReach = filterWindow(inward, columns, rows, Math.round(TOP_REACH_RADIUS / SKIRT_GRID_STEP), MAX);
  const shaped = { ...grid, ...smoothLevels(grid, levels), signedTop, topReach };
  return {
    ...shaped, contact: readFaceContact(world, shaped, levels.rock), lip: capLipByTop(world, shaped),
    rampGap: measureRampGaps(world, grid)
  };
};

/** Break distance (cells) in front of a face where the ground it stands on is read: past its farthest foot plinth. */
const CONTACT_BREAK = 1;
/** Grid steps a contact's rise over the foot is spread and then averaged over (no step in the face's relief). */
const CONTACT_SPREAD = 2;

/**
 * How far a ramp's own ground in front of a wall point stands over the foot (0 elsewhere): read past the face on the
 * break distance's gradient, never over the lip.
 */
const readContactRise = (world: CliffWorld, grid: SkirtGrid, index: number) => {
  const x = grid.x0 + (index % grid.columns) * SKIRT_GRID_STEP;
  const z = grid.z0 + Math.floor(index / grid.columns) * SKIRT_GRID_STEP;
  const [frontX, frontZ] = projectOnBreak(grid, x, z, CONTACT_BREAK);
  if (!isOpenRampPoint(world, frontX, frontZ)) return 0;
  const ground = Math.min(sampleSmooth(world, world.heights, frontX, frontZ), grid.high[index]!);
  return Math.max(0, ground - grid.low[index]!);
};

/**
 * The contact level (SkirtGrid.contact): a ramp rock wall reads its foot on the ground the ramp shaped (its `low`
 * already), a buried wall's face stands on the ramp's ground in front of it. The rise is spread and averaged, so the
 * face's plinth follows the ground smoothly; without a ramp's ground over a foot the grid keeps `low` itself.
 */
const readFaceContact = (world: CliffWorld, grid: SkirtGrid, rock: Uint8Array) => {
  if (!world.rampCell) return grid.low;
  const rise = new Float32Array(grid.low.length);
  let raised = false;
  for (let index = 0; index < rise.length; index += 1) {
    if (rock[index] || grid.wallDistance[index]! >= SKIRT_WALL_SEARCH) continue;
    rise[index] = readContactRise(world, grid, index);
    raised ||= rise[index]! > 0;
  }
  if (!raised) return grid.low;
  const spread = filterWindow(filterWindow(rise, grid.columns, grid.rows, CONTACT_SPREAD, MAX), grid.columns,
    grid.rows, CONTACT_SPREAD, MEAN);
  return grid.low.map((low, index) => low + spread[index]!);
};

/**
 * A wall's own ground: the heightfield without the ramps' change (rampDelta). A wall's levels, its top and its break
 * line read it, so the wall runs on along its own line through a ramp's shoulders to the ramp (where its rock ends
 * bluntly) instead of tapering down and turning along the slope the ramp cut into the top.
 */
const sampleOwnGround = (world: CliffWorld, x: number, z: number) => {
  const height = sampleSmooth(world, world.heights, x, z);
  return world.rampDelta ? height - sampleSmooth(world, world.rampDelta, x, z) : height;
};

/** The grid's own ground; by a ramp rock wall (`rock`) the ground as the ramp shaped it, the wall retaining it. */
const readOwnGround = (world: CliffWorld, grid: SkirtGrid, rock: Uint8Array) => {
  if (!world.rampDelta) return grid.ground;
  return grid.ground.map((height, index) => rock[index] ? height : sampleOwnGround(world,
    grid.x0 + (index % grid.columns) * SKIRT_GRID_STEP, grid.z0 + Math.floor(index / grid.columns) * SKIRT_GRID_STEP));
};

/** Cells searched around a point for a ramp's surface (past the farthest end a wall's rock is given there). */
const RAMP_GAP_SEARCH = 2;

const isRampSurfaceCell: CliffCellTest = (world, cell) => world.rampCell?.[cell] === RAMP_CELL.surface;

/** The grid's distances to the ramp surfaces (SkirtGrid.rampGap); a world without ramps reads none. */
const measureRampGaps = (world: CliffWorld, grid: SkirtGrid) => {
  const gaps = new Float32Array(grid.ground.length).fill(RAMP_GAP_SEARCH);
  if (!world.rampCell) return gaps;
  for (let index = 0; index < gaps.length; index += 1) {
    const x = grid.x0 + (index % grid.columns) * SKIRT_GRID_STEP;
    const z = grid.z0 + Math.floor(index / grid.columns) * SKIRT_GRID_STEP;
    if (isRampSurfacePoint(world, x, z)) gaps[index] = 0;
    else if (grid.wallDistance[index]! < SKIRT_WALL_SEARCH) {
      gaps[index] = measureCliffDistance(world, x, z, RAMP_GAP_SEARCH, isRampSurfaceCell);
    }
  }
  return gaps;
};

/** Cells inside the break line where the top's own ground sets the drawn lip level (past the moved edge rows). */
const TOP_GROUND_DEPTH = 1.1;
/** Break distance (cells) out to which the lip level is capped (the band of the skirt and its moved terrain). */
const TOP_CAP_SPAN = 3;
/** Least share of the wall's rise the inner ground must stand at to cap the lip (top ground, not a notch's floor). */
const TOP_CAP_MIN_SHARE = 0.5;
/** Offsets (cells) along the edge and further inward of the inner ground samples. */
const TOP_SAMPLE_OFFSETS = [-0.75, 0, 0.75];
const TOP_SAMPLE_DEPTHS = [0, 0.45, 0.9];
/** Most the cap lowers the lip (world units): a dished top, never a lip sunk under the rough top's teeth. */
const TOP_CAP_MAX_DROP = 0.6;
/** Projection steps onto the curve inside the break line. */
const TOP_PROJECTION_STEPS = 3;

/** A point moved along the break distance's gradient onto its level `target` (a few Newton steps). */
const projectOnBreak = (grid: SkirtGrid, x: number, z: number, target: number) => {
  let px = x, pz = z;
  for (let step = 0; step < TOP_PROJECTION_STEPS; step += 1) {
    const towardX = sampleSkirtGrid(grid, grid.signedTop, px - SKIRT_GRID_STEP, pz) -
      sampleSkirtGrid(grid, grid.signedTop, px + SKIRT_GRID_STEP, pz);
    const towardZ = sampleSkirtGrid(grid, grid.signedTop, px, pz - SKIRT_GRID_STEP) -
      sampleSkirtGrid(grid, grid.signedTop, px, pz + SKIRT_GRID_STEP);
    const length = Math.hypot(towardX, towardZ);
    if (length < 1e-4) break;
    const move = (sampleSkirtGrid(grid, grid.signedTop, px, pz) - target) / length;
    px += towardX * move;
    pz += towardZ * move;
  }
  return [px, pz] as const;
};

/**
 * The lip level never stands over the top's own ground just inside the edge: a top lower than its face cells'
 * highest corner (an uneven or dished top, a prop's settled ground) would otherwise get a raised turf rim along the
 * lip with the slab's rock teeth along its inner side and a bowl inside it. The top then runs on, continuous, out to the lip.
 */
const capLipByTop = (world: CliffWorld, grid: SkirtGrid) => grid.high.map((high, index) => {
  const breakDistance = grid.signedTop[index]!, low = grid.low[index]!;
  if (Math.abs(breakDistance) > TOP_CAP_SPAN || high - low <= 0) return high;
  const x = grid.x0 + (index % grid.columns) * SKIRT_GRID_STEP;
  const z = grid.z0 + Math.floor(index / grid.columns) * SKIRT_GRID_STEP;
  const [topX, topZ] = projectOnBreak(grid, x, z, -TOP_GROUND_DEPTH);
  // the highest inner ground over a patch along the edge and inward over the render quad next to the moved edge rows:
  // a low vertex of a rough top never pulls the lip down, a higher one beside it never stands over the drawn top
  const length = Math.hypot(topX - x, topZ - z) || 1;
  const [inX, inZ] = [(topX - x) / length, (topZ - z) / length];
  let top = -Infinity;
  for (const along of TOP_SAMPLE_OFFSETS) for (const inward of TOP_SAMPLE_DEPTHS) {
    top = Math.max(top, sampleOwnGround(world, topX - inZ * along + inX * inward,
      topZ + inX * along + inZ * inward));
  }
  // only a top's own ground caps it: a projection into a notch of a rough outline (or past a narrow top) reads foot
  // ground, which would sink the lip into a hole
  if (top < low + (high - low) * TOP_CAP_MIN_SHARE) return high;
  return Math.max(Math.min(high, top), high - TOP_CAP_MAX_DROP);
});

/** Grid steps the drawn lip and foot levels are averaged over (one cell). */
const LEVEL_SMOOTHING = 4;
/**
 * Largest level difference (height units) to a neighbour that is averaged in: the small steps of uneven tops ramp,
 * a real tier step (a tall wall beside a low one) stays sharp.
 */
const LEVEL_STEP_LIMIT = 0.75;

/** One pass of the level smoothing along rows or columns: the mean of the window's values near the centre's. */
const smoothLevelPass = (values: Float32Array, columns: number, rows: number, along: "row" | "column") => {
  const result = new Float32Array(values.length);
  const size = along === "row" ? columns : rows, step = along === "row" ? 1 : columns;
  for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
    const position = along === "row" ? column : row, base = row * columns + column - position * step;
    const centre = values[row * columns + column]!;
    let sum = 0, count = 0;
    const last = Math.min(size - 1, position + LEVEL_SMOOTHING);
    for (let offset = Math.max(0, position - LEVEL_SMOOTHING); offset <= last; offset += 1) {
      const value = values[base + offset * step]!;
      if (Math.abs(value - centre) > LEVEL_STEP_LIMIT) continue;
      sum += value;
      count += 1;
    }
    result[row * columns + column] = sum / count;
  }
  return result;
};

const smoothLevel = (values: Float32Array, grid: SkirtGrid) =>
  smoothLevelPass(smoothLevelPass(values, grid.columns, grid.rows, "row"), grid.columns, grid.rows, "column");

/**
 * The lip and foot levels as drawn: averaged over a cell, so where face cells of slightly different lips meet (uneven
 * tops, a Remove stroke's new edge at the old wall) the level ramps instead of stepping. A step between two render
 * vertices of the top lifted the slab through the turf there (a rock lump at the junction).
 */
const smoothLevels = (grid: SkirtGrid, levels: { high: Float32Array; low: Float32Array }) => ({
  high: smoothLevel(levels.high, grid), low: smoothLevel(levels.low, grid)
});

/** Grid steps the break distance is averaged over: the cell-edge stair of the top becomes a smooth curve. */
const BREAK_SMOOTHING = 5;
/** Seeded wobble of the break line (cells) and its frequency (per cell): an organic plan shape, never a cut cake. */
const BREAK_WOBBLE = Object.freeze({ amplitude: 0.16, frequency: 0.45 } as const);
/** A finer octave of the wobble: an irregular edge with small bays and noses (under the upright's vertex spacing). */
const BREAK_RIPPLE = Object.freeze({ amplitude: 0.07, frequency: 0.6 } as const);

/**
 * The render break line: the stair of top cells smoothed into a curve and wobbled by seeded noise (gameplay walls
 * stay on their cells; only the drawn edge curves). Deterministic per world position.
 */
const shapeBreakLine = (grid: SkirtGrid, distance: Float32Array, seed: number) => {
  const smooth = filterWindow(distance, grid.columns, grid.rows, BREAK_SMOOTHING, MEAN);
  const noiseSeed = deriveSeed(seed, "cliff-break");
  return smooth.map((value, index) => {
    const x = grid.x0 + (index % grid.columns) * SKIRT_GRID_STEP;
    const z = grid.z0 + Math.floor(index / grid.columns) * SKIRT_GRID_STEP;
    const wobble = valueNoise2(x * BREAK_WOBBLE.frequency, z * BREAK_WOBBLE.frequency, noiseSeed) - 0.5;
    const ripple = valueNoise2(x * BREAK_RIPPLE.frequency, z * BREAK_RIPPLE.frequency, noiseSeed + 1) - 0.5;
    return value + wobble * 2 * BREAK_WOBBLE.amplitude + ripple * 2 * BREAK_RIPPLE.amplitude;
  });
};

/** Distance (cells) to a face cell under which a point counts as on the wall itself. */
const ON_WALL = 0.01;

/**
 * Whether ground belongs to a wall's top: on the wall itself, within BREAK_SHARE of the rise under the lip (the edge
 * lies exactly there); off it, anything over the wall's middle (a top on a slope runs on under its lip's level).
 */
export const isTopGround = (height: number, low: number, high: number, wallDistance: number) => {
  const rise = high - low;
  return height >= (wallDistance < ON_WALL ? high - rise * BREAK_SHARE : low + rise * 0.5);
};

/** Least rise (world units) of a point's levels for its ground to count as a wall's top (not the level ground). */
const TOP_LEAST_RISE = 0.3;

/**
 * Top points: near a face wall, ground of its top (isTopGround). Level ground (no rise in its levels, where a ramp
 * rock wall runs out into the ground beside it) is no top: the break line there would stand rock out on the ground.
 */
const markTop = (grid: SkirtGrid, ground: Float32Array, levels: { high: Float32Array; low: Float32Array }) =>
  Uint8Array.from(ground, (height, index) => {
    const wallDistance = grid.wallDistance[index]!, low = levels.low[index]!, high = levels.high[index]!;
    if (wallDistance >= SKIRT_WALL_SEARCH || high - low < TOP_LEAST_RISE) return 0;
    return isTopGround(height, low, high, wallDistance) ? 1 : 0;
  });

/** Neighbour of a grid point one step along x or z, or -1 past the grid's border. */
const stepIndex = (grid: SkirtGrid, index: number, dx: number, dz: number) => {
  const column = (index % grid.columns) + dx, row = Math.floor(index / grid.columns) + dz;
  if (column < 0 || row < 0 || column >= grid.columns || row >= grid.rows) return -1;
  return row * grid.columns + column;
};

const NEIGHBOURS = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const;

/**
 * Points farther than the wall search take the side (top or not) of the nearest point within it, so the inside of a
 * wide top never reads as a break line (a phantom edge that would move top vertices).
 */
const spreadSides = (grid: SkirtGrid, top: Uint8Array) => {
  const known = Uint8Array.from(grid.wallDistance, distance => Number(distance < SKIRT_WALL_SEARCH));
  for (let pass = 0; pass < BREAK_SEARCH; pass += 1) {
    const reached = Uint8Array.from(known);
    for (let index = 0; index < top.length; index += 1) {
      if (known[index]) continue;
      for (const [dx, dz] of NEIGHBOURS) {
        const neighbour = stepIndex(grid, index, dx, dz);
        if (neighbour < 0 || !known[neighbour]) continue;
        top[index] = top[neighbour]!;
        reached[index] = 1;
        break;
      }
    }
    known.set(reached);
  }
  return top;
};

/**
 * The top mask closed (dilated, then eroded) by MIN_FEATURE: a one-cell pit or notch the rough brush leaves in the
 * outline is drawn as top (the upright terrain fills it to the top level), not as a narrow rock inlet.
 */
const closeTop = (grid: SkirtGrid, top: Uint8Array) => {
  const { columns, rows } = grid;
  const grown = filterWindow(Float32Array.from(top), columns, rows, MIN_FEATURE, MAX);
  return Uint8Array.from(filterWindow(grown, columns, rows, MIN_FEATURE, MIN));
};

/** Signed distance to the boundary between top and wall points (brute force in a small window; grid units). */
const measureBreakDistance = (grid: SkirtGrid, ground: Float32Array,
  levels: { high: Float32Array; low: Float32Array }) => {
  const top = closeTop(grid, spreadSides(grid, markTop(grid, ground, levels)));
  const { columns, rows } = grid;
  const result = new Float32Array(ground.length);
  for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
    const index = row * columns + column, inside = top[index] === 1;
    let best = BREAK_SEARCH * BREAK_SEARCH;
    if (grid.wallDistance[index]! >= SKIRT_WALL_SEARCH) {
      result[index] = (inside ? -BREAK_SEARCH : BREAK_SEARCH) * SKIRT_GRID_STEP;
      continue;
    }
    for (let dz = -BREAK_SEARCH; dz <= BREAK_SEARCH; dz += 1) {
      const otherRow = row + dz;
      if (otherRow < 0 || otherRow >= rows || dz * dz >= best) continue;
      for (let dx = -BREAK_SEARCH; dx <= BREAK_SEARCH; dx += 1) {
        const otherColumn = column + dx;
        if (otherColumn < 0 || otherColumn >= columns) continue;
        if ((top[otherRow * columns + otherColumn] === 1) === inside) continue;
        best = Math.min(best, dx * dx + dz * dz);
      }
    }
    const distance = (Math.sqrt(best) - 0.5) * SKIRT_GRID_STEP;
    result[index] = inside ? -distance : distance;
  }
  return result;
};

/** Corner heights of a cell's own ground: [lowest, highest]. */
export const cellLevels = (world: CliffWorld, cellX: number, cellZ: number) => {
  const stride = world.cellsX + 1, corner = cellZ * stride + cellX;
  // the wall's own ground (sampleOwnGround: a ramp through it leaves its levels as they were)
  const heights = [corner, corner + 1, corner + stride, corner + stride + 1]
    .map(vertex => world.heights[vertex]! - (world.rampDelta?.[vertex] ?? 0));
  return [Math.min(...heights), Math.max(...heights)] as const;
};

/** The nearest face cell within the search radius (its square), or null. */
const findNearestFaceCell = (world: CliffWorld, x: number, z: number, accepts: CliffCellTest) => {
  let best = SKIRT_WALL_SEARCH, found: [number, number] | null = null;
  const lastX = Math.min(world.cellsX - 1, Math.floor(x + best));
  const lastZ = Math.min(world.cellsZ - 1, Math.floor(z + best));
  for (let cellZ = Math.max(0, Math.floor(z - best)); cellZ <= lastZ; cellZ++) {
    const dz = Math.max(cellZ - z, 0, z - cellZ - 1);
    for (let cellX = Math.max(0, Math.floor(x - best)); cellX <= lastX; cellX++) {
      if (!accepts(world, cellZ * world.cellsX + cellX)) continue;
      const distance = Math.hypot(Math.max(cellX - x, 0, x - cellX - 1), dz);
      if (distance < best) [best, found] = [distance, [cellX, cellZ]];
    }
  }
  return found;
};

/**
 * Distance (cells) across a ramp rock wall its foot and lip are read at, at least: past its one-cell retaining step,
 * so a point on the step's upper corner (where the cell's own drop is small) still reads the whole rise and the slab
 * stands there (no earth sheet with a slot behind the rock).
 */
const ROCK_LEVEL_REACH = 2;
/** Step (cells) of the finite differences that find the way across a ramp rock wall (and of the walk past it). */
const ROCK_GRADIENT_STEP = 0.5;
/**
 * Farthest distance (cells) a tall ramp fill's foot or lip is followed: a retaining step that still drops past
 * ROCK_LEVEL_REACH reads on to where the ground levels out, so the wall stands its full fill height.
 */
const ROCK_LEVEL_LIMIT = 6;
/** Rise per walk step (ROCK_GRADIENT_STEP) the ground still climbs on a rock wall's step (RAMP_ROCK_DROP per cell). */
const ROCK_STEP_RISE = 0.55;

/** Whether a point lies on a cliff's own wall cell (any style, not a ramp's rock): a fill's walk stops before it. */
const isOnCliffWall = (world: CliffWorld, x: number, z: number) => {
  const cellX = Math.floor(x), cellZ = Math.floor(z);
  if (cellX < 0 || cellZ < 0 || cellX >= world.cellsX || cellZ >= world.cellsZ) return true;
  const cell = cellZ * world.cellsX + cellX;
  return Boolean(world.cliffWall?.[cell]) && !isRampRockCell(world, cell);
};

/** Reach (cells) around a spot within which a cliff's own wall keeps a ramp rock wall at its two-cell read. */
const CLIFF_JOIN_REACH = 4;

/** Whether a cliff's own wall cell lies within CLIFF_JOIN_REACH of a spot (a fill's rock meeting a cliff wall). */
export const isNearCliffWall = (world: CliffWorld, x: number, z: number) => {
  for (let dz = -CLIFF_JOIN_REACH; dz <= CLIFF_JOIN_REACH; dz += 1) {
    for (let dx = -CLIFF_JOIN_REACH; dx <= CLIFF_JOIN_REACH; dx += 1) {
      if (isOnCliffWall(world, x + dx, z + dz)) return true;
    }
  }
  return false;
};

/**
 * The lowest (rise -1) or highest (rise 1) heightfield corner of the cell under a point: the ground under the
 * smoothing's dip at a wall's foot, or over its overshoot at a wall's lip.
 */
const readCellBound = (world: CliffWorld, x: number, z: number, rise: number) => {
  const cellX = Math.min(world.cellsX - 1, Math.max(0, Math.floor(x)));
  const cellZ = Math.min(world.cellsZ - 1, Math.max(0, Math.floor(z)));
  const stride = world.cellsX + 1, corner = cellZ * stride + cellX, heights = world.heights;
  const corners = [heights[corner]!, heights[corner + 1]!, heights[corner + stride]!, heights[corner + stride + 1]!];
  return rise > 0 ? Math.max(...corners) : Math.min(...corners);
};

/** The highest heightfield corner of the cell under a point and its eight neighbours (a wall cell's own rise). */
const readAroundTop = (world: CliffWorld, x: number, z: number) => {
  const cellX = Math.floor(x), cellZ = Math.floor(z), stride = world.cellsX + 1;
  let top = -Infinity;
  for (let vertexZ = Math.max(0, cellZ - 1); vertexZ <= Math.min(world.cellsZ, cellZ + 2); vertexZ += 1) {
    for (let vertexX = Math.max(0, cellX - 1); vertexX <= Math.min(world.cellsX, cellX + 2); vertexX += 1) {
      top = Math.max(top, world.heights[vertexZ * stride + vertexX]!);
    }
  }
  return top;
};

/**
 * The ground a ramp rock wall's foot (rise -1) or lip (rise 1) reads from a spot on it the way (ux, uz) that side
 * lies: ROCK_LEVEL_REACH away, or farther while the ground still falls or climbs that way, so a tall fill keeps its
 * full height instead of a two-cell slice. The walk never runs on into a cliff's own wall, and a level it followed
 * stays within the heightfield's corners there (not in the smoothing's dip before a step or its overshoot past one).
 */
const walkRockLevel = (world: CliffWorld, x: number, z: number, [ux, uz]: readonly [number, number], rise: number) => {
  const pointAt = (reach: number) => [x + ux * reach, z + uz * reach] as const;
  const levelAt = (reach: number) => sampleSmooth(world, world.heights, ...pointAt(reach));
  let reach = ROCK_LEVEL_REACH, level = levelAt(reach);
  while (reach < ROCK_LEVEL_LIMIT) {
    const further = reach + ROCK_GRADIENT_STEP;
    if (isOnCliffWall(world, ...pointAt(further))) break;
    const next = levelAt(further);
    if ((next - level) * rise < ROCK_STEP_RISE) break;
    [reach, level] = [further, next];
  }
  if (reach === ROCK_LEVEL_REACH) return level;
  const bound = readCellBound(world, ...pointAt(reach), rise);
  return rise > 0 ? Math.min(level, bound) : Math.max(level, bound);
};

/** Whether the ground dips over RAMP_ROCK_DROP under a spot's own on the way (ux, uz) to its two-cell read. */
const isReadAcrossSlot = (world: CliffWorld, x: number, z: number, [ux, uz]: readonly [number, number]) => {
  const floor = sampleSmooth(world, world.heights, x, z) - RAMP_ROCK_DROP;
  for (let reach = ROCK_GRADIENT_STEP; reach < ROCK_LEVEL_REACH; reach += ROCK_GRADIENT_STEP) {
    if (sampleSmooth(world, world.heights, x + ux * reach, z + uz * reach) < floor) return true;
  }
  return false;
};

/**
 * A ramp rock wall's foot and lip at a spot on it: the ground down and up its steepest direction (a retaining wall's
 * top follows the ramp down its leg; a cell's corners, or a ring that also reads up the leg, would step it cell by
 * cell). The lower of the two reads ROCK_LEVEL_REACH away is the foot's side (at a corner the gradient may point
 * past it), and each read walks on only away from the other.
 */
const readRockLevels = (world: CliffWorld, x: number, z: number) => {
  const at = (px: number, pz: number) => sampleSmooth(world, world.heights, px, pz);
  const gx = at(x + ROCK_GRADIENT_STEP, z) - at(x - ROCK_GRADIENT_STEP, z);
  const gz = at(x, z + ROCK_GRADIENT_STEP) - at(x, z - ROCK_GRADIENT_STEP);
  const length = Math.hypot(gx, gz) || 1, ux = gx / length, uz = gz / length;
  const reachX = ux * ROCK_LEVEL_REACH, reachZ = uz * ROCK_LEVEL_REACH;
  const [behind, ahead] = [at(x - reachX, z - reachZ), at(x + reachX, z + reachZ)];
  // where the fill's rock meets a cliff's own wall the two slabs join at the two-cell read
  if (isNearCliffWall(world, x, z)) return [Math.min(behind, ahead), Math.max(behind, ahead)] as const;
  const down = behind <= ahead ? -1 : 1;
  const foot = walkRockLevel(world, x, z, [ux * down, uz * down], -1);
  // a lip read across a slot far over the ground around its cell is the higher wall's beyond it, not its own
  const up = [-ux * down, -uz * down] as const, lip = walkRockLevel(world, x, z, up, 1);
  const top = readAroundTop(world, x, z);
  return [foot, lip - top > RAMP_ROCK_DROP && isReadAcrossSlot(world, x, z, up) ? top : lip] as const;
};

const clampToCell = (value: number, cell: number) => Math.min(cell + 1, Math.max(cell, value));

/**
 * The lip and foot levels of every grid point: the corner heights of its nearest face cell (see SkirtGrid.high);
 * `rock` marks the points whose nearest face cell is a ramp rock wall.
 */
const readWallLevels = (world: CliffWorld, grid: SkirtGrid, ground: Float32Array,
  { accepts, levelsOf }: { accepts: CliffCellTest; levelsOf: CellLevels }) => {
  const high = Float32Array.from(ground), low = Float32Array.from(ground), rock = new Uint8Array(ground.length);
  for (let index = 0; index < ground.length; index += 1) {
    if (grid.wallDistance[index]! >= SKIRT_WALL_SEARCH) continue;
    const x = grid.x0 + (index % grid.columns) * SKIRT_GRID_STEP;
    const z = grid.z0 + Math.floor(index / grid.columns) * SKIRT_GRID_STEP;
    const cell = findNearestFaceCell(world, x, z, accepts);
    if (!cell) continue;
    rock[index] = Number(isRampRockCell(world, cell[1] * world.cellsX + cell[0]));
    // a rock wall's levels are read at the point's nearest spot on its cell (continuous along the wall)
    [low[index], high[index]] = rock[index]
      ? readRockLevels(world, clampToCell(x, cell[0]), clampToCell(z, cell[1]))
      : levelsOf(world, cell[0], cell[1]);
  }
  return { high: dropRockSpecks(grid, high, rock), low, rock };
};

/** Neighbours (of eight) a ramp rock point's lip must stand apart from, all the same way, to be a speck. */
const SPECK_NEIGHBOURS = 7;

/**
 * A ramp rock wall's lips without specks: a point (or a pair) whose read stands over LEVEL_STEP_LIMIT apart from
 * nearly all its neighbours, the same way, while those agree on one level, takes their median. Such a read (a corner
 * where the steepest way points along the wall) is no tier step, which always has a side of its own level, and the
 * smoothing keeps it sharp: a notch in the slab's top, with the terrain's upright standing a flap out of the ground
 * over it. Where the neighbours themselves span tiers (a hairpin's slot between two walls) every read stays.
 */
const dropRockSpecks = (grid: SkirtGrid, values: Float32Array, rock: Uint8Array) => {
  const { columns, rows } = grid, result = Float32Array.from(values), around: number[] = [];
  for (let row = 1; row < rows - 1; row += 1) for (let column = 1; column < columns - 1; column += 1) {
    const index = row * columns + column;
    if (!rock[index]) continue;
    readAround(values, index, columns, around);
    if (!isSpeck(values[index]!, around)) continue;
    result[index] = (around[3]! + around[4]!) / 2;
  }
  return result;
};

/** The eight neighbours' values of a grid point into `around`, sorted. */
const readAround = (values: Float32Array, index: number, columns: number, around: number[]) => {
  around.length = 0;
  for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
    if (dx !== 0 || dz !== 0) around.push(values[index + dz * columns + dx]!);
  }
  around.sort((first, second) => first - second);
};

/** Whether a level stands apart from SPECK_NEIGHBOURS of its sorted neighbours one way, and those agree on a level. */
const isSpeck = (centre: number, around: readonly number[]) => {
  const over = around.filter(value => value - centre > LEVEL_STEP_LIMIT).length;
  const under = around.filter(value => centre - value > LEVEL_STEP_LIMIT).length;
  if (Math.max(over, under) < SPECK_NEIGHBOURS) return false;
  const spread = Math.min(around[6]! - around[0]!, around[7]! - around[1]!);
  return spread <= LEVEL_STEP_LIMIT;
};

/**
 * Lattice cell and fraction of a world coordinate on a grid axis (clamped to the grid). The fraction comes from the
 * world coordinate alone and the origin is a whole index, so every chunk's grid reads a point bit for bit alike.
 */
const toLatticeCell = (value: number, origin: number, size: number) => {
  const cell = Math.floor(value / SKIRT_GRID_STEP) - Math.round(origin / SKIRT_GRID_STEP);
  return Math.min(Math.max(cell, 0), size - 2);
};

/** The fraction across the lattice cell toLatticeCell picks (0 before the grid, 1 past it). */
const toLatticeFraction = (value: number, origin: number, size: number) => {
  const steps = value / SKIRT_GRID_STEP, whole = Math.floor(steps);
  const cell = whole - Math.round(origin / SKIRT_GRID_STEP);
  if (cell < 0) return 0;
  return cell >= size - 1 ? 1 : steps - whole;
};

/** Bilinear value of a grid layer at a world point (clamped to the grid; seamless across chunks, see toLatticeCell). */
export const sampleSkirtGrid = (grid: SkirtGrid, values: Float32Array, x: number, z: number) => {
  // allocation-free (the skirt field reads the grids a few dozen times per sample)
  const column = toLatticeCell(x, grid.x0, grid.columns), fu = toLatticeFraction(x, grid.x0, grid.columns);
  const row = toLatticeCell(z, grid.z0, grid.rows), fv = toLatticeFraction(z, grid.z0, grid.rows);
  const index = row * grid.columns + column;
  const top = values[index]! + (values[index + 1]! - values[index]!) * fu;
  const below = index + grid.columns;
  const bottom = values[below]! + (values[below + 1]! - values[below]!) * fu;
  return top + (bottom - top) * fv;
};
