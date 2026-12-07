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
import { fillBendPockets, type PocketGrid, type PocketRamp, stepVertex } from "./ramp-pocket";
import { createDropProfile, getDropShare, type RampDropProfile } from "./ramp-profile";
import { bankSlots, closeSlots, findSlots } from "./ramp-slot";
import { type RampWindow, readWindowCorners, toWorldVertex } from "./ramp-window";

/**
 * The heights along a ramp: its top and foot height, which end of the drawn path is the top, and the Cliff brush lift
 * of the tiers its top and foot lie on.
 */
interface RampEnds {
  bottom: number;
  bottomLift: number;
  reversed: boolean;
  top: number;
  topLift: number;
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
  /** Window vertices its slot handling (ramp-slot.ts) raised visibly: the editor warns. */
  slots: number;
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
  const [topLift, bottomLift] = reversed ? [lastLift, firstLift] : [firstLift, lastLift];
  if (Math.abs(firstLift - lastLift) < RAMP_MIN_DROP) return null;
  const upperCell = toWindowCell(window, upper.x, upper.z), lowerCell = toWindowCell(window, lower.x, lower.z);
  const top = readWindowCorners(window, upperCell.x, upperCell.z).high;
  const bottom = readWindowCorners(window, lowerCell.x, lowerCell.z).low;
  return top - bottom >= RAMP_MIN_DROP ? { bottom, bottomLift, reversed, top, topLift } : null;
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

/**
 * Distance (cells) from a window vertex to the nearest wall cell (shown or hidden), at most the wall radius; walls
 * facing the ramp across a slot do not count.
 */
const measureWallDistance = (window: RampWindow, vertexX: number, vertexZ: number,
  slotCells: ReadonlySet<number>) => {
  const columns = window.stride - 1, rows = window.walls.length / columns, reach = RAMP_WALL_SHOULDER.radius;
  let best: number = reach;
  for (let z = Math.max(0, vertexZ - reach - 1); z <= Math.min(rows - 1, vertexZ + reach); z += 1) {
    for (let x = Math.max(0, vertexX - reach - 1); x <= Math.min(columns - 1, vertexX + reach); x += 1) {
      if (window.walls[z * columns + x] === 0 || slotCells.has(z * columns + x)) continue;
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
  /** The Cliff brush lift of a window vertex (0 without cliffs). */
  readLift: (vertex: number) => number;
  /** Window cells around a slot the ramp boxed in against a higher tier (ramp-slot.ts, findSlots). */
  slotCells: ReadonlySet<number>;
  /** Window vertices in such a slot. */
  slotVertices: ReadonlySet<number>;
  /** Whether the shoulder grades past a higher tier too (the warning's reference shape, countSlotFills). */
  seesPastTiers?: boolean;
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

/** Sample spacing (cells) along a sight line over the tiers (past an end back to its corner; to the ramp). */
const END_SIGHT_STEP = 0.5;

/** The Cliff brush lift at a window point (cells from the window's corner), bilinear between its cell's corners. */
const sampleLift = (context: ShapeContext, window: RampWindow, x: number, z: number) => {
  const rows = window.heights.length / window.stride;
  const cellX = Math.min(window.stride - 2, Math.floor(x)), cellZ = Math.min(rows - 2, Math.floor(z));
  const corner = cellZ * window.stride + cellX, fx = x - cellX, fz = z - cellZ;
  const near = context.readLift(corner) + (context.readLift(corner + 1) - context.readLift(corner)) * fx;
  const far = context.readLift(corner + window.stride) +
    (context.readLift(corner + window.stride + 1) - context.readLift(corner + window.stride)) * fx;
  return near + (far - near) * fz;
};

/** Least run (cells) of higher tier on the line from a vertex to the ramp that hides the vertex behind it. */
const BEHIND_TIER_RUN = 3;

/**
 * Whether a higher tier (half a level over a vertex's own) stands between a window vertex and the ramp's walkable
 * edge, over at least BEHIND_TIER_RUN of the line to its nearest centreline point (owner 2026-12-05): ground behind a
 * plateau's far wall is no shoulder's (a line grazing a tier's corner still sees the ramp).
 */
const isBehindTier = (context: ShapeContext, window: RampWindow, vertex: number, point: { x: number; z: number },
  near: CentrelineProjection) => {
  const length = near.distance - context.halfWidth - SURFACE_EDGE;
  const lift = context.readLift(vertex) + RAMP_MIN_DROP - RAMP_CHANGE_EPSILON;
  const dx = (near.x! - point.x) / near.distance, dz = (near.z! - point.z) / near.distance;
  let run = 0;
  for (let travelled = END_SIGHT_STEP; travelled < length; travelled += END_SIGHT_STEP) {
    const x = point.x + dx * travelled - window.region.minX, z = point.z + dz * travelled - window.region.minZ;
    run = sampleLift(context, window, x, z) >= lift ? run + END_SIGHT_STEP : 0;
    if (run >= BEHIND_TIER_RUN) return true;
  }
  return false;
};

/** What shapeVertex returns for a vertex behind a higher tier (it leaves the ground, but may bank: bankStopped). */
const BEHIND_TIER = NaN;

/**
 * The ramp's height for a window vertex at (x, z) nearest `near`, or null where it leaves the ground as it is
 * (BEHIND_TIER where a higher tier hides it from the ramp).
 */
const shapeVertex = (context: ShapeContext, window: RampWindow, vertex: number, x: number, z: number,
  near: CentrelineProjection) => {
  const { halfWidth } = context;
  const edge = halfWidth + SURFACE_EDGE, { along, distance } = near;
  const legs = findLegPair(context, x, z, near);
  const graded = legs && gradeLegs(legs);
  if (graded !== null) return graded;
  const target = readTarget(context, along);
  if (distance <= edge) return target;
  const seesRamp = context.seesPastTiers || context.slotVertices.has(vertex);
  if (!seesRamp && isBehindTier(context, window, vertex, { x, z }, near)) return BEHIND_TIER;
  const between = readShoulderGround(window.heights[vertex]!, legs, edge);
  const ground = between ?? window.heights[vertex]!;
  const reach = getShoulderReach(target - ground,
    measureWallDistance(window, vertex % window.stride, Math.floor(vertex / window.stride), context.slotCells));
  if (distance >= edge + reach) return between;
  return target + (ground - target) * smoothstep01((distance - edge) / reach);
};

/** The ramp's end a point lies past: its arc length, its tier's lift and how far past it the point lies. */
const readPastEnd = ({ ends, line }: ShapeContext, along: number) => {
  const start = along < 0, upper = start !== ends.reversed;
  return {
    along: start ? 0 : line.length,
    lift: upper ? ends.topLift : ends.bottomLift,
    past: (start ? -along : along - line.length) - END_TOLERANCE,
    start
  };
};

type PastEnd = ReturnType<typeof readPastEnd>;

/** Whether a window vertex lies on a tier at least half a level below an end's. */
const isBelowEndTier = (context: ShapeContext, end: PastEnd, vertex: number) =>
  end.lift - context.readLift(vertex) >= RAMP_MIN_DROP - RAMP_CHANGE_EPSILON;

/**
 * Whether the ground from a point past an end back towards the end's corner (up to a cell short of it) lies below the
 * end's tier: the point is beside the shoulder, not behind a plateau of the end's own tier (its far wall's foot). The
 * lift is read between corners, so a line grazing the tier's edge still sees past it.
 */
const isBesideEnd = (context: ShapeContext, window: RampWindow, point: { x: number; z: number },
  near: CentrelineProjection, end: PastEnd, beside: number) => {
  const [headingX, headingZ] = readCentrelineHeading(context.line, end.along), back = end.start ? 1 : -1;
  const toLine = beside > 0 ? beside / near.distance : 0;
  const dx = headingX * back * end.past + (near.x! - point.x) * toLine;
  const dz = headingZ * back * end.past + (near.z! - point.z) * toLine;
  const length = Math.hypot(dx, dz), fromX = point.x - window.region.minX, fromZ = point.z - window.region.minZ;
  for (let travelled = END_SIGHT_STEP; travelled < length - 1; travelled += END_SIGHT_STEP) {
    const share = travelled / length;
    const lift = sampleLift(context, window, fromX + dx * share, fromZ + dz * share);
    if (end.lift - lift < RAMP_MIN_DROP - RAMP_CHANGE_EPSILON) return false;
  }
  return true;
};

/**
 * Past an end, the shoulder beside it graded on down onto a lower tier (owner 2026-12-04): where the ground there lies
 * on a tier at least half a level below the end's, beside the shoulder, and the end stands above it by a step a
 * shoulder grades, the shoulder rounds the end's corner over its reach instead of ending in a thin rock step at the
 * end. Null elsewhere (the ramp ends square: the same tier, higher ground, ground behind the end's plateau, or a step
 * too high to grade, which stays a rock step).
 */
const shapeEndShoulder = (context: ShapeContext, window: RampWindow, vertex: number,
  point: { x: number; z: number }, near: CentrelineProjection) => {
  const end = readPastEnd(context, near.along), ground = window.heights[vertex]!;
  if (!isBelowEndTier(context, end, vertex)) return null;
  const target = readTarget(context, end.along), step = target - ground;
  if (step <= RAMP_CHANGE_EPSILON || step > RAMP_GRADED_STEP) return null;
  const beside = Math.max(0, near.distance - context.halfWidth - SURFACE_EDGE);
  // the full reach: the walls past an end bound the lower tier the shoulder grades onto, not one the ramp crosses
  const reach = getShoulderReach(step, RAMP_WALL_SHOULDER.radius);
  const fromEnd = Math.hypot(end.past, beside);
  if (fromEnd >= reach || !isBesideEnd(context, window, point, near, end, beside)) return null;
  return target + (ground - target) * smoothstep01(fromEnd / reach);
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

/** A vertex past an end within the shoulders' reach, kept for the end shoulders shaped after the bend fill. */
interface PastEndVertex {
  near: CentrelineProjection;
  point: { x: number; z: number };
  vertex: number;
}

/**
 * The shoulders past the ends graded onto a lower tier (shapeEndShoulder), after the bend fill: the fill reads the
 * ramp as it ends square, and a vertex it raised stays as it raised it.
 */
const shapeEndShoulders = (context: ShapeContext, window: RampWindow, heights: Map<number, number>,
  pastEnds: readonly PastEndVertex[]) => {
  for (const { near, point, vertex } of pastEnds) {
    if (heights.has(vertex)) continue;
    const height = shapeEndShoulder(context, window, vertex, point, near);
    if (height !== null && height - window.heights[vertex]! > RAMP_CHANGE_EPSILON) heights.set(vertex, height);
  }
};

/** Most a vertex stopped behind a tier stays under the shoulder beside it: less than the drop drawn as rock. */
const STOPPED_BANK_DROP = 0.9 * RAMP_ROCK_DROP;

/** The eight neighbours of a vertex (x step, z step). */
const VERTEX_NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const;

/**
 * The vertices stopped behind a higher tier banked down from the shoulder the ramp graded beside them, never more
 * than STOPPED_BANK_DROP under it: the stop meets that shoulder as an earth bank (a wall's end stands on it), not as
 * a short rock step torn off at the wall. Only against ground the ramp moved (never up a tier's face); only raises.
 */
const bankStopped = (grid: PocketGrid, heights: Map<number, number>, stopped: readonly number[]) => {
  for (let raised = stopped.length > 0; raised;) {
    raised = false;
    for (const vertex of stopped) {
      let bank = -Infinity;
      for (const offset of VERTEX_NEIGHBOURS) {
        const neighbour = stepVertex(grid, vertex, offset, 1);
        if (neighbour < 0 || !heights.has(neighbour)) continue;
        bank = Math.max(bank, grid.shaped[neighbour]! - STOPPED_BANK_DROP);
      }
      if (!(bank > grid.shaped[vertex]! + RAMP_CHANGE_EPSILON)) continue;
      heights.set(vertex, bank);
      grid.shaped[vertex] = bank;
      raised = true;
    }
  }
};

/**
 * The new heights of the window's vertices the ramp moves, the inside of its bends filled, the shoulders past its
 * ends graded onto a lower tier, the cells with a corner the fill raised and the shaped grid (the slot test reads it).
 */
const shapeHeights = (context: ShapeContext, window: RampWindow) => {
  const heights = new Map<number, number>(), count = window.heights.length, reach = getShapeReach(context);
  const grid: PocketGrid = {
    along: new Float32Array(count).fill(NaN), ground: window.heights, rows: count / window.stride,
    shaped: Float32Array.from(window.heights), stride: window.stride, surface: new Uint8Array(count)
  };
  const pastEnds: PastEndVertex[] = [], stopped: number[] = [];
  for (let vertex = 0; vertex < count; vertex += 1) {
    const point = toVertexPoint(window, vertex);
    const near = projectOnCentreline(context.line, point.x, point.z, reach);
    if (near.distance > reach) continue;
    // past an end the pocket fill reads the end's height; the ramp itself ends square there
    grid.along[vertex] = Math.min(context.line.length, Math.max(0, near.along));
    if (isPastEnd(context.line, near.along)) {
      pastEnds.push({ near, point, vertex });
      continue;
    }
    grid.surface[vertex] = Number(near.distance <= context.halfWidth + SURFACE_EDGE);
    const height = shapeVertex(context, window, vertex, point.x, point.z, near);
    if (Number.isNaN(height)) stopped.push(vertex);
    if (height === null || !(Math.abs(height - window.heights[vertex]!) > RAMP_CHANGE_EPSILON)) continue;
    heights.set(vertex, height);
    grid.shaped[vertex] = height;
  }
  const fills = new Set<number>();
  for (const [vertex, fill] of fillBendPockets(grid, createPocketRamp(context, window))) {
    if (fill <= (heights.get(vertex) ?? window.heights[vertex]!) + RAMP_CHANGE_EPSILON) continue;
    heights.set(vertex, fill);
    grid.shaped[vertex] = fill;
    for (const cell of listVertexCells(window, vertex)) fills.add(cell);
  }
  shapeEndShoulders(context, window, heights, pastEnds);
  for (const { vertex } of pastEnds) grid.shaped[vertex] = heights.get(vertex) ?? window.heights[vertex]!;
  bankStopped(grid, heights, stopped);
  return { fills, grid, heights };
};

/** Shaping rounds that let the shoulder grade at full reach against walls across a slot it boxed in. */
const SLOT_ROUNDS = 2;

/**
 * How many window vertices the slot handling raised by half a level or more over the ramp shaped without it (and
 * without the stop behind a higher tier, whose slots it fills back): a slot it filled or a wall it took in. The editor
 * warns; smaller moves of the shoulder around them do not show.
 */
const countSlotFills = (context: ShapeContext, window: RampWindow, shaped: Float32Array) => {
  const open = shapeHeights({ ...context, seesPastTiers: true }, window).grid.shaped;
  let raised = 0;
  for (let vertex = 0; vertex < shaped.length; vertex += 1) {
    if (shaped[vertex]! - open[vertex]! >= RAMP_MIN_DROP) raised += 1;
  }
  return raised;
};

/**
 * The shaped heights with no slot boxed in between the ramp and a higher tier's wall (owner 2026-12-05: no crevice
 * between two rock faces): where a round leaves one, the next shapes again with the walls around it not shortening
 * the shoulder (it grades up against them) and a graded slot vertex beside the tier banks up to it; a slot still left
 * (a retaining step too high to grade) closes to its lower rim. `slots` counts the vertices this visibly raised.
 */
const shapeWithoutSlots = (context: ShapeContext, window: RampWindow) => {
  const plainContext = context;
  let shaped = shapeHeights(context, window);
  for (let round = 0; round < SLOT_ROUNDS; round += 1) {
    const found = findSlots({ ...shaped.grid, readLift: context.readLift }, RAMP_WALL_SHOULDER.radius);
    const cells = [...found.cells].filter(cell => window.walls[cell] !== 0 && !context.slotCells.has(cell));
    const vertices = [...found.vertices].filter(vertex => !context.slotVertices.has(vertex));
    if (cells.length === 0 && vertices.length === 0) break;
    context = {
      ...context,
      slotCells: new Set([...context.slotCells, ...cells]),
      slotVertices: new Set([...context.slotVertices, ...vertices])
    };
    shaped = shapeHeights(context, window);
  }
  const slotGrid = { ...shaped.grid, readLift: context.readLift };
  for (const [vertex, height] of bankSlots(slotGrid, context.slotVertices)) shaped.heights.set(vertex, height);
  for (const [vertex, height] of closeSlots(slotGrid)) shaped.heights.set(vertex, height);
  const slots = context.slotVertices.size === 0 ? 0 : countSlotFills(plainContext, window, slotGrid.shaped);
  return { ...shaped, slots };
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
  ({ cells: new Map(), drop, fills: new Set(), heights: new Map(), refusal, rises: new Map(), slots: 0 });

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
  const readLift = (vertex: number) => world.cliffLift?.[toWorldVertex(world, window, vertex)] ?? 0;
  const context: ShapeContext = {
    drop: profile, ends, halfWidth: ramp.width / 2, line, readLift, slotCells: new Set(), slotVertices: new Set()
  };
  const { fills, heights, slots } = shapeWithoutSlots(context, window);
  const shape = { drop, fills, heights, slots, ...classifyCells(context, window, heights) };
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
