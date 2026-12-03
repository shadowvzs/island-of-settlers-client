import { DMath } from "../../../math/deterministic-math";
import type { RampPoint } from "../../ramps";

/** Spacing (world units) of the resampled centreline (plan 3.4). */
export const RAMP_SAMPLE_STEP = 0.5;
/** Chaikin corner-cutting rounds: no kinks, ends kept. */
const SMOOTHING_ROUNDS = 3;

/** A resampled centreline: its points and each point's distance along it from the first. */
export interface RampCentreline {
  length: number;
  points: RampPoint[];
  distances: number[];
}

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
  return length > 0 ? { distances, length, points } : null;
};

/**
 * Where a point lies against the centreline: its distance from it and the arc length of its nearest point
 * (negative behind the start, past `length` beyond the end: the end segments run on).
 */
export interface CentrelineProjection {
  along: number;
  distance: number;
}

/** A segment's share range: the first runs on behind the start, the last beyond the end. */
const getShareLimits = (index: number, segments: number) => ({
  max: index === segments - 1 ? Infinity : 1,
  min: index === 0 ? -Infinity : 0
});

/** The nearest point of the centreline to (x, z) (segment by segment, the first of equal ones). */
export const projectOnCentreline = (line: RampCentreline, x: number, z: number): CentrelineProjection => {
  let best: CentrelineProjection = { along: 0, distance: Infinity };
  const segments = line.points.length - 1;
  for (let index = 0; index < segments; index += 1) {
    const from = line.points[index]!, to = line.points[index + 1]!, limits = getShareLimits(index, segments);
    const spanX = to.x - from.x, spanZ = to.z - from.z, spanSquared = spanX * spanX + spanZ * spanZ;
    const projected = ((x - from.x) * spanX + (z - from.z) * spanZ) / spanSquared;
    const share = Math.min(limits.max, Math.max(limits.min, projected));
    const distance = DMath.hypot(x - from.x - spanX * share, z - from.z - spanZ * share);
    if (distance >= best.distance) continue;
    const along = line.distances[index]! + (line.distances[index + 1]! - line.distances[index]!) * share;
    best = { along, distance };
  }
  return best;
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
