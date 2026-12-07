import {
  hasCliffCells, isCliffFaceCell, isOpenRampPoint, isRampRockCell, RAMP_ROCK_DROP
} from "../../shared/world/cliff-relief";
import { sampleSmooth } from "../../shared/world/grid-geometry";
import { RAMP_HIDDEN_WALL } from "../../shared/world/ramps";
import type { WorldData } from "../../shared/world/world-data";
import {
  type CliffSkirtField, createCliffSkirtField, EDGE_DIP, LIP_OFFSET, SKIRT_BAND_FADE
} from "../formations/cliff-skirt-field";
import { isNearCliffWall, isTopGround, sampleSkirtGrid, type SkirtGrid } from "../formations/cliff-skirt-grid";
import { findNarrowLedge } from "../formations/cliff-skirt-steps";
import { smoothstep } from "../formations/sdf-math";
import type { VertexRegion } from "./face-upright";

/**
 * Cliff-face walls stood upright for rendering (terrain tiers plan v2, 3.5; render only, like MC-02): every terrain
 * render vertex over a face wall and its foot (and top ground near or past the curved break line) moves onto the
 * break line at its own height, so the drawn wall is a vertical sheet hidden inside the wall skirt's rock slab, the
 * top tile runs flat to the curved edge and the ground in front stretches to the face. Heights, picking, walking,
 * building and saves keep the heightfield. A pure function of the world (the skirt's grid): chunk seams stay whole.
 */

/**
 * Cells around a terrain chunk whose Cliff brush walls shape its drawn terrain and skirt (wall search, break search
 * and smoothing, the band and the meshed overlap): edits this close rebuild the chunk.
 */
export const CLIFF_RENDER_REACH = 8;
/** Distance (cells) past the break line over which vertices still move (the wall and the foot of the step). */
export const UPRIGHT_REACH: readonly [number, number] = [1.1, 1.5];
/** Where the moved wall sheet stands outside the curve (cells): inside the slab. */
const SHEET_OFFSET = 0.06;
/** Height over the foot level (world units) of the ground that runs level into the rock. */
const FOOT_BAND = 0.08;
/** Share of the wall's rise at its bottom that lies down on the foot level with the ground in front. */
const FOOT_SHARE = 0.35;
/**
 * Least rise (world units) of a step from which its wall vertices beside a ramp's foot ground lie down on the foot: a
 * tall ramp fill's retaining wall (on a low step the slope's sliver stays under the rock).
 */
const TALL_STEP_RISE = 2 * RAMP_ROCK_DROP;
/** Where foot ground under the face stands outside the curve (cells): inside the slab's thinnest foot. */
const FOOT_OFFSET = 0.18;
/** Where the top's ground near the edge stands outside the curve (cells), at the top's own height: near the lip. */
export const TOP_OFFSET = LIP_OFFSET - 0.2;
/**
 * Where the top's outermost row stands (cells), EDGE_DIP under the top: just inside the slab's lip, so the top tile
 * runs to the thin rounded rock edge and the terrain's open edge always lies in the rock.
 */
const RIM_OFFSET = LIP_OFFSET - 0.08;
/**
 * Top ground this close inside the curve (cells, a render quad) moves to it too, so the top stays flat to the edge: a
 * top vertex left inside would slope its last quad down into the rock (a tray look).
 */
export const EDGE_REACH = 1;
/** Depth (cells) inside the curve from which lower ground is filled up to the top (a bridged pit). */
const FILL_DEPTH = 0.1;
/** Projection steps onto the curve (it is smooth: three land within a few hundredths). */
const NEWTON_STEPS = 3;
/** Step (cells) of the break distance's gradient. */
const GRADIENT_STEP = 0.25;

type VertexPlace = "foot" | "rim" | "top" | "wall";

/** The eight render neighbours of a vertex (a quad's diagonal joins it too). */
const NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const;

const TARGET_OFFSET: Record<VertexPlace, number> = {
  foot: FOOT_OFFSET, rim: RIM_OFFSET, top: TOP_OFFSET, wall: SHEET_OFFSET
};

