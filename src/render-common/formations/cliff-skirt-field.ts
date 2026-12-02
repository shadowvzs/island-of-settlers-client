import rockMaterials from "../../../assets/textures/rocks/rock-materials.json";
import { isCliffFaceCell } from "../../shared/world/cliff-relief";
import { type GridSize, sampleSmooth } from "../../shared/world/grid-geometry";
import { deriveSeed } from "../../shared/world/rng";
import type { RockType } from "../../shared/world/rock-formations";
import {
  createSkirtGrid, sampleSkirtGrid, SKIRT_GRID_STEP, SKIRT_WALL_SEARCH, type SkirtGrid, type SkirtRect
} from "./cliff-skirt-grid";
import { createBlockField, createJointField, type Joint } from "./rock-features";
import { createFacets } from "./sdf-facets";
import type { SdfBounds, SignedDistance } from "./sdf-field";
import { clamp, hash3, smoothstep } from "./sdf-math";

/**
 * The cliff wall skirt solid (terrain tiers plan v2, 3.5 and 6): along cliff-face wall cells the rendered ground is
 * shifted outward, down the wall's averaged uphill direction, by a seeded rock relief (broad facets, joint-bounded
 * blocks, vertical joints, beds only for sedimentary materials), so a continuous rock face always encloses the
 * heightfield wall. The shift fades out toward the lip, so the ground's own rounded grass lip stays on top and the
 * rock emerges just under it (no rim, no step); at the foot it widens into a flare. Away from the wall the solid lies
 * just under the ground and stops, so the terrain shows unchanged outside the band.
 */

/** Outward offset (world units) the face always keeps from the heightfield wall: above every LOD's error. */
export const SKIRT_MARGIN = 0.34;
/** How far under the ground the solid lies where no wall lifts it (z-fight rule: at least 0.04). */
export const SKIRT_SINK = 0.16;
/** Depth of the shell under the ground (it is never seen; it bounds the meshed volume). */
const SHELL_DEPTH = 0.35;
/** Averaged wall slope (rise per run) over which the ground counts as a wall, and where it fully does. */
const WALL_SLOPE: [number, number] = [0.2, 0.45];
/** Height on the wall (0 foot .. 1 lip) over which the shift narrows at the top (a narrow grass shelf, no rim). */
const LIP_FADE: [number, number] = [0.8, 1.04];
/** Distance (cells) to a face cell over which the skirt fades out (style changes, wall ends). */
const BAND_FADE: [number, number] = [1.3, 2.1];
/** Distance (cells) where the solid stops (it lies under the ground from BAND_FADE's end on). */
const BAND_LIMIT = 2.4;
/** Height over the local lip level above which no shifted ground can reach (grid sampling slack). */
const LIP_CLEARANCE = 0.1;
/** How far (cells) onto the top and out onto the foot a skirt point reads its ground tile. */
const TILE_REACH = Object.freeze({ foot: 1.2, top: 1.6 } as const);
/** Field value beyond the band. */
const OUTSIDE_BAND = 8;
/** Wall rise (two levels) from which the face gets its full relief. */
const FULL_RELIEF_RISE = 2.2;
/** Least lip-to-foot rise (height units) that counts as a wall. */
const MIN_RISE = 0.3;
/**
 * Scale of the meshed field: the shifted ground is not a true distance (its xz rate can reach about 2.3), so the
 * mesher's far-block skipping (Lipschitz allowance 1.6) gets a conservative field. The surface is unchanged.
 */
const FIELD_SCALE = 0.6;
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
  /** Rendered ground height. */
  ground: (x: number, z: number) => number;
  /** 0 at the wall's foot .. 1 at its lip. */
  heightOnWall: (x: number, y: number, z: number) => number;
  /**
   * Where the ground tile of a skirt point is read: on the top for its upper half, at the foot for its lower half, so
   * one face never mixes the two tiles across a triangle.
   */
  tilePoint: (x: number, y: number, z: number) => readonly [number, number];
  rockType: RockType;
  /** The skirt solid at true scale (baked occlusion). */
  distance: SignedDistance;
  /** The meshed field (scaled, see FIELD_SCALE). */
  sdf: SignedDistance;
  sharp: boolean;
  /** Per-block tone, 0..1. */
  toneAt: (x: number, y: number, z: number) => number;
}

