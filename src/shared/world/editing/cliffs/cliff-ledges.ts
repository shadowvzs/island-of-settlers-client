import { CLIFF_LEVEL_HEIGHT } from "../../constants";
import type { WorldData } from "../../world-data";
import { LIFT_EPSILON } from "./constants";

/**
 * Narrow ledges of nested tiers (owner 2026-12-02): a raise on a lower tier's top whose foot stands less than two
 * cells from that tier's lip leaves a ledge too narrow to draw its own level ground (a thin rock skin, a fin with a
 * window, a sliver post). The ledge vertices are grouped into connected regions; each region is merged into one taller
 * wall (the ledge goes up to the stroke's top: the least change that keeps the stroke's tier whole) or, where that
 * would leave a sliver of the upper tier, widened to two cells (the stroke's foot rows next to it go back down). The
 * tips neither can settle drop to the ground under them.
 */

/**
 * Height difference (world units) within which two vertices stand on one tier: a tier raised over sloping or rolling
 * ground follows it, so its top is level only to within part of a cliff level.
 */
const LEVEL_TOLERANCE = CLIFF_LEVEL_HEIGHT * 0.45;
/** Start height difference (world units) within which a raised vertex stood on the stroke's base tier. */
const BASE_SPAN = CLIFF_LEVEL_HEIGHT * 0.7;
/** Vertices (Chebyshev) from a ledge vertex within which a lower lip makes the ledge narrow. */
const LEDGE_REACH = 2;
/** Passes (a merged foot row can leave the lip row behind it narrow). */
const LEDGE_PASSES = 12;

const NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const;

type HeightOf = (vertex: number) => number;

/** Whether a vertex lies in a 2x2-cell window (3x3 vertices) all at `level`. */
export const isInLevelWindow = (world: WorldData, heightOf: HeightOf, x: number, z: number, level: number) => {
  const stride = world.cellsX + 1;
  const isLevelWindow = (left: number, top: number) => {
    if (left < 0 || top < 0 || left + 2 > world.cellsX || top + 2 > world.cellsZ) return false;
    for (let dz = 0; dz <= 2; dz += 1) for (let dx = 0; dx <= 2; dx += 1) {
      if (Math.abs(heightOf((top + dz) * stride + left + dx) - level) > LEVEL_TOLERANCE) return false;
    }
    return true;
  };
  for (let top = z - 2; top <= z; top += 1) for (let left = x - 2; left <= x; left += 1) {
    if (isLevelWindow(left, top)) return true;
  }
  return false;
};

/** Whether ground lower than `level` lies within LEDGE_REACH vertices (the ledge's lower lip). */
const hasLowerLipNear = (world: WorldData, heightOf: HeightOf, x: number, z: number, level: number) => {
  const stride = world.cellsX + 1;
  for (let dz = -LEDGE_REACH; dz <= LEDGE_REACH; dz += 1) for (let dx = -LEDGE_REACH; dx <= LEDGE_REACH; dx += 1) {
    const nx = x + dx, nz = z + dz;
    if (nx < 0 || nz < 0 || nx > world.cellsX || nz > world.cellsZ) continue;
    if (heightOf(nz * stride + nx) < level - LEVEL_TOLERANCE) return true;
  }
  return false;
};

/** The in-world 8-neighbours of a vertex. */
const neighboursOf = (world: WorldData, vertex: number) => {
  const stride = world.cellsX + 1, x = vertex % stride, z = Math.floor(vertex / stride);
  return NEIGHBOURS.map(([dx, dz]) => [x + dx, z + dz] as const)
    .filter(([nx, nz]) => nx >= 0 && nz >= 0 && nx <= world.cellsX && nz <= world.cellsZ)
    .map(([nx, nz]) => nz * stride + nx);
};

