import { smoothstep } from "../../shared/world/noise";
import { cross, dot, normalize, type Vec3 } from "../props/mesh-builder";
import { type Frame, ROCK_ROLE, type RockInstance, type RockRole, rotateAround } from "./rock-instances";
import { createRockShape, ROCK_FAMILY, type RockDetail, type RockFamily, type RockShape } from "./rock-shapes";
import { isInWater, type RockTerrain } from "./rock-terrain";

/**
 * Natural bedding of loose stones (owner 2026-12-02: boulders sit in the ground, never on it). A stone that came
 * to rest on soil settles until it is stable: its flat face lies along the slope, its long axis turns down the fall
 * line, and soil creeps up around it, burying a share of its height (deeper for big stones, which sink and collect
 * soil longer). Renderer independent and deterministic: the frame comes from the ground under the footprint, the
 * depth from the stone's own shape against the terrain at every lower vertex, so no part of the base hovers.
 */

/** Share of a stone's height buried by shape (slabs bed flat and deep, broken chips lie shallower). */
const FAMILY_BURIAL: Record<RockFamily, number> = {
  [ROCK_FAMILY.blocky]: 0.26,
  [ROCK_FAMILY.weathered]: 0.28,
  [ROCK_FAMILY.slab]: 0.32,
  [ROCK_FAMILY.broken]: 0.22,
  [ROCK_FAMILY.panel]: 0.28
};
/** Extra burial of big stones (world height range over which it grows) and the most any stone gets. */
const SIZE_BURIAL = 0.14;
const SIZE_RANGE: [number, number] = [0.25, 1.4];
const MAX_BURIAL = 0.5;
/** Vertices below the centre facing down more than this must be buried too (no visible undercut at the base). */
const UNDERCUT_NORMAL_Y = -0.3;
/** Soil reaches this far past the waterline (world units: a fixed part plus a share of the height). */
const MARGIN = { base: 0.015, height: 0.02 } as const;
/** Ground slope over which the long axis turns fully down the fall line. */
const FALL_LINE_SLOPE: [number, number] = [0.06, 0.35];

const shapes = new Map<string, RockShape>();

const getShapeDetail = (rock: RockInstance): RockDetail => {
  if (rock.role === ROCK_ROLE.pebble) return "pebble";
  return rock.high ? "high" : "low";
};

/** The library shape a stone is drawn with (pebble role: the pebble shape), cached. */
export const getBeddingShape = (rock: RockInstance) => {
  const detail = getShapeDetail(rock);
  const key = `${rock.family}/${rock.variant}/${detail}`;
  let shape = shapes.get(key);
  if (!shape) {
    shape = createRockShape(rock.family, rock.variant, detail);
    shapes.set(key, shape);
  }
  return shape;
};

/** Share of a stone's height (0..1 of its unit box) that lies under the ground. */
export const getBurialShare = (family: RockFamily, height: number, roll: number) =>
  Math.min(MAX_BURIAL, FAMILY_BURIAL[family] + SIZE_BURIAL * smoothstep(...SIZE_RANGE, height) +
    (roll - 0.5) * 0.08);

/** The ground under a footprint: the plane fitted over its rim (normal, downhill direction, slope). */
export const getFootprintGround = (terrain: RockTerrain, x: number, z: number, reach: number) => {
  const span = Math.max(0.25, reach);
  const gx = (terrain.height(x + span, z) - terrain.height(x - span, z)) / (2 * span);
  const gz = (terrain.height(x, z + span) - terrain.height(x, z - span)) / (2 * span);
  const slope = Math.hypot(gx, gz);
  const downhill: [number, number] = slope > 1e-6 ? [-gx / slope, -gz / slope] : [1, 0];
  return { downhill, normal: normalize([-gx, 1, -gz]), slope };
};

export interface BeddedFrameRequest {
  /** 0 upright .. 1 the stone's flat face lies fully along the ground plane. */
  follow: number;
  /** Footprint half width (world units): the ground is fitted over it. */
  reach: number;
  x: number;
  /** Long axis direction (radians) on level ground; slopes turn it down the fall line. */
  yaw: number;
  z: number;
}