/**
 * Most a top vertex moves sideways (cells) beside a hidden wall that turns into a ramp's rock near a bend's fill: the
 * curve rounds the corner far from the top there, and a longer move stretches the top's last quad open past the rock.
 */
const HIDDEN_CORNER_TOP_MOVE = 1;

/** Cells along a cell's edges (x step, z step). */
const EDGE_STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
/** A cell and its eight neighbours (x step, z step). */
const AROUND_STEPS = [[0, 0], ...NEIGHBOURS] as const;

const isWorldCell = (world: WorldData, x: number, z: number) =>
  x >= 0 && z >= 0 && x < world.cellsX && z < world.cellsZ;

/** Whether a point lies on a ramp rock wall's cell. */
const isOnRampRockCell = (world: WorldData, x: number, z: number) => {
  const cellX = Math.floor(x), cellZ = Math.floor(z);
  return isWorldCell(world, cellX, cellZ) && isRampRockCell(world, cellZ * world.cellsX + cellX);
};

/** Whether a bend's fill raised a cell within CLIFF_RENDER_REACH of a cell (its drawn rock reaches that far). */
const isNearFill = (world: WorldData, fill: Uint8Array, cellX: number, cellZ: number) => {
  const reach = CLIFF_RENDER_REACH;
  for (let z = Math.max(0, cellZ - reach); z <= Math.min(world.cellsZ - 1, cellZ + reach); z++) {
    for (let x = Math.max(0, cellX - reach); x <= Math.min(world.cellsX - 1, cellX + reach); x++) {
      if (fill[z * world.cellsX + x] === 1) return true;
    }
  }
  return false;
};

/**
 * Whether a hidden wall cell borders a ramp rock wall's cell along an edge (the wall turns into the ramp's rock) near
 * a bend's fill.
 */
const isHiddenRockCorner = (world: WorldData, fill: Uint8Array, cellX: number, cellZ: number) => {
  if (!isWorldCell(world, cellX, cellZ)) return false;
  if (world.cliffWall?.[cellZ * world.cellsX + cellX] !== RAMP_HIDDEN_WALL) return false;
  const turnsIntoRock = EDGE_STEPS.some(([dx, dz]) => isWorldCell(world, cellX + dx, cellZ + dz) &&
    isRampRockCell(world, (cellZ + dz) * world.cellsX + cellX + dx));
  return turnsIntoRock && isNearFill(world, fill, cellX, cellZ);
};

/** Whether a point lies within a cell of a hidden wall turning into a ramp's rock near a bend's fill. */
const isNearHiddenRockCorner = (world: WorldData, fill: Uint8Array, x: number, z: number) =>
  AROUND_STEPS.some(([dx, dz]) => isHiddenRockCorner(world, fill, Math.floor(x) + dx, Math.floor(z) + dz));

/**
 * The sideways move in `out` cut to HIDDEN_CORNER_TOP_MOVE beside a hidden wall turning into a ramp's rock near a
 * bend's fill (without a fill nothing changes).
 */
const capHiddenCornerMove = (world: WorldData, x: number, z: number, out: Float32Array) => {
  const fill = world.rampFill;
  if (!fill) return;
  const moved = Math.hypot(out[0]!, out[1]!);
  if (moved <= HIDDEN_CORNER_TOP_MOVE || !isNearHiddenRockCorner(world, fill, x, z)) return;
  out[0] = out[0]! * HIDDEN_CORNER_TOP_MOVE / moved;
  out[1] = out[1]! * HIDDEN_CORNER_TOP_MOVE / moved;
};

/** Writes the drawn offset of a vertex into `out`: x, z and a drop (negative: raised to the top level). */
export type CliffUpright = (x: number, z: number, groundY: number, out: Float32Array) => void;

/** One step's upright: like CliffUpright, returning how far it moved the vertex sideways (cells), if it did. */
type StepUpright = (x: number, z: number, groundY: number, out: Float32Array, ledgeFoot?: boolean) =>
  number | undefined;

