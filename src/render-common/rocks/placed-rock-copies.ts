import { createCellRandom } from "../../shared/world/rng";
import { dot, type Vec3 } from "../props/mesh-builder";
import {
  getBeddingShape, getFlatAxis, getFootprintGround, getHalfExtent, isPoorPose, isPoorVisible, isSettledPlacedRock,
  isStripVisible, measureVisible, seatRock, settlePlacedRock
} from "./rock-bedding";
import { isQuarryRock, type RockInstance } from "./rock-instances";
import { createLocalTerrain } from "./rock-local-terrain";
import { ROCK_FAMILY, ROCK_VARIANTS } from "./rock-shapes";
import type { RockTerrain } from "./rock-terrain";
import { measureVisibleSolid } from "./rock-visible-solid";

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
/** Two copies touch within this gap (world units); a neck narrower than NECK_SHARE of the smaller one separates. */
const CONTACT_GAP = 0.05;
const NECK_SHARE = 0.4;
/** Moves (world units) and shrinks tried to open a visible gap at a neck. */
const SEPARATE_STEPS = [0.1, 0.2, 0.3];
const SEPARATE_SCALES = [0.8, 0.65];
/** A copy whose visible part fills less than this share of its own volume is not drawn. */
const MIN_VISIBLE_VOLUME = 0.05;
/** A visible part thinner than this share of its length is a sheet. */
const SHEET_SHARE = 0.15;
/** Neighbours within this share of their summed reaches are compared (a moved or grown copy reaches further). */
const NEIGHBOUR_REACH = 1.3;
/** Margin (world units) of a rock's cached ground past its grown reach (moves, contact checks). */
const LOCAL_MARGIN = 0.6;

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

/**
 * A copy whose visible part is a thin sheet (under SHEET_SHARE of its length thick, measured across its own plane,
 * not up) reads as a blade wherever the slope turns it edge-on to the camera, however wide it is.
 */
const isSheet = (rock: RockInstance, terrain: RockTerrain) => {
  const solid = measureVisibleSolid(rock, terrain);
  return solid !== null && solid.thickness < solid.length * SHEET_SHARE;
};

const needsStandIn = (rock: RockInstance, terrain: RockTerrain) => {
  if (isStickOrFin(rock) || isCrossSlab(rock, terrain)) return true;
  const visible = measureVisible(rock, terrain);
  return isPoorVisible(rock, visible) || isStripVisible(rock, visible) || isSheet(rock, terrain);
};

/** A pose that reads as a blade: a stand-in showing one only loses to a plain copy that does not. */
const isBladed = (rock: RockInstance, terrain: RockTerrain) => isPoorPose(rock, terrain) || isSheet(rock, terrain);

