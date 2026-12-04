import { type CellRegion, EMPTY_REGION } from "../../grid-geometry";
import { MATERIAL_COUNT, type WorldData } from "../../world-data";

/** The window's layers a ramp change may write, copied before it does (heights, paint, ramp cells and fill, walls). */
export interface RampWindowSnapshot {
  fill: Uint8Array;
  heights: Float32Array;
  rampCell: Uint8Array;
  region: CellRegion;
  splat: Uint8Array;
  walls: Uint8Array;
}

const forEachVertex = (world: WorldData, region: CellRegion, visit: (vertex: number, index: number) => void) => {
  const stride = world.cellsX + 1;
  let index = 0;
  for (let z = region.minZ; z <= region.maxZ + 1; z += 1) {
    for (let x = region.minX; x <= region.maxX + 1; x += 1) visit(z * stride + x, index++);
  }
};

const forEachCell = (world: WorldData, region: CellRegion, visit: (cell: number, index: number) => void) => {
  let index = 0;
  for (let z = region.minZ; z <= region.maxZ; z += 1) {
    for (let x = region.minX; x <= region.maxX; x += 1) visit(z * world.cellsX + x, index++);
  }
};

const countVertices = (region: CellRegion) => (region.maxX - region.minX + 2) * (region.maxZ - region.minZ + 2);
const countCells = (region: CellRegion) => (region.maxX - region.minX + 1) * (region.maxZ - region.minZ + 1);

/** Copies the layers of the window's cells (and their corners) a ramp change writes. */
export const snapshotRampWindow = (world: WorldData, region: CellRegion): RampWindowSnapshot => {
  const heights = new Float32Array(countVertices(region)), splat = new Uint8Array(heights.length * MATERIAL_COUNT);
  const rampCell = new Uint8Array(countCells(region)), walls = new Uint8Array(rampCell.length);
  const fill = new Uint8Array(rampCell.length);
  forEachVertex(world, region, (vertex, index) => {
    heights[index] = world.heights[vertex]!;
    splat.set(world.splat.subarray(vertex * MATERIAL_COUNT, (vertex + 1) * MATERIAL_COUNT), index * MATERIAL_COUNT);
  });
  forEachCell(world, region, (cell, index) => {
    rampCell[index] = world.rampCell?.[cell] ?? 0;
    fill[index] = world.rampFill?.[cell] ?? 0;
    walls[index] = world.cliffWall?.[cell] ?? 0;
  });
  return { fill, heights, rampCell, region, splat, walls };
};

const growRegion = (region: CellRegion, x: number, z: number): CellRegion => ({
  maxX: Math.max(region.maxX, x), maxZ: Math.max(region.maxZ, z),
  minX: region.maxX < region.minX ? x : Math.min(region.minX, x),
  minZ: region.maxZ < region.minZ ? z : Math.min(region.minZ, z)
});

const isSplatChanged = (world: WorldData, snapshot: RampWindowSnapshot, vertex: number, index: number) => {
  for (let material = 0; material < MATERIAL_COUNT; material += 1) {
    if (world.splat[vertex * MATERIAL_COUNT + material] !== snapshot.splat[index * MATERIAL_COUNT + material]) {
      return true;
    }
  }
  return false;
};

/**
 * The cells the change actually touched (a corner moved or repainted, a ramp cell or wall changed): the chunks,
 * skirts and derived layers to rebuild, usually much less than the whole window. EMPTY_REGION when nothing did.
 */
export const findRampChangeRegion = (world: WorldData, snapshot: RampWindowSnapshot): CellRegion => {
  const { region } = snapshot, columns = region.maxX - region.minX + 2;
  let changed = EMPTY_REGION;
  forEachVertex(world, region, (vertex, index) => {
    if (world.heights[vertex] === snapshot.heights[index] && !isSplatChanged(world, snapshot, vertex, index)) return;
    const x = region.minX + (index % columns), z = region.minZ + Math.floor(index / columns);
    changed = growRegion(changed, Math.min(region.maxX, x), Math.min(region.maxZ, z));
    changed = growRegion(changed, Math.max(region.minX, x - 1), Math.max(region.minZ, z - 1));
  });
  const cellColumns = columns - 1;
  forEachCell(world, region, (cell, index) => {
    const sameCell = (world.rampCell?.[cell] ?? 0) === snapshot.rampCell[index] &&
      (world.rampFill?.[cell] ?? 0) === snapshot.fill[index];
    if (sameCell && (world.cliffWall?.[cell] ?? 0) === snapshot.walls[index]) return;
    changed = growRegion(changed, region.minX + (index % cellColumns), region.minZ + Math.floor(index / cellColumns));
  });
  return changed;
};
