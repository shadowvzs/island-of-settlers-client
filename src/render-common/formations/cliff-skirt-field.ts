import { isBesideOpenRamp } from "../../shared/world/cliff-relief";
import { type GridSize, sampleSmooth } from "../../shared/world/grid-geometry";
import { isRampSurfacePoint } from "../../shared/world/ramps";
import { deriveSeed } from "../../shared/world/rng";
import type { RockType } from "../../shared/world/rock-formations";
import { type GroundPaletteContext, type IslandRockWorld, resolveIslandRockType } from "../ground-palette";
import { sampleSkirtGrid, SKIRT_GRID_STEP, type SkirtGrid, type SkirtRect } from "./cliff-skirt-grid";
import { createSkirtGrids, findNarrowLedge, pickNearestStep } from "./cliff-skirt-steps";
import { createWallCharacter, type WallCharacter } from "./cliff-wall-character";
import { createBlockField, createJointField, dullJointTone, getJointCavity, type Joint } from "./rock-features";
import { createFacets } from "./sdf-facets";
import type { SdfBounds, SignedDistance } from "./sdf-field";
import { clamp, hash3, roundMax, smoothMin, smoothstep, valueNoise2 } from "./sdf-math";

/**
 * The cliff wall skirt solid (terrain tiers plan v2, 3.5 and 6), rebuilt from the break line of the edge: a rock slab
 * whose face stands a margin plus a seeded, crisply jointed relief (broad facets, joint-bounded blocks, vertical
 * joints, beds only for sedimentary materials) outside the break line, from under the foot up to just under the lip
 * level with a softly rounded edge, tucked at most TUCK under the top. The terrain's own wall is stood upright at the
 * break line for rendering (cliff-upright.ts), so the slab always encloses it: the top tile runs to the edge, then the
 * rock face, then a soft foot. Away from face walls the slab sinks and stops.
 */

/** Horizontal margin (world units) of the face outside the break line: above every LOD's error. */
const SKIRT_MARGIN = 0.24;
/** How far under the top level the slab's top lies (z-fight rule: at least 0.04 under the top ground). */
export const SKIRT_SINK = 0.045;
/** How far (cells) the slab reaches inward under the top, past the break line (its tuck). */
const SKIRT_TUCK = 0.5;
/** Fall of the slab top's tuck per cell inward of the break line: under the top, crossing its dipped edge row. */
const TUCK_SLOPE = 2;
/**
 * Inward of this distance (cells) inside the break line the slab's top keeps under the top's own ground; toward the
 * edge the cap rises by TOP_CAP_SLOPE per cell (the heightfield there falls down the hidden terrain wall).
 */
const TOP_CAP_REACH = 0.4;
const TOP_CAP_SLOPE = 6;
/**
 * Drop of the heightfield under the lip level (height units) over which the cap lets go: a top a little lower than
 * its lip is capped, ground far under it is the hidden terrain wall of a tall face (the slab must stand there).
 */
const TOP_CAP_DROP: readonly [number, number] = [0.8, 1.2];
/** Distance (cells) from a ramp's surface where a wall's rock ends, its rounding and its fractured relief. */
const RAMP_END_GAP = 0.12;
const RAMP_END_ROUNDING = 0.2;
const RAMP_END_RELIEF = Object.freeze({ broad: 0.22, fine: 0.08, lite: 0.18 } as const);
/**
 * Distances (cells) from a ramp's surface over which a wall's end turns into a block, and how much deeper (cells)
 * the block reaches under its top than the slab's tuck: past the top's moved edge rows (cliff-upright.ts).
 */
const RAMP_BLOCK_REACH: readonly [number, number] = [1.4, 2];
const RAMP_BLOCK_DEPTH = 1;
/** Distances (cells) from a ramp's surface over which a wall's joints and blocks return. */
const RAMP_JOINT_CALM: readonly [number, number] = [0.5, 2];
/** Width (cells) over which the tuck's fall eases in (no crease the mesher's fitted vertices could fold at). */
const TUCK_EASE = 0.1;
/**
 * How far under the top level the drawn top's edge row lies (cliff-upright.ts): inside the slab, so the terrain's open
 * edge is never in view (no slit between the top and the rock at any camera angle).
 */
export const EDGE_DIP = 0.1;
/** Width (cells) inside the break line the drawn top dips over (cliff-upright.ts EDGE_REACH plus a render quad). */
const DRAWN_DIP_REACH = 1.5;
/**
 * Mean outward relief of the face (world units over the margin, at full relief): the lip stands there, so the face
 * varies around its top edge instead of bulging out under it (no sloping band below the lip, owner 2026-12-02).
 */
