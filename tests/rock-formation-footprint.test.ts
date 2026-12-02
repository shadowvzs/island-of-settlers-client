import { describe, expect, it } from "vitest";

import { getCellTerrain } from "../src/shared/world/generation/gameplay";
import { createFormationFootprint } from "../src/shared/world/rock-formation-footprint";
import { createFormationParams } from "../src/shared/world/rock-formations";
import { BLOCKING } from "../src/shared/world/world-data";

const flatWorld = (formations: ReturnType<typeof createFormationParams>[]) => {
  const cellsX = 64, cellsZ = 64;
  return {
    cellsX, cellsZ, heights: new Float32Array((cellsX + 1) * (cellsZ + 1)).fill(2), rockFormations: formations,
    waterDepth: new Float32Array((cellsX + 1) * (cellsZ + 1))
  };
};

describe("rock formation footprint", () => {
  it("blocks the cells a pillar stands on, like a cliff, and nothing far away", () => {
    const world = flatWorld([createFormationParams("pillar", 32, 32, 4101)]);
    const footprint = createFormationFootprint(world)!;
    const at = (x: number, z: number) => footprint[z * world.cellsX + x];
    expect(at(32, 32)).toBe(1);
    expect(at(33, 31)).toBe(1);
    expect(at(5, 5)).toBe(0);
    const blocked = footprint.reduce((sum, value) => sum + value, 0);
    expect(blocked).toBeGreaterThan(12);
    expect(blocked).toBeLessThan(200);
    const inputs = { ...world, formationFootprint: footprint };
    expect(getCellTerrain(world, inputs, 32, 32).blocking).toBe(BLOCKING.cliff);
    expect(getCellTerrain(world, inputs, 5, 5).blocking).toBe(BLOCKING.free);
  });

  it("keeps an arch passage walkable while its pillars block", () => {
    const params = createFormationParams("arch", 32, 32, 9001);
    const footprint = createFormationFootprint(flatWorld([params]))!;
    expect(footprint[32 * 64 + 32]).toBe(0);
    const offset = params.passageHalfWidth * 1.92;
    expect(footprint[Math.floor(32 + offset) * 64 + 32]).toBe(1);
  });

  it("is empty without formations", () => {
    expect(createFormationFootprint(flatWorld([]))).toBeUndefined();
  });
});