/**
 * The skirt field of a terrain chunk's region (its upright terrain and its cull share it), or null where no face wall
 * reaches the region.
 */
export const createChunkCliffField = (world: WorldData, region: VertexRegion) =>
  hasCliffCells(world, isCliffFaceCell) ? createCliffSkirtField(world, { overlap: 1, rect: region }) : null;

/** Cliff upright of render vertices `spacing` apart (their neighbours tell the top's outermost row) on a skirt grid. */
const createStepUpright = (world: WorldData, grid: SkirtGrid, spacing: number, nested: boolean): StepUpright => {
  const at = (values: Float32Array, x: number, z: number) => sampleSkirtGrid(grid, values, x, z);
  /** Top ground, or ground inside the curve (a pit the outline's closing bridged: filled to the top level). */
  const isTopAt = (x: number, z: number, y: number, low: number, high: number) =>
    isTopGround(y, low, high, at(grid.wallDistance, x, z)) || at(grid.signedTop, x, z) < -FILL_DEPTH;
  /** Whether a top vertex borders ground off the top, diagonals too (the top's outermost render row). */
  const isRim = (x: number, z: number, low: number, high: number) => NEIGHBOURS.some(([dx, dz]) => {
    const nx = x + dx * spacing, nz = z + dz * spacing;
    return !isTopAt(nx, nz, sampleSmooth(world, world.heights, nx, nz), low, high);
  });
  /**
   * Whether a vertex on a ramp rock wall borders a ramp's own ground at the wall's foot (a ramp leg running along a
   * retaining wall): that ground never moves, so the vertex lies down on the foot under the slab, or the step's slope
   * between them would stand out of the face under the rock. Where the fill's rock joins a cliff's own wall the
   * ground keeps the plain wall's shaping.
   */
  const isOverRampFoot = (x: number, z: number, footTop: number) => isOnRampRockCell(world, x, z) &&
    NEIGHBOURS.some(([dx, dz]) => {
      const nx = x + dx * spacing, nz = z + dz * spacing;
      return sampleSmooth(world, world.heights, nx, nz) <= footTop && isOpenRampPoint(world, nx, nz);
    }) && !isNearCliffWall(world, x, z);
  const placeOf = (x: number, z: number, groundY: number, low: number, high: number): VertexPlace => {
    if (isTopAt(x, z, groundY, low, high)) return isRim(x, z, low, high) ? "rim" : "top";
    const footTop = low + Math.max(FOOT_BAND, (high - low) * FOOT_SHARE);
    if (groundY <= footTop) return "foot";
    return high - low >= TALL_STEP_RISE && isOverRampFoot(x, z, footTop) ? "foot" : "wall";
  };
  /** Newton steps down the distance field's gradient onto the (curved) line at `target`. */
  const project = (x: number, z: number, target: number) => {
    let px = x, pz = z;
    for (let step = 0; step < NEWTON_STEPS; step += 1) {
      const towardX = at(grid.signedTop, px - GRADIENT_STEP, pz) - at(grid.signedTop, px + GRADIENT_STEP, pz);
      const towardZ = at(grid.signedTop, px, pz - GRADIENT_STEP) - at(grid.signedTop, px, pz + GRADIENT_STEP);
      const length = Math.hypot(towardX, towardZ);
      if (length < 1e-4) break;
      const move = (at(grid.signedTop, px, pz) - target) / length;
      px += towardX * move;
      pz += towardZ * move;
    }
    return [px, pz] as const;
  };
  return (x, z, groundY, out, ledgeFoot = false) => {
    out.fill(0);
    // a ramp's own ground keeps its heightfield (a wall's rock ends beside it; a rock retaining wall's earth ends too)
    if (isOpenRampPoint(world, x, z)) return undefined;
    const breakDistance = at(grid.signedTop, x, z);
    const low = at(grid.low, x, z), high = at(grid.high, x, z);
    // of nested tiers, ground well under a step's foot is a lower step's (its wall or its foot) and ground well over
    // its lip a higher step's (its wall or its top), never this one's
    if (nested && (groundY < low - NESTED_SPAN || groundY > high + NESTED_SPAN)) return undefined;
    const place = ledgeFoot ? "foot" : placeOf(x, z, groundY, low, high);
    const isTop = place === "top" || place === "rim";
    // top ground near the curve stands at its edge, wall ground just outside it, foot ground under the slab's face
    // (the ground runs level into the rock): every steep piece lies in the slab
    if (isTop && breakDistance <= -EDGE_REACH) return undefined;
    if (place === "foot" && breakDistance <= FOOT_OFFSET) return undefined;
    // level foot ground moves whole or not at all (a half-moved foot vertex would tilt a quad up the rock)
    const reach = place === "foot" ? Number(breakDistance <= UPRIGHT_REACH[1]) :
      1 - smoothstep(UPRIGHT_REACH[0], UPRIGHT_REACH[1], breakDistance);
    // a narrow ledge's ground is the upper step's foot all through (the lower slab's level top carries the ledge)
    const band = ledgeFoot ? 1 :
      (1 - smoothstep(SKIRT_BAND_FADE[0], SKIRT_BAND_FADE[1], at(grid.wallDistance, x, z))) * reach;
    if (band <= 0) return undefined;
    const [px, pz] = project(x, z, TARGET_OFFSET[place]);
    out[0] = (px - x) * band;
    out[1] = (pz - z) * band;
    if (isTop) capHiddenCornerMove(world, x, z, out);
    // levels where the vertex is drawn (the slab's own there: a lower lip a cell along must not leave it outside)
    const drawnX = x + out[0]!, drawnZ = z + out[1]!;
    // a fill's top moved across a narrow notch onto a higher wall's lip would stand up a terrain sheet: it stays put
    if (isTop && isOnRampRockCell(world, x, z) && at(grid.lip, drawnX, drawnZ) - at(grid.lip, x, z) > TOP_LIP_JUMP) {
      out.fill(0);
      return undefined;
    }
    // the top runs level over the slab's top; its outermost row dips into the shoulder, where the rock takes over
    const dip = place === "rim" ? EDGE_DIP : 0;
    if (isTop) out[2] = (groundY - at(grid.lip, drawnX, drawnZ) + dip) * band;
    // the lowest part of the wall lies down on the foot level, under the slab's face (level ground into the rock)
    if (place === "foot") out[2] = (groundY - at(grid.low, drawnX, drawnZ)) * band;
    return Math.hypot(out[0], out[1]);
  };
};

