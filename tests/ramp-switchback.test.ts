import { describe, expect, it } from "vitest";

import { isRampRockCell } from "../src/shared/world/cliff-relief";
import { RAMP_CELL } from "../src/shared/world/ramps";
import type { WorldData } from "../src/shared/world/world-data";
import { switchbackWorld } from "./helpers/cliff-world";

/** Most an earth cell between two legs may rise across its corners (graded, not a step past a rock wall's end). */
const DIVIDER_RISE = 0.65;

const isSurface = (world: WorldData, x: number, z: number) =>
  world.rampCell![z * world.cellsX + x] === RAMP_CELL.surface;

/** Whether surface lies within two cells on both sides of a cell, along x or along z. */
const isBetweenLegs = (world: WorldData, x: number, z: number) =>
  ((isSurface(world, x - 1, z) || isSurface(world, x - 2, z)) &&
    (isSurface(world, x + 1, z) || isSurface(world, x + 2, z))) ||
  ((isSurface(world, x, z - 1) || isSurface(world, x, z - 2)) &&
    (isSurface(world, x, z + 1) || isSurface(world, x, z + 2)));

describe("switchback legs (owner 2026-12-04: no earth step or ridge past a retaining wall's end)", () => {
  it("grades the earth between two legs where their step is too small for rock", () => {
    const world = switchbackWorld(), stride = world.cellsX + 1, steep: string[] = [];
    for (let z = 2; z < world.cellsZ - 2; z += 1) for (let x = 2; x < world.cellsX - 2; x += 1) {
      const cell = z * world.cellsX + x;
      if (world.rampCell![cell] !== RAMP_CELL.shoulder || isRampRockCell(world, cell)) continue;
      if (world.cliffWall![cell] || !isBetweenLegs(world, x, z)) continue;
      const corner = z * stride + x;
      const heights = [corner, corner + 1, corner + stride, corner + stride + 1].map(vertex => world.heights[vertex]!);
      const rise = Math.max(...heights) - Math.min(...heights);
      if (rise > DIVIDER_RISE) steep.push(`${x},${z}:${rise.toFixed(2)}`);
    }
    expect(steep).toEqual([]);
  });
});
