import { createRandom, hash3 } from "./sdf-math";

/**
 * 3D piecewise-linear facet field: random values on the simplex lattice, interpolated barycentrically. Linear
 * inside every tetrahedron, so displaced rock gets broad planar facets with sharp creases (the 3D analogue of
 * the prototypes' `triangularBed`). Returns about [-0.5, 0.5].
 */
export const simplexFacets = (x: number, y: number, z: number, seed: number): number => {
  const skew = (x + y + z) / 3;
  const i = Math.floor(x + skew);
  const j = Math.floor(y + skew);
  const k = Math.floor(z + skew);
  const fx = x + skew - i;
  const fy = y + skew - j;
  const fz = z + skew - k;
  const [first, second, weights] = simplexCorners(fx, fy, fz);
  return weights[0] * hash3(i, j, k, seed) +
    weights[1] * hash3(i + first[0], j + first[1], k + first[2], seed) +
    weights[2] * hash3(i + second[0], j + second[1], k + second[2], seed) +
    weights[3] * hash3(i + 1, j + 1, k + 1, seed) - 0.5;
};

type Corner = readonly [number, number, number];
type Weights = readonly [number, number, number, number];

/** The two middle corners of the tetrahedron that holds the point, and the barycentric weights. */
const simplexCorners = (fx: number, fy: number, fz: number): [Corner, Corner, Weights] => {
  if (fx >= fy && fy >= fz) return [[1, 0, 0], [1, 1, 0], [1 - fx, fx - fy, fy - fz, fz]];
  if (fx >= fy && fx >= fz) return [[1, 0, 0], [1, 0, 1], [1 - fx, fx - fz, fz - fy, fy]];
  if (fx >= fy) return [[0, 0, 1], [1, 0, 1], [1 - fz, fz - fx, fx - fy, fy]];
  if (fy < fz) return [[0, 0, 1], [0, 1, 1], [1 - fz, fz - fy, fy - fx, fx]];
  if (fx < fz) return [[0, 1, 0], [0, 1, 1], [1 - fy, fy - fz, fz - fx, fx]];
  return [[0, 1, 0], [1, 1, 0], [1 - fy, fy - fx, fx - fz, fz]];
};

/** Seeded rotation matrix (rows) that de-aligns facet lattices from the world axes. */
const seededRotation = (seed: number): number[] => {
  const random = createRandom(seed);
  const a = random() * Math.PI * 2;
  const b = Math.acos(2 * random() - 1);
  const c = random() * Math.PI * 2;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  return [
    ca * cc - sa * cb * sc, -ca * sc - sa * cb * cc, sa * sb,
    sa * cc + ca * cb * sc, -sa * sc + ca * cb * cc, -ca * sb,
    sb * sc, sb * cc, cb
  ];
};

export type FacetField = (x: number, y: number, z: number) => number;

/** A rotated facet field with `scale` world units per lattice step; `stretchY` elongates facets vertically. */
export const createFacets = (seed: number, scale: number, stretchY = 1): FacetField => {
  const m = seededRotation(seed) as [number, number, number, number, number, number, number, number, number];
  const inverse = 1 / scale;
  return (x, y, z) => {
    const ys = y / stretchY;
    return simplexFacets((m[0] * x + m[1] * ys + m[2] * z) * inverse, (m[3] * x + m[4] * ys + m[5] * z) * inverse,
      (m[6] * x + m[7] * ys + m[8] * z) * inverse, seed);
  };
};