const RELIEF_MEAN = 0.4;
/**
 * Where the lip stands outside the break line (cells): the slab's top edge, the face's mean. The drawn top runs out to
 * just inside it (cliff-upright.ts), so the top tile reaches the rock with the terrain's own shading.
 */
export const LIP_OFFSET = SKIRT_MARGIN + RELIEF_MEAN;
/** Rounding radius range of the lip (a thin rounded rock edge under the top's dipped edge row, seeded). */
const LIP_ROUNDING: readonly [number, number] = [0.05, 0.075];
/** Depth (world units) under the top within which the face keeps to the lip (the drawn top's edge row lies there). */
const LIP_HOLD: readonly [number, number] = [0.2, 0.45];
/** How far inside the break line (cells) the shoulder reads the top's tile. */
const TOP_TILE_REACH = 0.7;
/** Depth of the slab under the foot level (it is never seen; it bounds the meshed volume). */
const SHELL_DEPTH = 0.4;
/** Distance (cells) to a face cell over which the slab fades out (style changes, wall ends). */
export const SKIRT_BAND_FADE: readonly [number, number] = [1.2, 2];
/** Grid padding (cells) around a rect: every window the grid reads stays whole inside it (seamless chunks). */
const SKIRT_GRID_PAD = 5;
/** Distance (cells) where the solid stops. */
const BAND_LIMIT = 2.4;
/** Field value beyond the band. */
const OUTSIDE_BAND = 8;
/** Amplitude of Minimal's planar facets around the mean relief (its silhouette matches the detailed one). */
const LITE_FACETS = 0.28;
/** Shoulder radius of Minimal's slab: a crisp lip under the top's turf. */
const LITE_ROUNDING = 0.05;
/**
 * Inward reach of the top (cells, SkirtGrid.topReach) over which the face's relief grows to full: a thin nose or a
 * one-vertex corner of a top keeps a calm, solid face (the relief from both sides would cut a window through it).
 */
const SOLID_TOP_REACH: readonly [number, number] = [0.5, 1];
/** Wall rise (two levels) from which the face gets its full relief. */
const FULL_RELIEF_RISE = 2.2;
/** Reach (cells) of a full-height wall's foot plinth past the lip offset: no height of the face stands farther. */
const FOOT_REACH = 0.1;
/** Depth (cells) and frequency (per cell) of the upright flutes down the foot plinth. */
const FOOT_FLUTE_DEPTH = 0.08;
const FOOT_FLUTE_FREQUENCY = 2.5;
/** Heights over the foot (shape rises) over which the plinth gives way to the face's relief. */
const FOOT_PLINTH: readonly [number, number] = [0.06, 0.45];

/** The face's relief over the foot plinth: the plinth at the foot, the relief higher up, never past the plinth. */
const standOnPlinth = (relief: number, footed: number, standing: number) =>
  clamp(footed + (relief - footed) * standing, SKIRT_MARGIN, footed);
/** The farthest (cells) a face stands out past its break line: the lip offset and the full foot plinth. */
const FACE_LIMIT = LIP_OFFSET + FOOT_REACH;
/** Least lip-to-foot rise (height units) that counts as a wall. */
const MIN_RISE = 0.3;
/** Scale of the meshed field (block and facet relief make it change a little faster than a true distance). */
const FIELD_SCALE = 0.8;
/** Materials laid down in beds (plan Q6: bedding only for sedimentary rock). */
const SEDIMENTARY: readonly RockType[] = ["beddedRock", "limestone", "redSandstone", "sandstone"];
/** Fixed bed sequence range, so every chunk sees the same beds. */
const BED_RANGE: [number, number] = [-24, 64];

type SkirtWorld = GridSize & IslandRockWorld & {
  cliffStyle?: Uint8Array;
  cliffWall?: Uint8Array;
  expeditionTheme?: GroundPaletteContext["expeditionTheme"];
  heights: Float32Array;
  rampCell?: Uint8Array;
  seed: number;
};

