import { createCellRandom } from "../../shared/world/rng";
import { dot, type Vec3 } from "../props/mesh-builder";
import {
  getBeddingShape, getFlatAxis, getFootprintGround, getHalfExtent, isPoorPose, isSettledPlacedRock, isStripShowing,
  settlePlacedRock
} from "./rock-bedding";
import type { RockInstance } from "./rock-instances";
import { ROCK_FAMILY, ROCK_VARIANTS } from "./rock-shapes";
import type { RockTerrain } from "./rock-terrain";

/**
 * The drawn copies of the island's placed rocks (render only: the placed instances stay the gameplay data, quarry
 * targets and colliders read them). Each copy settles into the ground (settlePlacedRock). A copy that would still
 * read as a stick or blade, or a thin plate standing on end, is drawn as a chunkier library stone of a similar
 * footprint (owner review 2026-12-02); neighbouring copies that would fuse into one shape are moved apart.
 */

type RockAxes = RockInstance["axes"];

/** Families a chunky stand-in is drawn with (seed-stable per rock). */
const CHUNKY_FAMILIES = [ROCK_FAMILY.blocky, ROCK_FAMILY.broken] as const;
/** Seed of the stand-in family and variant rolls (mixed with the rock's position). */
const STAND_IN_SEED = 0x5c4b;
/** Thickness of a chunky stand-in as a share of its middle axis, tried thickest first. */
const CHUNKY_RATIOS = [0.65, 0.5, 0.4];
/** Slender share: a middle axis under it of the longest is a rod, a thin axis under it of the middle a plate. */
const PLATE_RATIO = 0.5;
const STANDING_FACE = Math.SQRT1_2;
/** Footprint growth a stand-in may take, and the smallest it is drawn to keep within it. */
const EXTENT_TOLERANCE = 0.15;
const MIN_CHUNKY_SCALE = 0.75;
/** Share of the smaller copy's vertices inside the larger one above which the two fuse. */
const FUSED_SHARE = 0.06;
/** Horizontal moves (world units, within the footprint allowance) and shrinks tried to part fused copies. */
const PART_STEPS = [0.05, 0.1, 0.15];
const PART_SCALES = [0.85, 0.7, 0.55];
/** Neighbour lookup cell (world units). */
const GRID = 2;

const getLengths = (axes: RockAxes) => axes.map((axis) => Math.hypot(...axis));

const getVolume = (rock: RockInstance) => getLengths(rock.axes).reduce((total, length) => total * length, 1);

const getReach = (rock: RockInstance) => Math.max(getHalfExtent(rock.axes, 0), getHalfExtent(rock.axes, 2));

/** A long axis this much longer than the middle one, turned this close to up, stands like a wedge or post. */
const POST_RATIO = 1.5;
const POST_UP = 0.7;

const isPost = (rock: RockInstance, lengths: number[]) => {
  const longest = lengths.indexOf(Math.max(...lengths));
  const sorted = [...lengths].sort((a, b) => a - b);
  return sorted[2]! > sorted[1]! * POST_RATIO && Math.abs(rock.axes[longest]![1]) / lengths[longest]! > POST_UP;
};

/**
 * A rod (middle axis under PLATE_RATIO of the longest: it reads as a stick), a post (a long axis standing up), or a
 * thin plate whose flat face turns more than 45° away from up (it stands on end like a cut fin).
 */
const isStickOrFin = (rock: RockInstance) => {
  const lengths = getLengths(rock.axes);
  const [thin, middle, long] = [...lengths].sort((a, b) => a - b) as [number, number, number];
  if (middle < long * PLATE_RATIO || isPost(rock, lengths)) return true;
  if (thin > middle * PLATE_RATIO) return false;
  return Math.abs(getFlatAxis(rock.axes, [0, 1, 0])[1]) < STANDING_FACE;
};

/** Longest axis of a chunky stand-in, at most this many times its middle axis (a rod is shortened). */
const CHUNKY_LENGTH = 1.4;

/** Axes with the flat axis grown to `ratio` of the middle axis and the longest cut to CHUNKY_LENGTH of it. */
const toChunkyAxes = (axes: RockAxes, ratio: number) => {
  const lengths = getLengths(axes);
  const [thin, middle, long] = [0, 1, 2].sort((a, b) => lengths[a]! - lengths[b]!) as [number, number, number];
  const targets = new Map([
    [thin, Math.max(lengths[thin]!, lengths[middle]! * ratio)],
    [long, Math.min(lengths[long]!, lengths[middle]! * CHUNKY_LENGTH)]
  ]);
  return axes.map((axis, index) => {
    const target = targets.get(index);
    return target === undefined ? axis : axis.map((value) => (value * target) / lengths[index]!);
  }) as unknown as RockAxes;
};

const scaleAxes = (axes: RockAxes, scale: number) =>
  axes.map((axis) => axis.map((value) => value * scale)) as unknown as RockAxes;

