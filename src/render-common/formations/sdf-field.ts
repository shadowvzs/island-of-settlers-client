import type { Vec3 } from "./sdf-math";

/** A signed distance function: negative inside rock, positive in air (world units). */
export type SignedDistance = (x: number, y: number, z: number) => number;

export interface SdfBounds {
  max: Vec3;
  min: Vec3;
}

export interface SampledField {
  cell: number;
  /** Signed distances on the lattice, index `i + nx * (j + ny * k)`. */
  values: Float32Array;
  evaluations: number;
  nx: number;
  ny: number;
  nz: number;
  origin: Vec3;
}

/** Coarse lattice step in fine cells for the narrow-band pass. */
const COARSE_STEP = 4;
/**
 * Lipschitz allowance of the recipes: facet, joint and noise displacement can make the field change up to
 * this much faster than a true distance, so far-band skipping keeps a safety margin.
 */
const LIPSCHITZ = 1.6;

interface Lattice {
  nx: number;
  ny: number;
  nz: number;
}

const latticeOf = (bounds: SdfBounds, cell: number): Lattice => ({
  nx: Math.ceil((bounds.max[0] - bounds.min[0]) / cell) + 1,
  ny: Math.ceil((bounds.max[1] - bounds.min[1]) / cell) + 1,
  nz: Math.ceil((bounds.max[2] - bounds.min[2]) / cell) + 1
});

/** Samples the coarse lattice (every COARSE_STEP fine cells, the last row clamped to the edge). */
const sampleCoarse = (sdf: SignedDistance, origin: Vec3, cell: number, fine: Lattice) => {
  const cx = Math.ceil((fine.nx - 1) / COARSE_STEP) + 1;
  const cy = Math.ceil((fine.ny - 1) / COARSE_STEP) + 1;
  const cz = Math.ceil((fine.nz - 1) / COARSE_STEP) + 1;
  const coarse = new Float32Array(cx * cy * cz);
  for (let k = 0; k < cz; k++) {
    const z = origin[2] + Math.min(k * COARSE_STEP, fine.nz - 1) * cell;
    for (let j = 0; j < cy; j++) {
      const y = origin[1] + Math.min(j * COARSE_STEP, fine.ny - 1) * cell;
      for (let i = 0; i < cx; i++) {
        const x = origin[0] + Math.min(i * COARSE_STEP, fine.nx - 1) * cell;
        coarse[i + cx * (j + cy * k)] = sdf(x, y, z);
      }
    }
  }
  return { coarse, cx, cy, cz };
};

/**
 * Samples a signed distance field on a regular lattice, evaluating the recipe only in a narrow band around
 * the surface: a coarse lattice decides which blocks are clearly inside or outside (all eight coarse corners
 * farther than the block diagonal x LIPSCHITZ, same sign); those blocks are filled by trilinear interpolation
 * of the coarse values, which keeps every sign correct. The outer shell is forced outside, so the mesh is
 * always closed.
 */
export const sampleField = (sdf: SignedDistance, bounds: SdfBounds, cell: number): SampledField => {
  const fine = latticeOf(bounds, cell);
  const origin = bounds.min;
  const { coarse, cx, cy, cz } = sampleCoarse(sdf, origin, cell, fine);
  const values = new Float32Array(fine.nx * fine.ny * fine.nz);
  const far = Math.sqrt(3) * COARSE_STEP * cell * LIPSCHITZ;
  let evaluations = coarse.length;
  for (let bk = 0; bk < cz - 1; bk++) {
    for (let bj = 0; bj < cy - 1; bj++) {
      for (let bi = 0; bi < cx - 1; bi++) {
        evaluations += fillBlock({ bi, bj, bk, cell, coarse, cx, cy, far, fine, origin, sdf, values });
      }
    }
  }
  sealShell(values, fine, cell);
  return { cell, evaluations, nx: fine.nx, ny: fine.ny, nz: fine.nz, origin, values };
};

interface BlockJob {
  bi: number;
  bj: number;
  bk: number;
  cell: number;
  coarse: Float32Array;
  cx: number;
  cy: number;
  far: number;
  fine: Lattice;
  origin: Vec3;
  sdf: SignedDistance;
  values: Float32Array;
}

const blockCorners = (job: BlockJob): number[] => {
  const { bi, bj, bk, coarse, cx, cy } = job;
  const corners: number[] = [];
  for (let c = 0; c < 8; c++) {
    corners.push(coarse[(bi + (c & 1)) + cx * ((bj + ((c >> 1) & 1)) + cy * (bk + (c >> 2)))]!);
  }
  return corners;
};

const isFarBlock = (corners: readonly number[], far: number): boolean => {
  const inside = corners[0]! < 0;
  return corners.every((value) => (value < 0) === inside && Math.abs(value) > far);
};

/** Fills one coarse block of fine samples; returns how many recipe evaluations it needed. */
const fillBlock = (job: BlockJob): number => {
  const { bi, bj, bk, cell, fine, origin, sdf, values } = job;
  const corners = blockCorners(job);
  const interpolate = isFarBlock(corners, job.far);
  const i0 = bi * COARSE_STEP;
  const j0 = bj * COARSE_STEP;
  const k0 = bk * COARSE_STEP;
  // half-open ranges so shared block faces are filled once; the last block also takes the far face
  const i1 = lastIndex(i0, fine.nx);
  const j1 = lastIndex(j0, fine.ny);
  const k1 = lastIndex(k0, fine.nz);
  let evaluations = 0;
  for (let k = k0; k <= k1; k++) {
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const index = i + fine.nx * (j + fine.ny * k);
        if (interpolate) {
          values[index] = trilinear(corners, (i - i0) / COARSE_STEP, (j - j0) / COARSE_STEP,
            (k - k0) / COARSE_STEP);
          continue;
        }
        values[index] = sdf(origin[0] + i * cell, origin[1] + j * cell, origin[2] + k * cell);
        evaluations++;
      }
    }
  }
  return evaluations;
};

const lastIndex = (start: number, size: number): number => {
  const end = Math.min(start + COARSE_STEP, size - 1);
  return end === size - 1 ? end : end - 1;
};

const trilinear = (c: readonly number[], u: number, v: number, w: number): number => {
  const x00 = c[0]! + (c[1]! - c[0]!) * u;
  const x10 = c[2]! + (c[3]! - c[2]!) * u;
  const x01 = c[4]! + (c[5]! - c[4]!) * u;
  const x11 = c[6]! + (c[7]! - c[6]!) * u;
  const y0 = x00 + (x10 - x00) * v;
  const y1 = x01 + (x11 - x01) * v;
  return y0 + (y1 - y0) * w;
};

/** Forces the lattice boundary outside so the extracted surface is always closed. */
const sealShell = (values: Float32Array, fine: Lattice, cell: number) => {
  const outside = cell * 0.5;
  for (let k = 0; k < fine.nz; k++) {
    for (let j = 0; j < fine.ny; j++) {
      for (let i = 0; i < fine.nx; i++) {
        const edge = i === 0 || j === 0 || k === 0 ||
          i === fine.nx - 1 || j === fine.ny - 1 || k === fine.nz - 1;
        if (!edge) continue;
        const index = i + fine.nx * (j + fine.ny * k);
        values[index] = Math.max(values[index]!, outside);
      }
    }
  }
};