/** A stroke's raised vertices (their heights at its start) and what it may change. */
export interface LedgeStroke {
  origin: ReadonlyMap<number, number>;
  /** Whether a vertex may not change (protected ground). */
  keeps: (x: number, z: number) => boolean;
  /** Returns a raised vertex to its height at the stroke's start (widen). */
  restore: (vertex: number) => void;
  /**
   * Moves a vertex to a height, its lift following (a merged region up to the stroke's top, a one-vertex tip down to
   * its lip's ground, a pocket between two upper walls up to the lower wall's top).
   */
  moveTo: (vertex: number, height: number) => void;
  /** The stroke's rise (height units): a merged vertex goes up by it. */
  step: number;
  /** Raised vertices widenings may still return over the whole release (they never eat the stroke's tier). */
  widenBudget: { left: number };
}

/**
 * A lower tier's top vertex next to the stroke's upper foot, or a vertex the stroke raised itself under a higher
 * neighbour (a shelf on an older wall), with its lip under two cells away.
 */
const isNarrowLedge = (world: WorldData, stroke: LedgeStroke, vertex: number) => {
  if (!(world.cliffLift![vertex]! > LIFT_EPSILON)) return false;
  const stride = world.cellsX + 1, x = vertex % stride, z = Math.floor(vertex / stride);
  const heightOf = (index: number) => world.heights[index]!, level = world.heights[vertex]!;
  // under a wall the stroke raised (or the stroke's own shelf under any higher neighbour); the step up is a tier's
  // (more lift), never natural rolling ground rising under a raise of one lift
  const lift = world.cliffLift!;
  const underWall = neighboursOf(world, vertex).some(next => world.heights[next]! > level + LEVEL_TOLERANCE &&
    lift[next]! > lift[vertex]! + LEVEL_TOLERANCE &&
    (stroke.origin.has(vertex) || world.heights[next]! > (stroke.origin.get(next) ?? Infinity) + LIFT_EPSILON));
  return underWall && hasLowerLipNear(world, heightOf, x, z, level) && !isInLevelWindow(world, heightOf, x, z, level);
};

