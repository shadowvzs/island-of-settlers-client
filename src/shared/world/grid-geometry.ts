import { DMath } from "../math/deterministic-math";
import { CLIFF_LEVEL_HEIGHT } from "./constants";
import { clamp } from "./noise";
import { RAMP_CELL } from "./ramps";

/** Grid size only; generation steps and queries share it. */
export interface GridSize {
  cellsX: number;
  cellsZ: number;
}

export const getVertexCount = ({ cellsX, cellsZ }: GridSize) => (cellsX + 1) * (cellsZ + 1);

export const getCellCount = ({ cellsX, cellsZ }: GridSize) => cellsX * cellsZ;

export const getVertexIndex = (grid: GridSize, vertexX: number, vertexZ: number) =>
  vertexZ * (grid.cellsX + 1) + vertexX;

/** Inclusive cell bounds (an edit's dirty area); empty when min > max. */
export interface CellRegion {
  maxX: number;
  maxZ: number;
  minX: number;
  minZ: number;
}

export const EMPTY_REGION: CellRegion = { maxX: -1, maxZ: -1, minX: 0, minZ: 0 };

export const isRegionEmpty = (region: CellRegion) =>
  region.minX > region.maxX || region.minZ > region.maxZ;

/** The region clamped to the grid's cells. */
/** Whether the cell lies inside the (inclusive) region. */
export const isInRegion = (region: CellRegion, x: number, z: number) =>
  x >= region.minX && x <= region.maxX && z >= region.minZ && z <= region.maxZ;

export const clampRegion = (grid: GridSize, region: CellRegion): CellRegion => ({
  maxX: Math.min(grid.cellsX - 1, region.maxX),
  maxZ: Math.min(grid.cellsZ - 1, region.maxZ),
  minX: Math.max(0, region.minX),
  minZ: Math.max(0, region.minZ)
});

/** Cells within `margin` of the region (clamped to the grid). */
export const expandRegion = (grid: GridSize, region: CellRegion, margin: number) =>
  isRegionEmpty(region)
    ? region
    : clampRegion(grid, {
        maxX: region.maxX + margin,
        maxZ: region.maxZ + margin,
        minX: region.minX - margin,
        minZ: region.minZ - margin
      });

/** The region grown to whole blocks of `size` cells (block aligned, clamped to the grid). */
export const alignRegion = (grid: GridSize, region: CellRegion, size: number) =>
  isRegionEmpty(region)
    ? region
    : clampRegion(grid, {
        maxX: (Math.floor(region.maxX / size) + 1) * size - 1,
        maxZ: (Math.floor(region.maxZ / size) + 1) * size - 1,
        minX: Math.floor(region.minX / size) * size,
        minZ: Math.floor(region.minZ / size) * size
      });

/** Smallest region holding both. */
export const unionRegions = (first: CellRegion, second: CellRegion): CellRegion => {
  if (isRegionEmpty(first)) return second;
  if (isRegionEmpty(second)) return first;
  return {
    maxX: Math.max(first.maxX, second.maxX),
    maxZ: Math.max(first.maxZ, second.maxZ),
    minX: Math.min(first.minX, second.minX),
    minZ: Math.min(first.minZ, second.minZ)
  };
};

/** Bounds of a list of cells (EMPTY_REGION for none). */
export const getCellsRegion = (grid: GridSize, cells: readonly number[]) =>
  cells.reduce<CellRegion>((region, cell) => {
    const x = cell % grid.cellsX;
    const z = Math.floor(cell / grid.cellsX);
    return unionRegions(region, { maxX: x, maxZ: z, minX: x, minZ: z });
  }, EMPTY_REGION);

/** Cells a circle (world units) reaches, clamped to the grid. */
export const getCircleRegion = (grid: GridSize, x: number, z: number, radius: number) =>
  clampRegion(grid, {
    maxX: Math.floor(x + radius),
    maxZ: Math.floor(z + radius),
    minX: Math.floor(x - radius),
    minZ: Math.floor(z - radius)
  });

/** Calls `visit` for every cell of the region, row by row. */
export const forEachRegionCell = (
  grid: GridSize,
  region: CellRegion,
  visit: (cell: number, cellX: number, cellZ: number) => void
) => {
  for (let cellZ = region.minZ; cellZ <= region.maxZ; cellZ += 1) {
    for (let cellX = region.minX; cellX <= region.maxX; cellX += 1) {
      visit(cellZ * grid.cellsX + cellX, cellX, cellZ);
    }
  }
};

/** Vertex value with clamped coordinates (edges repeat). */
export const readVertex = (
  grid: GridSize,
  values: ArrayLike<number>,
  vertexX: number,
  vertexZ: number
) => {
  const x = clamp(vertexX, 0, grid.cellsX);
  const z = clamp(vertexZ, 0, grid.cellsZ);
  return values[z * (grid.cellsX + 1) + x] ?? 0;
};

