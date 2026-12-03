import { DMath } from "../../../math/deterministic-math";
import { CLIFF_LEVEL_HEIGHT } from "../../constants";
import { type CellRegion, EMPTY_REGION, getCircleRegion, unionRegions } from "../../grid-geometry";
import { createSimplexNoise, type Noise2 } from "../../noise";
import type { WorldData } from "../../world-data";
import type { EditRefusal } from "../edit-refusal";
import {
  applyTerrainBrush, bakeTouchedStamps, terrainBrushBounds, type TerrainBrushStroke
} from "../terrain/terrain-brush";
import type { TerrainEditState } from "../terrain/terrain-edit-state";
import { createCliffProtectedVertices, isCliffStrokeProtectedVertex } from "./cliff-protection";
import {
  CLIFF_EDGE_NOISE, CLIFF_MODES, CLIFF_SEA_CLEARANCE, CLIFF_SHORE_HEIGHT, type CLIFF_STYLES, LIFT_EPSILON,
  MAX_CLIFF_TOP_HEIGHT, RAISE_BRUSH_STEP, WATER_DEPTH_EPSILON
} from "./constants";

export type CliffMode = typeof CLIFF_MODES[number];
export type CliffStyle = typeof CLIFF_STYLES[number];

/** One stroke's Cliff brush settings (the panel fields, read at the press). */
export interface CliffBrushSettings {
  /** Sheer: whole levels (signed, never 0); its sign is also the Auto direction. */
  levels: number;
  mode: CliffMode;
  radius: number;
  /** Edge roughness 0..1 of the Sheer outline. */
  roughness: number;
  seed: number;
  /** Auto: height per dab at the dab's centre. */
  strength: number;
  /** How the stroke's walls look (cliff face or boulder band). */
  style: CliffStyle;
}

/** What one dab changed (the terrain batch refreshes these cells). */
export interface CliffDabResult {
  cells: CellRegion;
  mineChanged: boolean;
  removed: number[];
  waterChanged: boolean;
}

interface GroundPoint {
  x: number;
  z: number;
}

/**
 * One Cliff brush stroke (press to release): the vertices it changed, the cells it touched and the first
 * refusal. Sheer dabs never stack: a vertex is lifted once per stroke.
 */
export interface CliffStroke {
  changed: Set<number>;
  noise: Noise2;
  /** Each changed vertex's height at the stroke's start (a refused wall cell goes back to it on release). */
  origin: Map<number, number>;
  protectedVertices: ReadonlySet<number>;
  refusal: EditRefusal | null;
  region: CellRegion;
  settings: CliffBrushSettings;
}

const createNoChange = (): CliffDabResult =>
  ({ cells: EMPTY_REGION, mineChanged: false, removed: [], waterChanged: false });

export const createCliffStroke = (world: WorldData, settings: CliffBrushSettings): CliffStroke => ({
  changed: new Set(),
  noise: createSimplexNoise(settings.seed),
  origin: new Map(),
  protectedVertices: createCliffProtectedVertices(world),
  refusal: null,
  region: EMPTY_REGION,
  settings
});

/** Notes a vertex the stroke changes, with its height at the stroke's start (the first time only). */
const noteChanged = (stroke: CliffStroke, vertex: number, startHeight: number) => {
  if (!stroke.origin.has(vertex)) stroke.origin.set(vertex, startHeight);
  stroke.changed.add(vertex);
};

/** A seeded, roughened dab outline: the Sheer dab's and the raised terrain remover's. */
export interface CliffOutline {
  noise: Noise2;
  settings: Pick<CliffBrushSettings, "radius" | "roughness">;
}

/** Outer reach of a Sheer dab (its widest perturbed radius). */
export const getSheerReach = (settings: CliffOutline["settings"]) =>
  settings.radius * (1 + settings.roughness * CLIFF_EDGE_NOISE.amplitude);

/** The Auto dab as an ordinary raise/lower brush (the existing raise brush code). */
const toAutoBrush = (settings: CliffBrushSettings, point: GroundPoint): TerrainBrushStroke => {
  const lowers = settings.levels < 0;
  return {
    mode: lowers ? "lower" : "raise",
    protectCoast: lowers,
    radius: settings.radius,
    strength: settings.strength / RAISE_BRUSH_STEP,
    x: point.x,
    z: point.z
  };
};

/** The cells a dab may change before it runs (the editor captures their history first). */
export const getCliffDabRegion = (world: WorldData, settings: CliffBrushSettings, point: GroundPoint) => {
  if (settings.mode === "auto") return terrainBrushBounds(world, toAutoBrush(settings, point)).cells;
  return getCircleRegion(world, point.x, point.z, getSheerReach(settings) + 1);
};

