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

const getHalfExtent = (axes: RockInstance["axes"], axis: number) =>
  (Math.abs(axes[0][axis]!) + Math.abs(axes[1][axis]!) + Math.abs(axes[2][axis]!)) * 0.5;

/** World offset of a unit shape point from the stone's centre. */
const toOffset = (axes: RockInstance["axes"], px: number, py: number, pz: number): Vec3 => [
  axes[0][0] * px + axes[1][0] * py + axes[2][0] * pz,
  axes[0][1] * px + axes[1][1] * py + axes[2][1] * pz,
  axes[0][2] * px + axes[1][2] * py + axes[2][2] * pz
];

/** World normal y of a stretched shape normal (inverse transpose of the axes). */
const getWorldNormal = (axes: RockInstance["axes"], lengths: Vec3, normals: Float32Array, index: number) =>
  normalize(toOffset(axes, normals[index]! / lengths[0] ** 2, normals[index + 1]! / lengths[1] ** 2,
    normals[index + 2]! / lengths[2] ** 2));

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

/**
 * Faces turned away from the ground on the outer half of a stone lying along it, near its middle: its crown, which
 * soil may reach at its rim but never pierce (a rise of the terrain showing through the top of a long slab).
 */
const CROWN_FACING = 0.5;
const CROWN_REACH = 0.5;
/** A stone lies along the ground when its up axis is this close to the ground normal. */
const ALONG_GROUND = 0.9;

const isCrown = (offset: Vec3, normal: Vec3, ground: Vec3, reach: number) => {
  const height = dot(offset, ground);
  if (dot(normal, ground) <= CROWN_FACING || height <= 0) return false;
  const lateral = [offset[0] - ground[0] * height, offset[1] - ground[1] * height, offset[2] - ground[2] * height];
  return Math.hypot(...lateral) < reach * CROWN_REACH;
};

/**
 * The seat of a stone against the terrain: `bedded` the highest centre height at which every vertex isBedded names
 * (`burial` the buried share of an upright stone's height, its waterline at unit shape y -0.5 + burial) lies under
 * the ground at its own spot; `crown` the lowest centre height at which its crown clears the ground (no rise of
 * the terrain shows through the middle of its top); `surfaces` per vertex the centre height above which that
 * vertex shows (sorted).
 */
const measureSeat = (rock: RockInstance, shape: RockShape, terrain: RockTerrain, burial: number) => {
  const { axes, centre } = rock;
  const lengths = axes.map((axis) => Math.hypot(...axis)) as unknown as Vec3;
  const margin = MARGIN.base + MARGIN.height * lengths[1];
  const reach = Math.max(getHalfExtent(axes, 0), getHalfExtent(axes, 2));
  const normal = getFootprintGround(terrain, centre[0], centre[2], reach).normal;
  const alignment = dot(axes[1], normal) / lengths[1];
  const upright = alignment >= UPRIGHT_AXIS_Y;
  const lying = alignment >= ALONG_GROUND;
  const waterline = upright ? -0.5 + burial : null;
  const { normals, positions } = shape;
  const surfaces = new Float64Array(positions.length / 3);
  let bedded = Infinity;
  let crown = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    const shapeY = positions[index + 1]!;
    const offset = toOffset(axes, positions[index]!, shapeY, positions[index + 2]!);
    const surface = terrain.height(centre[0] + offset[0], centre[2] + offset[2]) - offset[1];
    surfaces[index / 3] = surface;
    const facing = getWorldNormal(axes, lengths, normals, index);
    if (lying && isCrown(offset, facing, normal, reach)) crown = Math.max(crown, surface + margin);
    if (!isBedded(shapeY, offset[1], waterline, facing[1])) continue;
    bedded = Math.min(bedded, surface - margin);
  }
  return { bedded, crown, surfaces: surfaces.sort() };
};