/** A placed rock's settled copy; a stick, blade, fin, cross slab, strip or sheet is redrawn as a chunky stand-in. */
const settleCopy = (placed: RockInstance, terrain: RockTerrain) => {
  const settled = settlePlacedRock(placed, terrain);
  if (!isSettledPlacedRock(placed, terrain)) return settled;
  if (!needsStandIn(settled, terrain)) return settled;
  const standIn = toChunkyStandIn(placed, terrain);
  if (!standIn) return settled;
  const chunky = settlePlacedRock(standIn, terrain);
  // a blade stand-in only loses to a settled copy that is not one either
  return isBladed(chunky, terrain) && !isBladed(settled, terrain) ? settled : chunky;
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

/** Radius of the sphere around a rock's box (its shape and hull lie inside it). */
const getBoxRadius = (rock: RockInstance) => Math.hypot(...getLengths(rock.axes)) / 2;

/** Axes grown by `margin` (world units) on each side. */
const inflateAxes = (axes: RockAxes, margin: number) =>
  axes.map((axis) => {
    const length = Math.hypot(...axis);
    return axis.map((value) => value * (1 + (2 * margin) / length));
  }) as unknown as RockAxes;

/**
 * `rock`'s visible shape vertices (above the terrain) against the hull of `other` (its unit shape read as a rounded
 * box, grown by `margin`): the share inside it and the horizontal span of those inside (the neck where they meet).
 * Buried parts may overlap unseen.
 */
const measureContact = (rock: RockInstance, other: RockInstance, terrain: RockTerrain, margin = 0) => {
  const apart = Math.hypot(...rock.centre.map((value, axis) => value - other.centre[axis]!));
  // the hull grows by `margin` along each axis: its box corner by √3 of it
  if (apart > getBoxRadius(rock) + getBoxRadius(other) + margin * Math.sqrt(3)) return { neck: 0, share: 0 };
  const inverse = invertAxes(inflateAxes(other.axes, margin));
  if (!inverse) return { neck: 0, share: 0 };
  const { positions } = getBeddingShape(rock);
  const box = [Infinity, -Infinity, Infinity, -Infinity];
  let shown = 0;
  let inside = 0;
  for (let index = 0; index < positions.length; index += 3) {
    const point = [0, 1, 2].map((axis) => rock.centre[axis]! + rock.axes[0][axis]! * positions[index]! +
      rock.axes[1][axis]! * positions[index + 1]! + rock.axes[2][axis]! * positions[index + 2]!);
    if (point[1]! <= terrain.height(point[0]!, point[2]!)) continue;
    shown += 1;
    const local = point.map((value, axis) => value - other.centre[axis]!) as unknown as Vec3;
    if (getHullNorm(inverse.map((row) => dot(row, local))) >= 0.5) continue;
    inside += 1;
    box[0] = Math.min(box[0]!, point[0]!); box[1] = Math.max(box[1]!, point[0]!);
    box[2] = Math.min(box[2]!, point[2]!); box[3] = Math.max(box[3]!, point[2]!);
  }
  const neck = inside > 0 ? Math.hypot(box[1]! - box[0]!, box[3]! - box[2]!) : 0;
  return { neck, share: shown > 0 ? inside / shown : 0 };
};

/** Share of `rock`'s visible shape vertices inside the drawn hull of `other`. */
export const getInsideShare = (rock: RockInstance, other: RockInstance, terrain: RockTerrain) =>
  measureContact(rock, other, terrain).share;

const isFused = (rock: RockInstance, other: RockInstance, terrain: RockTerrain) =>
  getInsideShare(rock, other, terrain) > FUSED_SHARE;

/**
 * Two copies that touch through a narrow neck (under NECK_SHARE of the smaller one's width) read as one bone or
 * dumbbell shaped stone; touching broad faces read as two stones resting together.
 */
const isNecked = (rock: RockInstance, other: RockInstance, terrain: RockTerrain) => {
  const { neck, share } = measureContact(rock, other, terrain, CONTACT_GAP);
  const width = [...getLengths(rock.axes)].sort((a, b) => a - b)[1]!;
  return share > 0 && neck < width * NECK_SHARE;
};

const touches = (rock: RockInstance, other: RockInstance, terrain: RockTerrain) =>
  measureContact(rock, other, terrain, CONTACT_GAP).share > 0;

interface Move {
  dx: number;
  dz: number;
  scale: number;
}

interface Moves {
  scales: number[];
  steps: number[];
}

/** The rock moved horizontally (its ground height followed) and scaled about its top (what shows keeps its height). */
const applyMove = (rock: RockInstance, terrain: RockTerrain, { dx, dz, scale }: Move): RockInstance => {
  const [x, y, z] = rock.centre;
  const lift = terrain.height(x + dx, z + dz) - terrain.height(x, z) + (1 - scale) * getHalfExtent(rock.axes, 1);
  return { ...rock, axes: scaleAxes(rock.axes, scale), centre: [x + dx, y + lift, z + dz] };
};

/** Moves of a copy away from its larger neighbour (`steps`), then drawn smaller in place (`scales`). */
function* listPartingMoves(copy: RockInstance, other: RockInstance, terrain: RockTerrain, moves: Moves) {
  const away = [copy.centre[0] - other.centre[0], copy.centre[2] - other.centre[2]];
  const length = Math.hypot(away[0]!, away[1]!);
  const [ax, az] = length > 1e-6 ? [away[0]! / length, away[1]! / length] : getFootprintGround(
    terrain, copy.centre[0], copy.centre[2], getReach(copy)).downhill;
  for (const step of moves.steps) yield { dx: ax * step, dz: az * step, scale: 1 };
  for (const scale of moves.scales) yield { dx: 0, dz: 0, scale };
}

/** A copy so deep that almost nothing of it shows (a few bits of stone in the grass) is not drawn. */
const isBarelyVisible = (rock: RockInstance, terrain: RockTerrain) => {
  const { length, rise, width } = measureVisible(rock, terrain);
  const shown = length * width * Math.max(0, rock.centre[1] + rise);
  return shown < getVolume(rock) * MIN_VISIBLE_VOLUME;
};

const isHidden = (rock: RockInstance, terrain: RockTerrain) => isBarelyVisible(rock, terrain) || isSheet(rock, terrain);

/**
 * The first parting move of the drawn copy (turned as it is, seated afresh where it lands) that leaves it clear of
 * `other` and still showing as a stone, or null.
 */
const findClearCopy = (
  copy: RockInstance, other: RockInstance, terrain: RockTerrain, moves: Moves, isClear: (rock: RockInstance) => boolean
) => {
  for (const move of listPartingMoves(copy, other, terrain, moves)) {
    const parted = seatRock(applyMove(copy, terrain, move), terrain);
    if (isClear(parted) && !isHidden(parted, terrain)) return parted;
  }
  return null;
};

/** A copy moved or shrunk until a visible gap shows between it and its larger neighbour; null drops it. */
const separateCopy = (copy: RockInstance, other: RockInstance, terrain: RockTerrain) => {
  const isClear = (rock: RockInstance) => !touches(rock, other, terrain);
  return findClearCopy(copy, other, terrain, { scales: SEPARATE_SCALES, steps: SEPARATE_STEPS }, isClear);
};

/**
 * A copy fused with a larger neighbour's copy, parted from it; one that no small move parts is separated with a
 * visible gap or dropped (half sunk into its neighbour it reads as an elbow or bone shaped stone).
 */
const partCopy = (placed: RockInstance, copy: RockInstance, other: RockInstance, terrain: RockTerrain) => {
  const isClear = (rock: RockInstance) => !isFused(rock, other, terrain);
  const moves = { scales: PART_SCALES, steps: PART_STEPS };
  const parted = findClearCopy(copy, other, terrain, moves, isClear);
  if (parted) return parted;
  // a stand-in that grew into its neighbour falls back to the plain settled copy when that one stays clear
  const settled = settlePlacedRock(placed, terrain);
  return isClear(settled) && !isHidden(settled, terrain) ? settled : separateCopy(copy, other, terrain);
};

/** Sizes of the small chunky stand-in a quarry rock that would not be drawn falls back to, largest first. */
const FALLBACK_SCALES = [0.65, 0.5];
/** Directions the smallest fallback is offset in, to the rim of the placed footprint. */
const FALLBACK_DIRECTIONS = 8;

/**
 * A small chunky stand-in at a quarry rock's place: drawn smaller until a gap shows from every larger neighbour's
 * copy, then offset within the placed footprint; the smallest is drawn when nothing clears.
 */
const getFallbackCopy = (rock: RockInstance, larger: RockInstance[], terrain: RockTerrain) => {
  const base = toChunkyStandIn(rock, terrain) ?? rock;
  const isClear = (copy: RockInstance) => larger.every((other) => !touches(copy, other, terrain));
  let smallest = base;
  for (const scale of FALLBACK_SCALES) {
    smallest = seatRock(applyMove(base, terrain, { dx: 0, dz: 0, scale }), terrain);
    if (isClear(smallest)) return smallest;
  }
  const room = Math.max(0, getReach(rock) - getReach(smallest));
  for (let direction = 0; direction < FALLBACK_DIRECTIONS; direction += 1) {
    const angle = (direction / FALLBACK_DIRECTIONS) * Math.PI * 2;
    const move = { dx: Math.cos(angle) * room, dz: Math.sin(angle) * room, scale: 1 };
    const offset = seatRock(applyMove(smallest, terrain, move), terrain);
    if (isClear(offset)) return offset;
  }
  return smallest;
};

/** Spatial hash of the placed rocks; a cell spans the largest reach, so a 3×3 block holds every touching pair. */
const createNeighbourGrid = (rocks: RockInstance[]) => {
  const cell = Math.max(1, ...rocks.map((rock) => getReach(rock) * NEIGHBOUR_REACH));
  const columns = new Map<number, RockInstance[]>();
  const toKey = (column: number, row: number) => column * 100003 + row;
  for (const rock of rocks) {
    const key = toKey(Math.floor(rock.centre[0] / cell), Math.floor(rock.centre[2] / cell));
    const list = columns.get(key);
    if (list) list.push(rock);
    else columns.set(key, [rock]);
  }
  return (rock: RockInstance) => {
    const [x, , z] = rock.centre;
    const [column, row] = [Math.floor(x / cell), Math.floor(z / cell)];
    const found: RockInstance[] = [];
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        for (const other of columns.get(toKey(column + dx, row + dz)) ?? []) {
          const reach = (getReach(rock) + getReach(other)) * NEIGHBOUR_REACH;
          if (other !== rock && Math.hypot(other.centre[0] - x, other.centre[2] - z) < reach) found.push(other);
        }
      }
    }
    return found;
  };
};

