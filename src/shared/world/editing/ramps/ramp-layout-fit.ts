import { RAMP_CELL, type RampPoint } from "../../ramps";
import type { WorldData } from "../../world-data";
import type { EditRefusal } from "../edit-refusal";
import { RAMP_LAYOUT, RAMP_MIN_DROP, RAMP_SHOULDER } from "./constants";
import type { GroundDirection } from "./ramp-layout-geometry";
import type { RampCentreline } from "./ramp-path";

/** Spacing (cells) of the layout's probes: along the way down and across the ribbon. */
const PROBE_STEP = 0.5;
/** Cells a start on a wall's face may move back up onto the top. */
const START_REACH = 6;

/** Where a layout starts and what it runs down to: the snapped start, the foot's distance, the levels. */
export interface LayoutSite {
  /** Distance (cells) from the start along the way down to the first cell of lower ground past the wall. */
  foot: number;
  /** Height of the foot's ground (its lowest corner). */
  footHeight: number;
  start: RampPoint;
  /** Mean Cliff brush lift of the start's cell (its tier). */
  topLift: number;
  /** Height of the top (the start cell's highest corner). */
  topHeight: number;
}

const cellIndex = (world: WorldData, x: number, z: number) => Math.floor(z) * world.cellsX + Math.floor(x);

const isInside = (world: WorldData, x: number, z: number) =>
  x >= 0 && z >= 0 && x < world.cellsX && z < world.cellsZ;

const readCorners = (world: WorldData, x: number, z: number) => {
  const stride = world.cellsX + 1, corner = Math.floor(z) * stride + Math.floor(x);
  return [corner, corner + 1, corner + stride, corner + stride + 1];
};

/** Mean Cliff brush lift of the cell under a point (which tier it lies on). */
export const readCellLift = (world: WorldData, x: number, z: number) => {
  if (!world.cliffLift) return 0;
  return readCorners(world, x, z).reduce((sum, vertex) => sum + world.cliffLift![vertex]!, 0) / 4;
};

const isWallAt = (world: WorldData, x: number, z: number) => world.cliffWall?.[cellIndex(world, x, z)] === 1;

const isWetAt = (world: WorldData, x: number, z: number) => readCorners(world, x, z).some(vertex =>
  world.waterDepth[vertex]! > 0 || world.heights[vertex]! < world.waterSurface[vertex]!);

/** The start moved back (against the way down) off a wall's face onto the top, or null when none is near. */
const snapStart = (world: WorldData, start: RampPoint, down: GroundDirection) => {
  for (let back = 0; back <= START_REACH; back += PROBE_STEP) {
    const x = start.x - down.x * back, z = start.z - down.z * back;
    if (!isInside(world, x, z)) return null;
    if (!isWallAt(world, x, z)) return { x, z };
  }
  return null;
};

/** The lowest dry tier along the way down within the foot reach: its first cell's distance, or null. */
const findFoot = (world: WorldData, start: RampPoint, down: GroundDirection, topLift: number) => {
  let best: { foot: number; lift: number } | null = null;
  for (let foot = PROBE_STEP; foot <= RAMP_LAYOUT.footReach; foot += PROBE_STEP) {
    const x = start.x + down.x * foot, z = start.z + down.z * foot;
    if (!isInside(world, x, z) || isWetAt(world, x, z)) break;
    const lift = readCellLift(world, x, z);
    if (isWallAt(world, x, z) || lift > topLift - RAMP_MIN_DROP) continue;
    if (!best || lift < best.lift - RAMP_MIN_DROP) best = { foot, lift };
  }
  return best?.foot ?? null;
};

/**
 * The layout's site (owner Q21: a start on the upper lip and the way down): the start snapped onto the top, then
 * the first cell of the lowest dry ground along the way down (past every ledge of a stacked wall); null when no
 * wall drops there.
 */
export const findLayoutSite = (world: WorldData, picked: RampPoint, down: GroundDirection): LayoutSite | null => {
  const start = snapStart(world, picked, down);
  if (!start) return null;
  const topLift = readCellLift(world, start.x, start.z), foot = findFoot(world, start, down, topLift);
  if (foot === null) return null;
  const heights = (corners: number[]) => corners.map(vertex => world.heights[vertex]!);
  const x = start.x + down.x * foot, z = start.z + down.z * foot;
  return {
    foot, footHeight: Math.min(...heights(readCorners(world, x, z))), start, topLift,
    topHeight: Math.max(...heights(readCorners(world, start.x, start.z)))
  };
};

/** Cells around the start read for the wall's normal (their weight fades out towards it). */
const NORMAL_REACH = 6;
/** Cells around the start whose highest lift is the top the normal measures drops from. */
const NORMAL_TOP_REACH = 1.5;
/** Least share of a full level drop the normal reading needs (a flat start has no wall to face). */
const NORMAL_STRENGTH = 0.5;

