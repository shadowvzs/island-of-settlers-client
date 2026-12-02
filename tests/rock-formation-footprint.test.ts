import { describe, expect, it } from "vitest";

import { createFormationSolid } from "../src/render-common/formations/formation-recipes";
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

  it("keeps the passage of the widest arch walkable and blocks its grown pillars", () => {
    const params = { ...createFormationParams("arch", 32, 32, 9001), passageHalfWidth: 6 };
    const footprint = createFormationFootprint(flatWorld([params]))!;
    for (const across of [0, 2, 4, 5]) expect(footprint[Math.floor(32 + across) * 64 + 32]).toBe(0);
    expect(footprint[Math.floor(32 + params.passageHalfWidth * 1.92) * 64 + 32]).toBe(1);
  });

  it("blocks only the neck of a wide mushroom-cap hoodoo; the raised cap overhangs walkable ground", () => {
    const params = { ...createFormationParams("hoodoo", 32, 32, 7), baseRadius: 3.5, capRadius: 7.5, height: 11,
      middleRadius: 4 };
    const footprint = createFormationFootprint(flatWorld([params]))!;
    let reach = 0;
    footprint.forEach((blocked, cell) => {
      if (blocked) reach = Math.max(reach, Math.hypot((cell % 64) + 0.5 - 32, Math.floor(cell / 64) + 0.5 - 32));
    });
    expect(footprint[32 * 64 + 32]).toBe(1);
    expect(reach).toBeLessThan(params.baseRadius + 1.5);
    const solid = createFormationSolid(params, () => 2);
    const capTop = 2 + params.height - 0.6;
    expect(solid.sdf(32 + params.capRadius - 1.5, capTop, 32)).toBeLessThan(0);
    expect(solid.sdf(32 + params.capRadius - 1.5, 2 + 1.2, 32)).toBeGreaterThan(0);
  });

  it("is empty without formations", () => {
    expect(createFormationFootprint(flatWorld([]))).toBeUndefined();
  });
});