/** Frame of a settled stone: y along the (followed) ground normal, x the long axis down the fall line. */
export const createBeddedFrame = (terrain: RockTerrain, request: BeddedFrameRequest): Frame => {
  const ground = getFootprintGround(terrain, request.x, request.z, request.reach);
  const turn = smoothstep(...FALL_LINE_SLOPE, ground.slope);
  const free: Vec3 = [Math.cos(request.yaw), 0, Math.sin(request.yaw)];
  // the long axis keeps its own sign (no flip through 180 degrees), it only turns towards the fall line
  const fall: Vec3 = [ground.downhill[0], 0, ground.downhill[1]];
  const along: Vec3 = dot(free, fall) < 0 ? [-fall[0], 0, -fall[2]] : fall;
  const heading = normalize([
    free[0] + (along[0] - free[0]) * turn, 0, free[2] + (along[2] - free[2]) * turn
  ]);
  const y = normalize([
    ground.normal[0] * request.follow, 1 + (ground.normal[1] - 1) * request.follow, ground.normal[2] * request.follow
  ]);
  const x = normalize([
    heading[0] - y[0] * dot(heading, y), heading[1] - y[1] * dot(heading, y), heading[2] - y[2] * dot(heading, y)
  ]);
  return { x, y, z: cross(x, y) };
};

export const getHalfExtent = (axes: RockInstance["axes"], axis: number) =>
  (Math.abs(axes[0][axis]!) + Math.abs(axes[1][axis]!) + Math.abs(axes[2][axis]!)) * 0.5;

/** World offset of a unit shape point from the stone's centre. */
const toOffset = (axes: RockInstance["axes"], px: number, py: number, pz: number): Vec3 => [
  axes[0][0] * px + axes[1][0] * py + axes[2][0] * pz,
  axes[0][1] * px + axes[1][1] * py + axes[2][1] * pz,
  axes[0][2] * px + axes[1][2] * py + axes[2][2] * pz
];

/** A stone whose up axis stays this close to the ground normal beds by its waterline; a tilted face slab does not. */
const UPRIGHT_AXIS_Y = 0.7;

/**
 * Whether a vertex must lie under the soil: below the waterline of an upright stone (`waterline` null for a
 * tilted one), or an undercut (a downward face below its centre that would show a gap under it).
 */
const isBedded = (shapeY: number, offsetY: number, waterline: number | null, normalY: number) => {
  if (waterline !== null && shapeY <= waterline) return true;
  return normalY < UNDERCUT_NORMAL_Y && offsetY < 0;
};

type RockAxes = RockInstance["axes"];

/** Two axes this close in length count as equally thin (the one nearer the ground normal turns). */
const THIN_TIE = 1.15;

/** The rock's flat face: its thinnest axis (unit, turned to the normal's side), ties to the one nearer it. */
export const getFlatAxis = (axes: RockAxes, normal: Vec3) => {
  const lengths = axes.map((axis) => Math.hypot(...axis));
  const thinnest = Math.min(...lengths);
  let best: Vec3 = [0, 1, 0];
  let alignment = -1;
  axes.forEach((axis, index) => {
    if (lengths[index]! > thinnest * THIN_TIE) return;
    const unit = axis.map((value) => value / lengths[index]!) as unknown as Vec3;
    const along = dot(unit, normal);
    if (Math.abs(along) <= alignment) return;
    alignment = Math.abs(along);
    best = along < 0 ? [-unit[0], -unit[1], -unit[2]] : unit;
  });
  return best;
};

/**
 * Faces turned away from the ground on the outer half of a stone, away from its rim: its crown, which soil may
 * reach at its rim but never pierce (a rise of the terrain showing through the top of a long slab as a hole).
 */
const CROWN_FACING = 0.5;
const CROWN_REACH = 0.5;


/**
 * The seat of a stone against the terrain: `bedded` the highest centre height at which every vertex isBedded names
 * (`burial` the buried share of an upright stone's height, its waterline at unit shape y -0.5 + burial) lies under
 * the ground at its own spot; `crown` the lowest centre height at which its crown clears the ground (no rise of
 * the terrain shows through the middle of its top); `surfaces` per vertex the centre height above which that
 * vertex shows, `offsets` per vertex its horizontal offset (x, z) from the centre.
 */