export interface CliffSkirtField {
  bounds: SdfBounds;
  /** Joint and block edge darkening, 0..1. */
  edgeAt: (x: number, y: number, z: number) => number;
  /** How far a point lies under the top level there (negative above it). */
  depthUnderTop: (x: number, y: number, z: number) => number;
  /** A point on the top just inside the break line (where the shoulder reads its top tile). */
  topPoint: (x: number, z: number) => readonly [number, number];
  /** Signed horizontal distance (cells) to the break line: negative over the top. */
  breakDistance: (x: number, z: number) => number;
  /** The ground facts the field reads, one grid per step of nested tiers (the chunk's upright terrain shares them). */
  grids: SkirtGrid[];
  /**
   * Drawn ground height: the heightfield, or the foot level in front of a break line (the wall stands upright); of
   * nested tiers the lowest step's (a lower step's face under a narrow ledge is not buried by the upper foot).
   */
  ground: (x: number, z: number) => number;
  /**
   * The largest lip level difference (world units) around a point within one step's walls: a tier corner, where a low
   * wall's end meets a taller wall standing on the same foot (the slab's top steps up there).
   */
  lipStep: (x: number, z: number) => number;
  /** 0 at the wall's foot .. 1 at its lip, or a reference wall's height over the foot on a taller wall. */
  heightOnWall: (x: number, y: number, z: number) => number;
  rockType: RockType;
  /** The skirt solid at true scale (baked occlusion). */
  distance: SignedDistance;
  /** The meshed field (scaled, see FIELD_SCALE). */
  sdf: SignedDistance;
  /** Minimal's calmer slab: the margin and foot plinth without the jointed relief (scaled like `sdf`). */
  liteSdf: SignedDistance;
  /** Per-block tone, 0..1. */
  toneAt: (x: number, y: number, z: number) => number;
}

/** The rise the wall's ends are shaped by: the wall's own, at most a reference wall's (tall walls keep its ends). */
const getShapeRise = (rise: number) => clamp(rise, MIN_RISE, FULL_RELIEF_RISE);

/** 0 up to 0, then a quadratic start over `width` and a slope of 1 (a ramp without a kink). */
const easeRamp = (value: number, width: number) => {
  if (value <= 0) return 0;
  return value < width ? (value * value) / (2 * width) : value - width / 2;
};

/** Vertical joints (seams cutting into the face) of the face cells around a point, from per-cell hashes. */
type JointField = ReturnType<typeof createJointField>;

/** Height (world units) of wall per stacked joint slot: a tall wall gets a seam per slot, not one stretched seam. */
const JOINT_SLOT = 4.4;
/** Slots of a wall cell, at most (the cache key's room per cell). */
const MAX_JOINT_SLOTS = 64;

/** Share of face cells with a joint on a tight-jointed wall .. a widely jointed one (the wall's style spacing). */
const JOINT_CHANCE: readonly [number, number] = [0.7, 0.3];