/** Rise (world units) of the lip between a top vertex and where it moves from which it is another wall's lip. */
const TOP_LIP_JUMP = RAMP_ROCK_DROP;

/** Height (world units) under a step's foot or over its lip from which ground of nested tiers is another step's. */
export const NESTED_SPAN = 0.3;
/** Least narrow-ledge weight from which ledge ground goes to the upper step's foot. */
const LEDGE_FOOT_WEIGHT = 0.5;

/** The upper step whose foot a vertex on a narrow ledge belongs to (outside its break line, at its foot level). */
const findLedgeFoot = (grids: readonly SkirtGrid[], x: number, z: number, groundY: number) => {
  for (let lower = 0; lower < grids.length; lower += 1) {
    const ledge = findNarrowLedge(grids, lower, x, z);
    if (!ledge || ledge.weight < LEDGE_FOOT_WEIGHT || ledge.upperBreak <= FOOT_OFFSET) continue;
    const upper = grids[ledge.upper]!;
    if (groundY <= sampleSkirtGrid(upper, upper.low, x, z) + FOOT_BAND) return ledge.upper;
  }
  return undefined;
};

/**
 * Cliff upright of render vertices `spacing` apart over the skirt grids of nested tiers: a vertex follows the step
 * that moves it least. A ledge between a lower lip and an upper foot is both one step's top and the next one's foot
 * ground: its outer vertices go to the lower lip, its inner ones to the upper foot, so it stays level between them.
 */