const measureSeat = (rock: RockInstance, shape: RockShape, terrain: RockTerrain, burial: number) => {
  const { axes, centre } = rock;
  const lengths = axes.map((axis) => Math.hypot(...axis)) as unknown as Vec3;
  const margin = MARGIN.base + MARGIN.height * lengths[1];
  const reach = Math.max(getHalfExtent(axes, 0), getHalfExtent(axes, 2));
  const normal = getFootprintGround(terrain, centre[0], centre[2], reach).normal;
  const alignment = dot(axes[1], normal) / lengths[1];
  const upright = alignment >= UPRIGHT_AXIS_Y;
  const waterline = upright ? -0.5 + burial : null;
  const { normals, positions } = shape;
  const surfaces = new Float64Array(positions.length / 3);
  const offsets = new Float64Array((positions.length / 3) * 2);
  const [ax, ay, az] = axes;
  const inverse = [1 / lengths[0] ** 2, 1 / lengths[1] ** 2, 1 / lengths[2] ** 2];
  const crownReach = reach * CROWN_REACH;
  let bedded = Infinity;
  let crown = -Infinity;
  // scalar math (no per-vertex arrays): this runs for every vertex of every pose tried
  for (let index = 0; index < positions.length; index += 3) {
    const [px, shapeY, pz] = [positions[index]!, positions[index + 1]!, positions[index + 2]!];
    const ox = ax[0] * px + ay[0] * shapeY + az[0] * pz;
    const oy = ax[1] * px + ay[1] * shapeY + az[1] * pz;
    const oz = ax[2] * px + ay[2] * shapeY + az[2] * pz;
    const surface = terrain.height(centre[0] + ox, centre[2] + oz) - oy;
    surfaces[index / 3] = surface;
    offsets[(index / 3) * 2] = ox;
    offsets[(index / 3) * 2 + 1] = oz;
    const nx = normals[index]! * inverse[0]!;
    const ny = normals[index + 1]! * inverse[1]!;
    const nz = normals[index + 2]! * inverse[2]!;
    const wx = ax[0] * nx + ay[0] * ny + az[0] * nz;
    const wy = ax[1] * nx + ay[1] * ny + az[1] * nz;
    const wz = ax[2] * nx + ay[2] * ny + az[2] * nz;
    const size = Math.hypot(wx, wy, wz) || 1;
    const height = ox * normal[0] + oy * normal[1] + oz * normal[2];
    const facing = (wx * normal[0] + wy * normal[1] + wz * normal[2]) / size;
    if (facing > CROWN_FACING && height > 0) {
      const lateral = Math.hypot(ox - normal[0] * height, oy - normal[1] * height, oz - normal[2] * height);
      if (lateral < crownReach) crown = Math.max(crown, surface + margin);
    }
    if (!isBedded(shapeY, oy, waterline, wy / size)) continue;
    bedded = Math.min(bedded, surface - margin);
  }
  return { bedded, crown, offsets, surfaces };
};

/** Highest centre height at which the stone's base and lower undercuts lie under the ground (measureSeat). */
export const getBeddedCentreY = (rock: RockInstance, shape: RockShape, terrain: RockTerrain, burial: number) =>
  measureSeat(rock, shape, terrain, burial).bedded;

/** The stone settled to its bedding depth (only its height changes). */
export const bedRock = (rock: RockInstance, shape: RockShape, terrain: RockTerrain, burial: number) => {
  const y = getBeddedCentreY(rock, shape, terrain, burial);
  if (!Number.isFinite(y)) return rock;
  return { ...rock, centre: [rock.centre[0], y, rock.centre[2]] as Vec3 };
};

/** Placed rocks the render settles (loose stones and face slabs; pebbles and mountain masses are bedded already). */
const SETTLED_ROLES: ReadonlySet<RockRole> = new Set([
  ROCK_ROLE.slab, ROCK_ROLE.plate, ROCK_ROLE.lip, ROCK_ROLE.rubble, ROCK_ROLE.outcrop
]);
/** Face slabs bed shallower: they are bedrock showing through the slope, not stones lying on it. */
const FACE_SLAB_BURIAL = 0.22;
/** Most a settled rock's horizontal half extent may grow (world units): its placed clearances hold. */
const EXTENT_TOLERANCE = 0.15;
/** Smallest scale of a drawn copy shrunk so a turn that leans it into the slope still fits its footprint. */
const MIN_DRAWN_SCALE = 0.8;
/** Shares of the full turn onto the ground plane tried, most turned first. */
const FOLLOW_STEPS = [1, 0.8, 0.6, 0.4, 0.2, 0];
/**
 * Poses tried when no turn beds fully (a slab on a slope that bends under it): pitched further about the contour
 * line (radians, positive digs the downhill end in) and drawn a little smaller, so its rim reaches the ground.
 */
