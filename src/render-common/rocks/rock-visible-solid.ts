import { cross, dot, normalize, type Vec3 } from "../props/mesh-builder";
import { getBeddingShape } from "./rock-bedding";
import type { RockInstance } from "./rock-instances";
import type { RockTerrain } from "./rock-terrain";

/** Power iterations for a main direction of the visible vertices (a 3×3 covariance converges quickly). */
const ITERATIONS = 24;

/** Covariance of points (flat x, y, z triples) about their mean. */
const getCovariance = (points: number[]) => {
  const count = points.length / 3;
  const mean = [0, 1, 2].map((axis) => {
    let total = 0;
    for (let index = axis; index < points.length; index += 3) total += points[index]!;
    return total / count;
  });
  const matrix = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let index = 0; index < points.length; index += 3) {
    const offset = [0, 1, 2].map((axis) => points[index + axis]! - mean[axis]!);
    for (let cell = 0; cell < 9; cell += 1) {
      matrix[cell] = matrix[cell]! + offset[Math.floor(cell / 3)]! * offset[cell % 3]!;
    }
  }
  return [0, 3, 6].map((row) => matrix.slice(row, row + 3) as unknown as Vec3);
};

/** The direction of largest spread (power iteration), kept perpendicular to `excluded` when given. */
const getMainDirection = (matrix: Vec3[], excluded: Vec3 | null): Vec3 => {
  let direction: Vec3 = [0.8, 0.5, 0.3];
  for (let step = 0; step < ITERATIONS; step += 1) {
    let next = matrix.map((row) => dot(row, direction)) as unknown as Vec3;
    if (excluded) {
      const along = dot(next, excluded);
      next = next.map((value, axis) => value - along * excluded[axis]!) as unknown as Vec3;
    }
    if (Math.hypot(...next) < 1e-12) return direction;
    direction = normalize(next);
  }
  return direction;
};

const getSpan = (points: number[], direction: Vec3) => {
  let [low, high] = [Infinity, -Infinity];
  for (let index = 0; index < points.length; index += 3) {
    const along = points[index]! * direction[0] + points[index + 1]! * direction[1] + points[index + 2]! * direction[2];
    low = Math.min(low, along);
    high = Math.max(high, along);
  }
  return high - low;
};

/**
 * The visible part of a stone (its shape vertices above the terrain) as a solid: `length` its longest extent and
 * `thickness` its extent across its best fitting plane. Null when too little shows to tell.
 */
export const measureVisibleSolid = (rock: RockInstance, terrain: RockTerrain) => {
  const { axes, centre } = rock;
  const { positions } = getBeddingShape(rock);
  const points: number[] = [];
  for (let index = 0; index < positions.length; index += 3) {
    const point = [0, 1, 2].map((axis) => centre[axis]! + axes[0][axis]! * positions[index]! +
      axes[1][axis]! * positions[index + 1]! + axes[2][axis]! * positions[index + 2]!);
    if (point[1]! > terrain.height(point[0]!, point[2]!)) points.push(...point);
  }
  if (points.length < 12) return null;
  const covariance = getCovariance(points);
  const first = getMainDirection(covariance, null);
  const normal = normalize(cross(first, getMainDirection(covariance, first)));
  return { length: getSpan(points, first), thickness: getSpan(points, normal) };
};