export const createCliffUpright = (world: WorldData, grids: readonly SkirtGrid[], spacing: number): CliffUpright => {
  const steps = grids.map(grid => createStepUpright(world, grid, spacing, grids.length > 1));
  if (steps.length === 1) return (x, z, groundY, out) => void steps[0]!(x, z, groundY, out);
  const trial = new Float32Array(3);
  return (x, z, groundY, out) => {
    const ledge = findLedgeFoot(grids, x, z, groundY);
    if (ledge !== undefined && steps[ledge]!(x, z, groundY, out, true) !== undefined) return;
    out.fill(0);
    let best = Infinity;
    for (const step of steps) {
      const moved = step(x, z, groundY, trial);
      if (moved === undefined || moved >= best) continue;
      best = moved;
      out.set(trial);
    }
  };
};

/** How far inside both slabs (field units) a terrain vertex must lie to be culled. */
const CULL_DEPTH = 0.02;
/** Least upward share of a terrain triangle's normal from which it is a top (always drawn: terrain wins on tops). */
const TOP_UPWARD = 0.7;
/** Corners inside the slab from which an overhanging (slightly down-facing) wall triangle is hidden. */
const OVERHANG_INSIDE = 2;

/** Upward share (normal y; negative for a triangle the upright folded over) of a drawn terrain triangle. */
const upwardOf = (positions: Float32Array, a: number, b: number, c: number) => {
  const ax = positions[a * 3]!, ay = positions[a * 3 + 1]!, az = positions[a * 3 + 2]!;
  const ux = positions[b * 3]! - ax, uy = positions[b * 3 + 1]! - ay, uz = positions[b * 3 + 2]! - az;
  const vx = positions[c * 3]! - ax, vy = positions[c * 3 + 1]! - ay, vz = positions[c * 3 + 2]! - az;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz);
  return length === 0 ? 0 : ny / length;
};

/**
 * Which drawn terrain triangles the slab hides (rendering only): steep upright wall triangles with every vertex inside
 * the detailed and the lite slab, overhanging ones mostly inside it, and tops the upright folded over (facing down).
 * A top triangle is always drawn (terrain wins on tops: the slab's top keeps under it), so no hole opens where a slab
 * top dips; the open edge the cull leaves lies inside the rock at any camera angle. Ramp ground is never hidden: a
 * wall ends beside it, where the coarse lite rock's rounded end need not cover the culled terrain; nor is ground
 * touching it.
 */
export const createCliffSlabCull = (field: CliffSkirtField, positions: Float32Array,
  world: Pick<WorldData, "cellsX" | "cellsZ" | "rampCell">) => {
  const flags = new Int8Array(positions.length / 3).fill(-1);
  const isInside = (vertex: number) => {
    if (flags[vertex]! >= 0) return flags[vertex] === 1;
    const x = positions[vertex * 3]!, y = positions[vertex * 3 + 1]!, z = positions[vertex * 3 + 2]!;
    const inside = field.distance(x, y, z) < -CULL_DEPTH && field.liteSdf(x, y, z) < -CULL_DEPTH;
    flags[vertex] = Number(inside);
    return inside;
  };
  const isOnSurface = (vertex: number) => isOpenRampPoint(world, positions[vertex * 3]!, positions[vertex * 3 + 2]!);
  // ground touching a ramp's surface (never moved) runs to the wall's blunt end, which stops short of it
  const isOnRamp = (a: number, b: number, c: number) => isOnSurface(a) || isOnSurface(b) || isOnSurface(c);
  return (a: number, b: number, c: number) => {
    if (isOnRamp(a, b, c)) return false;
    const upward = upwardOf(positions, a, b, c);
    // a top the upright folded over (facing down) is never ground: the tops and the slab cover it
    if (upward <= -TOP_UPWARD) return true;
    const inside = Number(isInside(a)) + Number(isInside(b)) + Number(isInside(c));
    // an overhanging wall triangle mostly in the rock pokes its edge out past a corner of the slab: the slab draws it
    return upward < 0 ? inside >= OVERHANG_INSIDE : upward < TOP_UPWARD && inside === 3;
  };
};