const PITCH_STEPS = [0.15, -0.15, 0.3, -0.3];
const RESCUE_SCALES = [1, 0.9, MIN_DRAWN_SCALE];
/** Thickenings of a drawn copy that would show only a blade (its flat axis grown, footprint kept). */
const THICKEN_STEPS = [1.4, 1.8, 2.2];
/** Least share of a settled rock's surface that stays above the ground (it never sinks out of sight). */
const MIN_EXPOSED = 0.2;
/**
 * A stone whose visible part is lower than SLIVER_RATIO and narrower than BLADE_WIDTH of its visible length reads
 * as a blade: no such pose.
 */
const SLIVER_RATIO = 0.25;
const BLADE_WIDTH = 0.5;
/** A visible part lower than this share of the stone's longest axis is a sliver whatever its width: it barely shows. */
const BARELY_SHOWN = 0.12;

const scaleAxes = (axes: RockAxes, scale: number) =>
  axes.map((axis) => axis.map((value) => value * scale)) as unknown as RockAxes;

const turnAxes = (axes: RockAxes, pivot: Vec3, angle: number) =>
  axes.map((axis) => rotateAround(axis, pivot, angle)) as unknown as RockAxes;

/** Axes grown by `factor` along a unit direction (a thicker drawn copy of the same outline). */
const thickenAxes = (axes: RockAxes, direction: Vec3, factor: number) =>
  axes.map((axis) => {
    const along = dot(axis, direction) * (factor - 1);
    return axis.map((value, index) => value + direction[index]! * along);
  }) as unknown as RockAxes;

/** Uniform scale that fits turned axes into the placed footprint (plus the tolerance), at most 1. */
const getFootprintFit = (axes: RockAxes, limits: number[]) =>
  Math.min(1, limits[0]! / getHalfExtent(axes, 0), limits[1]! / getHalfExtent(axes, 2));

/** Turned axes fitted into the placed footprint, or null when that would draw them below MIN_DRAWN_SCALE. */
const fitFootprint = (axes: RockAxes, limits: number[], scale = 1) => {
  const fit = Math.min(scale, getFootprintFit(axes, limits));
  return fit < MIN_DRAWN_SCALE ? null : scaleAxes(axes, fit);
};

/**
 * Poses of a placed rock leaning into the ground plane: from fully onto it back to as placed, then (rescue) the full
 * turn pitched further and drawn smaller. Each keeps the placed footprint (clearances from trees, cliff walls and
 * neighbours): a turn that would spread it is drawn a little smaller, down to MIN_DRAWN_SCALE.
 */
function* listGroundTurns(rock: RockInstance, ground: ReturnType<typeof getFootprintGround>) {
  const flat = getFlatAxis(rock.axes, ground.normal);
  const angle = Math.acos(Math.min(1, dot(flat, ground.normal)));
  const pivot = angle < 0.02 ? null : normalize(cross(flat, ground.normal));
  const limits = [0, 2].map((axis) => getHalfExtent(rock.axes, axis) + EXTENT_TOLERANCE);
  const turn = (follow: number) => (pivot ? turnAxes(rock.axes, pivot, angle * follow) : rock.axes);
  for (const follow of pivot ? FOLLOW_STEPS : [1]) {
    const axes = fitFootprint(turn(follow), limits);
    if (axes) yield axes;
  }
  const contour = normalize([-ground.downhill[1], 0, ground.downhill[0]]);
  for (const scale of RESCUE_SCALES) {
    for (const pitch of [0, ...PITCH_STEPS]) {
      const axes = fitFootprint(turnAxes(turn(1), contour, pitch), limits, scale);
      if (axes) yield axes;
    }
  }
}

const isFaceSlab = (role: RockRole) => role === ROCK_ROLE.slab || role === ROCK_ROLE.plate;

/** Extents of horizontal points (x, z pairs) along their main direction (`length`) and across it (`width`). */
const measureSpread = (points: number[]) => {
  const count = points.length / 2;
  if (count === 0) return { length: 0, width: 0 };
  let meanX = 0;
  let meanZ = 0;
  for (let index = 0; index < points.length; index += 2) {
    meanX += points[index]! / count;
    meanZ += points[index + 1]! / count;
  }
  let xx = 0;
  let xz = 0;
  let zz = 0;
  for (let index = 0; index < points.length; index += 2) {
    const dx = points[index]! - meanX;
    const dz = points[index + 1]! - meanZ;
    xx += dx * dx; xz += dx * dz; zz += dz * dz;
  }
  const angle = 0.5 * Math.atan2(2 * xz, xx - zz);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const range = [Infinity, -Infinity, Infinity, -Infinity];
  for (let index = 0; index < points.length; index += 2) {
    const along = points[index]! * cos + points[index + 1]! * sin;
    const across = points[index + 1]! * cos - points[index]! * sin;
    range[0] = Math.min(range[0]!, along); range[1] = Math.max(range[1]!, along);
    range[2] = Math.min(range[2]!, across); range[3] = Math.max(range[3]!, across);
  }
  return { length: range[1]! - range[0]!, width: range[3]! - range[2]! };
};