const createSkirtJoints = (world: SkirtWorld, grid: SkirtGrid, character: WallCharacter, seed: number): JointField => {
  const byKey = new Map<number, JointField>();
  const levelsAt = (x: number, z: number) => {
    const low = sampleSkirtGrid(grid, grid.low, x, z), rise = sampleSkirtGrid(grid, grid.high, x, z) - low;
    return { low, rise, slots: Math.min(MAX_JOINT_SLOTS, Math.max(1, Math.round(rise / JOINT_SLOT))) };
  };
  /** The joint of a face cell's slot of the wall (hashes per cell and slot; slot 0 of a low wall: the whole rise). */
  const jointOf = (cellX: number, cellZ: number, slot: number): Joint | null => {
    const salt = slot * 16;
    const chance = JOINT_CHANCE[0] + (JOINT_CHANCE[1] - JOINT_CHANCE[0]) * character.styleAt(cellX, cellZ).spacing;
    if (hash3(cellX, cellZ, 1 + salt, seed) > chance) return null;
    const x = cellX + 0.2 + 0.6 * hash3(cellX, cellZ, 2 + salt, seed);
    const z = cellZ + 0.2 + 0.6 * hash3(cellX, cellZ, 3 + salt, seed);
    const { low, rise, slots } = levelsAt(x, z);
    if (slot >= slots) return null;
    const gx = sampleSkirtGrid(grid, grid.gradientX, x, z), gz = sampleSkirtGrid(grid, grid.gradientZ, x, z);
    const slope = Math.hypot(gx, gz) || 1;
    const span = rise / slots;
    return {
      depth: 0.2 + 0.2 * hash3(cellX, cellZ, 4 + salt, seed),
      extent: span * (0.3 + 0.25 * hash3(cellX, cellZ, 5 + salt, seed)),
      nx: -gz / slope, nz: gx / slope, reach: 1.6, tilt: (hash3(cellX, cellZ, 6 + salt, seed) - 0.5) * 0.3,
      width: 0.12 + 0.06 * hash3(cellX, cellZ, 7 + salt, seed), x,
      y: low + span * (slot + 0.35 + 0.3 * hash3(cellX, cellZ, 8 + salt, seed)), z
    };
  };
  /** The joints of the face cells around a cell, in a slot and its neighbours (a seam stays within its slot). */
  const jointsNear = (cellX: number, cellZ: number, slot: number) => {
    const joints: Joint[] = [];
    for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const x = cellX + dx, z = cellZ + dz;
      const inside = x >= 0 && z >= 0 && x < world.cellsX && z < world.cellsZ;
      if (!inside || !grid.accepts(world, z * world.cellsX + x)) continue;
      for (let near = Math.max(0, slot - 1); near <= slot + 1; near += 1) {
        const joint = jointOf(x, z, near);
        if (joint) joints.push(joint);
      }
    }
    return createJointField(joints);
  };
  return (x: number, y: number, z: number) => {
    const cellX = Math.floor(x), cellZ = Math.floor(z), { low, rise, slots } = levelsAt(x, z);
    const slot = clamp(Math.floor(((y - low) / Math.max(rise, MIN_RISE)) * slots), 0, slots - 1);
    const key = (cellZ * world.cellsX + cellX) * MAX_JOINT_SLOTS + slot;
    let field = byKey.get(key);
    if (!field) {
      field = jointsNear(cellX, cellZ, slot);
      byKey.set(key, field);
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

export interface SkirtFieldOptions {
  /** Extra space around the rect the field is meshed in (overlapping chunk joins). */
  overlap: number;
  rect: SkirtRect;
}

/** The shared relief of every step's slab. */
interface SkirtParts {
  blocks: ReturnType<typeof createSkirtBlocks>;
  broad: ReturnType<typeof createFacets>;
  character: WallCharacter;
  fine: ReturnType<typeof createFacets>;
  seed: number;
}

/** Upper break distance (cells) under the upper top over which a narrow ledge's level slab top gives way. */
const LEDGE_UNDER: readonly [number, number] = [-1.2, -0.6];
/** Extra reach (cells) of a narrow ledge's slab inward of its tuck: up to and under the upper step's face. */
const LEDGE_TUCK = 3;
/**
 * Ledge weights over which a narrow ledge's slab top turns level: wholly level by the weight from which the upright
 * gives the ledge's ground to the upper foot (cliff-upright.ts), so the seam between snapped and kept ground always
 * lies over level rock (no strip open between them).
 */
const LEDGE_LEVEL_WEIGHT: readonly [number, number] = [0.2, 0.5];

/** How far a step's slab top runs level inward, 0..1: across a narrow ledge up to the next step's face. */
type LedgeAt = (x: number, z: number) => number;

/**
 * The ground as drawn (cliff-upright.ts), at its lowest: the foot level outside the line (the wall stands upright
 * in the slab), the dipped edge row's level along its inside, the heightfield farther in.
 */
const readDrawnGround = (world: SkirtWorld, grid: SkirtGrid, x: number, z: number) => {
  const height = sampleSmooth(world, world.heights, x, z);
  // a ramp's walkable surface keeps its heightfield (cliff-upright.ts moves none of it)
  if (isRampSurfacePoint(world, x, z)) return height;
  const breakDistance = sampleSkirtGrid(grid, grid.signedTop, x, z);
  if (breakDistance > 0) return Math.min(height, sampleSkirtGrid(grid, grid.low, x, z));
  if (breakDistance <= -DRAWN_DIP_REACH) return height;
  const dipped = sampleSkirtGrid(grid, grid.lip, x, z) - EDGE_DIP;
  // a quad beside a ramp's own ground slopes down to it from the dipped edge row
  return isBesideOpenRamp(world, x, z) ? Math.min(height, dipped) : dipped;
};

/**
 * Nested tiers: the lowest ground any step draws at each point of the steps' shared lattice, the floor a step's rock
 * stands on (a junction's upper step over a lower tier's end reaches down to it); none for a single wall grid.
 */
const createFootFloor = (world: SkirtWorld, grids: readonly SkirtGrid[]) => {
  if (grids.length <= 1) return undefined;
  const { columns, rows, x0, z0 } = grids[0]!;
  const floor = new Float32Array(columns * rows).fill(Infinity);
  for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
    const x = x0 + column * SKIRT_GRID_STEP, z = z0 + row * SKIRT_GRID_STEP, index = row * columns + column;
    for (const grid of grids) floor[index] = Math.min(floor[index]!, readDrawnGround(world, grid, x, z));
  }
  return floor;
};

/** One step's slab and the facts read on it (one skirt grid: one wall per point). */
const createSkirtLayer = (world: SkirtWorld, grid: SkirtGrid, parts: SkirtParts, ledgeAt: LedgeAt,
  footFloor?: Float32Array) => {
  const { blocks, broad, character, fine, seed } = parts;
  const joints = createSkirtJoints(world, grid, character, seed + 4);
  const at = (values: Float32Array, x: number, z: number) => sampleSkirtGrid(grid, values, x, z);
  const heightOnWall = (x: number, y: number, z: number) => {
    const low = at(grid.low, x, z);
    return clamp((y - low) / getShapeRise(at(grid.high, x, z) - low), 0, 1);
  };
  /**
   * How far the face stands outside the break line at a height (never under the margin): crisp jointed relief that
   * calms toward the lip (a thin rim under the top tile) and runs down into a fluted plinth at the foot. `foot` and
   * `lip` are the heights over the foot and under the lip in shape rises (a tall wall keeps a low wall's ends).
   */
  const faceOffset = (x: number, y: number, z: number, rise: number, foot: number, lip: number, depth: number,
    lite: boolean, jointed: number) => {
    // footed rock: the foot stands on the ground as a plinth at the face's full reach, fluted down its height (upright
    // flutes, no face turned up to the sky); no height stands farther out than the plinth under it (an arch or a
    // sheet over the ground otherwise), so jutting blocks run straight down into it
    const flutes = valueNoise2(x * FOOT_FLUTE_FREQUENCY, z * FOOT_FLUTE_FREQUENCY, seed + 7);
    const footed = LIP_OFFSET + FOOT_REACH * clamp(rise / FULL_RELIEF_RISE, 0.45, 1) - FOOT_FLUTE_DEPTH * flutes;
    const standing = smoothstep(FOOT_PLINTH[0], FOOT_PLINTH[1], foot);
    // the relief calms at the lip (the drawn top's edge row lies in it)
    const calm = smoothstep(0.05, 0.4, lip) * smoothstep(LIP_HOLD[0], LIP_HOLD[1], depth);
    const solid = smoothstep(SOLID_TOP_REACH[0], SOLID_TOP_REACH[1], at(grid.topReach, x, z));
    const scale = clamp(rise / FULL_RELIEF_RISE, 0.45, 1) * calm * solid;
    // the wall's own macro form (buttresses, ledges, fracture planes), shared by both sets: one silhouette
    const form = scale * character.formAt(x, y, z, { above: y - at(grid.low, x, z), rise: foot }, lite);
    // Minimal: the broad planar facets only (crisp planes around the same lip)
    if (lite) return standOnPlinth(LIP_OFFSET + form + scale * LITE_FACETS * broad(x, y, z), footed, standing);
    const surface = 0.28 * (broad(x, y, z) + 0.5) + 0.08 * (fine(x, y, z) + 0.5) +
      jointed * blocks(x, y, z).displacement + 0.24 - jointed * joints(x, y, z);
    return standOnPlinth(LIP_OFFSET + form + scale * (Math.max(0, surface) - RELIEF_MEAN), footed, standing);
  };
  const drawnGround = (x: number, z: number) => readDrawnGround(world, grid, x, z);
  /**
   * The blunt end where a wall meets a ramp (owner 2026-12-03): a fractured face RAMP_END_GAP off the ramp's
   * surface, rounded into the slab's top and face; negative inside the rock.
   */
  const rampEnd = (x: number, y: number, z: number, lite: boolean, rampGap: number) => {
    const fracture = lite ? RAMP_END_RELIEF.lite * broad(x, y, z) :
      RAMP_END_RELIEF.broad * broad(x, y, z) + RAMP_END_RELIEF.fine * fine(x, y, z);
    return RAMP_END_GAP - rampGap + fracture;
  };
  // a step no ramp comes near reads no gap (the hot slab skips the sample)
  const nearRamp = grid.rampGap.some(gap => gap < RAMP_BLOCK_REACH[1]);
  const floorAt = (x: number, z: number, low: number) => footFloor ? Math.min(low, at(footFloor, x, z)) : low;
  const slab = (x: number, y: number, z: number, lite: boolean) => {
    const wall = at(grid.wallDistance, x, z);
    if (wall >= BAND_LIMIT) return OUTSIDE_BAND;
    const low = at(grid.low, x, z), high = at(grid.high, x, z), rise = high - low;
    if (rise < MIN_RISE) return OUTSIDE_BAND;
    const band = 1 - smoothstep(SKIRT_BAND_FADE[0], SKIRT_BAND_FADE[1], wall);
    const breakDistance = at(grid.signedTop, x, z);
    const shapeRise = getShapeRise(rise);
    // the drawn lip (never over the top's own ground) sets the calm under it and the slab's top
    const lip = at(grid.lip, x, z);
    const rampGap = nearRamp ? at(grid.rampGap, x, z) : RAMP_BLOCK_REACH[1];
    // a wall's end at a ramp is massive: its joints and blocks calm toward it (no flute reads as a cave there)
    const jointed = smoothstep(RAMP_JOINT_CALM[0], RAMP_JOINT_CALM[1], rampGap);
    // the face stands on its plinth up to where the drawn ground in front meets it (a ramp's ground over a buried foot)
    const contact = grid.contact === grid.low ? low : at(grid.contact, x, z);
    const face = faceOffset(x, y, z, rise, clamp((y - contact) / shapeRise, 0, 1),
      clamp((lip - y) / shapeRise, 0, 1), lip - y, lite, jointed);
    // a narrow ledge's slab runs level to the next step's face (the ledge is rock there: cliff-skirt-steps.ts)
    const ledge = breakDistance < 0 ? ledgeAt(x, z) : 0;
    // beside a ramp the wall's end is a block: level and deep under its top, over the shoulder's lower ground
    const block = 1 - smoothstep(RAMP_BLOCK_REACH[0], RAMP_BLOCK_REACH[1], rampGap);
    const horizontal = Math.max(breakDistance - face,
      -breakDistance - SKIRT_TUCK - ledge * LEDGE_TUCK - block * RAMP_BLOCK_DEPTH);
    // level just under the top along the edge, sloping down under the top inward (the tuck); it sinks with the band,
    // so a fading slab goes under the ground instead of ending in a cut
    const tuckFall = TUCK_SLOPE * easeRamp(-breakDistance, TUCK_EASE) * (1 - ledge) * (1 - block);
    // never over the top's own ground inward (a top lower than its lip, where uneven tops or a Remove stroke's new
    // edge meet the old wall, would show the slab as a lump through the turf)
    const ground = at(grid.ground, x, z);
    const capRelease = Math.max(block, smoothstep(TOP_CAP_DROP[0], TOP_CAP_DROP[1], high - ground)) *
      (rise + SKIRT_SINK);
    const groundCap = ground - SKIRT_SINK + Math.max(0, breakDistance + TOP_CAP_REACH) * TOP_CAP_SLOPE + capRelease;
    const top = Math.min(lip - SKIRT_SINK - tuckFall, groundCap) - (1 - band) * (rise + SKIRT_SINK);
    // the lip's radius varies along the edge (seeded): a thin rounded rock edge past the drawn top's dipped edge row
    const rounding = LIP_ROUNDING[0] + (LIP_ROUNDING[1] - LIP_ROUNDING[0]) * valueNoise2(x * 0.4, z * 0.4, seed + 5);
    const slabBody = roundMax(horizontal, y - top, lite ? LITE_ROUNDING : rounding);
    // far from a ramp its end face lies deep in the air (no relief evaluated)
    const body = rampGap >= RAMP_BLOCK_REACH[1] ? slabBody :
      roundMax(slabBody, rampEnd(x, y, z, lite, rampGap), RAMP_END_ROUNDING);
    // footed: over ground under the step's foot level (a junction's upper step beside a lower tier's end) the rock
    // reaches down to that ground instead of hanging there as a sheet or arch
    return Math.max(body, floorAt(x, z, low) - SHELL_DEPTH - y, wall - BAND_LIMIT);
  };
  /** A cheap lower bound of `slab` (the face never stands out past FACE_LIMIT; the rounded top only adds). */
  const slabBound = (x: number, y: number, z: number) => {
    const wall = at(grid.wallDistance, x, z);
    if (wall >= BAND_LIMIT) return OUTSIDE_BAND;
    const floor = floorAt(x, z, at(grid.low, x, z));
    return Math.max(at(grid.signedTop, x, z) - FACE_LIMIT, floor - SHELL_DEPTH - y, wall - BAND_LIMIT);
  };
  const topPoint = (x: number, z: number) => {
    const towardX = at(grid.signedTop, x - 0.25, z) - at(grid.signedTop, x + 0.25, z);
    const towardZ = at(grid.signedTop, x, z - 0.25) - at(grid.signedTop, x, z + 0.25);
    const length = Math.hypot(towardX, towardZ);
    if (length < 1e-4) return [x, z] as const;
    const reach = (at(grid.signedTop, x, z) + TOP_TILE_REACH) / length;
    return [x + towardX * reach, z + towardZ * reach] as const;
  };
  return { at, drawnGround, grid, heightOnWall, joints, slab, slabBound, topPoint };
};

type SkirtLayer = ReturnType<typeof createSkirtLayer>;

/**
 * Fillet radius (field units) where two steps' slabs meet: their faces' relief leaves a crevice narrower than a
 * lattice cell along the seam (a vertical slit through the rock), the smooth union fills it with rock.
 */
const STEP_WELD = 0.6;
/** Depth under the lower lip (world units) over which the weld eases in: never a bulge over a top. */
const STEP_WELD_DEPTH: readonly [number, number] = [0.15, 0.5];

/**
 * The union of the steps' slabs, welded along their seams (a quadratic smooth minimum of the two nearest, eased out
 * toward the lip so no slab rises over the top it bounds).
 */
const createWeldedUnion = (layers: readonly SkirtLayer[]) => {
  if (layers.length === 1) return layers[0]!.slab;
  const sortByBound = createBoundOrder(layers);
  return (x: number, y: number, z: number, lite: boolean) => {
    const { bounds, order } = sortByBound(x, y, z);
    let first = OUTSIDE_BAND, second = OUTSIDE_BAND;
    let nearest: SkirtLayer | undefined, next: SkirtLayer | undefined;
    for (const index of order) {
      // a slab at least this far changes neither the nearest two nor the weld (no weld past STEP_WELD)
      if (bounds[index]! >= Math.min(second, first + STEP_WELD)) break;
      const layer = layers[index]!, value = layer.slab(x, y, z, lite);
      if (value < first) [second, next, first, nearest] = [first, nearest, value, layer];
      else if (value < second) [second, next] = [value, layer];
    }
    if (!nearest || !next) return first;
    return weldNearest(x, y, z, first, second, nearest, next);
  };
};

/**
 * The layers by their slab's lower bound at a point, nearest first (insertion sort of a few steps, no allocation):
 * the union evaluates a slab only while it can still change the result.
 */
const createBoundOrder = (layers: readonly SkirtLayer[]) => {
  const bounds = new Float64Array(layers.length), order = layers.map((_, index) => index);
  const sorted = { bounds, order };
  return (x: number, y: number, z: number) => {
    for (let index = 0; index < layers.length; index += 1) {
      bounds[index] = layers[index]!.slabBound(x, y, z);
      order[index] = index;
    }
    for (let index = 1; index < order.length; index += 1) {
      const moved = order[index]!;
      let slot = index;
      for (; slot > 0 && bounds[order[slot - 1]!]! > bounds[moved]!; slot -= 1) order[slot] = order[slot - 1]!;
      order[slot] = moved;
    }
    return sorted;
  };
};

/** The nearest two slabs' union: a quadratic smooth minimum along their seam, eased out toward the lip. */
const weldNearest = (x: number, y: number, z: number, first: number, second: number, nearest: SkirtLayer,
  next: SkirtLayer) => {
  if (second - first >= STEP_WELD) return first;
  const underLip = Math.min(nearest.at(nearest.grid.lip, x, z), next.at(next.grid.lip, x, z)) - y;
  const radius = STEP_WELD * smoothstep(STEP_WELD_DEPTH[0], STEP_WELD_DEPTH[1], underLip);
  return radius > 0 ? smoothMin(first, second, radius) : first;
};

/** Bounds enclosing both (either may be missing). */
const joinBounds = (a: SdfBounds | null, b: SdfBounds | null): SdfBounds | null => {
  if (!a || !b) return a ?? b;
  return {
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])]
  };
};

