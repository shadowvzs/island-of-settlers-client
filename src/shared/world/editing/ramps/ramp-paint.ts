import { isRampRockCell } from "../../cliff-relief";
import { GROUND_VARIANT_COUNT } from "../../ground-variants";
import { RAMP_CELL, type RampParams } from "../../ramps";
import { MATERIAL_COUNT, type WorldData } from "../../world-data";
import type { RampPlan } from "./ramp-apply";
import { toWorldCell, toWorldVertex } from "./ramp-window";

/** Paints one vertex fully with a material and clears the variant paint over it (the tile reads as chosen). */
const paintVertex = (world: WorldData, vertex: number, material: number) => {
  const splat = world.splat, offset = vertex * MATERIAL_COUNT;
  splat.fill(0, offset, offset + MATERIAL_COUNT);
  splat[offset + material] = 255;
  world.groundVariants?.fill(0, vertex * GROUND_VARIANT_COUNT, (vertex + 1) * GROUND_VARIANT_COUNT);
};

const isSurfaceCell = (world: WorldData, x: number, z: number) => x >= 0 && z >= 0 && x < world.cellsX &&
  z < world.cellsZ && world.rampCell?.[z * world.cellsX + x] === RAMP_CELL.surface;

/**
 * Whether surface lies within two cells of a vertex on both its sides, along x or along z: a narrow shoulder strip
 * between two legs (a switchback's divider past its rock retaining wall's end), whose inner vertices no surface corner
 * paints, would draw a thin line of the ground's tile across the ramp.
 */
const isDividerVertex = (world: WorldData, x: number, z: number) => {
  const hasSurfaceX = (from: number) => [from, from + 1].some(cellX =>
    isSurfaceCell(world, cellX, z - 1) || isSurfaceCell(world, cellX, z));
  const hasSurfaceZ = (from: number) => [from, from + 1].some(cellZ =>
    isSurfaceCell(world, x - 1, cellZ) || isSurfaceCell(world, x, cellZ));
  return (hasSurfaceX(x - 2) && hasSurfaceX(x)) || (hasSurfaceZ(z - 2) && hasSurfaceZ(z));
};

const NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const;

/** Whether a shoulder cell joins a ramp's surface to its rock retaining wall (both lie beside it). */
const isRockSeamCell = (world: WorldData, cell: number) => {
  const x = cell % world.cellsX, z = Math.floor(cell / world.cellsX);
  const around = NEIGHBOURS.map(([dx, dz]) => [x + dx, z + dz] as const)
    .filter(([nextX, nextZ]) => nextX >= 0 && nextZ >= 0 && nextX < world.cellsX && nextZ < world.cellsZ)
    .map(([nextX, nextZ]) => nextZ * world.cellsX + nextX);
  return !isRampRockCell(world, cell) && around.some(next => isRampRockCell(world, next)) &&
    around.some(next => world.rampCell?.[next] === RAMP_CELL.surface);
};

/**
 * Which corners of a ramp cell take the ramp's tile whole: every corner of a surface cell and of the shoulder cell
 * joining it to a rock retaining wall; the upper corners of a rock retaining wall's cell, its top and lip (owner
 * 2026-12-04: the ramp's ground, no grass crown; its foot keeps the ground beside it); none of an earth shoulder's,
 * nor of a cell a bend's fill raised (the landing keeps the ground's tile up to its edge's lip).
 */
const readTopTest = (world: WorldData, vertices: readonly number[], kind: number, cell: number) => {
  if (kind === RAMP_CELL.surface) return () => true;
  if (world.rampFill?.[cell] === 1) return () => false;
  if (isRockSeamCell(world, cell)) return () => true;
  if (!isRampRockCell(world, cell)) return () => false;
  const levels = vertices.map(vertex => world.heights[vertex]!);
  const middle = (Math.max(...levels) + Math.min(...levels)) / 2;
  return (vertex: number) => world.heights[vertex]! > middle;
};

/**
 * Paints every shaped ramp's surface with its tile (plan R3): the corners of its surface cells take the material
 * fully, so the splat blend across the first shoulder cell fades it into the ground beside it. Part of the ramp's
 * undo step; a removed ramp leaves its paint, as the ground paint tool does.
 */
export const paintRampSurfaces = (world: WorldData, plan: RampPlan, ramps: readonly RampParams[]) => {
  const { stride } = plan.window, columns = stride - 1, vertexRow = world.cellsX + 1;
  for (const ramp of ramps) {
    const shape = plan.shapes.get(ramp.id);
    if (!shape || shape.refusal) continue;
    for (const [cell, kind] of shape.cells) {
      const corner = Math.floor(cell / columns) * stride + (cell % columns);
      const vertices = [corner, corner + 1, corner + stride, corner + stride + 1]
        .map(vertex => toWorldVertex(world, plan.window, vertex));
      const isTop = readTopTest(world, vertices, kind, toWorldCell(world, plan.window, cell));
      for (const vertex of vertices) {
        const isDivider = isDividerVertex(world, vertex % vertexRow, Math.floor(vertex / vertexRow));
        if (isTop(vertex) || isDivider) paintVertex(world, vertex, ramp.tile);
      }
    }
  }
};