/**
 * What shows of a stone above the ground: `rise` its highest point over its own ground relative to the centre
 * height (centre y + rise = the visible height), `length` and `width` the horizontal size of its visible part
 * along and across it (`whole`: of the whole stone).
 */
export const measureVisible = (rock: RockInstance, terrain: RockTerrain, whole = false) => {
  const { axes, centre } = rock;
  const { positions } = getBeddingShape(rock);
  let rise = -Infinity;
  const shown: number[] = [];
  for (let index = 0; index < positions.length; index += 3) {
    const offset = toOffset(axes, positions[index]!, positions[index + 1]!, positions[index + 2]!);
    const above = offset[1] - terrain.height(centre[0] + offset[0], centre[2] + offset[2]);
    rise = Math.max(rise, above);
    if (whole || centre[1] + above > 0) shown.push(offset[0], offset[2]);
  }
  return { ...measureSpread(shown), rise };
};

type Visible = ReturnType<typeof measureVisible>;

/** Whether the visible part of a stone is a blade: long, low and narrow (flush and wide reads as a stone). */
export const isSliver = (rock: RockInstance, terrain: RockTerrain) => {
  const { length, rise, width } = measureVisible(rock, terrain);
  const visibleRise = rock.centre[1] + rise;
  return visibleRise < length * SLIVER_RATIO && width < length * BLADE_WIDTH;
};

/** A visible part narrower, or lower, than this share of its length shows as a strip or a flat sliver. */
const STRIP_SHARE = 0.3;

/** Whether the visible part of a stone is a narrow strip or a low sliver, however wide or high the other way. */
export const isStripVisible = (rock: RockInstance, { length, rise, width }: Visible) =>
  width < length * STRIP_SHARE || rock.centre[1] + rise < length * STRIP_SHARE;

/** A placed stone's pose that shows a blade or barely shows at all (a low sliver of a big buried slab). */
/** isPoorPose of a measured visible part. */
export const isPoorVisible = (rock: RockInstance, { length, rise, width }: Visible) => {
  const visibleRise = rock.centre[1] + rise;
  if (visibleRise >= length * SLIVER_RATIO) return false;
  const longest = Math.max(...rock.axes.map((axis) => Math.hypot(...axis)));
  return width < length * BLADE_WIDTH || visibleRise < longest * BARELY_SHOWN;
};

export const isPoorPose = (rock: RockInstance, terrain: RockTerrain) =>
  isPoorVisible(rock, measureVisible(rock, terrain));

/** measureVisible of a stone at centre height `y` from its seat measures (no terrain reads). */
const getSeatVisible = (offsets: Float64Array, surfaces: Float64Array, y: number) => {
  let rise = -Infinity;
  const shown: number[] = [];
  for (let index = 0; index < surfaces.length; index += 1) {
    rise = Math.max(rise, -surfaces[index]!);
    if (y > surfaces[index]!) shown.push(offsets[index * 2]!, offsets[index * 2 + 1]!);
  }
  return { ...measureSpread(shown), rise };
};

/** Buried share of a pose's height its base beds to (face slabs shallower). */
const getPoseBurial = (rock: RockInstance) => {
  const height = getHalfExtent(rock.axes, 1) * 2;
  return isFaceSlab(rock.role) ? FACE_SLAB_BURIAL : getBurialShare(rock.family, height, 0.5);
};

/**
 * A pose's seat: bedded where that leaves enough showing and its crown clear, else as deep as those allow (`air`
 * how far its base then stays above the bedding depth, `spare` how far it could rise and stay bedded, `poor`
 * whether it shows a blade or barely shows: isPoorPose).
 */
const seatPose = (rock: RockInstance, terrain: RockTerrain) => {
  const { bedded, crown, offsets, surfaces } = measureSeat(rock, getBeddingShape(rock), terrain, getPoseBurial(rock));
  const sorted = surfaces.slice().sort();
  const lowest = Math.max(crown, sorted[Math.floor(sorted.length * MIN_EXPOSED)]!);
  const y = Math.min(rock.centre[1], Math.max(bedded, lowest));
  const seated = { ...rock, centre: [rock.centre[0], y, rock.centre[2]] as Vec3 };
  const poor = isPoorVisible(seated, getSeatVisible(offsets, surfaces, y));
  return { air: Math.max(0, y - bedded), poor, rock: seated, spare: Math.max(0, bedded - y) };
};

