import { isCliffFaceCell } from "../../shared/world/cliff-relief";
import { type GridSize, sampleSmooth } from "../../shared/world/grid-geometry";
import { deriveSeed } from "../../shared/world/rng";
import type { RockType } from "../../shared/world/rock-formations";
import {
  createSkirtGrid, sampleSkirtGrid, SKIRT_GRID_STEP, type SkirtGrid, type SkirtRect
} from "./cliff-skirt-grid";
import { createBlockField, createJointField, type Joint } from "./rock-features";
import { createFacets } from "./sdf-facets";
import type { SdfBounds, SignedDistance } from "./sdf-field";
import { bevelMax, clamp, hash3, smoothstep, valueNoise2 } from "./sdf-math";

/**
 * The cliff wall skirt solid (terrain tiers plan v2, 3.5 and 6), rebuilt from the break line of the edge: a rock slab
 * whose face stands a margin plus a seeded, crisply jointed relief (broad facets, joint-bounded blocks, vertical
 * joints, beds only for sedimentary materials) outside the break line, from under the foot up to just under the lip
 * level with a softly rounded edge, tucked at most TUCK under the top. The terrain's own wall is stood upright at the
 * break line for rendering (cliff-upright.ts), so the slab always encloses it: the top tile runs to the edge, then the
 * rock face, then a soft foot. Away from face walls the slab sinks and stops.
 */

/** Horizontal margin (world units) of the face outside the break line: above every LOD's error. */
export const SKIRT_MARGIN = 0.24;
/** How far under the top level the slab's top lies (z-fight rule: at least 0.04 under the top ground). */
export const SKIRT_SINK = 0.045;
/** How far (world units) the slab reaches inward under the top, past the break line. */
export const SKIRT_TUCK = 0.12;
/** Rounding radius range of the slab's top edge (the rounded shoulder of the lip, seeded along the edge). */
const LIP_ROUNDING: readonly [number, number] = [0.25, 0.4];
/** Width (cells) inside the break line where the terrain may be culled, so the slab's top there is never hidden. */
const DRAWN_EDGE_OPEN = 0.15;
/** Width (cells) inside the break line where the drawn top lies on the top level (cliff-upright.ts EDGE_REACH). */
const DRAWN_EDGE_REACH = 1;
/** Width (cells) outside the break line where the slab's top stays level before the shoulder rounds down. */
const EDGE_CLEARANCE = 0.12;
/** How far inside the break line (cells) the shoulder reads the top's tile. */
const TOP_TILE_REACH = 0.7;
/** Depth of the slab under the foot level (it is never seen; it bounds the meshed volume). */
const SHELL_DEPTH = 0.4;
/** Distance (cells) to a face cell over which the slab fades out (style changes, wall ends). */
export const SKIRT_BAND_FADE: readonly [number, number] = [1.2, 2];
/** Grid padding (cells) around a rect: every window the grid reads stays whole inside it (seamless chunks). */
export const SKIRT_GRID_PAD = 5;
/** Distance (cells) where the solid stops. */
const BAND_LIMIT = 2.4;
/** Field value beyond the band. */
const OUTSIDE_BAND = 8;
/** Mean outward relief of Minimal's calmer slab (its silhouette matches the detailed one). */
const LITE_RELIEF = 0.25;
/** Wall rise (two levels) from which the face gets its full relief. */
const FULL_RELIEF_RISE = 2.2;
/** Least lip-to-foot rise (height units) that counts as a wall. */
const MIN_RISE = 0.3;
/** Scale of the meshed field (block and facet relief make it change a little faster than a true distance). */
const FIELD_SCALE = 0.8;
/** Materials laid down in beds (plan Q6: bedding only for sedimentary rock). */
const SEDIMENTARY: readonly RockType[] = ["beddedRock", "limestone", "redSandstone", "sandstone"];
/** Wall material when the map sets no default (plan Q19). */
export const CLIFF_DEFAULT_ROCK: RockType = "granite";
/** Fixed bed sequence range, so every chunk sees the same beds. */
const BED_RANGE: [number, number] = [-24, 64];

