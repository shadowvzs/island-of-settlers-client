import { describe, expect, it } from "vitest";

import { isRampRockCell } from "../src/shared/world/cliff-relief";
import { RAMP_CELL } from "../src/shared/world/ramps";
import { MATERIAL, MATERIAL_COUNT, type WorldData } from "../src/shared/world/world-data";
import { switchbackWorld } from "./helpers/cliff-world";

const isDirt = (world: WorldData, vertex: number) => world.splat[vertex * MATERIAL_COUNT + MATERIAL.dirt] === 255;

const isSurface = (world: WorldData, x: number, z: number) =>
  world.rampCell![z * world.cellsX + x] === RAMP_CELL.surface;

describe("ramp paint (owner 2026-12-04: a retaining wall's top is the ramp's ground)", () => {
  const world = switchbackWorld(), stride = world.cellsX + 1;

  it("paints the top corner of every rock retaining wall cell with the ramp's tile (a bend's landing aside)", () => {
    let rocks = 0;
    for (let cell = 0; cell < world.cellsX * world.cellsZ; cell += 1) {
      if (!isRampRockCell(world, cell) || world.rampFill?.[cell] === 1) continue;
      rocks += 1;
      const corner = Math.floor(cell / world.cellsX) * stride + (cell % world.cellsX);
      const corners = [corner, corner + 1, corner + stride, corner + stride + 1];
      const top = corners.reduce((best, vertex) => world.heights[vertex]! > world.heights[best]! ? vertex : best);
      expect(isDirt(world, top), `rock cell ${cell}`).toBe(true);
    }
    expect(rocks).toBeGreaterThan(20);
  });

  it("keeps the ground's tile on a bend's landing, its edge's lip too (only the surface takes the ramp's tile)", () => {
    const isLandingCell = (x: number, z: number) => world.rampFill?.[z * world.cellsX + x] === 1;
    let landing = 0;
    const painted: string[] = [];
    for (let z = 1; z < world.cellsZ; z += 1) for (let x = 1; x < world.cellsX; x += 1) {
      // a vertex whose four cells all lie on the landing (no surface or other ramp cell paints it)
      const cells = [[x - 1, z - 1], [x, z - 1], [x - 1, z], [x, z]] as const;
      if (!cells.every(([cellX, cellZ]) => isLandingCell(cellX, cellZ))) continue;
      landing += 1;
      if (isDirt(world, z * stride + x)) painted.push(`${x},${z}`);
    }
    expect(landing).toBeGreaterThan(20);
    expect(painted).toEqual([]);
  });

  it("leaves no line of the ground's tile in a two-cell strip between two legs", () => {
    const unpainted: string[] = [];
    for (let z = 1; z < world.cellsZ - 1; z += 1) for (let x = 1; x < world.cellsX - 3; x += 1) {
      // surface, two strip cells, surface: the strip's inner vertex column (no surface cell's corner)
      const isStrip = isSurface(world, x - 1, z) && !isSurface(world, x, z) && !isSurface(world, x + 1, z) &&
        isSurface(world, x + 2, z);
      const vertex = z * stride + x + 1;
      if (isStrip && (!isDirt(world, vertex) || !isDirt(world, vertex + stride))) unpainted.push(`${x + 1},${z}`);
    }
    expect(unpainted).toEqual([]);
  });
});
