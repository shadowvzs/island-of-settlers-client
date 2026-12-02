/**
 * Signed distance helpers shared by every rock formation recipe (terrain tiers plan v2, section 6.1).
 * Pure CPU and worker-safe. Hashes are integer based (no sin hashes: deterministic and fast).
 */

export type Vec3 = readonly [number, number, number];

export const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), high);

export const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Polynomial smooth minimum (union with a blend radius). */
export const smoothMin = (a: number, b: number, radius: number): number => {
  const h = clamp(0.5 + 0.5 * (b - a) / radius, 0, 1);
  return b + (a - b) * h - radius * h * (1 - h);
};

/** Smooth maximum (intersection with a blend radius). */
export const smoothMax = (a: number, b: number, radius: number): number => -smoothMin(-a, -b, radius);

/** Bevelled intersection: a rounded edge of `radius` where two surfaces meet (cap/side joins, lips). */
export const bevelMax = (a: number, b: number, radius: number): number =>
  0.5 * (a + b + Math.hypot(a - b, radius));

/**
 * Intersection with a circular round of `radius` at the crease: exactly max(a, b) wherever either side lies over a
 * radius inside (a level top stays level right up to its rounded edge, unlike the hyperbolic bevelMax).
 */
export const roundMax = (a: number, b: number, radius: number): number =>
  Math.min(-radius, Math.max(a, b)) + Math.hypot(Math.max(0, a + radius), Math.max(0, b + radius));

/** Integer hash of three lattice coordinates and a seed, in [0, 1]. */
export const hash3 = (x: number, y: number, z: number, seed: number): number => {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^
    Math.imul(z | 0, 1442695041) ^ Math.imul(seed | 0, 2246822519);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n ^= n >>> 16;
  return (n >>> 0) / 4294967295;
};

/** Seeded sequence generator (mulberry32). */
export const createRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const fade = (t: number): number => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Smooth 2D value noise in [0, 1]. */
export const valueNoise2 = (x: number, z: number, seed: number): number => {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const u = fade(x - ix);
  const v = fade(z - iz);
  const a = hash3(ix, iz, 7, seed);
  const b = hash3(ix + 1, iz, 7, seed);
  const c = hash3(ix, iz + 1, 7, seed);
  const d = hash3(ix + 1, iz + 1, 7, seed);
  return mix(mix(a, b, u), mix(c, d, u), v);
};

/** Smooth 3D value noise in [0, 1]. */
export const valueNoise3 = (x: number, y: number, z: number, seed: number): number => {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const u = fade(x - ix);
  const v = fade(y - iy);
  const w = fade(z - iz);
  const h = (a: number, b: number, c: number) => hash3(ix + a, iy + b, iz + c, seed);
  const bottom = mix(mix(h(0, 0, 0), h(1, 0, 0), u), mix(h(0, 1, 0), h(1, 1, 0), u), v);
  const top = mix(mix(h(0, 0, 1), h(1, 0, 1), u), mix(h(0, 1, 1), h(1, 1, 1), u), v);
  return mix(bottom, top, w);
};

/**
 * Piecewise-linear facets (the prototype's `triangularBed`): random heights on a skewed triangle lattice,
 * interpolated linearly. C0 continuous with sharp slope breaks, so displaced rock reads as broad broken
 * planes instead of the sine ripples and "melted" bulges the prototypes rejected. Returns about [-0.5, 0.5].
 */
export const triangleFacets = (u: number, v: number, seed: number): number => {
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  const a = u - iu;
  const b = v - iv;
  const corner = (du: number, dv: number) => hash3(iu + du, iv + dv, 31, seed) - 0.5;
  if (a + b <= 1) return corner(0, 0) * (1 - a - b) + corner(1, 0) * a + corner(0, 1) * b;
  return corner(1, 1) * (a + b - 1) + corner(1, 0) * (1 - b) + corner(0, 1) * (1 - a);
};