/** The world cells whose centres lie within `reach` of a point: their centre offsets and lift. */
const listCellsAround = (world: WorldData, point: RampPoint, reach: number) => {
  const cells: { dx: number; dz: number; distance: number; lift: number }[] = [];
  for (let z = Math.floor(point.z - reach); z <= Math.floor(point.z + reach); z += 1) {
    for (let x = Math.floor(point.x - reach); x <= Math.floor(point.x + reach); x += 1) {
      const dx = x + 0.5 - point.x, dz = z + 0.5 - point.z, distance = Math.hypot(dx, dz);
      if (distance > reach || !isInside(world, x + 0.5, z + 0.5)) continue;
      cells.push({ distance, dx, dz, lift: readCellLift(world, x + 0.5, z + 0.5) });
    }
  }
  return cells;
};

/**
 * The way straight down the wall at a start (owner 2026-12-04: a layout faces the wall's normal unless Shift
 * frees it): the lift drop from the top beside the start to the cells around it, weighted by direction and fading
 * with distance (a start moved a little turns it a little, also on a rough lip), or null where no wall drops on the
 * side the aim points to.
 */
export const findWallNormal = (world: WorldData, start: RampPoint, aim: GroundDirection): GroundDirection | null => {
  const top = Math.max(0, ...listCellsAround(world, start, NORMAL_TOP_REACH).map(cell => cell.lift));
  let x = 0, z = 0, weight = 0;
  for (const cell of listCellsAround(world, start, NORMAL_REACH)) {
    if (cell.distance < 1e-6) continue;
    const fade = 1 - cell.distance / NORMAL_REACH, drop = Math.max(0, top - cell.lift) * fade;
    x += (cell.dx / cell.distance) * drop;
    z += (cell.dz / cell.distance) * drop;
    weight += fade;
  }
  const length = Math.hypot(x, z);
  if (weight === 0 || length / weight < NORMAL_STRENGTH * RAMP_MIN_DROP) return null;
  const normal = { x: x / length, z: z / length };
  return normal.x * aim.x + normal.z * aim.z > 0 ? normal : null;
};

/** What the fit test reads besides the world: the site, the ramp's width and where its wall crossing ends. */
export interface LayoutFitContext {
  /** Arc length (cells) up to which the ribbon may cross the start's wall and top. */
  crossing: number;
  site: LayoutSite;
  width: number;
}

const headingOf = (line: RampCentreline, index: number): GroundDirection => {
  const from = line.points[Math.max(0, index - 1)]!, to = line.points[Math.min(line.points.length - 1, index + 1)]!;
  const length = Math.hypot(to.x - from.x, to.z - from.z) || 1;
  return { x: (to.x - from.x) / length, z: (to.z - from.z) / length };
};

/** Why a ribbon probe is in the way: off the map (shoulders included), water, rock, another ramp, a wall. */
const probeRefusal = (world: WorldData, x: number, z: number, across: number, crossed: boolean,
  context: LayoutFitContext): EditRefusal | null => {
  const half = context.width / 2;
  if (!isInside(world, x, z)) return "rampLayoutEdge";
  if (across > half + 1) return null;
  if (isWetAt(world, x, z)) return "rampLayoutWater";
  const cell = cellIndex(world, x, z);
  if (world.formationFootprint?.[cell]) return "rampLayoutRock";
  if ((world.rampCell?.[cell] ?? RAMP_CELL.none) !== RAMP_CELL.none) return "rampLayoutRamp";
  if (across > half || !crossed) return null;
  const onTier = readCellLift(world, x, z) > context.site.topLift - RAMP_MIN_DROP;
  return isWallAt(world, x, z) || onTier ? "rampLayoutWall" : null;
};

/**
 * Why a laid out centreline does not fit (owner Q21), or null: its surface ribbon (and the shoulders' room for the
 * map edge) must stay on dry land off rock formations and other ramps, and past its wall crossing off every wall
 * and off the start's tier (another wall, or back up onto the top).
 */
export const findLayoutMisfit = (world: WorldData, line: RampCentreline, context: LayoutFitContext) => {
  const reach = context.width / 2 + RAMP_SHOULDER.maxReach;
  for (let index = 0; index < line.points.length; index += 1) {
    const point = line.points[index]!, heading = headingOf(line, index);
    const crossed = line.distances[index]! > context.crossing;
    for (let across = -reach; across <= reach; across += PROBE_STEP) {
      const x = point.x - heading.z * across, z = point.z + heading.x * across;
      const refusal = probeRefusal(world, x, z, Math.abs(across), crossed, context);
      if (refusal) return refusal;
    }
  }
  return null;
};
