import { listTileMaterials } from "./tile-materials";
import { MATERIAL } from "./world-data";

/**
 * Ramps (terrain tiers plan v2, 3.3-3.4, milestone A2): a path drawn from a raised tier's top down to the lower
 * ground, with a width. The authored parameters are map content; the height change they make (`rampDelta`) and the
 * cells they cover (`rampCell`) are saved world layers derived from them (ramp-apply.ts).
 */

export const RAMP_PROFILES = ["eased", "linear"] as const;
export type RampProfile = typeof RAMP_PROFILES[number];

export interface RampPoint {
  x: number;
  z: number;
}

export interface RampParams {
  id: number;
  /** Flat length (world units) at both ends before the slope starts. */
  landing: number;
  /** The drawn centreline (either direction; the higher end is the top). */
  path: RampPoint[];
  /** Eased: smootherstep along the path (soft start and end); linear: an even grade. */
  profile: RampProfile;
  /** Ground material (splat byte) painted over the walkable surface: one of RAMP_TILES. */
  tile: number;
  /** Width (cells) of the walkable surface. */
  width: number;
}

export const RAMP_LIMITS = {
  landing: { max: 3, min: 0 },
  /**
   * Arc length (world units) of a stored path: a smart layout down a 70-unit cliff at 20 degrees needs about 360
   * (owner Q21); validation and shaping stay bounded.
   */
  maxLength: 1024,
  /** Points of a stored path (the editor thins a freehand stroke or a laid out path to this). */
  maxPoints: 512,
  maxRamps: 64,
  width: { max: 24, min: 6 }
} as const;

/** `rampCell` values: the walkable surface, and the shoulders that blend it into the ground beside it. */
export const RAMP_CELL = { none: 0, shoulder: 2, surface: 1 } as const;

/**
 * Corner range rise (per cell) limits of a ramp surface cell (plan 3.3): up to 20 deg the usual rules apply,
 * up to 33 deg it is road-only (no buildings, fields), steeper ramps are refused.
 */
export const RAMP_RISE = { buildable: 0.364, road: 0.65 } as const;

/** `cliffWall` value of a wall cell a ramp covers: no wall while the ramp stands (back to 1 when it goes). */
export const RAMP_HIDDEN_WALL = 2;

/** Ground materials a ramp surface may take: every catalog material roads may cross (plan R3). */
export const RAMP_TILES: readonly number[] = listTileMaterials(tile => tile.road !== false);

export const DEFAULT_RAMP: Omit<RampParams, "id" | "path"> = {
  landing: 1, profile: "eased", tile: MATERIAL.dirt, width: 6
};

const finiteIn = (value: unknown, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

const isPathPoint = (point: unknown, width: number, height: number): point is RampPoint =>
  typeof point === "object" && point !== null &&
  finiteIn((point as RampPoint).x, 0, width) && finiteIn((point as RampPoint).z, 0, height);

const measurePath = (path: readonly RampPoint[]) => path.reduce((length, point, index) =>
  (index === 0 ? 0 : length + Math.hypot(point.x - path[index - 1]!.x, point.z - path[index - 1]!.z)), 0);

const validPath = (path: unknown, width: number, height: number) =>
  Array.isArray(path) && path.length >= 2 && path.length <= RAMP_LIMITS.maxPoints &&
  path.every(point => isPathPoint(point, width, height)) && measurePath(path) <= RAMP_LIMITS.maxLength;

const validRamp = (ramp: RampParams, width: number, height: number) =>
  Number.isInteger(ramp.id) && ramp.id >= 0 && RAMP_PROFILES.includes(ramp.profile) && RAMP_TILES.includes(ramp.tile) &&
  finiteIn(ramp.width, RAMP_LIMITS.width.min, RAMP_LIMITS.width.max) &&
  finiteIn(ramp.landing, RAMP_LIMITS.landing.min, RAMP_LIMITS.landing.max) && validPath(ramp.path, width, height);

/** Load-time check of the map content list (bounds, enums, counts). */
export const validRamps = (value: unknown, width: number, height: number): value is RampParams[] =>
  Array.isArray(value) && value.length <= RAMP_LIMITS.maxRamps &&
  value.every(ramp => typeof ramp === "object" && ramp !== null && validRamp(ramp as RampParams, width, height));

export const listRamps = (world: { ramps?: RampParams[] }): readonly RampParams[] => world.ramps ?? [];

/** Whether a cell is part of a ramp (its surface or a shoulder). */
export const isRampCell = (world: { rampCell?: Uint8Array }, cell: number) =>
  (world.rampCell?.[cell] ?? RAMP_CELL.none) !== RAMP_CELL.none;

type RampLayer = { cellsX: number; cellsZ: number; rampCell?: Uint8Array };

/** The `rampCell` value of the cell under a world point (clamped to the map). */
const readRampCellAt = (world: RampLayer, x: number, z: number) => {
  const cellX = Math.min(world.cellsX - 1, Math.max(0, Math.floor(x)));
  const cellZ = Math.min(world.cellsZ - 1, Math.max(0, Math.floor(z)));
  return world.rampCell?.[cellZ * world.cellsX + cellX] ?? RAMP_CELL.none;
};

/** Whether a world point lies on a ramp cell (clamped to the map). */
export const isRampPoint = (world: RampLayer, x: number, z: number) =>
  readRampCellAt(world, x, z) !== RAMP_CELL.none;

/**
 * Whether a world point lies on a ramp's walkable surface: the cliff skirt, its upright and drawn ground leave it (the
 * wall rock wrapping the ramp's shoulders stops at it).
 */
export const isRampSurfacePoint = (world: RampLayer, x: number, z: number) =>
  readRampCellAt(world, x, z) === RAMP_CELL.surface;