/**
 * A drawn pose nudged sideways or shrunk (turned as it is): kept at its height unless its base would hover there,
 * then sunk to its bedding depth.
 */
export const seatRock = (rock: RockInstance, terrain: RockTerrain) => {
  const bedded = getBeddedCentreY(rock, getBeddingShape(rock), terrain, getPoseBurial(rock));
  if (!(bedded < rock.centre[1])) return rock;
  return { ...rock, centre: [rock.centre[0], bedded, rock.centre[2]] as Vec3 };
};

/**
 * Raises a bedded stone that would show only a blade until its visible part reads as a stone, at most `room` (its
 * bedding depth to spare, so its base stays under the ground).
 */
const liftSliver = (rock: RockInstance, terrain: RockTerrain, room: number): RockInstance => {
  const { length, rise } = measureVisible(rock, terrain, true);
  const y = Math.min(rock.centre[1] + room, Math.max(rock.centre[1], length * SLIVER_RATIO - rise));
  return { ...rock, centre: [rock.centre[0], y, rock.centre[2]] };
};

type Seat = ReturnType<typeof seatPose>;

/** A blade counts as this much air when poses are compared (a little air beats a knife-like shard). */
const BLADE_COST = 0.1;

const getSeatCost = (seat: Seat) => seat.air + (seat.poor ? BLADE_COST : 0);

/**
 * A pose with air under it or showing only a blade, drawn thicker along its flat face (seated afresh from the
 * placed height: its top clears the ground's rise while its base stays bedded) when that leaves less of either;
 * a blade that remains is lifted as far as its bedding allows.
 */
const thickenPose = (seat: Seat, placedY: number, terrain: RockTerrain, normal: Vec3) => {
  const { axes, centre } = seat.rock;
  const flat = getFlatAxis(axes, normal);
  let best = seat;
  let bestCost = getSeatCost(seat);
  for (const factor of THICKEN_STEPS) {
    if (bestCost === 0) break;
    const placed: Vec3 = [centre[0], placedY, centre[2]];
    const thick = seatPose({ ...seat.rock, axes: thickenAxes(axes, flat, factor), centre: placed }, terrain);
    const cost = getSeatCost(thick);
    if (cost >= bestCost) continue;
    best = thick;
    bestCost = cost;
  }
  if (!best.poor) return best.rock;
  return liftSliver(best.rock, terrain, best.spare);
};

/**
 * How a placed rock is drawn (render only: the placed instance stays the gameplay data, quarry targets and
 * colliders read it): leaned into the ground plane and sunk to its bedding depth, so no part of its base hovers.
 * The most turned pose that beds fully without showing only a blade wins, then the first that beds fully, then the
 * pose leaving the least air under it; one of those with air under it or showing only a blade is drawn thicker
 * (or lifted). Ledge stones in water and
 * boulder-wall slabs keep their authored seat.
 */
/** Whether the render settles a placed rock (loose stones and face slabs on dry ground off boulder walls). */
export const isSettledPlacedRock = (rock: RockInstance, terrain: RockTerrain) => {
  const [x, , z] = rock.centre;
  return SETTLED_ROLES.has(rock.role) && !isInWater(terrain, x, z) && !terrain.isCliffBoulders?.(x, z);
};

export const settlePlacedRock = (rock: RockInstance, terrain: RockTerrain): RockInstance => {
  if (!isSettledPlacedRock(rock, terrain)) return rock;
  const [x, , z] = rock.centre;
  const reach = Math.max(getHalfExtent(rock.axes, 0), getHalfExtent(rock.axes, 2));
  const ground = getFootprintGround(terrain, x, z, reach);
  let bladed: Seat | null = null;
  let closest: Seat = { air: Infinity, poor: false, rock, spare: 0 };
  for (const axes of listGroundTurns(rock, ground)) {
    const seat = seatPose({ ...rock, axes }, terrain);
    if (seat.air > 0) {
      if (seat.air < closest.air) closest = seat;
      continue;
    }
    if (!seat.poor) return seat.rock;
    bladed ??= seat;
  }
  return thickenPose(bladed ?? closest, rock.centre[1], terrain, ground.normal);
};
