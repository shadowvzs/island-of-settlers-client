import type { RampProfile } from "../../ramps";
import type { RampCentreline } from "./ramp-path";

/**
 * Heading change (radians) over an arc length of one ramp width from which the centreline is a turn: a flat
 * landing there (owner Q21: switchback hairpins and the smart layout's turns are level; a slope through a turn
 * this tight would be steepest on its inner edge). A turn of radius over one width stays a slope.
 */
const TURN_FLAT_ANGLE = 1;
/** Shortest slope (world units) between two landings; a shorter one joins them. */
const MIN_SLOPE = 1;

/** One sloping stretch of the centreline between landings: its arc length range. */
interface RampLeg {
  from: number;
  to: number;
}

/** Where the drop happens along a centreline: its sloping legs and their total length. */
export interface RampDropProfile {
  legs: RampLeg[];
  profile: RampProfile;
  /** Total arc length of the legs (the length the drop is spread over). */
  slope: number;
}

const headingAt = (line: RampCentreline, index: number) => {
  const from = line.points[Math.max(0, index - 1)]!, to = line.points[Math.min(line.points.length - 1, index + 1)]!;
  return Math.atan2(to.z - from.z, to.x - from.x);
};

const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** The arc-length window (index reach) half a ramp width each way, on the evenly resampled centreline. */
const toIndexReach = (line: RampCentreline, width: number) => {
  const spacing = line.length / Math.max(1, line.points.length - 1);
  return Math.max(1, Math.round(width / 2 / spacing));
};

/**
 * Whether each centreline point lies in a turn: its heading turns by TURN_FLAT_ANGLE over one width, widened by
 * a quarter width each way so the whole bend (and the ribbon's inner edge near its ends) stays level.
 */
const markTurns = (line: RampCentreline, width: number) => {
  const reach = toIndexReach(line, width), last = line.points.length - 1;
  const headings = line.points.map((_, index) => headingAt(line, index));
  const cores = line.points.map((_, index) => {
    const before = headings[Math.max(0, index - reach)]!, after = headings[Math.min(last, index + reach)]!;
    return Math.abs(wrapAngle(after - before)) > TURN_FLAT_ANGLE;
  });
  const half = Math.ceil(reach / 2);
  return cores.map((_, index) =>
    cores.slice(Math.max(0, index - half), Math.min(last, index + half) + 1).includes(true));
};

/** The legs: runs of non-turn points between the end landings, without stubs shorter than MIN_SLOPE. */
const collectLegs = (line: RampCentreline, turns: readonly boolean[], landing: number) => {
  const legs: RampLeg[] = [];
  let start: number | null = null;
  const close = (end: number) => {
    const from = Math.max(landing, start!), to = Math.min(line.length - landing, end);
    if (to - from >= MIN_SLOPE) legs.push({ from, to });
    start = null;
  };
  line.points.forEach((_, index) => {
    const along = line.distances[index]!;
    if (!turns[index] && start === null) start = along;
    if (turns[index] && start !== null) close(along);
  });
  if (start !== null) close(line.length);
  return legs;
};

/**
 * The drop profile of a centreline (plan 3.4, owner Q21): flat landings at both ends and through every turn
 * tighter than one ramp width, the drop spread over the legs between them by their length.
 */
export const createDropProfile = (line: RampCentreline, profile: RampProfile, landing: number,
  width: number): RampDropProfile => {
  const legs = collectLegs(line, markTurns(line, width), landing);
  return { legs, profile, slope: legs.reduce((sum, leg) => sum + leg.to - leg.from, 0) };
};

const smootherstep = (value: number) => value * value * value * (value * (value * 6 - 15) + 10);

/**
 * The share of the drop reached at `along` (arc length from the top): every leg eases in and out on its own
 * (eased) or runs evenly (linear); landings and turns keep the level they reach.
 */
export const getDropShare = (drop: RampDropProfile, along: number) => {
  if (drop.slope <= 0) return 0;
  let reached = 0;
  for (const leg of drop.legs) {
    const length = leg.to - leg.from;
    if (along <= leg.from) break;
    if (along >= leg.to) {
      reached += length;
      continue;
    }
    const share = (along - leg.from) / length;
    reached += length * (drop.profile === "eased" ? smootherstep(share) : share);
    break;
  }
  return reached / drop.slope;
};
