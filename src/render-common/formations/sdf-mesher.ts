import { type SampledField, type SdfBounds, type SignedDistance, sampleField } from "./sdf-field";

/**
 * Isosurface extraction for rock formations and tier wall skirts (terrain tiers plan v2, section 6.1):
 * surface nets on a narrow-band sampled field, with an optional dual-contouring style vertex fit that keeps
 * the recipes' facet and joint edges sharp. Output is an indexed, welded, closed triangle mesh.
 */

export interface SdfMesh {
  evaluations: number;
  index: Uint32Array;
  normal: Float32Array;
  position: Float32Array;
}

export interface SdfMeshOptions {
  /** Fit each vertex to the surface planes (sharp facets: granite, slate). Off = rounded (sandstone). */
  sharpen: boolean;
  /** Where the fit is worth its cost (by the cell's crossing centroid); everywhere when unset. */
  sharpenAt?: (x: number, y: number, z: number) => boolean;
}

/** Cube edges as corner pairs; corner c has offsets (c & 1, (c >> 1) & 1, c >> 2). */
const EDGES: readonly (readonly [number, number])[] = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7]
];
/** Weight pulling a fitted vertex towards the edge-crossing centroid (keeps the fit stable on flat parts). */
const CENTROID_PULL = 0.08;

export const sdfGradient = (sdf: SignedDistance, x: number, y: number, z: number,
  step: number): [number, number, number] => {
  const gx = sdf(x + step, y, z) - sdf(x - step, y, z);
  const gy = sdf(x, y + step, z) - sdf(x, y - step, z);
  const gz = sdf(x, y, z + step) - sdf(x, y, z - step);
  const length = Math.hypot(gx, gy, gz) || 1;
  return [gx / length, gy / length, gz / length];
};

export const meshSignedDistance = (sdf: SignedDistance, bounds: SdfBounds, cell: number,
  options: SdfMeshOptions): SdfMesh => {
  const field = sampleField(sdf, bounds, cell);
  const placed = placeCellVertices(field, sdf, options);
  const index = connectQuads(field, placed);
  const position = new Float32Array(placed.positions);
  const normal = new Float32Array(position.length);
  for (let v = 0; v < position.length; v += 3) {
    const n = sdfGradient(sdf, position[v]!, position[v + 1]!, position[v + 2]!, cell * 0.35);
    normal[v] = n[0];
    normal[v + 1] = n[1];
    normal[v + 2] = n[2];
  }
  const evaluations = field.evaluations + placed.evaluations + (position.length / 3) * 6;
  return { evaluations, index, normal, position };
};

interface PlacedVertices {
  /** Vertex id per cell (-1 where the surface does not cross), index `i + (nx-1) * (j + (ny-1) * k)`. */
  cellVertex: Int32Array;
  evaluations: number;
  positions: number[];
}

const placeCellVertices = (field: SampledField, sdf: SignedDistance,
  options: SdfMeshOptions): PlacedVertices => {
  const { nx, ny, nz } = field;
  const cellVertex = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const positions: number[] = [];
  const corners = new Float64Array(8);
  let evaluations = 0;
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        if (!readCorners(field, i, j, k, corners)) continue;
        const crossings = edgeCrossings(field, i, j, k, corners);
        const mean = centroid(crossings);
        const sharpen = options.sharpen && (options.sharpenAt?.(mean[0], mean[1], mean[2]) ?? true);
        const vertex = sharpen ? fitVertex(sdf, field, i, j, k, crossings) : mean;
        evaluations += sharpen ? (crossings.length / 3) * 6 : 0;
        cellVertex[i + (nx - 1) * (j + (ny - 1) * k)] = positions.length / 3;
        positions.push(vertex[0], vertex[1], vertex[2]);
      }
    }
  }
  return { cellVertex, evaluations, positions };
};

/** Reads the 8 corner values; returns false when the surface does not cross the cell. */
const readCorners = (field: SampledField, i: number, j: number, k: number, out: Float64Array): boolean => {
  let mask = 0;
  for (let c = 0; c < 8; c++) {
    const value = field.values[(i + (c & 1)) + field.nx * ((j + ((c >> 1) & 1)) + field.ny * (k + (c >> 2)))]!;
    out[c] = value;
    if (value < 0) mask |= 1 << c;
  }
  return mask !== 0 && mask !== 255;
};

/** World positions where the surface crosses the cell edges (flat x, y, z triples). */
const edgeCrossings = (field: SampledField, i: number, j: number, k: number,
  corners: Float64Array): number[] => {
  const points: number[] = [];
  const { cell, origin } = field;
  for (const [a, b] of EDGES) {
    const va = corners[a]!;
    const vb = corners[b]!;
    if ((va < 0) === (vb < 0)) continue;
    const t = va / (va - vb);
    const ax = a & 1, ay = (a >> 1) & 1, az = a >> 2;
    points.push(origin[0] + (i + ax + ((b & 1) - ax) * t) * cell,
      origin[1] + (j + ay + (((b >> 1) & 1) - ay) * t) * cell,
      origin[2] + (k + az + ((b >> 2) - az) * t) * cell);
  }
  return points;
};

const centroid = (points: readonly number[]): [number, number, number] => {
  const count = points.length / 3;
  let x = 0, y = 0, z = 0;
  for (let p = 0; p < points.length; p += 3) {
    x += points[p]!;
    y += points[p + 1]!;
    z += points[p + 2]!;
  }
  return [x / count, y / count, z / count];
};

