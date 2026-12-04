import { type CellRegion, EMPTY_REGION, isRegionEmpty, unionRegions } from "../../grid-geometry";
import type { RampParams } from "../../ramps";
import type { WorldData } from "../../world-data";
import { isLiveSettlementVertex } from "../cliffs/cliff-protection";
import { writeVertexHeight } from "../cliffs/cliff-stroke";
import type { EditRefusal } from "../edit-refusal";
import type { TerrainEditState } from "../terrain/terrain-edit-state";
import { type RampShape, shapeRamp, writeRampShape } from "./ramp-shape";
import {
  createRampWindow, getRampRegion, type RampWindow, resetRampWindow, toWorldCell, toWorldVertex
} from "./ramp-window";

const overlaps = (first: CellRegion, second: CellRegion) =>
  first.minX <= second.maxX && second.minX <= first.maxX && first.minZ <= second.maxZ && second.minZ <= first.maxZ;

/**
 * The ramps of the list that must be shaped again for a change over `dirty` (a ramp added, edited or removed
 * there), with the region they cover: every ramp meeting the region joins, and its region with it.
 */
const collectInvolvedRamps = (world: WorldData, ramps: readonly RampParams[], dirty: CellRegion) => {
  let region = dirty;
  const involved = new Set<RampParams>();
  for (let grown = true; grown;) {
    grown = false;
    for (const ramp of ramps) {
      if (involved.has(ramp)) continue;
      const covers = getRampRegion(world, ramp);
      if (!overlaps(region, covers)) continue;
      involved.add(ramp);
      region = unionRegions(region, covers);
      grown = true;
    }
  }
  return { region, ramps: ramps.filter(ramp => involved.has(ramp)) };
};

/** A ramp list change worked out on a window: the window to write, each ramp's shape, the first refusal. */
export interface RampPlan {
  refusal: EditRefusal | null;
  /** The shape of each shaped ramp, by id (the editor's slope heat map). */
  shapes: Map<number, RampShape>;
  window: RampWindow;
}

/**
 * Every ramp around a change shaped again from the ground without them, in list order, on a window copy
 * (the world is untouched): `before` and `after` are the ramp lists either side of the change. Authored
 * objects on the changed ramps' ground are cleared when it applies (owner Q22); live settlement objects
 * refuse it.
 */
export const planRampChange = (world: WorldData, before: readonly RampParams[],
  after: readonly RampParams[]): RampPlan => {
  const changed = [...before.filter(ramp => !after.includes(ramp)), ...after.filter(ramp => !before.includes(ramp))];
  const dirty = changed.reduce((region, ramp) => unionRegions(region, getRampRegion(world, ramp)), EMPTY_REGION);
  const { region, ramps } = collectInvolvedRamps(world, after, dirty);
  const window = createRampWindow(world, isRegionEmpty(region) ? dirty : region);
  resetRampWindow(window);
  const stride = world.cellsX + 1;
  const isProtected = (vertex: number) =>
    isLiveSettlementVertex(world, vertex % stride, Math.floor(vertex / stride));
  const shapes = new Map<number, RampShape>();
  let refusal: EditRefusal | null = null;
  for (const ramp of ramps) {
    const shape = shapeRamp(world, window, ramp, isProtected);
    shapes.set(ramp.id, shape);
    refusal ??= shape.refusal;
    if (!shape.refusal) writeRampShape(window, shape);
  }
  return { refusal, shapes, window };
};

/**
 * Writes a plan's window into the world (heights with the terrain tool's state, ramp layers, covered
 * walls).
 */
export const writeRampPlan = (world: WorldData, state: TerrainEditState, plan: RampPlan) => {
  const { window } = plan;
  const vertexCount = world.heights.length, cellCount = world.cellsX * world.cellsZ;
  const delta = (world.rampDelta ??= new Float32Array(vertexCount));
  const cells = (world.rampCell ??= new Uint8Array(cellCount));
  let waterChanged = false;
  for (let vertex = 0; vertex < window.heights.length; vertex += 1) {
    const worldVertex = toWorldVertex(world, window, vertex);
    delta[worldVertex] = window.delta[vertex]!;
    if (world.heights[worldVertex] === window.heights[vertex]) continue;
    waterChanged = writeVertexHeight(world, state, worldVertex, window.heights[vertex]!) || waterChanged;
  }
  // the fill layer only once a bend's fill raised a cell (without it the skirt reads no fill)
  const fills = window.fill.includes(1) ? (world.rampFill ??= new Uint8Array(cellCount)) : world.rampFill;
  for (let cell = 0; cell < window.cells.length; cell += 1) {
    const worldCell = toWorldCell(world, window, cell);
    cells[worldCell] = window.cells[cell]!;
    if (fills) fills[worldCell] = window.fill[cell]!;
    if (world.cliffWall) world.cliffWall[worldCell] = window.walls[cell]!;
  }
  return { cells: window.region, waterChanged };
};
