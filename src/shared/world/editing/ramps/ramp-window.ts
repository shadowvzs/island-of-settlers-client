import { type CellRegion, expandRegion } from "../../grid-geometry";
import { RAMP_CELL, RAMP_HIDDEN_WALL, type RampParams } from "../../ramps";
import type { WorldData } from "../../world-data";
import { RAMP_SHOULDER } from "./constants";

/**
 * A copy of the ramp layers over a block of cells: ramps are reset and shaped again here first, so a refused edit
 * never touches the world and the editor's ghost reads the same heights the edit would write.
 */
export interface RampWindow {
  /** `cliffWall` of the window's cells. */
  walls: Uint8Array;
  /** `rampCell` of the window's cells. */
  cells: Uint8Array;
  /** `rampDelta` of the window's vertices. */
  delta: Float32Array;
  /** `rampFill` of the window's cells. */
  fill: Uint8Array;
  heights: Float32Array;
  region: CellRegion;
  /** Vertex columns of the window. */
  stride: number;
}

/** The cells a ramp can change: its path's bounds plus its half width and the widest shoulder. */
export const getRampRegion = (world: WorldData, ramp: Pick<RampParams, "path" | "width">): CellRegion => {
  const xs = ramp.path.map(point => point.x), zs = ramp.path.map(point => point.z);
  const bounds = {
    maxX: Math.floor(Math.max(...xs)), maxZ: Math.floor(Math.max(...zs)),
    minX: Math.floor(Math.min(...xs)), minZ: Math.floor(Math.min(...zs))
  };
  return expandRegion(world, bounds, Math.ceil(ramp.width / 2 + RAMP_SHOULDER.maxReach) + 1);
};

/** The window's copy of the world's ramp layers over a region. */
export const createRampWindow = (world: WorldData, region: CellRegion): RampWindow => {
  const stride = region.maxX - region.minX + 2, rows = region.maxZ - region.minZ + 2;
  const columns = stride - 1;
  const window: RampWindow = {
    cells: new Uint8Array(columns * (rows - 1)), delta: new Float32Array(stride * rows),
    fill: new Uint8Array(columns * (rows - 1)), heights: new Float32Array(stride * rows), region, stride,
    walls: new Uint8Array(columns * (rows - 1))
  };
  const worldStride = world.cellsX + 1;
  for (let z = 0; z < rows; z += 1) {
    const from = (region.minZ + z) * worldStride + region.minX;
    window.heights.set(world.heights.subarray(from, from + stride), z * stride);
    if (world.rampDelta) window.delta.set(world.rampDelta.subarray(from, from + stride), z * stride);
  }
  for (let z = 0; z < rows - 1; z += 1) {
    const from = (region.minZ + z) * world.cellsX + region.minX;
    if (world.rampCell) window.cells.set(world.rampCell.subarray(from, from + columns), z * columns);
    if (world.rampFill) window.fill.set(world.rampFill.subarray(from, from + columns), z * columns);
    if (world.cliffWall) window.walls.set(world.cliffWall.subarray(from, from + columns), z * columns);
  }
  return window;
};

/** The world vertex of a window vertex. */
export const toWorldVertex = (world: WorldData, window: RampWindow, vertex: number) =>
  (window.region.minZ + Math.floor(vertex / window.stride)) * (world.cellsX + 1) + window.region.minX +
  (vertex % window.stride);

export const toWorldCell = (world: WorldData, window: RampWindow, cell: number) => {
  const columns = window.stride - 1;
  return (window.region.minZ + Math.floor(cell / columns)) * world.cellsX + window.region.minX + (cell % columns);
};

/** Every ramp gone from the window: heights without their deltas, covered walls back. */
export const resetRampWindow = (window: RampWindow) => {
  for (let vertex = 0; vertex < window.heights.length; vertex += 1) {
    window.heights[vertex] = window.heights[vertex]! - window.delta[vertex]!;
    window.delta[vertex] = 0;
  }
  for (let cell = 0; cell < window.cells.length; cell += 1) {
    if (window.walls[cell] === RAMP_HIDDEN_WALL) window.walls[cell] = 1;
    window.cells[cell] = RAMP_CELL.none;
    window.fill[cell] = 0;
  }
};

/** Lowest and highest of a window cell's four corners. */
export const readWindowCorners = (window: RampWindow, cellX: number, cellZ: number) => {
  const corner = cellZ * window.stride + cellX;
  const corners = [corner, corner + 1, corner + window.stride, corner + window.stride + 1]
    .map(vertex => window.heights[vertex]!);
  return { high: Math.max(...corners), low: Math.min(...corners) };
};