type SkirtWorld = GridSize & {
  cliffStyle?: Uint8Array;
  cliffWall?: Uint8Array;
  heights: Float32Array;
  rockMaterialDefault?: RockType;
  seed: number;
};

export interface CliffSkirtField {
  bounds: SdfBounds;
  /** Joint and block edge darkening, 0..1. */
  edgeAt: (x: number, y: number, z: number) => number;
  /** How far a point lies under the top level there (negative above it). */
  depthUnderTop: (x: number, y: number, z: number) => number;
  /** A point on the top just inside the break line (where the shoulder reads its top tile). */
  topPoint: (x: number, z: number) => readonly [number, number];
  /** Signed horizontal distance (cells) to the break line: negative over the top. */
  breakDistance: (x: number, z: number) => number;
  /** Drawn ground height: the heightfield, or the foot level in front of a break line (the wall stands upright). */
  ground: (x: number, z: number) => number;
  /** 0 at the wall's foot .. 1 at its lip. */
  heightOnWall: (x: number, y: number, z: number) => number;
  rockType: RockType;
  /** The skirt solid at true scale (baked occlusion). */
  distance: SignedDistance;
  /** The meshed field (scaled, see FIELD_SCALE). */
  sdf: SignedDistance;
  /** Minimal's calmer slab: the margin and foot flare without the jointed relief (scaled like `sdf`). */
  liteSdf: SignedDistance;
  /** Per-block tone, 0..1. */
  toneAt: (x: number, y: number, z: number) => number;
}

/** Vertical joints (seams cutting into the face) of the face cells around a point, from per-cell hashes. */
type JointField = ReturnType<typeof createJointField>;

const createSkirtJoints = (world: SkirtWorld, grid: SkirtGrid, seed: number): JointField => {
  const byCell = new Map<number, JointField>();
  const jointOf = (cellX: number, cellZ: number): Joint | null => {
    if (hash3(cellX, cellZ, 1, seed) > 0.5) return null;
    const x = cellX + 0.2 + 0.6 * hash3(cellX, cellZ, 2, seed), z = cellZ + 0.2 + 0.6 * hash3(cellX, cellZ, 3, seed);
    const gx = sampleSkirtGrid(grid, grid.gradientX, x, z), gz = sampleSkirtGrid(grid, grid.gradientZ, x, z);
    const slope = Math.hypot(gx, gz) || 1;
    const low = sampleSkirtGrid(grid, grid.low, x, z), high = sampleSkirtGrid(grid, grid.high, x, z);
    return {
      depth: 0.2 + 0.2 * hash3(cellX, cellZ, 4, seed),
      extent: (high - low) * (0.3 + 0.25 * hash3(cellX, cellZ, 5, seed)),
      nx: -gz / slope, nz: gx / slope, reach: 1.6, tilt: (hash3(cellX, cellZ, 6, seed) - 0.5) * 0.3,
      width: 0.06 + 0.06 * hash3(cellX, cellZ, 7, seed), x,
      y: low + (high - low) * (0.35 + 0.3 * hash3(cellX, cellZ, 8, seed)), z
    };
  };
  const jointsNear = (cellX: number, cellZ: number) => {
    const joints: Joint[] = [];
    for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const x = cellX + dx, z = cellZ + dz;
      const inside = x >= 0 && z >= 0 && x < world.cellsX && z < world.cellsZ;
      if (!inside || !isCliffFaceCell(world, z * world.cellsX + x)) continue;
      const joint = jointOf(x, z);
      if (joint) joints.push(joint);
    }
    return createJointField(joints);
  };
  return (x: number, y: number, z: number) => {
    const cellX = Math.floor(x), cellZ = Math.floor(z), key = cellZ * world.cellsX + cellX;
    let field = byCell.get(key);
    if (!field) {
      field = jointsNear(cellX, cellZ);
      byCell.set(key, field);
    }
    return field(x, y, z);
  };
};