/** Bilinear sample of a vertex layer at world coordinates. */
export const sampleBilinear = (grid: GridSize, values: ArrayLike<number>, x: number, z: number) => {
  const cx = clamp(x, 0, grid.cellsX - 1e-4);
  const cz = clamp(z, 0, grid.cellsZ - 1e-4);
  const x0 = Math.floor(cx);
  const z0 = Math.floor(cz);
  const fx = cx - x0;
  const fz = cz - z0;
  const stride = grid.cellsX + 1;
  const row = z0 * stride, nextRow = (z0 + 1) * stride;
  const top = (values[row + x0] ?? 0) * (1 - fx) + (values[row + x0 + 1] ?? 0) * fx;
  const bottom = (values[nextRow + x0] ?? 0) * (1 - fx) + (values[nextRow + x0 + 1] ?? 0) * fx;
  return top * (1 - fz) + bottom * fz;
};

/** Central difference slope (rise per cell) at a vertex. */
export const getVertexSlope = (
  grid: GridSize,
  heights: ArrayLike<number>,
  vertexX: number,
  vertexZ: number
) => {
  const dx =
    (readVertex(grid, heights, vertexX + 1, vertexZ) -
      readVertex(grid, heights, vertexX - 1, vertexZ)) /
    2;
  const dz =
    (readVertex(grid, heights, vertexX, vertexZ + 1) -
      readVertex(grid, heights, vertexX, vertexZ - 1)) /
    2;
  return DMath.hypot(dx, dz);
};

/** Largest height difference (world units) between a vertex and its 4-neighbours. */
export const getVertexStepRise = (
  grid: GridSize,
  heights: ArrayLike<number>,
  vertexX: number,
  vertexZ: number
) => {
  const height = readVertex(grid, heights, vertexX, vertexZ);
  return Math.max(
    Math.abs(readVertex(grid, heights, vertexX + 1, vertexZ) - height),
    Math.abs(readVertex(grid, heights, vertexX - 1, vertexZ) - height),
    Math.abs(readVertex(grid, heights, vertexX, vertexZ + 1) - height),
    Math.abs(readVertex(grid, heights, vertexX, vertexZ - 1) - height)
  );
};

/** Calls `visit` for every vertex within `radius` cells of `vertex` (itself excluded). */
export const forEachVertexNear = (
  grid: GridSize,
  vertex: number,
  radius: number,
  visit: (near: number) => void
) => {
  const stride = grid.cellsX + 1;
  const x = vertex % stride;
  const z = Math.floor(vertex / stride);
  const reach = Math.floor(radius);
  const lastX = Math.min(grid.cellsX, x + reach);
  const lastZ = Math.min(grid.cellsZ, z + reach);
  for (let nearZ = Math.max(0, z - reach); nearZ <= lastZ; nearZ += 1) {
    for (let nearX = Math.max(0, x - reach); nearX <= lastX; nearX += 1) {
      const near = nearZ * stride + nearX;
      if (near !== vertex && DMath.hypot(nearX - x, nearZ - z) <= radius) visit(near);
    }
  }
};

const catmullRom = (p0: number, p1: number, p2: number, p3: number, t: number) =>
  p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));

/** Cells around a Cliff brush wall whose smooth surface keeps within its vertex values (no overshoot). */
const CLIFF_FLAT_REACH = 2;

/** A curve value limited to the range of the two vertices it lies between (when `flat`). */
const limitBetween = (value: number, from: number, to: number, flat: boolean) =>
  flat ? clamp(value, Math.min(from, to), Math.max(from, to)) : value;

/** One row of the Catmull-Rom patch: the curve through four vertices along x at `fx`. */
const sampleSmoothRow = (
  grid: GridSize,
  values: ArrayLike<number>,
  x1: number,
  vertexZ: number,
  fx: number,
  flat: boolean
) => {
  const row = Math.min(Math.max(vertexZ, 0), grid.cellsZ) * (grid.cellsX + 1);
  const left = Math.max(0, x1 - 1), right = Math.min(grid.cellsX, x1 + 1),
    farRight = Math.min(grid.cellsX, x1 + 2);
  const near = values[row + x1] ?? 0, next = values[row + right] ?? 0;
  const curve = catmullRom(values[row + left] ?? 0, near, next, values[row + farRight] ?? 0, fx);
  return limitBetween(curve, near, next, flat);
};

type CliffGrid = GridSize & { cliffWall?: Uint8Array; rampCell?: Uint8Array; rampFill?: Uint8Array };

const isRampSurfaceCell = (grid: CliffGrid, cellX: number, cellZ: number) =>
  cellX >= 0 && cellZ >= 0 && cellX < grid.cellsX && cellZ < grid.cellsZ &&
  grid.rampCell?.[cellZ * grid.cellsX + cellX] === RAMP_CELL.surface;

const isBesideRampSurface = (grid: CliffGrid, cellX: number, cellZ: number) =>
  isRampSurfaceCell(grid, cellX - 1, cellZ) || isRampSurfaceCell(grid, cellX + 1, cellZ) ||
  isRampSurfaceCell(grid, cellX, cellZ - 1) || isRampSurfaceCell(grid, cellX, cellZ + 1);

