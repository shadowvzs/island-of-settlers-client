import { DMath } from "../../../math/deterministic-math";
import { RAMP_LIMITS, type RampPoint } from "../../ramps";

/** Spacing (world units) of the resampled centreline (plan 3.4). */
export const RAMP_SAMPLE_STEP = 0.5;
/** Chaikin corner-cutting rounds: no kinks, ends kept. */
const SMOOTHING_ROUNDS = 3;

/** Bounds of a run of consecutive segments (the nearest-point search skips runs farther than its best). */
interface SegmentRun {
  first: number;
  last: number;
  maxX: number;
  maxZ: number;
  minX: number;
  minZ: number;
}

/** A resampled centreline: its points, each point's distance along it from the first, its segment runs. */
export interface RampCentreline {
  length: number;
  points: RampPoint[];
  distances: number[];
  runs: SegmentRun[];
}

/** Segments per run of the nearest-point search. */
const RUN_SEGMENTS = 16;

const distanceBetween = (first: RampPoint, second: RampPoint) =>
  DMath.hypot(second.x - first.x, second.z - first.z);

/** The path without repeated points (a freehand stroke may stand still). */
const dropRepeats = (path: readonly RampPoint[]) =>
  path.filter((point, index) => index === 0 || distanceBetween(path[index - 1]!, point) > 1e-6);

/** One Chaikin round: every inner corner cut at a quarter, the end points kept. */
const cutCorners = (path: readonly RampPoint[]) => {
  if (path.length < 3) return [...path];
  const cut: RampPoint[] = [path[0]!];
  for (let index = 0; index + 1 < path.length; index += 1) {
    const from = path[index]!, to = path[index + 1]!;
    if (index > 0) cut.push({ x: from.x * 0.75 + to.x * 0.25, z: from.z * 0.75 + to.z * 0.25 });
    if (index + 2 < path.length) cut.push({ x: from.x * 0.25 + to.x * 0.75, z: from.z * 0.25 + to.z * 0.75 });
  }
  cut.push(path[path.length - 1]!);
  return cut;
};

/** Points every `step` along the polyline (the last point always kept). */
const resample = (path: readonly RampPoint[], step: number): RampPoint[] => {
  const points: RampPoint[] = [path[0]!];
  let carried = 0;
  for (let index = 0; index + 1 < path.length; index += 1) {
    const from = path[index]!, to = path[index + 1]!, span = distanceBetween(from, to);
    let along = step - carried;
    while (along < span) {
      const share = along / span;
      points.push({ x: from.x + (to.x - from.x) * share, z: from.z + (to.z - from.z) * share });
      along += step;
    }
    carried = span - (along - step);
  }
  const last = path[path.length - 1]!;
  if (distanceBetween(points[points.length - 1]!, last) > step * 0.25) points.push(last);
  else points[points.length - 1] = last;
  return points;
};

/** The bounds of every RUN_SEGMENTS consecutive segments. */
const createSegmentRuns = (points: readonly RampPoint[]): SegmentRun[] => {
  const runs: SegmentRun[] = [];
  for (let first = 0; first < points.length - 1; first += RUN_SEGMENTS) {
    const last = Math.min(points.length - 2, first + RUN_SEGMENTS - 1);
    const covered = points.slice(first, last + 2);
    runs.push({
      first, last,
      maxX: Math.max(...covered.map(point => point.x)), maxZ: Math.max(...covered.map(point => point.z)),
      minX: Math.min(...covered.map(point => point.x)), minZ: Math.min(...covered.map(point => point.z))
    });
  }
  return runs;
};

/** The smoothed, evenly resampled centreline of a drawn path (null when it has no length). */
export const createRampCentreline = (path: readonly RampPoint[]): RampCentreline | null => {
  let points = dropRepeats(path);
  if (points.length < 2) return null;
  points = resample(points, RAMP_SAMPLE_STEP);
  for (let round = 0; round < SMOOTHING_ROUNDS; round += 1) points = cutCorners(points);
  points = resample(points, RAMP_SAMPLE_STEP);
  const distances = [0];
  for (let index = 1; index < points.length; index += 1) {
    distances.push(distances[index - 1]! + distanceBetween(points[index - 1]!, points[index]!));
  }
  const length = distances[distances.length - 1]!;
  return length > 0 ? { distances, length, points, runs: createSegmentRuns(points) } : null;
};