const isSharpRock = (rockType: RockType) =>
  rockMaterials.materials.find((material) => material.id === rockType)?.sharp ?? true;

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
      depth: 0.14 + 0.16 * hash3(cellX, cellZ, 4, seed),
      extent: (high - low) * (0.3 + 0.25 * hash3(cellX, cellZ, 5, seed)),
      nx: -gz / slope, nz: gx / slope, reach: 1.6, tilt: (hash3(cellX, cellZ, 6, seed) - 0.5) * 0.3,
      width: 0.05 + 0.05 * hash3(cellX, cellZ, 7, seed), x,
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

/** Bump of the upper face (it stands more upright than the ground's S-curve), 0 at the foot and the lip. */
const upperBulge = (height: number) => smoothstep(0.1, 0.55, height) * (1 - smoothstep(0.78, 1, height));

export interface SkirtFieldOptions {
  /** Extra space around the rect the field is meshed in (overlapping chunk joins). */
  overlap: number;
  rect: SkirtRect;
}

/** The skirt field of one chunk rect, or null when no face wall lies within reach of it. */
export const createCliffSkirtField = (world: SkirtWorld, options: SkirtFieldOptions): CliffSkirtField | null => {
  const { overlap, rect } = options;
  const grid = createSkirtGrid(world, rect, overlap + SKIRT_WALL_SEARCH);
  const bounds = createBounds(grid, rect, overlap);
  if (!bounds) return null;
  const seed = deriveSeed(world.seed, "cliff-skirt");
  const rockType = world.rockMaterialDefault ?? CLIFF_DEFAULT_ROCK;
  const broad = createFacets(seed + 1, 1.5, 1.8);
  const fine = createFacets(seed + 2, 0.55, 1.3);
  const blocks = createSkirtBlocks(rockType, seed + 3);
  const joints = createSkirtJoints(world, grid, seed + 4);
  const ground = (x: number, z: number) => sampleSmooth(world, world.heights, x, z);
  const levels = (x: number, z: number) =>
    [sampleSkirtGrid(grid, grid.low, x, z), sampleSkirtGrid(grid, grid.high, x, z)] as const;
  const heightOnWall = (x: number, y: number, z: number) => {
    const [low, high] = levels(x, z);
    return clamp((y - low) / Math.max(MIN_RISE, high - low), 0, 1);
  };
  /**
   * Outward shift of the face at a height (never negative: the face never cuts into the heightfield wall); it fades
   * out toward the lip, where the ground's own rounded lip takes over.
   */
  const relief = (x: number, y: number, z: number, rise: number, height: number) => {
    const surface = 0.34 * (broad(x, y, z) + 0.5) + 0.1 * (fine(x, y, z) + 0.5) +
      blocks(x, y, z).displacement + 0.2 - joints(x, y, z);
    const flare = 0.3 * (1 - smoothstep(0, 0.35, height));
    const lip = 1 - 0.65 * smoothstep(LIP_FADE[0], LIP_FADE[1], height);
    // the relief calms toward the lip, so the grass edge on top runs smooth
    const calm = 1 - smoothstep(0.55, 0.85, height);
    // low walls get proportionally less relief (a +1 wall stays a wall, not a row of lumps)
    const scale = clamp(rise / FULL_RELIEF_RISE, 0.45, 1);
    return SKIRT_MARGIN + lip * (scale * (0.2 * (1 - calm) + Math.max(0, surface) * calm + flare) +
      rise * 0.13 * upperBulge(height));
  };
  /**
   * Uphill vector of the wall at a column: the averaged gradient (steady at the lip and foot) turning into the local
   * one on the wall's own steep ground (it follows corners and bends).
   */
  const wallDirections = (x: number, z: number) => {
    const averageX = sampleSkirtGrid(grid, grid.wallX, x, z), averageZ = sampleSkirtGrid(grid, grid.wallZ, x, z);
    const localX = sampleSkirtGrid(grid, grid.gradientX, x, z), localZ = sampleSkirtGrid(grid, grid.gradientZ, x, z);
    const local = smoothstep(0.5, 1, Math.hypot(localX, localZ));
    return { mixed: [averageX + (localX - averageX) * local, averageZ + (localZ - averageZ) * local] as const };
  };
  /** How far (0..1 of the relief) a column is shifted: near a face wall, across its averaged slope. */
  const shiftShare = (x: number, z: number, slope: number, rise: number) => {
    if (rise < MIN_RISE) return 0;
    const wall = sampleSkirtGrid(grid, grid.wallDistance, x, z);
    return (1 - smoothstep(BAND_FADE[0], BAND_FADE[1], wall)) * smoothstep(WALL_SLOPE[0], WALL_SLOPE[1], slope);
  };
  /**
   * The ground uphill of the column at `reach` (world units), shifted out onto it: never below the column's own
   * ground; a half-way sample keeps narrow spurs whole and two side samples fill notches of a rough outline.
   */
  const shiftedGround = (x: number, z: number, groundY: number, reach: number) => {
    if (reach <= 0) return groundY;
    const { mixed } = wallDirections(x, z);
    const scale = reach / Math.hypot(mixed[0], mixed[1]);
    const ux = mixed[0] * scale, uz = mixed[1] * scale;
    const at = (forward: number, side: number) => ground(x + ux * forward - uz * side, z + uz * forward + ux * side);
    return Math.max(groundY, at(1, 0), at(0.5, 0), at(0.7, 0.7), at(0.7, -0.7));
  };
  const distance: SignedDistance = (x, y, z) => {
    const wall = sampleSkirtGrid(grid, grid.wallDistance, x, z);
    // far outside the band (a jump inside empty space: the mesher skips those blocks)
    if (wall >= BAND_LIMIT) return OUTSIDE_BAND;
    const groundY = ground(x, z);
    const shell = groundY - SHELL_DEPTH - y;
    const [low, high] = levels(x, z);
    // clearly under the shell or over every lip: a conservative distance without the shifted ground samples
    if (shell > 0) return Math.max(shell, wall - BAND_LIMIT);
    if (y > high + LIP_CLEARANCE) return Math.max(y - high - LIP_CLEARANCE + SKIRT_SINK, wall - BAND_LIMIT) * 0.5;
    const { mixed } = wallDirections(x, z);
    const slope = Math.hypot(mixed[0], mixed[1]);
    const share = shiftShare(x, z, slope, high - low);
    const reach = share > 0 ? share * relief(x, y, z, high - low, clamp((y - low) / (high - low), 0, 1)) : 0;
    const solid = (y - shiftedGround(x, z, groundY, reach) + SKIRT_SINK) / Math.sqrt(1 + slope * slope);
    return Math.max(solid, shell, wall - BAND_LIMIT);
  };
  const tilePoint = (x: number, y: number, z: number) => {
    const { mixed } = wallDirections(x, z);
    const length = Math.hypot(mixed[0], mixed[1]);
    if (length < 1e-3) return [x, z] as const;
    const reach = (heightOnWall(x, y, z) > 0.5 ? TILE_REACH.top : -TILE_REACH.foot) / length;
    return [x + mixed[0] * reach, z + mixed[1] * reach] as const;
  };
  return {
    bounds, distance, ground, heightOnWall, rockType, sdf: (x, y, z) => distance(x, y, z) * FIELD_SCALE, tilePoint,
    edgeAt: (x, y, z) => Math.max(Math.min(1, joints(x, y, z) * 2.5), 1 - smoothstep(0.03, 0.14, blocks(x, y, z).edge)),
    sharp: isSharpRock(rockType),
    toneAt: (x, y, z) => blocks(x, y, z).tone
  };
};