/** Joint-bounded blocks: tall jointed columns in massive rock, thin uneven dipping beds in sedimentary rock. */
const createSkirtBlocks = (rockType: RockType, seed: number) => {
  const bedded = SEDIMENTARY.includes(rockType);
  return createBlockField({
    bedMax: bedded ? 1.5 : 6, bedMin: bedded ? 0.45 : 3, chamfer: 0.09, dipX: bedded ? 0.05 : 0,
    dipZ: bedded ? -0.03 : 0,
    seed, setback: 0.16, spacing: bedded ? 1.7 : 1.25, tilt: 0.05, y0: BED_RANGE[0], y1: BED_RANGE[1]
  });
};

/** Bounds of the band inside the rect plus the overlap, from under the lowest ground to over the highest lip. */
const createBounds = (grid: SkirtGrid, rect: SkirtRect, overlap: number): SdfBounds | null => {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < grid.wallDistance.length; index += 1) {
    if (grid.wallDistance[index]! >= BAND_LIMIT) continue;
    const x = grid.x0 + (index % grid.columns) * SKIRT_GRID_STEP;
    const z = grid.z0 + Math.floor(index / grid.columns) * SKIRT_GRID_STEP;
    const outside = x < rect.minX - overlap || x > rect.maxX + overlap || z < rect.minZ - overlap ||
      z > rect.maxZ + overlap;
    if (outside) continue;
    min[0] = Math.min(min[0]!, x); max[0] = Math.max(max[0]!, x);
    min[2] = Math.min(min[2]!, z); max[2] = Math.max(max[2]!, z);
    min[1] = Math.min(min[1]!, grid.low[index]!); max[1] = Math.max(max[1]!, grid.high[index]!);
  }
  if (min[0] === Infinity) return null;
  return {
    max: [max[0]! + SKIRT_GRID_STEP, max[1]! + 1.6, max[2]! + SKIRT_GRID_STEP],
    min: [min[0]! - SKIRT_GRID_STEP, min[1]! - SHELL_DEPTH - 0.6, min[2]! - SKIRT_GRID_STEP]
  };
};

export interface SkirtFieldOptions {
  /** Extra space around the rect the field is meshed in (overlapping chunk joins). */
  overlap: number;
  rect: SkirtRect;
}