/**
 * Where a point lies against the centreline: its distance from it and the arc length of its nearest point
 * (negative behind the start, past `length` beyond the end: the end segments run on).
 */
export interface CentrelineProjection {
  along: number;
  distance: number;
  /** The nearest point itself (unset on no projection). */
  x?: number;
  z?: number;
}

/** A segment's share range: the first runs on behind the start, the last beyond the end. */
const getShareLimits = (index: number, segments: number) => ({
  max: index === segments - 1 ? Infinity : 1,
  min: index === 0 ? -Infinity : 0
});

/** Distance from (x, z) to a run's bounds (0 inside them). */
const distanceToRun = (run: SegmentRun, x: number, z: number) =>
  Math.hypot(Math.max(run.minX - x, 0, x - run.maxX), Math.max(run.minZ - z, 0, z - run.maxZ));

/**
 * The nearest point of the centreline to (x, z) (segment by segment, the first of equal ones). The end segments
 * run on, so a run holding one is never skipped; other runs farther than the best so far, or than `reach`, are
 * (a point farther than `reach` from every segment reads some distance over `reach`). With `skip`, points within
 * `skip.distance` of arc length of `skip.along` are passed over (another leg of a path folding back on itself).
 */
export const projectOnCentreline = (line: RampCentreline, x: number, z: number,
  reach = Infinity, skip?: CentrelineProjection): CentrelineProjection => {
  let best: CentrelineProjection = { along: 0, distance: Infinity };
  const segments = line.points.length - 1;
  for (const run of line.runs) {
    const open = run.first === 0 || run.last === segments - 1;
    if (!open && distanceToRun(run, x, z) >= Math.min(best.distance, reach)) continue;
    for (let index = run.first; index <= run.last; index += 1) {
      const from = line.points[index]!, to = line.points[index + 1]!, limits = getShareLimits(index, segments);
      const spanX = to.x - from.x, spanZ = to.z - from.z, spanSquared = spanX * spanX + spanZ * spanZ;
      const projected = ((x - from.x) * spanX + (z - from.z) * spanZ) / spanSquared;
      const share = Math.min(limits.max, Math.max(limits.min, projected));
      const distance = DMath.hypot(x - from.x - spanX * share, z - from.z - spanZ * share);
      if (distance >= best.distance) continue;
      const along = line.distances[index]! + (line.distances[index + 1]! - line.distances[index]!) * share;
      if (skip && Math.abs(along - skip.along) < skip.distance) continue;
      best = { along, distance, x: from.x + spanX * share, z: from.z + spanZ * share };
    }
  }
  return best;
};

/** The centreline's unit heading at an arc length (the end segments run on past either end). */
export const readCentrelineHeading = (line: RampCentreline, along: number): readonly [number, number] => {
  const last = line.points.length - 2;
  const index = Math.min(last, Math.max(0, Math.floor(along / RAMP_SAMPLE_STEP)));
  const from = line.points[index]!, to = line.points[index + 1]!;
  const span = distanceBetween(from, to);
  return [(to.x - from.x) / span, (to.z - from.z) / span];
};

/** The drawn path thinned to points at least `spacing` apart (ends kept) and at most `maxPoints` long. */
export const thinRampPath = (path: readonly RampPoint[], spacing: number, maxPoints: number) => {
  const points = dropRepeats(path);
  if (points.length < 2) return points;
  const thinned = [points[0]!];
  for (const point of points.slice(1, -1)) {
    if (distanceBetween(thinned[thinned.length - 1]!, point) >= spacing) thinned.push(point);
  }
  thinned.push(points[points.length - 1]!);
  if (thinned.length <= maxPoints) return thinned;
  const stride = (thinned.length - 1) / (maxPoints - 1);
  return Array.from({ length: maxPoints }, (_, index) => thinned[Math.round(index * stride)]!);
};

/**
 * Least spacing (cells) of a stored path's points: a freehand drag records many more, with the ground pick's
 * jitter, which thinning to this spacing (then the centreline's smoothing) turns into a kink-free curve.
 */
const PATH_SPACING = 2;

/** A drawn or laid out path as stored: thinned, within the point limit. */
export const toStoredRampPath = (path: readonly RampPoint[]) =>
  thinRampPath(path, PATH_SPACING, RAMP_LIMITS.maxPoints).map(point => ({ x: point.x, z: point.z }));
