import { RAMP_ROCK_DROP } from "../../cliff-relief";
import { smoothstep01 } from "../../noise";
import { RAMP_CELL, RAMP_HIDDEN_WALL, RAMP_RISE, type RampParams } from "../../ramps";
import type { WorldData } from "../../world-data";
import type { EditRefusal } from "../edit-refusal";
import {
  RAMP_CHANGE_EPSILON, RAMP_GRADED_STEP, RAMP_MIN_DROP, RAMP_RETAINING_REACH, RAMP_SHOULDER, RAMP_WALL_SHOULDER
} from "./constants";
import {
  type CentrelineProjection, createRampCentreline, projectOnCentreline, type RampCentreline, readCentrelineHeading
} from "./ramp-path";
import { fillBendPockets, type PocketGrid, type PocketRamp } from "./ramp-pocket";
import { createDropProfile, getDropShare, type RampDropProfile } from "./ramp-profile";
import { type RampWindow, readWindowCorners, toWorldVertex } from "./ramp-window";

/** The heights along a ramp: its top and foot height, and which end of the drawn path is the top. */
interface RampEnds {
  bottom: number;
  reversed: boolean;
  top: number;
}

/** A ramp shaped over a window: its new heights and cells, or why it may not stand. */
export interface RampShape {
  /** Height from the ramp's top to its foot (0 when its ends are refused). */
  drop: number;
  /** New height per changed window vertex. */
  heights: Map<number, number>;
  refusal: EditRefusal | null;
  /** Surface and shoulder cells (window cells). */
  cells: Map<number, number>;
  /** Cells with a corner a bend's pocket fill raised (window cells). */
  fills: Set<number>;
  /** Corner range rise of every surface cell (window cells): the slope heat map. */
  rises: Map<number, number>;
}

/** Mean Cliff brush lift of a world cell's corners (which tier the cell lies on). */
const getCellLift = (world: WorldData, x: number, z: number) => {
  if (!world.cliffLift) return 0;
  const stride = world.cellsX + 1, corner = z * stride + x;
  return [corner, corner + 1, corner + stride, corner + stride + 1]
    .reduce((sum, vertex) => sum + world.cliffLift![vertex]!, 0) / 4;
};

/** A path end's cell clamped into the window (ends sit inside it: the window is the path's bounds plus reach). */
const toWindowCell = (window: RampWindow, x: number, z: number) => ({
  x: Math.min(window.region.maxX, Math.max(window.region.minX, Math.floor(x))) - window.region.minX,
  z: Math.min(window.region.maxZ, Math.max(window.region.minZ, Math.floor(z))) - window.region.minZ
});

/**
 * The ramp's top (the highest corner of the raised end's cell) and foot (the lowest corner of the lower end's
 * cell), or null unless one end lies on a tier at least half a level above the other.
 */
const readRampEnds = (world: WorldData, window: RampWindow, ramp: RampParams): RampEnds | null => {
  const first = ramp.path[0]!, last = ramp.path[ramp.path.length - 1]!;
  const firstLift = getCellLift(world, Math.floor(first.x), Math.floor(first.z));
  const lastLift = getCellLift(world, Math.floor(last.x), Math.floor(last.z));
  const reversed = lastLift > firstLift;
  const [upper, lower] = reversed ? [last, first] : [first, last];
  if (Math.abs(firstLift - lastLift) < RAMP_MIN_DROP) return null;
  const upperCell = toWindowCell(window, upper.x, upper.z), lowerCell = toWindowCell(window, lower.x, lower.z);
  const top = readWindowCorners(window, upperCell.x, upperCell.z).high;
  const bottom = readWindowCorners(window, lowerCell.x, lowerCell.z).low;
  return top - bottom >= RAMP_MIN_DROP ? { bottom, reversed, top } : null;
};

/**
 * Arc length (world units) past either end still shaped as that end's landing: every corner of a cell whose
 * centre lies on the ramp (half a cell diagonal), so a top end drawn right at a rough lip leaves no lip corner.
 */
const END_TOLERANCE = 0.75;
/**
 * Distance (world units) past the walkable half width still at the surface's height: every corner of a surface
 * cell (its centre on the width, half a cell diagonal), so an edge cell of a raised stretch stays level and its
 * shoulder starts beyond it.
 */
const SURFACE_EDGE = Math.SQRT1_2;

/**
 * How far the shoulder beside the surface reaches where the ramp lies `step` above or below the ground, `wall` cells
 * from the nearest wall cell (RAMP_WALL_SHOULDER: shorter beside a wall; RAMP_RETAINING_REACH: a step too high to
 * grade).
 */