/** The skirt field of one chunk rect, or null when no face wall lies within reach of it. */
export const createCliffSkirtField = (world: SkirtWorld, options: SkirtFieldOptions): CliffSkirtField | null => {
  const { overlap, rect } = options;
  const grid = createSkirtGrid(world, rect, overlap + SKIRT_GRID_PAD);
  const bounds = createBounds(grid, rect, overlap);
  if (!bounds) return null;
  const seed = deriveSeed(world.seed, "cliff-skirt");
  const rockType = world.rockMaterialDefault ?? CLIFF_DEFAULT_ROCK;
  const broad = createFacets(seed + 1, 1.4, 1.8);
  const fine = createFacets(seed + 2, 0.5, 1.3);
  const blocks = createSkirtBlocks(rockType, seed + 3);
  const joints = createSkirtJoints(world, grid, seed + 4);
  const at = (values: Float32Array, x: number, z: number) => sampleSkirtGrid(grid, values, x, z);
  const heightOnWall = (x: number, y: number, z: number) => {
    const low = at(grid.low, x, z);
    return clamp((y - low) / Math.max(MIN_RISE, at(grid.high, x, z) - low), 0, 1);
  };
  /**
   * How far the face stands outside the break line at a height (never under the margin): crisp jointed relief that
   * calms toward the lip (a thin rim under the top tile) and a small flare at the foot.
   */
  const faceOffset = (x: number, y: number, z: number, rise: number, height: number, lite: boolean) => {
    const flare = 0.18 * (1 - smoothstep(0, 0.3, height));
    const scale = clamp(rise / FULL_RELIEF_RISE, 0.45, 1);
    if (lite) return SKIRT_MARGIN + scale * (flare + LITE_RELIEF);
    const surface = 0.28 * (broad(x, y, z) + 0.5) + 0.08 * (fine(x, y, z) + 0.5) +
      blocks(x, y, z).displacement + 0.24 - joints(x, y, z);
    // calm at the lip (a thin rim under the top tile) and right above the foot (no ledge just over the ground)
    const calm = (1 - smoothstep(0.6, 0.95, height)) * smoothstep(0.02, 0.18, height);
    return SKIRT_MARGIN + scale * (Math.max(0, surface) * calm + flare);
  };
  /** The ground as drawn (cliff-upright.ts): the foot level outside the line, the top level along its inside. */
  const drawnGround = (x: number, z: number) => {
    const height = sampleSmooth(world, world.heights, x, z), breakDistance = at(grid.signedTop, x, z);
    // along the edge the terrain is culled (cliff-upright.ts): the slab's own top is what shows there
    if (breakDistance > -DRAWN_EDGE_OPEN) return Math.min(height, at(grid.low, x, z));
    return breakDistance > -DRAWN_EDGE_REACH ? Math.max(height, at(grid.high, x, z)) : height;
  };
  const slab = (x: number, y: number, z: number, lite: boolean) => {
    const wall = at(grid.wallDistance, x, z);
    if (wall >= BAND_LIMIT) return OUTSIDE_BAND;
    const low = at(grid.low, x, z), high = at(grid.high, x, z), rise = high - low;
    if (rise < MIN_RISE) return OUTSIDE_BAND;
    const band = 1 - smoothstep(SKIRT_BAND_FADE[0], SKIRT_BAND_FADE[1], wall);
    const breakDistance = at(grid.signedTop, x, z);
    const face = faceOffset(x, y, z, rise, clamp((y - low) / rise, 0, 1), lite);
    const horizontal = Math.max(breakDistance - face, -breakDistance - SKIRT_TUCK);
    // under the break level (the lowest top ground) where it tucks under the top; the top sinks with the band, so a
    // fading slab goes under the ground instead of ending in a cut
    // one level just under the top (the terrain's edge sits on the top level); it sinks with the band
    const top = high - SKIRT_SINK - (1 - band) * (rise + SKIRT_SINK);
    // the shoulder's radius varies along the edge (seeded), a soft roll-over of the top into the face
    const rounding = (LIP_ROUNDING[0] + (LIP_ROUNDING[1] - LIP_ROUNDING[0]) * valueNoise2(x * 0.4, z * 0.4, seed + 5)) *
      clamp(rise / FULL_RELIEF_RISE, 0.45, 1);
    // the rounding stays outside the top's edge: the slab's top runs level under it (no gap behind the edge)
    const body = bevelMax(horizontal, y - top, Math.min(rounding, Math.max(0.04, face - EDGE_CLEARANCE)));
    return Math.max(body, low - SHELL_DEPTH - y, wall - BAND_LIMIT);
  };
  const distance: SignedDistance = (x, y, z) => slab(x, y, z, false);
  return {
    liteSdf: (x, y, z) => slab(x, y, z, true) * FIELD_SCALE,
    bounds, breakDistance: (x, z) => at(grid.signedTop, x, z),
    depthUnderTop: (x, y, z) => at(grid.high, x, z) - y,
    topPoint: (x, z) => {
      const towardX = at(grid.signedTop, x - 0.25, z) - at(grid.signedTop, x + 0.25, z);
      const towardZ = at(grid.signedTop, x, z - 0.25) - at(grid.signedTop, x, z + 0.25);
      const length = Math.hypot(towardX, towardZ);
      if (length < 1e-4) return [x, z] as const;
      const reach = (at(grid.signedTop, x, z) + TOP_TILE_REACH) / length;
      return [x + towardX * reach, z + towardZ * reach] as const;
    }, distance, ground: drawnGround, heightOnWall, rockType,
    sdf: (x, y, z) => distance(x, y, z) * FIELD_SCALE,
    edgeAt: (x, y, z) => Math.max(Math.min(1, joints(x, y, z) * 2.5), 1 - smoothstep(0.03, 0.14, blocks(x, y, z).edge)),
    toneAt: (x, y, z) => blocks(x, y, z).tone
  };
};
