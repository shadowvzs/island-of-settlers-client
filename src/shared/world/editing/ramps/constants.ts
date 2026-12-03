import { CLIFF_LEVEL_HEIGHT } from "../../constants";

/**
 * The earth shoulders beside a ramp (plan Q8, A2: a natural earth/grass shoulder): the ground beside the surface
 * blends into the ramp over `|ramp - ground| / grade` cells, at least `minReach` and at most `maxReach`.
 */
export const RAMP_SHOULDER = Object.freeze({ grade: 0.6, maxReach: 6, minReach: 1.5 } as const);

/** Least drop (height units) from a ramp's top to its foot, and least lift difference: half a cliff level. */
export const RAMP_MIN_DROP = CLIFF_LEVEL_HEIGHT / 2;

/** Height change (world units) below which a ramp leaves a vertex as it was. */
export const RAMP_CHANGE_EPSILON = 0.01;

/** Peak grade of the eased (smootherstep) profile against its mean grade. */
export const EASED_PEAK = 1.875;

/** Corner range of a cell against the grade along a diagonal path (the worst direction). */
export const DIAGONAL_RISE = Math.SQRT2;
