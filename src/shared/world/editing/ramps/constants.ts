import { CLIFF_LEVEL_HEIGHT } from "../../constants";

/**
 * The earth shoulders beside a ramp (plan Q8, A2: a natural earth/grass shoulder): the ground beside the surface
 * blends into the ramp over `|ramp - ground| / grade` cells, at least `minReach` and at most `maxReach`. The eased
 * blend peaks at 1.5 times that mean grade: 0.6 stays under the steep slope where the grass cover thins (owner
 * 2026-12-04: no pale steep strip on a wide ramp's shoulders).
 */
export const RAMP_SHOULDER = Object.freeze({ grade: 0.4, maxReach: 9, minReach: 1.5 } as const);

/**
 * Where a shoulder could not grade within its reach (the ramp stands or cuts more than `grade * maxReach` above or
 * below the ground beside it), it is a retaining step of `reach` cells instead (owner 2026-12-04: a ramp cut into
 * rock): the step's cells read as the cliff's rock (cliff-relief.ts, isRampRockCell).
 */
export const RAMP_RETAINING_REACH = 1;

/** The most a shoulder grades within its reach: a larger step is a rock retaining step. */
export const RAMP_GRADED_STEP = RAMP_SHOULDER.grade * RAMP_SHOULDER.maxReach;

/**
 * Beside a wall the ramp crosses (owner 2026-12-03): within `radius` cells of a wall cell the shoulder blends over
 * `reach` cells at most, so the top beside the wall's end stays level and the meadow under it stays low up to the
 * ramp's edge; the wall's rock ends there in a blunt face instead of tapering down a long slope.
 */
export const RAMP_WALL_SHOULDER = Object.freeze({ radius: 2, reach: 1.5 } as const);

/**
 * Widest slot (cells) of lower-tier ground between a ramp's raised side and a higher tier across from it, each a rock
 * face, that the ramp closes (owner 2026-12-05): ground boxed in that narrowly would stand as a dark crevice between
 * two rock faces (ramp-slot.ts).
 */
export const RAMP_SLOT_WIDTH = 2;

/** Least drop (height units) from a ramp's top to its foot, and least lift difference: half a cliff level. */
export const RAMP_MIN_DROP = CLIFF_LEVEL_HEIGHT / 2;

/** Height change (world units) below which a ramp leaves a vertex as it was. */
export const RAMP_CHANGE_EPSILON = 0.01;

/** Peak grade of the eased (smootherstep) profile against its mean grade. */
export const EASED_PEAK = 1.875;

/** Corner range of a cell against the grade along a diagonal path (the worst direction). */
export const DIAGONAL_RISE = Math.SQRT2;

/**
 * The smart layout (owner Q21): `legGap` cells between two side-by-side legs of a switchback (its rock retaining
 * wall), `footReach` cells a start may lie from the foot of its wall, `arcStep` spacing (cells) of laid out turn
 * points, `turnClearance` cells between a turned leg's inner edge and the wall's foot, `legLengths` the switchback leg
 * lengths tried (longest first), `riseMargin` the share of the buildable rise a layout is sized for (the eased
 * profile and the cells' corners add a little), `sizingRounds` the validation rounds that lengthen a layout.
 */
export const RAMP_LAYOUT = Object.freeze({
  arcStep: 1.5,
  footReach: 16,
  legGap: 2,
  legLengths: [48, 32, 20],
  riseMargin: 0.95,
  sizingRounds: 3,
  turnClearance: 1
} as const);