const getShoulderReach = (step: number, wall: number) => {
  if (Math.abs(step) > RAMP_GRADED_STEP) return RAMP_RETAINING_REACH;
  const reach = Math.min(RAMP_SHOULDER.maxReach,
    Math.max(RAMP_SHOULDER.minReach, Math.abs(step) / RAMP_SHOULDER.grade));
  const nearWall = smoothstep01(Math.min(1, wall / RAMP_WALL_SHOULDER.radius));
  return Math.min(reach, RAMP_WALL_SHOULDER.reach + (reach - RAMP_WALL_SHOULDER.reach) * nearWall);
};

/** Distance (cells) from a window vertex to the nearest wall cell (shown or hidden), at most the wall radius. */
const measureWallDistance = (window: RampWindow, vertexX: number, vertexZ: number) => {
  const columns = window.stride - 1, rows = window.walls.length / columns, reach = RAMP_WALL_SHOULDER.radius;
  let best: number = reach;
  for (let z = Math.max(0, vertexZ - reach - 1); z <= Math.min(rows - 1, vertexZ + reach); z += 1) {
    for (let x = Math.max(0, vertexX - reach - 1); x <= Math.min(columns - 1, vertexX + reach); x += 1) {
      if (window.walls[z * columns + x] === 0) continue;
      const dx = Math.max(x - vertexX, 0, vertexX - x - 1), dz = Math.max(z - vertexZ, 0, vertexZ - z - 1);
      best = Math.min(best, Math.hypot(dx, dz));
    }
  }
  return best;
};

interface ShapeContext {
  drop: RampDropProfile;
  ends: RampEnds;
  halfWidth: number;
  line: RampCentreline;
}

/**
 * Whether a point lies past either end of the centreline by more than `tolerance` (a ramp ends square: no cap,
 * no shoulder there).
 */
const isPastEnd = (line: RampCentreline, along: number, tolerance = END_TOLERANCE) =>
  along < -tolerance || along > line.length + tolerance;

/** The surface's height `along` the centreline (the profile is symmetric: from the far end its share is the rest). */
const readTarget = ({ drop, ends }: ShapeContext, along: number) => {
  const fromStart = getDropShare(drop, along);
  return ends.top + (ends.bottom - ends.top) * (ends.reversed ? 1 - fromStart : fromStart);
};

/** Widest step (world units) between two legs that grades across the strip between them (a larger one is rock). */
const LEG_GRADE_STEP = RAMP_ROCK_DROP;
/** Step (world units) from which the grade between two legs fades out towards LEG_GRADE_STEP. */
const LEG_FADE_STEP = 0.5 * LEG_GRADE_STEP;
/** Cross grade (rise per cell) between two legs: a shoulder's (with the legs' own slope a surface stays a road). */
const LEG_GRADE = RAMP_SHOULDER.grade;

/** Whether a point lies between two centreline points: they lie on opposite sides of it. */
const isBetween = (x: number, z: number, near: CentrelineProjection, other: CentrelineProjection) =>
  (near.x! - x) * (other.x! - x) + (near.z! - z) * (other.z! - z) < 0;

/** The other leg of a path folding back on itself beside a point, and both legs' surface heights there. */
interface LegPair {
  near: CentrelineProjection;
  nearTarget: number;
  other: CentrelineProjection;
  otherTarget: number;
}

/** Widest gap (world units) between two legs' walkable edges that the cross grade spans. */
const LEG_GRADE_GAP = LEG_GRADE_STEP / LEG_GRADE;

/**
 * The leg of a path folding back on itself (a switchback) across from a point's nearest leg, when the point lies
 * in a strip at most LEG_GRADE_GAP wide between the two legs' edges. Null elsewhere (an inside bend's ground
 * further from both stays as it is).
 */
const findLegPair = (context: ShapeContext, x: number, z: number, near: CentrelineProjection): LegPair | null => {
  const { halfWidth, line } = context;
  const reach = near.distance + LEG_GRADE_GAP, strip = 2 * (halfWidth + SURFACE_EDGE) + LEG_GRADE_GAP;
  const other = projectOnCentreline(line, x, z, reach, { along: near.along, distance: 2 * halfWidth });
  if (other.distance > reach || near.distance + other.distance > strip) return null;
  if (isPastEnd(line, other.along) || !isBetween(x, z, near, other)) return null;
  return { near, nearTarget: readTarget(context, near.along), other, otherTarget: readTarget(context, other.along) };
};

/**
 * Between two legs whose step is too small for a rock retaining wall, a point's height: a straight grade across
 * their middle at the shoulder grade, level with its nearest leg past the grade, so no earth step, ridge or
 * trench stands between them past the wall's end. Null where the step is a retaining wall's.
 */