/** Whether the vertex lies inside the dab's seeded, roughened outline. */
export const isInsideSheerDab = (stroke: CliffOutline, point: GroundPoint, x: number, z: number) => {
  const { radius, roughness } = stroke.settings;
  const wobble = stroke.noise(x * CLIFF_EDGE_NOISE.frequency, z * CLIFF_EDGE_NOISE.frequency);
  const reach = radius * (1 + roughness * CLIFF_EDGE_NOISE.amplitude * wobble);
  return DMath.hypot(x - point.x, z - point.z) <= reach;
};

/** Vertices the dab lifts for the first time in this stroke; protected ones refuse instead. */
const listFreshSheerVertices = (world: WorldData, stroke: CliffStroke, point: GroundPoint, cells: CellRegion) => {
  const fresh: number[] = [];
  const stride = world.cellsX + 1;
  for (let z = cells.minZ; z <= cells.maxZ + 1; z += 1) {
    for (let x = cells.minX; x <= cells.maxX + 1; x += 1) {
      const vertex = z * stride + x;
      if (stroke.changed.has(vertex) || !isInsideSheerDab(stroke, point, x, z)) continue;
      if (isCliffStrokeProtectedVertex(world, stroke.protectedVertices, x, z)) {
        stroke.refusal ??= "blocked";
        continue;
      }
      fresh.push(vertex);
    }
  }
  return fresh;
};

/** Writes a vertex height with the terrain tool's base, stamp arrays and water depth in sync (as brushes do). */
export const writeVertexHeight = (world: WorldData, state: TerrainEditState, vertex: number, height: number) => {
  world.heights[vertex] = height;
  state.base!.heights[vertex] = height;
  state.rise![vertex] = 0;
  state.ring![vertex] = 0;
  state.lake![vertex] = 0;
  const depth = Math.max(0, world.waterSurface[vertex]! - height);
  const changed = Math.abs(world.waterDepth[vertex]! - depth) > WATER_DEPTH_EPSILON;
  world.waterDepth[vertex] = depth;
  return changed;
};

/** A raised height kept at the cliff top cap (the stroke notes the refusal once). */
const capCliffHeight = (stroke: CliffStroke, height: number) => {
  if (height <= MAX_CLIFF_TOP_HEIGHT) return height;
  stroke.refusal ??= "tooHigh";
  return MAX_CLIFF_TOP_HEIGHT;
};

const ensureLift = (world: WorldData) => (world.cliffLift ??= new Float32Array(world.heights.length));

/**
 * Moves a vertex by the stroke's level step (a raise stops at the cliff top cap) and records the step in its lift.
 * Returns whether water changed.
 */
export const stepStrokeVertex = (world: WorldData, state: TerrainEditState, stroke: CliffStroke, vertex: number) => {
  const step = stroke.settings.levels * CLIFF_LEVEL_HEIGHT;
  const height = world.heights[vertex]!;
  const raised = step > 0 ? Math.max(height, capCliffHeight(stroke, height + step)) : height + step;
  const lift = ensureLift(world);
  lift[vertex] = lift[vertex]! + raised - height;
  noteChanged(stroke, vertex, height);
  return writeVertexHeight(world, state, vertex, raised);
};

/**
 * Moves a vertex the ledge rule settles (a lower tier's one-vertex tip, a pocket between two upper walls) to
 * `height`; its lift follows the move. Returns whether water changed.
 */
export const moveStrokeVertex = (world: WorldData, state: TerrainEditState, stroke: CliffStroke, vertex: number,
  height: number) => {
  const lift = ensureLift(world), start = world.heights[vertex]!;
  const remaining = lift[vertex]! - (start - height);
  lift[vertex] = Math.abs(remaining) <= LIFT_EPSILON ? 0 : remaining;
  noteChanged(stroke, vertex, start);
  return writeVertexHeight(world, state, vertex, height);
};

/**
 * A Sheer dab: every vertex inside the roughened outline not yet lifted in this stroke moves by the level step
 * from its height at the stroke's start, and its lift records the step. Lowering below sea level is refused.
 */