/**
 * Whether a ramp's shoulder cell stands as rock running on from a cliff wall: its corners span a cliff level and no
 * walkable surface borders it (a leg's own side keeps its curve into the ramp). Callers test the bend fill first.
 */
const isWallLikeRampRock = (grid: CliffGrid, values: ArrayLike<number>, cellX: number, cellZ: number) => {
  if (grid.rampCell?.[cellZ * grid.cellsX + cellX] !== RAMP_CELL.shoulder) return false;
  const corner = cellZ * (grid.cellsX + 1) + cellX, below = corner + grid.cellsX + 1;
  const a = values[corner] ?? 0, b = values[corner + 1] ?? 0, c = values[below] ?? 0, d = values[below + 1] ?? 0;
  if (Math.max(a, b, c, d) - Math.min(a, b, c, d) < CLIFF_LEVEL_HEIGHT) return false;
  return !isBesideRampSurface(grid, cellX, cellZ);
};

/** Whether a Cliff brush wall lies within CLIFF_FLAT_REACH cells of a cell (the hot path: one array read a cell). */
const isNearWall = (grid: GridSize, walls: Uint8Array, cellX: number, cellZ: number) => {
  for (let z = Math.max(0, cellZ - CLIFF_FLAT_REACH); z <= Math.min(grid.cellsZ - 1, cellZ + CLIFF_FLAT_REACH); z++) {
    for (let x = Math.max(0, cellX - CLIFF_FLAT_REACH); x <= Math.min(grid.cellsX - 1, cellX + CLIFF_FLAT_REACH); x++) {
      if (walls[z * grid.cellsX + x] === 1) return true;
    }
  }
  return false;
};

/** Whether a bend fill's rock running on from a cliff wall lies within CLIFF_FLAT_REACH cells of a cell. */
const isNearFillRock = (grid: CliffGrid, fill: Uint8Array, values: ArrayLike<number>, cellX: number, cellZ: number) => {
  if (isRampSurfaceCell(grid, cellX, cellZ) || isBesideRampSurface(grid, cellX, cellZ)) return false;
  for (let z = Math.max(0, cellZ - CLIFF_FLAT_REACH); z <= Math.min(grid.cellsZ - 1, cellZ + CLIFF_FLAT_REACH); z++) {
    for (let x = Math.max(0, cellX - CLIFF_FLAT_REACH); x <= Math.min(grid.cellsX - 1, cellX + CLIFF_FLAT_REACH); x++) {
      const cell = z * grid.cellsX + x;
      if (fill[cell] === 1 && !grid.cliffWall?.[cell] && isWallLikeRampRock(grid, values, x, z)) return true;
    }
  }
  return false;
};

/**
 * Whether a Cliff brush wall, or a ramp's rock a bend's fill runs on from one, lies within CLIFF_FLAT_REACH cells of
 * a cell (terrain tiers plan v2; owner 2026-12-02): there the heights keep within their vertices, so a plateau top
 * stays flat to the edge and the foot has no dip. The ramp's walkable surface and the cells along it keep their curve.
 */
const isNearCliffWallCell = (grid: CliffGrid, values: ArrayLike<number>, cellX: number, cellZ: number) => {
  const walls = grid.cliffWall;
  if (!walls) return false;
  if (isNearWall(grid, walls, cellX, cellZ)) return true;
  // no bend fill: no fill rock (no per-cell test in the hot path)
  return grid.rampFill !== undefined && isNearFillRock(grid, grid.rampFill, values, cellX, cellZ);
};

/**
 * Smooth (Catmull-Rom) surface through the vertex values. The renderers draw the terrain on this
 * surface at a finer mesh than the gameplay grid; anything standing on the ground uses it too.
 * Near Cliff brush walls the curve keeps within its vertices (no lip ridge, no foot dip); elsewhere it is unchanged.
 * No array per call: animals sample it every frame.
 */
export const sampleSmooth = (grid: GridSize, values: ArrayLike<number>, x: number, z: number) => {
  const cx = clamp(x, 0, grid.cellsX);
  const cz = clamp(z, 0, grid.cellsZ);
  const x1 = Math.min(Math.floor(cx), grid.cellsX - 1);
  const z1 = Math.min(Math.floor(cz), grid.cellsZ - 1);
  const fx = cx - x1;
  const fz = cz - z1;
  const flat = isNearCliffWallCell(grid, values, x1, z1);
  const near = sampleSmoothRow(grid, values, x1, z1, fx, flat);
  const next = sampleSmoothRow(grid, values, x1, z1 + 1, fx, flat);
  const curve = catmullRom(sampleSmoothRow(grid, values, x1, z1 - 1, fx, flat), near, next,
    sampleSmoothRow(grid, values, x1, z1 + 2, fx, flat), fz);
  return limitBetween(curve, near, next, flat);
};
