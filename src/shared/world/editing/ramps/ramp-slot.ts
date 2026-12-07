import { RAMP_ROCK_DROP } from "../../cliff-relief";
import { CLIFF_LEVEL_HEIGHT } from "../../constants";
import { RAMP_CHANGE_EPSILON, RAMP_GRADED_STEP, RAMP_MIN_DROP, RAMP_SLOT_WIDTH } from "./constants";
import { BLOCKING_RISE, type PocketGrid, stepVertex } from "./ramp-pocket";

/** The two ways along each axis and diagonal a slot is read across (x step, z step). */
const AXES = [[[1, 0], [-1, 0]], [[0, 1], [0, -1]], [[1, 1], [-1, -1]], [[1, -1], [-1, 1]]] as const;

type Direction = readonly [number, number];

/** What the slot test reads: the window's vertices (the ground, as the ramp shaped it) and each vertex's tier lift. */
export interface SlotGrid extends PocketGrid {
  readLift: (vertex: number) => number;
}

/** Whether the ramp raised a vertex (its surface or its shoulder over the ground). */
const isRaised = (grid: PocketGrid, vertex: number) =>
  grid.surface[vertex] === 1 || grid.shaped[vertex]! >= grid.ground[vertex]! + BLOCKING_RISE;

/** The first vertex along a direction within the slot width that passes `isRim`: its steps, or null. */
const findRim = (grid: SlotGrid, vertex: number, direction: Direction, isRim: (reached: number) => boolean) => {
  for (let steps = 1; steps <= RAMP_SLOT_WIDTH; steps += 1) {
    const reached = stepVertex(grid, vertex, direction, steps);
    if (reached < 0) return null;
    if (isRim(reached)) return { height: grid.shaped[reached]!, steps };
  }
  return null;
};

/**
 * The height a lower-tier ground vertex in a slot closes to, NaN elsewhere. A slot has a rock face on either side:
 * the ramp's raised ground one way and a higher tier's the other way along an axis or diagonal, each standing at
 * least RAMP_ROCK_DROP over it (the drop the ground draws as rock), with at most RAMP_SLOT_WIDTH low vertices
 * between them. It closes to the lower rim (a morphological closing): never over either face. `maxRimStep` bounds
 * the step between the two rims (a closed slot between rims further apart stands as a ledge).
 */
const readSlotClosing = (grid: SlotGrid, vertex: number, maxRimStep = Infinity) => {
  if (Number.isNaN(grid.along[vertex]!) || grid.surface[vertex] === 1) return NaN;
  const lift = grid.readLift(vertex), face = grid.shaped[vertex]! + RAMP_ROCK_DROP;
  const isTier = (reached: number) => grid.readLift(reached) - lift >= RAMP_MIN_DROP && grid.shaped[reached]! >= face;
  const isRamp = (reached: number) => isRaised(grid, reached) && grid.shaped[reached]! >= face;
  let closing = NaN;
  for (const [forward, backward] of AXES) for (const [rampWay, tierWay] of [[forward, backward], [backward, forward]]) {
    const ramp = findRim(grid, vertex, rampWay!, isRamp), tier = ramp && findRim(grid, vertex, tierWay!, isTier);
    if (!ramp || !tier || ramp.steps + tier.steps > RAMP_SLOT_WIDTH + 1) continue;
    if (Math.abs(ramp.height - tier.height) >= maxRimStep) continue;
    const height = Math.min(ramp.height, tier.height);
    if (!(height <= closing)) closing = height;
  }
  return closing;
};

/**
 * The slot vertices and the window cells within `reach` cells of them: the walls there face the ramp across the slot,
 * so the ramp's shoulder grades at its full reach up against them instead of standing as a short rock step one cell
 * off their face (ramp-shape.ts, getShoulderReach), and a slot vertex takes the shoulder even where a tier's corner
 * stands between it and the ramp.
 */
export const findSlots = (grid: SlotGrid, reach: number) => {
  const cells = new Set<number>(), vertices = new Set<number>(), columns = grid.stride - 1;
  for (let vertex = 0; vertex < grid.along.length; vertex += 1) {
    if (Number.isNaN(readSlotClosing(grid, vertex))) continue;
    vertices.add(vertex);
    const x = vertex % grid.stride, z = Math.floor(vertex / grid.stride);
    for (let cellZ = Math.max(0, z - reach); cellZ <= Math.min(grid.rows - 2, z + reach - 1); cellZ += 1) {
      for (let cellX = Math.max(0, x - reach); cellX <= Math.min(columns - 1, x + reach - 1); cellX += 1) {
        cells.add(cellZ * columns + cellX);
      }
    }
  }
  return { cells, vertices };
};

/** The eight neighbours of a vertex (x step, z step). */
const NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const;

/**
 * Deepest slot (its closing over the ground) that closes: two graded steps. A deeper slot lies at a tall cliff's foot,
 * where the closed ground would leave the remaining wall standing over a deep raised fill (its rock breaks into
 * shards); it stays as it was.
 */
