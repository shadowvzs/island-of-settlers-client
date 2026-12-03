import { createTerrainPositionSampler, RENDER_SUBDIVISION } from "../chunk-sampling";
import type { CliffSkirtField } from "../formations/cliff-skirt-field";
import { splitsOnMainDiagonal } from "../terrain-chunks";
import type { VertexRegion } from "./face-upright";

/** Least upward share of a drawn terrain triangle's normal that counts as a top (the chunk's slab cull keeps it). */
const TOP_UPWARD = 0.7;
/** Render cells searched around a point (the uprights move vertices up to about a render cell). */
const SEARCH = 1;

type Corner = Float32Array;

/** Height of the point (x, z) on triangle a, b, c (xz barycentric), or undefined outside it or where it is steep. */
const heightOnTop = (a: Corner, b: Corner, c: Corner, x: number, z: number) => {
  const ux = b[0]! - a[0]!, uy = b[1]! - a[1]!, uz = b[2]! - a[2]!;
  const vx = c[0]! - a[0]!, vy = c[1]! - a[1]!, vz = c[2]! - a[2]!;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  if (Math.abs(ny) < TOP_UPWARD * Math.hypot(nx, ny, nz)) return undefined;
  const determinant = ux * vz - uz * vx;
  if (determinant === 0) return undefined;
  const px = x - a[0]!, pz = z - a[2]!;
  const u = (px * vz - pz * vx) / determinant, v = (ux * pz - uz * px) / determinant;
  if (u < 0 || v < 0 || u + v > 1) return undefined;
  return a[1]! + u * uy + v * vy;
};

/**
 * The drawn terrain's top height at a point: the highest up-facing render triangle over it as the chunk draws it
 * (terrain-chunks.ts: same vertices, same diagonal), or undefined where only steep upright triangles lie (the wall).
 */
export const createDrawnTerrainTop = (world: Parameters<typeof createTerrainPositionSampler>[0], region: VertexRegion,
  field: CliffSkirtField) => {
  const sample = createTerrainPositionSampler(world, region, field);
  const corners = new Map<number, Corner>();
  const cornerAt = (column: number, row: number) => {
    const key = row * 65536 + column;
    let corner = corners.get(key);
    if (!corner) {
      corner = new Float32Array(3);
      sample(column / RENDER_SUBDIVISION, row / RENDER_SUBDIVISION, corner);
      corners.set(key, corner);
    }
    return corner;
  };
  const quadTop = (column: number, row: number, x: number, z: number) => {
    const a = cornerAt(column, row), b = cornerAt(column + 1, row);
    const c = cornerAt(column, row + 1), d = cornerAt(column + 1, row + 1);
    const mainDiagonal = splitsOnMainDiagonal(a[1]!, b[1]!, c[1]!, d[1]!);
    const triangles = mainDiagonal ? [[a, d, b], [a, c, d]] : [[a, c, b], [b, c, d]];
    let top: number | undefined;
    for (const [p, q, r] of triangles) {
      const height = heightOnTop(p!, q!, r!, x, z);
      if (height !== undefined && (top === undefined || height > top)) top = height;
    }
    return top;
  };
  return (x: number, z: number) => {
    const column = Math.floor(x * RENDER_SUBDIVISION), row = Math.floor(z * RENDER_SUBDIVISION);
    let top: number | undefined;
    for (let dz = -SEARCH; dz <= SEARCH; dz += 1) for (let dx = -SEARCH; dx <= SEARCH; dx += 1) {
      const height = quadTop(column + dx, row + dz, x, z);
      if (height !== undefined && (top === undefined || height > top)) top = height;
    }
    return top;
  };
};
