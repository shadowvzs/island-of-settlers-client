import { describe, expect, it } from "vitest";

import { createFormationSolid } from "../src/render-common/formations/formation-recipes";
import { getCellTerrain } from "../src/shared/world/generation/gameplay";
import { createFormationFootprint } from "../src/shared/world/rock-formation-footprint";
import { ARCH_LIMITS } from "../src/shared/world/rock-arch";
import { createFormationParams, type FormationParams } from "../src/shared/world/rock-formations";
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

  it("keeps an arch's gate walkable while the rock beside it blocks", () => {
    const params = createFormationParams("arch", 32, 32, 9001);
    const footprint = createFormationFootprint(flatWorld([params]))!;
    expect(footprint[32 * 64 + 32]).toBe(0);
    const pillar = (params.gateWidth + params.archWidth) / 4;
    expect(footprint[Math.floor(32 + pillar) * 64 + 32]).toBe(1);
    expect(footprint[Math.floor(32 - pillar) * 64 + 32]).toBe(1);
  });

  it("keeps the widest gate walkable under its rounded head", () => {
    const params = { ...createFormationParams("arch", 32, 32, 9001), archWidth: 18, gateHeight: 5, gateWidth: 12 };
    const footprint = createFormationFootprint(flatWorld([params]))!;
    for (const across of [-4, 0, 2, 4]) expect(footprint[Math.floor(32 + across) * 64 + 32]).toBe(0);
    expect(footprint[Math.floor(32 + 7.5) * 64 + 32]).toBe(1);
  });

  /** The gate's centre line from end to end of the passage stays open (passage angle and grid offset). */
  const expectOpenPassage = (params: FormationParams, angle: number, centre: number, label: string) => {
    const footprint = createFormationFootprint(flatWorld([params]))!;
    for (let along = -8; along <= 8; along += 0.25) {
      const x = Math.floor(centre + Math.cos(angle) * along), z = Math.floor(centre + Math.sin(angle) * along);
      expect(footprint[z * 64 + x], `${label} ${along}`).toBe(0);
    }
    return footprint;
  };

  it("keeps the narrowest gate walkable at any angle, grid offset and summit", () => {
    for (const summit of ["irregular", "plateau", "pointed"] as const) {
      for (const [angle, centre] of [[0, 32], [0.4, 32.25], [0.785, 32.5], [1.2, 32]] as const) {
        const params = { ...createFormationParams("arch", centre, centre, 4242), archWidth: 6,
          gateWidth: ARCH_LIMITS.gateWidth.min, passageAngle: angle, summit };
        expectOpenPassage(params, angle, centre, `${summit} ${angle}`);
      }
    }
  });

  it("keeps the lowest gate under a tall rock mass walkable at any angle and grid offset", () => {
    for (const [angle, centre] of [[0, 32], [0.4, 32.25], [0.785, 32.5], [1.2, 32]] as const) {
      const params = { ...createFormationParams("arch", centre, centre, 4242), archThickness: 8, archWidth: 9,
        gateHeight: ARCH_LIMITS.clearance, gateRoundness: 1, gateWidth: ARCH_LIMITS.gateWidth.min, height: 12,
        passageAngle: angle };
      const footprint = expectOpenPassage(params, angle, centre, `${angle}`);
      const side = 3;
      const sideX = Math.floor(centre - Math.sin(angle) * side), sideZ = Math.floor(centre + Math.cos(angle) * side);
      expect(footprint[sideZ * 64 + sideX]).toBe(1);
    }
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

  it("blocks only the neck of a caprock pillar; its overhang stays walkable", () => {
    const params = { ...createFormationParams("pillar", 32, 32, 7), baseRadius: 3.5, crownRadius: 7.5, height: 11,
      middleRadius: 3, satellites: 0, terraces: [] };
    const footprint = createFormationFootprint(flatWorld([params]))!;
    let reach = 0;
    footprint.forEach((blocked, cell) => {
      if (blocked) reach = Math.max(reach, Math.hypot((cell % 64) + 0.5 - 32, Math.floor(cell / 64) + 0.5 - 32));
    });
    expect(footprint[32 * 64 + 32]).toBe(1);
    expect(reach).toBeLessThan(params.baseRadius + 1.6);
  });

  it("is empty without formations", () => {
    expect(createFormationFootprint(flatWorld([]))).toBeUndefined();
  });
});