const gradeLegs = ({ near, nearTarget, other, otherTarget }: LegPair) => {
  const step = Math.abs(nearTarget - otherTarget);
  if (step >= LEG_GRADE_STEP) return null;
  const half = step / (2 * LEG_GRADE), fromMiddle = (other.distance - near.distance) / 2;
  if (fromMiddle >= half) return nearTarget;
  const middle = (nearTarget + otherTarget) / 2, graded = middle + (nearTarget - middle) * (fromMiddle / half);
  // the grade fades out towards a step the rock retains, so the legs' surface runs on smoothly along them
  const weight = 1 - smoothstep01((step - LEG_FADE_STEP) / (LEG_GRADE_STEP - LEG_FADE_STEP));
  return nearTarget + (graded - nearTarget) * weight;
};

/** Gap (cells) past its walkable edge within which a point's other leg abuts its nearest one. */
const ABUTTING_LEG_GAP = 1;

/**
 * The ground a shoulder blends into: between two abutting legs it stays within their heights, so the retaining
 * step between them never dips under the lower leg (a hollow under the rock) or rises over the upper one. Null
 * elsewhere (legs further apart keep the ground between them).
 */
const readShoulderGround = (ground: number, legs: LegPair | null, edge: number) => {
  if (!legs || legs.other.distance > edge + ABUTTING_LEG_GAP) return null;
  const low = Math.min(legs.nearTarget, legs.otherTarget), high = Math.max(legs.nearTarget, legs.otherTarget);
  return Math.min(high, Math.max(low, ground));
};

/** Distance (world units) from the centreline within which the ramp shapes the ground: surface and shoulder. */
const getShapeReach = (context: ShapeContext) => context.halfWidth + SURFACE_EDGE + RAMP_SHOULDER.maxReach;

/** The ramp's height for a window vertex at (x, z) nearest `near`, or null where it leaves the ground as it is. */
const shapeVertex = (context: ShapeContext, window: RampWindow, vertex: number, x: number, z: number,
  near: CentrelineProjection) => {
  const { halfWidth } = context;
  const edge = halfWidth + SURFACE_EDGE, { along, distance } = near;
  const legs = findLegPair(context, x, z, near);
  const graded = legs && gradeLegs(legs);
  if (graded !== null) return graded;
  const target = readTarget(context, along);
  if (distance <= edge) return target;
  const between = readShoulderGround(window.heights[vertex]!, legs, edge);
  const ground = between ?? window.heights[vertex]!;
  const reach = getShoulderReach(target - ground,
    measureWallDistance(window, vertex % window.stride, Math.floor(vertex / window.stride)));
  if (distance >= edge + reach) return between;
  return target + (ground - target) * smoothstep01((distance - edge) / reach);
};

/** A window vertex's world position. */
const toVertexPoint = (window: RampWindow, vertex: number) => ({
  x: window.region.minX + (vertex % window.stride), z: window.region.minZ + Math.floor(vertex / window.stride)
});

/** The bend pocket fill's view of the ramp over the window. */
const createPocketRamp = (context: ShapeContext, window: RampWindow): PocketRamp => ({
  isBetweenLegs: vertex => {
    const { x, z } = toVertexPoint(window, vertex);
    const near = projectOnCentreline(context.line, x, z, getShapeReach(context));
    return findLegPair(context, x, z, near) !== null;
  },
  readHeading: along => readCentrelineHeading(context.line, along),
  readTarget: along => readTarget(context, along)
});

/** The window cells around a vertex (its up to four cells). */
const listVertexCells = (window: RampWindow, vertex: number) => {
  const columns = window.stride - 1, rows = window.heights.length / window.stride - 1;
  const x = vertex % window.stride, z = Math.floor(vertex / window.stride), cells: number[] = [];
  for (let cellZ = Math.max(0, z - 1); cellZ <= Math.min(rows - 1, z); cellZ += 1) {
    for (let cellX = Math.max(0, x - 1); cellX <= Math.min(columns - 1, x); cellX += 1) {
      cells.push(cellZ * columns + cellX);
    }
  }
  return cells;
};

/**
 * The new heights of the window's vertices the ramp moves, the inside of its bends filled, and the cells with a corner
 * the fill raised.
 */
const shapeHeights = (context: ShapeContext, window: RampWindow) => {
  const heights = new Map<number, number>(), count = window.heights.length, reach = getShapeReach(context);
  const grid: PocketGrid = {
    along: new Float32Array(count).fill(NaN), ground: window.heights, rows: count / window.stride,
    shaped: Float32Array.from(window.heights), stride: window.stride, surface: new Uint8Array(count)
  };
  for (let vertex = 0; vertex < count; vertex += 1) {
    const { x, z } = toVertexPoint(window, vertex);
    const near = projectOnCentreline(context.line, x, z, reach);
    if (near.distance > reach) continue;
    // past an end the pocket fill reads the end's height; the ramp itself ends square there
    grid.along[vertex] = Math.min(context.line.length, Math.max(0, near.along));
    if (isPastEnd(context.line, near.along)) continue;
    grid.surface[vertex] = Number(near.distance <= context.halfWidth + SURFACE_EDGE);
    const height = shapeVertex(context, window, vertex, x, z, near);
    if (height === null || Math.abs(height - window.heights[vertex]!) <= RAMP_CHANGE_EPSILON) continue;
    heights.set(vertex, height);
    grid.shaped[vertex] = height;
  }
  const fills = new Set<number>();
  for (const [vertex, fill] of fillBendPockets(grid, createPocketRamp(context, window))) {
    if (fill <= (heights.get(vertex) ?? window.heights[vertex]!) + RAMP_CHANGE_EPSILON) continue;
    heights.set(vertex, fill);
    for (const cell of listVertexCells(window, vertex)) fills.add(cell);
  }
  return { fills, heights };
};