/** Chunkier axes fitted into the placed footprint plus the tolerance, or null when none fits. */
const fitChunkyAxes = (placed: RockInstance) => {
  const limits = [0, 2].map((axis) => getHalfExtent(placed.axes, axis) + EXTENT_TOLERANCE);
  for (const ratio of CHUNKY_RATIOS) {
    const axes = toChunkyAxes(placed.axes, ratio);
    const fit = Math.min(1, limits[0]! / getHalfExtent(axes, 0), limits[1]! / getHalfExtent(axes, 2));
    if (fit >= MIN_CHUNKY_SCALE) return scaleAxes(axes, fit);
  }
  return null;
};

/**
 * The placed rock drawn as a chunky blocky or broken library stone (seed-stable per position), starting from resting
 * on the ground: a face slab placed deep in the slope would otherwise show only the strip the slope cuts from it.
 */
const toChunkyStandIn = (placed: RockInstance, terrain: RockTerrain): RockInstance | null => {
  const axes = fitChunkyAxes(placed);
  if (!axes) return null;
  const [x, y, z] = placed.centre;
  const resting = Math.max(y, terrain.height(x, z) + getHalfExtent(axes, 1));
  const random = createCellRandom(STAND_IN_SEED, Math.round(x * 131) * 7919 + Math.round(z * 131));
  const family = CHUNKY_FAMILIES[Math.floor(random() * CHUNKY_FAMILIES.length)]!;
  return { ...placed, axes, centre: [x, resting, z], family, variant: Math.floor(random() * ROCK_VARIANTS) };
};

/** A slab thinner than this share of its middle axis whose flat face stays further than ~35° off the ground plane. */
const CROSS_SLAB_RATIO = 0.6;
const ALONG_GROUND = 0.82;

/**
 * A slab that could not lie along the ground: the slope cuts it into a strip or leaves a flat wedge standing out of
 * it (its flat face turned away from the ground plane).
 */
const isCrossSlab = (rock: RockInstance, terrain: RockTerrain) => {
  const [thin, middle] = [...getLengths(rock.axes)].sort((a, b) => a - b) as [number, number, number];
  if (thin > middle * CROSS_SLAB_RATIO) return false;
  const normal = getFootprintGround(terrain, rock.centre[0], rock.centre[2], getReach(rock)).normal;
  return Math.abs(dot(getFlatAxis(rock.axes, normal), normal)) < ALONG_GROUND;
};

const needsStandIn = (rock: RockInstance, terrain: RockTerrain) =>
  isPoorPose(rock, terrain) || isStickOrFin(rock) || isCrossSlab(rock, terrain) || isStripShowing(rock, terrain);

/** A placed rock's settled copy; a stick, blade, fin, cross slab or strip is redrawn as a chunky stand-in. */
const settleCopy = (placed: RockInstance, terrain: RockTerrain) => {
  const settled = settlePlacedRock(placed, terrain);
  if (!isSettledPlacedRock(placed, terrain)) return settled;
  if (!needsStandIn(settled, terrain)) return settled;
  const standIn = toChunkyStandIn(placed, terrain);
  if (!standIn) return settled;
  const chunky = settlePlacedRock(standIn, terrain);
  // a blade stand-in only loses to a settled copy that is not one either
  return isPoorPose(chunky, terrain) && !isPoorPose(settled, terrain) ? settled : chunky;
};

