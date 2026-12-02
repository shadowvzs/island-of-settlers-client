import { type GridSize, sampleBilinear, sampleSmooth } from "./grid-geometry";

/** What the relief reads: the heights and the Cliff brush's per-vertex lift (absent: no cliffs). */
export interface ReliefInputs {
  cliffLift?: Float32Array;
  heights: Float32Array;
}

/**
 * Height of a vertex without the Cliff brush's lift (terrain tiers plan v2, 3.3): rules that read
 * absolute altitude (mountain rock, massif, snow, conifers) use it, so a raised top stays ordinary land.
 */
export const getReliefHeight = (inputs: ReliefInputs, vertex: number) =>
  inputs.heights[vertex]! - (inputs.cliffLift?.[vertex] ?? 0);

/** Smooth ground height at a point without the lift (see getReliefHeight). */
export const sampleReliefHeight = (world: GridSize & ReliefInputs, x: number, z: number) => {
  const height = sampleSmooth(world, world.heights, x, z);
  return world.cliffLift ? height - sampleBilinear(world, world.cliffLift, x, z) : height;
};

/** The heights without the lift: the same array when the map has no cliff lift (no copy). */
export const createReliefHeights = (inputs: ReliefInputs): Float32Array => {
  const { cliffLift, heights } = inputs;
  if (!cliffLift) return heights;
  return Float32Array.from(heights, (height, vertex) => height - cliffLift[vertex]!);
};

/** Whether a cell is a cliff wall (the saved mask). */
export const isCliffWallCell = (world: GridSize & { cliffWall?: Uint8Array }, cellX: number, cellZ: number) =>
  world.cliffWall?.[cellZ * world.cellsX + cellX] === 1;

/** Whether a vertex is a corner of a cliff wall cell (Terrain-tab brushes leave those vertices alone). */
export const isCliffWallVertex = (world: GridSize & { cliffWall?: Uint8Array }, x: number, z: number) => {
  if (!world.cliffWall) return false;
  for (let cellZ = z - 1; cellZ <= z; cellZ += 1) {
    if (cellZ < 0 || cellZ >= world.cellsZ) continue;
    for (let cellX = x - 1; cellX <= x; cellX += 1) {
      if (cellX >= 0 && cellX < world.cellsX && isCliffWallCell(world, cellX, cellZ)) return true;
    }
  }
  return false;
};