/** Dual-contouring style fit: least squares on the tangent planes at the crossings, clamped to the cell. */
const fitVertex = (sdf: SignedDistance, field: SampledField, i: number, j: number, k: number,
  points: readonly number[]): [number, number, number] => {
  const mean = centroid(points);
  const pull = CENTROID_PULL * (points.length / 3);
  const matrix: [number, number, number, number, number, number] = [pull, 0, 0, pull, 0, pull];
  const rhs: [number, number, number] = [pull * mean[0], pull * mean[1], pull * mean[2]];
  for (let p = 0; p < points.length; p += 3) {
    const n = sdfGradient(sdf, points[p]!, points[p + 1]!, points[p + 2]!, field.cell * 0.25);
    const d = n[0] * points[p]! + n[1] * points[p + 1]! + n[2] * points[p + 2]!;
    matrix[0] += n[0] * n[0]; matrix[1] += n[0] * n[1]; matrix[2] += n[0] * n[2];
    matrix[3] += n[1] * n[1]; matrix[4] += n[1] * n[2]; matrix[5] += n[2] * n[2];
    rhs[0] += n[0] * d; rhs[1] += n[1] * d; rhs[2] += n[2] * d;
  }
  const solved = solveSymmetric3(matrix, rhs);
  if (!solved) return mean;
  const { cell, origin } = field;
  const clampAxis = (value: number, axisOrigin: number, cellIndex: number) =>
    Math.min(Math.max(value, axisOrigin + (cellIndex - 0.05) * cell), axisOrigin + (cellIndex + 1.05) * cell);
  return [
    clampAxis(solved[0], origin[0], i), clampAxis(solved[1], origin[1], j), clampAxis(solved[2], origin[2], k)
  ];
};

/** Cramer's rule for a symmetric 3x3 system [m00, m01, m02, m11, m12, m22]. */
const solveSymmetric3 = (m: readonly number[], b: readonly number[]): [number, number, number] | null => {
  const [m00, m01, m02, m11, m12, m22] = m as [number, number, number, number, number, number];
  const c00 = m11 * m22 - m12 * m12;
  const c01 = m01 * m22 - m12 * m02;
  const c02 = m01 * m12 - m11 * m02;
  const det = m00 * c00 - m01 * c01 + m02 * c02;
  if (Math.abs(det) < 1e-9) return null;
  const [b0, b1, b2] = b as [number, number, number];
  const x = (b0 * c00 - m01 * (b1 * m22 - m12 * b2) + m02 * (b1 * m12 - m11 * b2)) / det;
  const y = (m00 * (b1 * m22 - b2 * m12) - b0 * c01 + m02 * (m01 * b2 - b1 * m02)) / det;
  const z = (m00 * (m11 * b2 - m12 * b1) - m01 * (m01 * b2 - b1 * m02) + b0 * c02) / det;
  return [x, y, z];
};

/** Emits two triangles per sign-changing lattice edge, splitting each quad along its shorter diagonal. */
const connectQuads = (field: SampledField, placed: PlacedVertices): Uint32Array => {
  const { nx, ny, nz, values } = field;
  const { cellVertex, positions } = placed;
  const cellIndex = (i: number, j: number, k: number) => cellVertex[i + (nx - 1) * (j + (ny - 1) * k)]!;
  const indices: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    const [q0, q1, q2, q3] = flip ? [a, d, c, b] : [a, b, c, d];
    if (distanceSquared(positions, q0, q2) < distanceSquared(positions, q1, q3)) {
      indices.push(q0, q1, q2, q0, q2, q3);
      return;
    }
    indices.push(q0, q1, q3, q1, q2, q3);
  };
  const inner = (value: number, size: number) => value > 0 && value < size - 1;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const inside = values[i + nx * (j + ny * k)]! < 0;
        const crossesX = i < nx - 1 && inside !== (values[i + 1 + nx * (j + ny * k)]! < 0);
        if (crossesX && inner(j, ny) && inner(k, nz)) {
          quad(cellIndex(i, j - 1, k - 1), cellIndex(i, j, k - 1), cellIndex(i, j, k),
            cellIndex(i, j - 1, k), !inside);
        }
        const crossesY = j < ny - 1 && inside !== (values[i + nx * (j + 1 + ny * k)]! < 0);
        if (crossesY && inner(i, nx) && inner(k, nz)) {
          quad(cellIndex(i - 1, j, k - 1), cellIndex(i - 1, j, k), cellIndex(i, j, k),
            cellIndex(i, j, k - 1), !inside);
        }
        const crossesZ = k < nz - 1 && inside !== (values[i + nx * (j + ny * (k + 1))]! < 0);
        if (crossesZ && inner(i, nx) && inner(j, ny)) {
          quad(cellIndex(i - 1, j - 1, k), cellIndex(i, j - 1, k), cellIndex(i, j, k),
            cellIndex(i - 1, j, k), !inside);
        }
      }
    }
  }
  return new Uint32Array(indices);
};

const distanceSquared = (positions: readonly number[], a: number, b: number): number =>
  (positions[a * 3]! - positions[b * 3]!) ** 2 + (positions[a * 3 + 1]! - positions[b * 3 + 1]!) ** 2 +
  (positions[a * 3 + 2]! - positions[b * 3 + 2]!) ** 2;