const SLOT_CLOSE_DEPTH = 2 * RAMP_GRADED_STEP;

/** Whether a rise lifts a vertex at all, to a depth (its new height over the ground or its rise) within `most`. */
const isSlotRise = (rise: number, depth: number, most: number) => rise > RAMP_CHANGE_EPSILON && depth <= most;

/** Each window vertex's closing height (NaN off a slot) between rims less than a cliff level apart. */
const readClosings = (grid: SlotGrid) =>
  Float32Array.from(grid.along, (_, vertex) => readSlotClosing(grid, vertex, CLIFF_LEVEL_HEIGHT));

/** Whether a slot vertex has another slot vertex beside it (a lone deep vertex is a well, not a slot). */
const hasSlotNeighbour = (grid: SlotGrid, closings: Float32Array, vertex: number) =>
  NEIGHBOURS.some(offset => {
    const neighbour = stepVertex(grid, vertex, offset, 1);
    return neighbour >= 0 && !Number.isNaN(closings[neighbour]!);
  });

/**
 * The slots a shoulder could not grade away (a retaining step too high to grade, beside a ramp's raised top landing)
 * closed to their lower rim: no rock-boxed pit. Only between rims less than a cliff level apart (a slot between rims
 * further apart would close to a ledge under the higher face) and only slots of two or more vertices (closing a lone
 * well leaves a rock sliver on a raised point), at most SLOT_CLOSE_DEPTH deep. A closed vertex is a rim for its
 * neighbours. Only raises: the new height per raised vertex.
 */
export const closeSlots = (grid: SlotGrid) => {
  const raised = new Map<number, number>();
  for (let found = true; found;) {
    found = false;
    const closings = readClosings(grid);
    closings.forEach((closing, vertex) => {
      if (!isSlotRise(closing - grid.shaped[vertex]!, closing - grid.ground[vertex]!, SLOT_CLOSE_DEPTH)) return;
      if (!hasSlotNeighbour(grid, closings, vertex)) return;
      raised.set(vertex, closing);
      grid.shaped[vertex] = closing;
      found = true;
    });
  }
  return raised;
};

/** Whether the ramp moved a vertex off its ground. */
const isLifted = (grid: SlotGrid, vertex: number) => grid.shaped[vertex]! > grid.ground[vertex]! + RAMP_CHANGE_EPSILON;

/** The four axis neighbours of a vertex (x step, z step). */
const AXIS_NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/** Most a graded slot vertex stays under a higher tier beside it: less than the drop drawn as rock. */
const SLOT_BANK_DROP = 0.9 * RAMP_ROCK_DROP;

/** Most a slot vertex banks up: the highest step a shoulder grades (a higher bank stands as a ledge under the wall). */
const SLOT_BANK_RISE = RAMP_GRADED_STEP;

/**
 * Highest a slot vertex banks: within SLOT_BANK_DROP over the ground the ramp moved beside it on its own tier, so the
 * bank meets that shoulder as earth too (a higher bank leaves a rock step out in the shoulder, its own block).
 */
const readBankCeiling = (grid: SlotGrid, vertex: number, lift: number) => {
  let ceiling = Infinity;
  for (const offset of NEIGHBOURS) {
    const neighbour = stepVertex(grid, vertex, offset, 1);
    if (neighbour < 0 || Math.abs(grid.readLift(neighbour) - lift) >= RAMP_MIN_DROP) continue;
    if (!isLifted(grid, neighbour)) continue;
    ceiling = Math.min(ceiling, grid.shaped[neighbour]! + SLOT_BANK_DROP);
  }
  return ceiling;
};

/**
 * The graded slot vertices raised to within SLOT_BANK_DROP of a higher tier beside them along an axis: the hidden
 * wall between them is an earth bank, not a short rock step the wall's face breaks off into (owner 2026-12-05: the
 * flanking wall becomes walkable slope), by at most SLOT_BANK_RISE and never over readBankCeiling. Only raises: the
 * new height per raised vertex.
 */
export const bankSlots = (grid: SlotGrid, slotVertices: ReadonlySet<number>) => {
  const raised = new Map<number, number>();
  for (const vertex of slotVertices) {
    if (!isLifted(grid, vertex)) continue;
    const lift = grid.readLift(vertex);
    let bank = -Infinity;
    for (const offset of AXIS_NEIGHBOURS) {
      const neighbour = stepVertex(grid, vertex, offset, 1);
      if (neighbour < 0 || grid.readLift(neighbour) - lift < RAMP_MIN_DROP) continue;
      bank = Math.max(bank, grid.shaped[neighbour]! - SLOT_BANK_DROP);
    }
    bank = Math.min(bank, readBankCeiling(grid, vertex, lift));
    const rise = bank - grid.shaped[vertex]!;
    if (!isSlotRise(rise, rise, SLOT_BANK_RISE)) continue;
    raised.set(vertex, bank);
    grid.shaped[vertex] = bank;
  }
  return raised;
};