/**
 * The step owning a point in space: the one whose slab is nearest (the last point is remembered: the mesh bakes
 * several facts per vertex).
 */
const createSpaceOwner = (layers: SkirtLayer[]) => {
  let lastX = NaN, lastY = NaN, lastZ = NaN, owner = layers[0]!;
  return (x: number, y: number, z: number) => {
    if (layers.length === 1) return owner;
    if (x === lastX && y === lastY && z === lastZ) return owner;
    let best = Infinity;
    for (const layer of layers) {
      const value = layer.slab(x, y, z, false);
      if (value < best) [best, owner] = [value, layer];
    }
    [lastX, lastY, lastZ] = [x, y, z];
    return owner;
  };
};

/** Slab values (field units) within which two steps' slabs share a surface (a ledge's rock at an upper foot). */
const SHARED_SURFACE = 0.25;

/**
 * How far a point lies under the top of nested tiers: of the steps whose slabs share the surface there, the nearest
 * top over it (a lower ledge's level rock at an upper wall's foot is under the ledge's top, not the upper lip).
 */
const createDepthUnderTop = (layers: readonly SkirtLayer[], ownerAt: ReturnType<typeof createSpaceOwner>) =>
  (x: number, y: number, z: number) => {
    const owner = ownerAt(x, y, z), ownerDepth = owner.at(owner.grid.lip, x, z) - y;
    if (layers.length === 1) return ownerDepth;
    const values = layers.map(layer => layer.slab(x, y, z, false));
    const nearest = Math.min(...values);
    let depth = Infinity;
    layers.forEach((layer, index) => {
      const under = layer.at(layer.grid.lip, x, z) - y;
      if (values[index]! <= nearest + SHARED_SURFACE && under >= -SHARED_SURFACE) depth = Math.min(depth, under);
    });
    return depth === Infinity ? ownerDepth : depth;
  };