/** General 3×3 inverse of the axes (columns), null when degenerate. */
const invertAxes = ([a, b, c]: RockAxes) => {
  const cofactor = (u: Vec3, v: Vec3): Vec3 =>
    [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const rows = [cofactor(b, c), cofactor(c, a), cofactor(a, b)];
  const determinant = dot(a, rows[0]!);
  if (Math.abs(determinant) < 1e-9) return null;
  return rows.map((row) => row.map((value) => value / determinant) as unknown as Vec3);
};

/** Superellipsoid norm of unit shape coordinates: library stones fill their box more than an ellipsoid. */
const HULL_POWER = 4;
const getHullNorm = (unit: number[]) =>
  unit.reduce((total, value) => total + Math.abs(value) ** HULL_POWER, 0) ** (1 / HULL_POWER);

/**
 * Share of `rock`'s visible shape vertices (above the terrain) inside the hull of `other` (its unit shape read as a
 * rounded box): buried parts may overlap unseen.
 */
export const getInsideShare = (rock: RockInstance, other: RockInstance, terrain: RockTerrain) => {
  const inverse = invertAxes(other.axes);
  if (!inverse) return 0;
  const { positions } = getBeddingShape(rock);
  let shown = 0;
  let inside = 0;
  for (let index = 0; index < positions.length; index += 3) {
    const offset = [0, 1, 2].map((axis) => rock.axes[0][axis]! * positions[index]! +
      rock.axes[1][axis]! * positions[index + 1]! + rock.axes[2][axis]! * positions[index + 2]!);
    const point = offset.map((value, axis) => rock.centre[axis]! + value);
    if (point[1]! <= terrain.height(point[0]!, point[2]!)) continue;
    shown += 1;
    const local = point.map((value, axis) => value - other.centre[axis]!) as unknown as Vec3;
    if (getHullNorm(inverse.map((row) => dot(row, local))) < 0.5) inside += 1;
  }
  return shown > 0 ? inside / shown : 0;
};

const isFused = (rock: RockInstance, other: RockInstance, terrain: RockTerrain) =>
  getInsideShare(rock, other, terrain) > FUSED_SHARE;

/** The placed rock moved horizontally (its ground height followed) or shrunk about its centre. */
const movePlaced = (placed: RockInstance, terrain: RockTerrain, dx: number, dz: number, scale = 1): RockInstance => {
  const [x, y, z] = placed.centre;
  const lift = terrain.height(x + dx, z + dz) - terrain.height(x, z);
  return { ...placed, axes: scaleAxes(placed.axes, scale), centre: [x + dx, y + lift, z + dz] };
};

/** Poses of a fused copy parted from its larger neighbour: moved away, then drawn smaller in place. */
function* listPartedPoses(placed: RockInstance, other: RockInstance, terrain: RockTerrain) {
  const away = [placed.centre[0] - other.centre[0], placed.centre[2] - other.centre[2]];
  const length = Math.hypot(away[0]!, away[1]!);
  const [ax, az] = length > 1e-6 ? [away[0]! / length, away[1]! / length] : getFootprintGround(
    terrain, placed.centre[0], placed.centre[2], getReach(placed)).downhill;
  for (const step of PART_STEPS) yield movePlaced(placed, terrain, ax * step, az * step);
  for (const scale of PART_SCALES) yield movePlaced(placed, terrain, 0, 0, scale);
}

/** A copy fused with a larger neighbour's copy, parted from it (or left as it is when nothing parts them). */
const partCopy = (placed: RockInstance, copy: RockInstance, other: RockInstance, terrain: RockTerrain) => {
  for (const pose of listPartedPoses(placed, other, terrain)) {
    const parted = settleCopy(pose, terrain);
    if (!isFused(parted, other, terrain)) return parted;
  }
  // a stand-in that grew into its neighbour falls back to the plain settled copy when that one stays clear
  const settled = settlePlacedRock(placed, terrain);
  return isFused(settled, other, terrain) ? copy : settled;
};

const toGridKey = (x: number, z: number) => `${Math.floor(x / GRID)},${Math.floor(z / GRID)}`;

const createNeighbourGrid = (rocks: RockInstance[]) => {
  const grid = new Map<string, RockInstance[]>();
  for (const rock of rocks) {
    const key = toGridKey(rock.centre[0], rock.centre[2]);
    grid.set(key, [...(grid.get(key) ?? []), rock]);
  }
  return (rock: RockInstance) => {
    const [x, , z] = rock.centre;
    const found: RockInstance[] = [];
    for (let dz = -GRID; dz <= GRID; dz += GRID) {
      for (let dx = -GRID; dx <= GRID; dx += GRID) found.push(...(grid.get(toGridKey(x + dx, z + dz)) ?? []));
    }
    return found.filter((other) => other !== rock &&
      Math.hypot(other.centre[0] - x, other.centre[2] - z) < getReach(rock) + getReach(other));
  };
};

/**
 * Drawn copies of `owned` (a chunk's share of `placed`, the island's placed rocks). A copy is parted from the copy
 * of every larger neighbour it would fuse with; the neighbours come from the whole island, so chunk rebuilds draw
 * the same copies as a full build.
 */
export const drawPlacedRocks = (placed: RockInstance[], owned: RockInstance[], terrain: RockTerrain) => {
  const copies = new Map<RockInstance, RockInstance>();
  const copyOf = (rock: RockInstance) => {
    let copy = copies.get(rock);
    if (!copy) {
      copy = settleCopy(rock, terrain);
      copies.set(rock, copy);
    }
    return copy;
  };
  const neighbours = createNeighbourGrid(placed);
  const order = new Map(placed.map((rock, index) => [rock, index]));
  // the smaller drawn copy of two parts (equal ones: the later placed), so each pair is parted once
  const yields = (rock: RockInstance, other: RockInstance) => {
    const [volume, otherVolume] = [getVolume(copyOf(rock)), getVolume(copyOf(other))];
    if (volume !== otherVolume) return volume < otherVolume;
    return (order.get(rock) ?? 0) > (order.get(other) ?? 0);
  };
  return owned.map((rock) => {
    let copy = copyOf(rock);
    if (!isSettledPlacedRock(rock, terrain)) return copy;
    for (const other of neighbours(rock)) {
      if (!yields(rock, other)) continue;
      const otherCopy = copyOf(other);
      if (isFused(copy, otherCopy, terrain)) copy = partCopy(rock, copy, otherCopy, terrain);
    }
    return copy;
  });
};