/** Share of a stone's vertices that show above the ground with its centre at `y`. */
const getExposedShare = (surfaces: Float64Array, y: number) => {
  let below = 0;
  while (below < surfaces.length && surfaces[below]! < y) below += 1;
  return below / surfaces.length;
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
/** Shares of the full turn onto the ground plane tried. */
const FOLLOW_STEPS = [1, 0.5, 0];
/** Least share of a settled rock's surface that stays above the ground (it never sinks out of sight). */
const MIN_EXPOSED = 0.2;
/** A less turned pose must show this much more of the rock to win (the turn onto the ground is preferred). */
const EXPOSURE_PREFERENCE = 0.05;
/** A bedded pose showing this much of the rock is taken at once (no other turn is measured). */
const EXPOSURE_ENOUGH = 0.5;
/** Two axes this close in length count as equally thin (the one nearer the ground normal turns). */
const THIN_TIE = 1.15;

/** The rock's flat face: its thinnest axis (unit, turned to the normal's side), ties to the one nearer it. */
const getFlatAxis = (axes: RockInstance["axes"], normal: Vec3) => {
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
 * Poses of a placed rock turned towards the ground plane, from fully onto it back to as placed, that keep its
 * horizontal extent (the placed footprint keeps its clearances from trees, cliff walls and its neighbours).
 */
const listGroundTurns = (rock: RockInstance, normal: Vec3): RockInstance["axes"][] => {
  const flat = getFlatAxis(rock.axes, normal);
  const angle = Math.acos(Math.min(1, dot(flat, normal)));
  if (angle < 0.02) return [rock.axes];
  const pivot = normalize(cross(flat, normal));
  const limits = [0, 2].map((axis) => getHalfExtent(rock.axes, axis) + EXTENT_TOLERANCE);
  return FOLLOW_STEPS.map((follow) =>
    rock.axes.map((axis) => rotateAround(axis, pivot, angle * follow)) as RockInstance["axes"])
    .filter((axes) => getHalfExtent(axes, 0) <= limits[0]! && getHalfExtent(axes, 2) <= limits[1]!);
};

const isFaceSlab = (role: RockRole) => role === ROCK_ROLE.slab || role === ROCK_ROLE.plate;

/** A pose's seat: bedded where that leaves enough showing and its crown clear, else as deep as those allow. */
const seatPose = (rock: RockInstance, terrain: RockTerrain) => {
  const height = getHalfExtent(rock.axes, 1) * 2;
  const burial = isFaceSlab(rock.role) ? FACE_SLAB_BURIAL : getBurialShare(rock.family, height, 0.5);
  const { bedded, crown, surfaces } = measureSeat(rock, getBeddingShape(rock), terrain, burial);
  const lowest = Math.max(crown, surfaces[Math.floor(surfaces.length * MIN_EXPOSED)]!);
  const y = Math.min(rock.centre[1], Math.max(bedded, lowest));
  // a pose that cannot bed fully (too little would show, or the crown would be pierced) only wins over others alike
  const exposed = getExposedShare(surfaces, y);
  return { exposed: bedded >= lowest ? exposed : exposed - 1, y };
};

/**
 * How a placed rock is drawn (render only: the placed instance stays the gameplay data, quarry targets and
 * colliders read it): its flat face turned onto the ground and sunk to its bedding depth, so no part of its base
 * hovers. Of the turns that keep its footprint, the one that beds it with the most of it showing wins. Ledge
 * stones in water and boulder-wall slabs keep their authored seat.
 */
export const settlePlacedRock = (rock: RockInstance, terrain: RockTerrain): RockInstance => {
  if (!SETTLED_ROLES.has(rock.role)) return rock;
  const [x, , z] = rock.centre;
  if (isInWater(terrain, x, z) || terrain.isCliffBoulders?.(x, z)) return rock;
  const reach = Math.max(getHalfExtent(rock.axes, 0), getHalfExtent(rock.axes, 2));
  const ground = getFootprintGround(terrain, x, z, reach);
  let best = rock;
  let bestExposed = -Infinity;
  for (const axes of listGroundTurns(rock, ground.normal)) {
    const pose = { ...rock, axes };
    const seat = seatPose(pose, terrain);
    if (seat.exposed <= bestExposed + EXPOSURE_PREFERENCE) continue;
    bestExposed = seat.exposed;
    best = { ...pose, centre: [x, seat.y, z] };
    if (bestExposed >= EXPOSURE_ENOUGH) break;
  }
  return best;
};