/** Offsets (cells) around a point over which the lip step is read. */
const LIP_STEP_REACH = 0.5;

/** The largest lip level difference around a point within any step's band (see CliffSkirtField.lipStep). */
const createLipStep = (layers: readonly SkirtLayer[]) => (x: number, z: number) => {
  let step = 0;
  for (const { at, grid } of layers) {
    if (at(grid.wallDistance, x, z) >= BAND_LIMIT) continue;
    const highs = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([dx, dz]) =>
      at(grid.high, x + dx! * LIP_STEP_REACH, z + dz! * LIP_STEP_REACH));
    step = Math.max(step, Math.max(...highs) - Math.min(...highs));
  }
  return step;
};

/** The skirt field of one chunk rect, or null when no face wall lies within reach of it. */
export const createCliffSkirtField = (world: SkirtWorld, options: SkirtFieldOptions): CliffSkirtField | null => {
  const { overlap, rect } = options;
  const grids = createSkirtGrids(world, rect, overlap + SKIRT_GRID_PAD)
    .filter(grid => createBounds(grid, rect, overlap));
  const bounds = grids.reduce<SdfBounds | null>((joined, grid) => joinBounds(joined, createBounds(grid, rect, overlap)),
    null);
  if (!bounds) return null;
  const seed = deriveSeed(world.seed, "cliff-skirt");
  // the map's default material, else the island's own rock (plan Q19); the renderer picks the material with the
  // player's nation too, the bedding here reads the palette without it
  const rockType = resolveIslandRockType(world, { expeditionTheme: world.expeditionTheme });
  const blocks = createSkirtBlocks(rockType, seed + 3);
  const parts: SkirtParts = {
    blocks, broad: createFacets(seed + 1, 1.4, 1.8), character: createWallCharacter(seed + 6),
    fine: createFacets(seed + 2, 0.5, 1.3), seed
  };
  const footFloor = createFootFloor(world, grids);
  const layers = grids.map((grid, index) => createSkirtLayer(world, grid, parts, (x, z) => {
    const ledge = grids.length > 1 ? findNarrowLedge(grids, index, x, z) : undefined;
    if (!ledge) return 0;
    return smoothstep(LEDGE_LEVEL_WEIGHT[0], LEDGE_LEVEL_WEIGHT[1], ledge.weight) *
      smoothstep(LEDGE_UNDER[0], LEDGE_UNDER[1], ledge.upperBreak);
  }, footFloor));
  const ownerAt = createSpaceOwner(layers);
  const stepAt = (x: number, z: number) => layers[pickNearestStep(grids, x, z)]!;
  const lowestGround = (x: number, z: number) => layers.reduce(
    (lowest, layer) => Math.min(lowest, layer.drawnGround(x, z)), Infinity);
  // nested tiers: the union of the steps' slabs, welded along their seams
  const union = createWeldedUnion(layers);
  const distance: SignedDistance = (x, y, z) => union(x, y, z, false);
  return {
    bounds, breakDistance: (x, z) => {
      const layer = stepAt(x, z);
      return layer.at(layer.grid.signedTop, x, z);
    },
    depthUnderTop: createDepthUnderTop(layers, ownerAt),
    distance, grids, ground: lowestGround,
    heightOnWall: (x, y, z) => ownerAt(x, y, z).heightOnWall(x, y, z),
    lipStep: createLipStep(layers),
    liteSdf: (x, y, z) => union(x, y, z, true) * FIELD_SCALE, rockType,
    sdf: (x, y, z) => distance(x, y, z) * FIELD_SCALE,
    topPoint: (x, z) => stepAt(x, z).topPoint(x, z),
    edgeAt: (x, y, z) => getJointCavity(ownerAt(x, y, z).joints(x, y, z), blocks(x, y, z).edge),
    toneAt: (x, y, z) => dullJointTone(blocks(x, y, z).tone, ownerAt(x, y, z).joints(x, y, z))
  };
};