const applySheerDab = (world: WorldData, state: TerrainEditState, stroke: CliffStroke, point: GroundPoint) => {
  const cells = getCliffDabRegion(world, stroke.settings, point);
  const fresh = listFreshSheerVertices(world, stroke, point, cells);
  const step = stroke.settings.levels * CLIFF_LEVEL_HEIGHT;
  const floor = world.seaLevel + CLIFF_SEA_CLEARANCE;
  if (step < 0 && fresh.some(vertex => world.heights[vertex]! + step < floor)) {
    stroke.refusal ??= "belowSea";
    return createNoChange();
  }
  if (fresh.length === 0) return createNoChange();
  const stride = world.cellsX + 1;
  const freshSet = new Set(fresh);
  bakeTouchedStamps(world, state, { radius: getSheerReach(stroke.settings), x: point.x, z: point.z },
    (x, z) => freshSet.has(z * stride + x));
  let waterChanged = false;
  for (const vertex of fresh) waterChanged = stepStrokeVertex(world, state, stroke, vertex) || waterChanged;
  return { cells, mineChanged: false, removed: [], waterChanged };
};

/** Heights of a region's vertices (to measure what the Auto dab changed). */
const copyRegionHeights = (world: WorldData, cells: CellRegion) => {
  const stride = world.cellsX + 1, width = cells.maxX - cells.minX + 2;
  const copy = new Float32Array(width * (cells.maxZ - cells.minZ + 2));
  for (let z = cells.minZ; z <= cells.maxZ + 1; z += 1) {
    copy.set(world.heights.subarray(z * stride + cells.minX, z * stride + cells.maxX + 2), (z - cells.minZ) * width);
  }
  return copy;
};

/**
 * The Auto dab's height change goes into the lift, so tops stay ordinary land for the altitude rules; heights the dab
 * raised over the cliff top cap go back to it (the brush's own bookkeeping keeps the capped height).
 */
const addAutoLift = (world: WorldData, state: TerrainEditState, stroke: CliffStroke, cells: CellRegion,
  before: Float32Array) => {
  const lift = ensureLift(world);
  const stride = world.cellsX + 1, width = cells.maxX - cells.minX + 2;
  for (let z = cells.minZ; z <= cells.maxZ + 1; z += 1) {
    for (let x = cells.minX; x <= cells.maxX + 1; x += 1) {
      const vertex = z * stride + x;
      const previous = before[(z - cells.minZ) * width + x - cells.minX]!;
      if (world.heights[vertex]! > previous) {
        const capped = capCliffHeight(stroke, world.heights[vertex]!);
        if (capped !== world.heights[vertex]) writeVertexHeight(world, state, vertex, Math.max(previous, capped));
      }
      const delta = world.heights[vertex]! - previous;
      if (delta === 0) continue;
      lift[vertex] = lift[vertex]! + delta;
      noteChanged(stroke, vertex, previous);
    }
  }
};

/** Notes Auto refusals: protected objects under the dab, a lowering dab at the coast (Q3). */
const noteAutoRefusal = (world: WorldData, stroke: CliffStroke, point: GroundPoint, cells: CellRegion) => {
  const centre = Math.round(point.z) * (world.cellsX + 1) + Math.round(point.x);
  if (stroke.settings.levels < 0 && world.heights[centre]! <= world.seaLevel + CLIFF_SHORE_HEIGHT.coast) {
    stroke.refusal ??= "belowSea";
  }
  for (let z = cells.minZ; z <= cells.maxZ + 1 && !stroke.refusal; z += 1) {
    for (let x = cells.minX; x <= cells.maxX + 1; x += 1) {
      if (DMath.hypot(x - point.x, z - point.z) >= stroke.settings.radius) continue;
      if (isCliffStrokeProtectedVertex(world, stroke.protectedVertices, x, z)) { stroke.refusal = "blocked"; break; }
    }
  }
};

/** An Auto dab: the existing soft raise/lower brush around protected vertices; walls follow on release. */
const applyAutoDab = (world: WorldData, state: TerrainEditState, stroke: CliffStroke, point: GroundPoint) => {
  const brush = toAutoBrush(stroke.settings, point);
  const { cells } = terrainBrushBounds(world, brush);
  noteAutoRefusal(world, stroke, point, cells);
  const before = copyRegionHeights(world, cells);
  const result = applyTerrainBrush(world, state, brush,
    (x, z) => !isCliffStrokeProtectedVertex(world, stroke.protectedVertices, x, z));
  addAutoLift(world, state, stroke, cells, before);
  return result;
};

/**
 * One dab of the stroke (the terrain tool runs it inside its batch, after the terrain tool's base is captured):
 * Sheer lifts the roughened outline by whole levels, Auto softly raises or lowers. The stroke's region grows.
 */
export const applyCliffDab = (world: WorldData, state: TerrainEditState, stroke: CliffStroke,
  point: GroundPoint): CliffDabResult => {
  const result = stroke.settings.mode === "sheer"
    ? applySheerDab(world, state, stroke, point)
    : applyAutoDab(world, state, stroke, point);
  stroke.region = unionRegions(stroke.region, result.cells);
  return result;
};