/** Regions of narrow ledge vertices (8-connected, at one level: each tier's ledge is resolved on its own). */
const groupRegions = (world: WorldData, narrow: ReadonlySet<number>) => {
  const runs: number[][] = [], seen = new Set<number>();
  for (const start of narrow) {
    if (seen.has(start)) continue;
    const run: number[] = [], queue = [start];
    seen.add(start);
    while (queue.length > 0) {
      const vertex = queue.pop()!;
      run.push(vertex);
      for (const next of neighboursOf(world, vertex)) {
        const sameLevel = Math.abs(world.heights[next]! - world.heights[vertex]!) <= LEVEL_TOLERANCE;
        if (!narrow.has(next) || seen.has(next) || !sameLevel) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    runs.push(run);
  }
  return runs;
};

/** Upper foot rows a widening may return (a ledge up to a vertex row narrow needs two). */
const WIDEN_ROWS = 2;

/** Simulated heights: the planned vertices at their planned heights. */
const withPlan = (world: WorldData, plan: ReadonlyMap<number, number>): HeightOf =>
  (vertex: number) => plan.get(vertex) ?? world.heights[vertex]!;

/** Whether every vertex lies in a level window of its own (simulated) height. */
const allInWindows = (world: WorldData, heightOf: HeightOf, vertices: Iterable<number>) => {
  const stride = world.cellsX + 1;
  for (const vertex of vertices) {
    const x = vertex % stride, z = Math.floor(vertex / stride);
    if (!isInLevelWindow(world, heightOf, x, z, heightOf(vertex))) return false;
  }
  return true;
};

/** Least of a notch vertex's eight neighbours at the upper level for it to fill up with them. */
const NOTCH_NEIGHBOURS = 5;

/**
 * Drops the planned vertices that would not end in a two-cell level window of their planned height (nor fill a notch
 * among NOTCH_NEIGHBOURS level neighbours) until the plan is stable.
 */
const shrinkToWindows = (world: WorldData, plan: Map<number, number>) => {
  const stride = world.cellsX + 1;
  for (let shrunk = true; shrunk;) {
    shrunk = false;
    const heightOf = withPlan(world, plan);
    for (const [vertex, height] of plan) {
      const x = vertex % stride, z = Math.floor(vertex / stride);
      const levelNeighbours = neighboursOf(world, vertex)
        .filter(next => Math.abs(heightOf(next) - height) <= LEVEL_TOLERANCE).length;
      if (isInLevelWindow(world, heightOf, x, z, height) || levelNeighbours >= NOTCH_NEIGHBOURS) continue;
      plan.delete(vertex);
      shrunk = true;
    }
  }
  return plan;
};

/** Whether a vertex lies in a 3x3-vertex window standing at least as high as it all through. */
const isInWideWindow = (world: WorldData, heightOf: HeightOf, x: number, z: number) => {
  const stride = world.cellsX + 1, floor = heightOf(z * stride + x) - LEVEL_TOLERANCE;
  for (let top = z - 2; top <= z; top += 1) for (let left = x - 2; left <= x; left += 1) {
    if (left < 0 || top < 0 || left + 2 > world.cellsX || top + 2 > world.cellsZ) continue;
    let wide = true;
    for (let dz = 0; dz <= 2 && wide; dz += 1) for (let dx = 0; dx <= 2 && wide; dx += 1) {
      wide = heightOf((top + dz) * stride + left + dx) >= floor;
    }
    if (wide) return true;
  }
  return false;
};

/**
 * The stroke's raised vertices from the ledge's level that a widening would leave as a sliver of the upper tier next
 * to it (outside any window as high as they stand) go back down with it, until none is left.
 */
const trimSlivers = (world: WorldData, stroke: LedgeStroke, plan: Map<number, number>, level: number,
  settled: ReadonlySet<number>) => {
  const stride = world.cellsX + 1;
  for (let trimmed = plan.size > 0; trimmed;) {
    trimmed = false;
    const heightOf = withPlan(world, plan);
    for (const vertex of [...plan.keys()].flatMap(planned => neighboursOf(world, planned))) {
      const start = stroke.origin.get(vertex), x = vertex % stride, z = Math.floor(vertex / stride);
      if (start === undefined || plan.has(vertex) || settled.has(vertex) || stroke.keeps(x, z)) continue;
      if (Math.abs(start - level) > LEVEL_TOLERANCE || heightOf(vertex) <= level + LEVEL_TOLERANCE) {
        continue;
      }
      if (isInWideWindow(world, heightOf, x, z)) continue;
      plan.set(vertex, start);
      trimmed = true;
    }
  }
};

/**
 * The upper foot vertices (up to WIDEN_ROWS rows) whose return widens a run to two cells, with their heights at the
 * stroke's start, or undefined where the upper tier cannot give way. Returned vertices that would stand alone (no
 * level window, too few level neighbours) stay up; the widening holds only if every run vertex ends in a window.
 */
const planWidening = (world: WorldData, stroke: LedgeStroke, run: readonly number[], settled: ReadonlySet<number>) => {
  const stride = world.cellsX + 1, level = world.heights[run[0]!]!;
  const plan = new Map<number, number>();
  let front = run;
  for (let row = 0; row < WIDEN_ROWS; row += 1) {
    front = front.flatMap(vertex => neighboursOf(world, vertex)).filter(vertex => {
      const start = stroke.origin.get(vertex);
      return !plan.has(vertex) && start !== undefined && Math.abs(start - level) <= LEVEL_TOLERANCE &&
        world.heights[vertex]! > level + LEVEL_TOLERANCE && !settled.has(vertex) &&
        !stroke.keeps(vertex % stride, Math.floor(vertex / stride));
    });
    for (const vertex of front) plan.set(vertex, stroke.origin.get(vertex)!);
  }
  shrinkToWindows(world, plan);
  trimSlivers(world, stroke, plan, level, settled);
  if (plan.size === 0 || !allInWindows(world, withPlan(world, plan), run)) return undefined;
  return plan;
};

/** Most vertices a region's merge may take per narrow vertex (a merge that spreads over the tier is refused). */
const MERGE_SPREAD = 3;
/** Vertices a region's merge may always take besides (the corners it squares off). */
const MERGE_SLACK = 8;

/**
 * A narrow region merged into the stroke's wall as a whole: its vertices go up by the stroke's step, then every
 * vertex of the ledge's tier the merge takes out of its level window joins it, until stable; merged vertices left
 * outside a window at their new level (a sliver of the upper tier) stay down. Undefined where it would spread over the
 * tier or leave a vertex of the region narrow.
 */
const planRegionMerge = (world: WorldData, stroke: LedgeStroke, region: readonly number[],
  settled: ReadonlySet<number>) => {
  const stride = world.cellsX + 1, level = world.heights[region[0]!]!, plan = new Map<number, number>();
  const limit = region.length * MERGE_SPREAD + MERGE_SLACK, currentHeight = (vertex: number) => world.heights[vertex]!;
  const isRaised = (vertex: number) => world.heights[vertex]! > (stroke.origin.get(vertex) ?? Infinity) + LIFT_EPSILON;
  // a vertex the stroke gave back (the teeth rule) or left part way up (a filled pocket) may go up with the region
  const isAtTop = (vertex: number) =>
    world.heights[vertex]! >= (stroke.origin.get(vertex) ?? Infinity) + stroke.step - LEVEL_TOLERANCE;
  const canMerge = (vertex: number) => world.cliffLift![vertex]! > LIFT_EPSILON && !isAtTop(vertex) &&
    !settled.has(vertex) && Math.abs(world.heights[vertex]! - level) <= LEVEL_TOLERANCE &&
    !stroke.keeps(vertex % stride, Math.floor(vertex / stride));
  // up by the stroke's step, at most to its raised neighbours' top (an older tier between the stroke's start and top)
  const targetOf = (vertex: number) => neighboursOf(world, vertex).reduce((target, next) =>
    isRaised(next) ? Math.max(target, world.heights[next]!) : target, -Infinity);
  const raiseTo = (vertex: number) => {
    const top = targetOf(vertex), raised = world.heights[vertex]! + stroke.step;
    return top === -Infinity ? raised : Math.min(raised, top);
  };
  for (const vertex of region) if (canMerge(vertex)) plan.set(vertex, raiseTo(vertex));
  for (let grown = plan.size > 0; grown && plan.size <= limit;) {
    grown = false;
    const heightOf = withPlan(world, plan);
    for (const vertex of [...plan.keys()].flatMap(planned => neighboursOf(world, planned))) {
      if (plan.has(vertex) || !canMerge(vertex)) continue;
      // only ground the merge itself leaves narrow (it stood in a level window before)
      const x = vertex % stride, z = Math.floor(vertex / stride);
      const narrowedByMerge = isInLevelWindow(world, currentHeight, x, z, level) &&
        !isInLevelWindow(world, heightOf, x, z, level);
      if (!narrowedByMerge) continue;
      plan.set(vertex, raiseTo(vertex));
      grown = true;
    }
  }
  if (plan.size > limit) return undefined;
  // merged vertices that would stand as a sliver of the upper tier stay down: the region's vertices then left outside
  // a level window of their own are its rest (their tips drop)
  shrinkToWindows(world, plan);
  if (plan.size === 0) return undefined;
  const heightOf = withPlan(world, plan);
  const rest = region.filter(vertex => !plan.has(vertex) &&
    !isInLevelWindow(world, heightOf, vertex % stride, Math.floor(vertex / stride), level));
  return { plan, rest };
};

/**
 * A narrow region's plan as a whole: merged into the stroke's wall (it keeps the stroke's tier whole; a rest left too
 * narrow by it drops its tips), else widened to two cells within the widening budget (the upper foot rows next to it
 * go back down); undefined where neither holds.
 */
const planRegion = (world: WorldData, stroke: LedgeStroke, region: readonly number[], settled: ReadonlySet<number>) => {
  const merge = planRegionMerge(world, stroke, region, settled);
  if (merge && merge.rest.length === 0) return merge;
  const widening = planWidening(world, stroke, region, settled);
  if (widening && widening.size <= stroke.widenBudget.left) return { plan: widening, rest: [] };
  return merge;
};

/** Most neighbours at its own level of a ledge vertex that is its tier's thin tip. */
const TIP_LEDGE = 4;
/** Most neighbours at its own level of a vertex a dropped tip leaves as a spit of the same tier (it drops too). */
const SPIT_LEDGE = 3;

/**
 * The ground a lower tier's thin tip drops to (the lowest of its lower neighbours: the foot of the walls it joins,
 * so no new tip is left a tier down; its own ground where that foot stands on its ground's tier), or undefined where
 * the vertex is no tip.
 */
const tipDropHeight = (world: WorldData, stroke: LedgeStroke, vertex: number, mostLedge = TIP_LEDGE) => {
  const stride = world.cellsX + 1, level = world.heights[vertex]!;
  if (stroke.keeps(vertex % stride, Math.floor(vertex / stride))) return undefined;
  let ledge = 0, foot = Infinity;
  for (const next of neighboursOf(world, vertex)) {
    const height = world.heights[next]!;
    if (Math.abs(height - level) <= LEVEL_TOLERANCE) ledge += 1;
    else if (height < level) foot = Math.min(foot, height);
  }
  if (ledge > mostLedge || foot === Infinity) return undefined;
  // down to its own ground where the foot stands on that tier (on falling ground a little higher or lower), never under
  const ground = level - world.cliffLift![vertex]!;
  return foot - ground <= LEVEL_TOLERANCE ? ground : foot;
};

/**
 * A run no merge or widening improves: its thin tips drop to their lips' ground (one taller wall there), or a shelf the
 * stroke raised goes back down.
 */
const dropTips = (world: WorldData, stroke: LedgeStroke, run: readonly number[], settled: Set<number>,
  dropped: Set<number>) => {
  let changed = false;
  const queue = run.map(vertex => ({ mostLedge: TIP_LEDGE, vertex }));
  while (queue.length > 0) {
    const { mostLedge, vertex } = queue.pop()!;
    if (dropped.has(vertex) || !(world.cliffLift![vertex]! > LIFT_EPSILON)) continue;
    const height = tipDropHeight(world, stroke, vertex, mostLedge);
    if (height === undefined) continue;
    const level = world.heights[vertex]!;
    // the stroke's own shelf goes back to its start; an older tier's tip drops to the foot of the walls it joins
    if (world.heights[vertex]! > (stroke.origin.get(vertex) ?? Infinity) + LIFT_EPSILON) stroke.restore(vertex);
    else stroke.moveTo(vertex, height);
    dropped.add(vertex);
    settled.add(vertex);
    changed = true;
    // a spit of the same tier the drop leaves behind (a notch's thin side) goes with it
    for (const next of neighboursOf(world, vertex)) {
      if (Math.abs(world.heights[next]! - level) > LEVEL_TOLERANCE) continue;
      queue.push({ mostLedge: SPIT_LEDGE, vertex: next });
    }
  }
  return changed;
};

/** Vertices scanned each way along an axis for the upper walls flanking a pocket, and the widest pocket filled. */
const POCKET_REACH = 3;
const POCKET_SPAN = 4;
/** Least rise and extra lift (world units) of a pocket's wall over it: a tier's wall, not rolling ground. */
const POCKET_WALL = CLIFF_LEVEL_HEIGHT * 0.9;
/** The two axes a pocket may run across, both ways along each (a diagonal one is an L-shaped ledge's inner corner). */
const POCKET_AXES = [[1, 0], [0, 1]] as const;

/**
 * The height a lower tier's vertex in a pocket between two upper walls goes up to (the lower wall's top, read at the
 * nearer wall vertex on that side), or undefined where it is no pocket: on some axis ground higher than the vertex
 * stands both ways within POCKET_REACH, at most POCKET_SPAN apart, with no lower lip between. The terrain upright
 * cannot draw such a pocket's ground (both walls' foot rows move into it).
 */
const pocketFillHeight = (world: WorldData, vertex: number) => {
  const stride = world.cellsX + 1, x = vertex % stride, z = Math.floor(vertex / stride), level = world.heights[vertex]!;
  const lift = world.cliffLift!;
  const wallAlong = (dx: number, dz: number) => {
    for (let step = 1; step <= POCKET_REACH; step += 1) {
      const nx = x + dx * step, nz = z + dz * step;
      if (nx < 0 || nz < 0 || nx > world.cellsX || nz > world.cellsZ) return undefined;
      const next = nz * stride + nx, height = world.heights[next]!;
      // a tier's wall (more lift), never a natural knoll under the same raise
      if (height > level + POCKET_WALL && lift[next]! > lift[vertex]! + POCKET_WALL) return { height, step };
      if (height < level - LEVEL_TOLERANCE) return undefined;
    }
    return undefined;
  };
  let fill: number | undefined;
  for (const [dx, dz] of POCKET_AXES) {
    const ahead = wallAlong(dx, dz), behind = wallAlong(-dx, -dz);
    if (!ahead || !behind || ahead.step + behind.step > POCKET_SPAN) continue;
    const lowerWall = Math.min(ahead.height, behind.height);
    fill = fill === undefined ? lowerWall : Math.min(fill, lowerWall);
  }
  return fill;
};

/**
 * The start height most of the stroke's raised vertices share (the tier it was drawn on): the mean start of the
 * largest group within the level tolerance (a tier on rolling ground stands off the level grid: never rounded to it).
 */
const findStrokeBase = (stroke: LedgeStroke) => findCommonValue([...stroke.origin.values()]);

/** The mean of the largest group of values within the level tolerance of each other. */
const findCommonValue = (values: number[]) => {
  const starts = values.sort((a, b) => a - b);
  let base = 0, most = 0, first = 0, sum = 0;
  for (let last = 0; last < starts.length; last += 1) {
    sum += starts[last]!;
    while (starts[last]! - starts[first]! > LEVEL_TOLERANCE) sum -= starts[first++]!;
    const count = last - first + 1;
    if (count > most) [base, most] = [sum / count, count];
  }
  return base;
};

/**
 * Pockets between two upper walls around the stroke go up to the lower wall (merged into it: no ground the terrain
 * cannot draw), pass by pass as a filled vertex may leave the next one in a pocket. A lifted vertex or a tip dropped
 * to the ground (a notch it leaves between two tiers) fills. Returns the vertices filled.
 */
const fillPockets = (world: WorldData, stroke: LedgeStroke, dropped: ReadonlySet<number>) => {
  const stride = world.cellsX + 1, filled = new Set<number>(), near = new Set<number>();
  for (const raised of stroke.origin.keys()) {
    const x = raised % stride, z = Math.floor(raised / stride);
    for (let dz = -POCKET_REACH; dz <= POCKET_REACH; dz += 1) {
      for (let dx = -POCKET_REACH; dx <= POCKET_REACH; dx += 1) {
        const nx = x + dx, nz = z + dz;
        if (nx >= 0 && nz >= 0 && nx <= world.cellsX && nz <= world.cellsZ) near.add(nz * stride + nx);
      }
    }
  }
  for (let pass = 0, changed = true; pass < LEDGE_PASSES && changed; pass += 1) {
    changed = false;
    for (const vertex of near) {
      const lifted = world.cliffLift![vertex]! > LIFT_EPSILON || dropped.has(vertex);
      if (!lifted || stroke.keeps(vertex % stride, Math.floor(vertex / stride))) {
        continue;
      }
      const height = pocketFillHeight(world, vertex);
      if (height === undefined) continue;
      // a dropped tip refills only where it then stands in a level window (a notch, not the tip it was)
      const heightOf = (index: number) => index === vertex ? height : world.heights[index]!;
      const x = vertex % stride, z = Math.floor(vertex / stride);
      if (dropped.has(vertex) && !isInLevelWindow(world, heightOf, x, z, height)) continue;
      stroke.moveTo(vertex, height);
      filled.add(vertex);
      changed = true;
    }
  }
  return filled;
};

/** A vertex's Cliff brush lift at the stroke's start (the tier it stood on: 0 on natural ground). */
const readStartLift = (world: WorldData, vertex: number, start: number) =>
  world.cliffLift![vertex]! - (world.heights[vertex]! - start);

/**
 * The stroke's raised vertices off its base tier (a rough outline spilling down past an older wall's foot) that stand
 * outside a level window of their new height go back to their start: no nub of the stroke's top on another tier.
 * Only another tier counts (an older stroke's lift): a raise over natural rolling ground keeps its sloping vertices.
 */
const restoreSpills = (world: WorldData, stroke: LedgeStroke, base: number, dropped: Set<number>) => {
  const stride = world.cellsX + 1, heightOf = (vertex: number) => world.heights[vertex]!;
  const baseLift = findCommonValue([...stroke.origin].map(([vertex, start]) => readStartLift(world, vertex, start)));
  const isOffBase = (vertex: number, start: number) => Math.abs(start - base) > BASE_SPAN &&
    Math.abs(readStartLift(world, vertex, start) - baseLift) > BASE_SPAN;
  const spills = [...stroke.origin].filter(([vertex, start]) => isOffBase(vertex, start) &&
    !stroke.keeps(vertex % stride, Math.floor(vertex / stride)) &&
    !isInLevelWindow(world, heightOf, vertex % stride, Math.floor(vertex / stride), heightOf(vertex)));
  for (const [vertex] of spills) {
    stroke.restore(vertex);
    dropped.add(vertex);
  }
};

/**
 * Resolves the narrow ledges a raising stroke left on lower tiers' tops region by region (8-connected narrow
 * vertices of one tier): merged into the stroke's wall as a whole, else widened to two cells, a rest neither resolves
 * dropping its thin tips to their lips' ground; then spills off the base tier go back, and pockets between two walls
 * fill. A vertex once moved is not turned back.
 * Returns the vertices dropped, filled, raised and restored.
 */
export const resolveNarrowLedges = (world: WorldData, stroke: LedgeStroke) => {
  const merged = new Set<number>(), widened = new Set<number>(), dropped = new Set<number>();
  if (!world.cliffLift) return { dropped, filled: new Set<number>(), merged, widened };
  const settled = new Set<number>(), base = findStrokeBase(stroke);
  for (let pass = 0; pass < LEDGE_PASSES; pass += 1) {
    const narrow = new Set<number>();
    for (const [raised, start] of stroke.origin) {
      // only the tier the stroke mostly stands on: where it spills onto a higher tier, the narrow steps it leaves
      // there go back down (the teeth rule), not up into a block over both
      if (Math.abs(start - base) > BASE_SPAN) continue;
      for (const vertex of neighboursOf(world, raised)) {
        // the ledge beside it stands on the raised vertex's own start (a tier over rolling ground follows it) or on an
        // older tier between that start and the stroke's top (a corner where two walls touch at one vertex)
        const height = world.heights[vertex]!;
        const offLedge = height < start - LEVEL_TOLERANCE || height > world.heights[raised]! - LEVEL_TOLERANCE;
        if (dropped.has(vertex) || offLedge) continue;
        if (isNarrowLedge(world, stroke, vertex)) narrow.add(vertex);
      }
    }
    let changed = false;
    for (const region of groupRegions(world, narrow)) {
      const planned = planRegion(world, stroke, region, settled);
      for (const [vertex, height] of planned?.plan ?? []) {
        if (height > world.heights[vertex]!) {
          stroke.moveTo(vertex, height);
          merged.add(vertex);
        } else {
          stroke.restore(vertex);
          stroke.widenBudget.left -= 1;
          widened.add(vertex);
        }
        settled.add(vertex);
        changed = true;
      }
      const rest = planned ? planned.rest : region;
      if (rest.length > 0) changed = dropTips(world, stroke, rest, settled, dropped) || changed;
    }
    if (!changed) break;
  }
  restoreSpills(world, stroke, base, dropped);
  const filled = fillPockets(world, stroke, dropped);
  return { dropped, filled, merged, widened };
};