/** Surface cells (centre on the walkable width), shoulder cells (a corner moved) and each surface cell's rise. */
const classifyCells = (context: ShapeContext, window: RampWindow, heights: Map<number, number>) => {
  const cells = new Map<number, number>(), rises = new Map<number, number>();
  const columns = window.stride - 1, rows = window.heights.length / window.stride - 1;
  for (let z = 0; z < rows; z += 1) {
    for (let x = 0; x < columns; x += 1) {
      const corner = z * window.stride + x;
      const corners = [corner, corner + 1, corner + window.stride, corner + window.stride + 1];
      const centre = projectOnCentreline(context.line, window.region.minX + x + 0.5, window.region.minZ + z + 0.5,
        context.halfWidth);
      const surface = centre.distance <= context.halfWidth && !isPastEnd(context.line, centre.along, 0);
      if (!surface && !corners.some(vertex => heights.has(vertex))) continue;
      cells.set(z * columns + x, surface ? RAMP_CELL.surface : RAMP_CELL.shoulder);
      if (!surface) continue;
      const values = corners.map(vertex => heights.get(vertex) ?? window.heights[vertex]!);
      rises.set(z * columns + x, Math.max(...values) - Math.min(...values));
    }
  }
  return { cells, rises };
};

/** Why the shaped ramp may not stand: water under it, a surface cell steeper than 33 deg, a protected object. */
const findShapeRefusal = (world: WorldData, window: RampWindow, shape: Omit<RampShape, "drop" | "refusal">,
  isProtected: (vertex: number) => boolean): EditRefusal | null => {
  for (const [vertex, height] of shape.heights) {
    const worldVertex = toWorldVertex(world, window, vertex);
    if (world.waterDepth[worldVertex]! > 0 || height < world.waterSurface[worldVertex]!) return "water";
    if (isProtected(worldVertex)) return "blocked";
  }
  for (const rise of shape.rises.values()) if (rise > RAMP_RISE.road) return "rampSteep";
  return null;
};

const refusedShape = (refusal: EditRefusal, drop = 0): RampShape =>
  ({ cells: new Map(), drop, fills: new Set(), heights: new Map(), refusal, rises: new Map() });

/**
 * One ramp shaped over the window's current ground (the ground without ramps, or with the ramps before it in the
 * list): its surface follows the eased or linear profile from the top to the foot along the smoothed path; the
 * shoulders blend it into the ground beside it.
 */
export const shapeRamp = (world: WorldData, window: RampWindow, ramp: RampParams,
  isProtected: (vertex: number) => boolean): RampShape => {
  const line = createRampCentreline(ramp.path);
  const ends = line && readRampEnds(world, window, ramp);
  if (!line || !ends) return refusedShape("rampEnds");
  const drop = ends.top - ends.bottom;
  const profile = createDropProfile(line, ramp.profile, ramp.landing, ramp.width);
  if (profile.slope <= 1) return refusedShape("rampSteep", drop);
  const context: ShapeContext = { drop: profile, ends, halfWidth: ramp.width / 2, line };
  const { fills, heights } = shapeHeights(context, window);
  const shape = { drop, fills, heights, ...classifyCells(context, window, heights) };
  return { ...shape, refusal: findShapeRefusal(world, window, shape, isProtected) };
};

/**
 * Writes a shaped ramp into the window: heights and deltas, its cells and fill, and every wall it covers hidden (the
 * wall skirt stands only where the ground is the tier's own: a wall ends where the ramp's shoulder starts).
 */
export const writeRampShape = (window: RampWindow, shape: RampShape) => {
  for (const [vertex, height] of shape.heights) {
    window.delta[vertex] = window.delta[vertex]! + height - window.heights[vertex]!;
    window.heights[vertex] = height;
  }
  for (const [cell, kind] of shape.cells) {
    if (window.cells[cell] !== RAMP_CELL.surface) window.cells[cell] = kind;
    if (window.walls[cell] === 1) window.walls[cell] = RAMP_HIDDEN_WALL;
  }
  for (const cell of shape.fills) window.fill[cell] = 1;
};