/**
 * Drawn copies of `owned` (a chunk's share of `placed`, the island's placed rocks). A copy is parted from the copy
 * of every larger neighbour it would fuse with, and moved clear of one it would only touch through a narrow neck;
 * a copy that barely shows, shows only a thin sheet, or cannot be moved clear is not drawn, unless it is a quarry
 * rock: that one is drawn as a small stand-in. The neighbours come from the whole island, so chunk rebuilds draw
 * the same copies as a full build.
 */
export const drawPlacedRocks = (placed: RockInstance[], owned: RockInstance[], terrain: RockTerrain) => {
  const grounds = new Map<RockInstance, RockTerrain>();
  const groundOf = (rock: RockInstance) => {
    let ground = grounds.get(rock);
    if (!ground) {
      ground = createLocalTerrain(terrain, rock.centre[0], rock.centre[2], getReach(rock) * 1.6 + LOCAL_MARGIN);
      grounds.set(rock, ground);
    }
    return ground;
  };
  const copies = new Map<RockInstance, RockInstance>();
  const copyOf = (rock: RockInstance) => {
    let copy = copies.get(rock);
    if (!copy) {
      copy = settleCopy(rock, groundOf(rock));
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
  const drawCopy = (rock: RockInstance, larger: RockInstance[], ground: RockTerrain): RockInstance | null => {
    let copy: RockInstance | null = copyOf(rock);
    for (const otherCopy of larger) {
      if (isFused(copy, otherCopy, ground)) copy = partCopy(rock, copy, otherCopy, ground);
      if (copy && isNecked(copy, otherCopy, ground)) copy = separateCopy(copy, otherCopy, ground);
      if (!copy) return null;
    }
    return isHidden(copy, ground) ? null : copy;
  };
  // a quarry rock is always drawn (workers walk to it): a small stand-in replaces a copy that would be dropped
  const drawOwned = (rock: RockInstance) => {
    if (!isSettledPlacedRock(rock, terrain)) return copyOf(rock);
    const ground = groundOf(rock);
    const larger = neighbours(rock).filter((other) => yields(rock, other)).map(copyOf);
    const copy = drawCopy(rock, larger, ground);
    if (copy || !isQuarryRock(rock)) return copy;
    return getFallbackCopy(rock, larger, ground);
  };
  return owned.flatMap((rock) => drawOwned(rock) ?? []);
};
