import { describe, expect, it } from "vitest";

import { fitArch } from "../src/app/map-editor/rock-arch-fit";
import { createFormationSolid } from "../src/render-common/formations/formation-recipes";
import { ARCH_LIMITS } from "../src/shared/world/rock-arch";
import { createFormationParams, type FormationParams, type Summit, validRockFormations }
  from "../src/shared/world/rock-formations";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { writeMapFile } from "../src/shared/world/save/map-writer";
import { flatWorld } from "./helpers/cliff-world";

const FOOT = 2;
const ground = () => FOOT;

const archOf = (overrides: Partial<FormationParams>): FormationParams =>
  ({ ...createFormationParams("arch", 0, 0, 4242), ...overrides });

/** Arch cases: [width, height, thickness, gate width, gate height, gate roundness, summit]. */
const CASES: readonly (readonly [number, number, number, number, number, number, Summit])[] = [
  [10, 6, 4, 4, 3, 0.75, "plateau"], [16, 10, 5, 8, 5, 0.75, "irregular"], [6, 4, 2, 3, 2.5, 1, "pointed"],
  [12, 5.5, 4, 6, 4, 0, "plateau"], [30, 9, 10, 12, 2.5, 1, "plateau"], [7, 14, 3, 4, 12.5, 0.5, "irregular"]
];

type ArchCase = typeof CASES[number];
const solidOf = ([archWidth, height, archThickness, gateWidth, gateHeight, gateRoundness, summit]: ArchCase) =>
  createFormationSolid(archOf({ archThickness, archWidth, gateHeight, gateRoundness, gateWidth, height, summit }),
    ground);

describe("arch gate", () => {
  it.each(CASES)("keeps the walking band open through the whole mass (%s wide, %s high)", (...arch) => {
    const solid = solidOf(arch);
    for (let along = -6; along <= 6; along += 0.5) {
      for (const across of [-0.75, 0, 0.75]) {
        for (const above of [0.3, 1.2, 2.4]) {
          // passage angle 0: the passage runs along x, across is z
          expect(solid.sdf(along, FOOT + above, across), `${along} ${across} ${above}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it.each(CASES)("keeps solid rock above the gate and beside it (%s wide, %s high)", (...arch) => {
    const [archWidth, height, , gateWidth, gateHeight, , summit] = arch;
    const solid = solidOf(arch);
    // a plateau keeps its height over the gate; other summits may sag there down to the least rock
    const top = summit === "plateau" ? height - 0.1 : gateHeight + ARCH_LIMITS.rockAbove;
    for (let above = gateHeight + 0.3; above <= top; above += 0.1) {
      expect(solid.sdf(0, FOOT + above, 0), `above ${above}`).toBeLessThan(0);
    }
    // the pillars: the rock either side of the gate, at walking height
    const side = (gateWidth / 2 + archWidth / 2) / 2;
    for (const across of [-side, side]) expect(solid.sdf(0, FOOT + 1.2, across)).toBeLessThan(0);
  });

  it("validates the gate and the rock around it, and round-trips a saved arch", async () => {
    const valid = archOf({ archThickness: 5, archWidth: 16, gateHeight: 5, gateRoundness: 0.4, gateWidth: 8,
      height: 12 });
    expect(validRockFormations([valid], 64, 64)).toBe(true);
    const refused: Partial<FormationParams>[] = [
      { gateHeight: ARCH_LIMITS.clearance - 0.1 }, { gateHeight: 7, height: 8 }, { archWidth: 8, gateWidth: 6 },
      { gateWidth: 2.5 }, { archThickness: 1.5 }, { gateRoundness: 1.2 }, { archWidth: 31 }
    ];
    for (const change of refused) {
      expect(validRockFormations([archOf(change)], 64, 64), JSON.stringify(change)).toBe(false);
    }
    // other kinds carry the arch fields without the arch rules: a low pillar stays valid
    expect(validRockFormations([{ ...createFormationParams("pillar", 0, 0, 1), height: 3 }], 64, 64)).toBe(true);
    const world = flatWorld();
    world.rockFormations = [{ ...valid, x: 20, z: 20 }];
    const input = { animals: [], name: "arch gate", savedAt: 0, source: "test" };
    const loaded = (await readMapFile(await writeMapFile(world, input, { profile: "map" }))).world;
    expect(loaded.rockFormations![0]).toMatchObject({ archWidth: 16, gateHeight: 5, gateWidth: 8, height: 12 });
  });
});

describe("arch fitting (editor)", () => {
  const previous = archOf({ archWidth: 10, gateHeight: 4, gateWidth: 4, height: 8 });

  it("clamps the gate in a lowered or narrowed arch", () => {
    expect(fitArch({ ...previous, height: 5 }, previous))
      .toEqual({ fits: ["gateLowered"], formation: { ...previous, gateHeight: 3.5, height: 5 } });
    expect(fitArch({ ...previous, archWidth: 6 }, previous))
      .toEqual({ fits: ["gateNarrowed"], formation: { ...previous, archWidth: 6, gateWidth: 3 } });
  });

  it("grows the arch around a raised or widened gate, and a new arch around its gate", () => {
    expect(fitArch({ ...previous, gateHeight: 7.2 }, previous))
      .toEqual({ fits: ["archRaised"], formation: { ...previous, gateHeight: 7.2, height: 8.7 } });
    expect(fitArch({ ...previous, gateWidth: 9 }, previous))
      .toEqual({ fits: ["archWidened"], formation: { ...previous, archWidth: 12, gateWidth: 9 } });
    expect(fitArch(archOf({ archWidth: 6, gateHeight: 6, gateWidth: 5, height: 5 })).formation)
      .toMatchObject({ archWidth: 8, height: 7.5 });
  });

  it("leaves fitting arches and other kinds unchanged", () => {
    expect(fitArch(previous, previous)).toEqual({ fits: [], formation: previous });
    const pillar = { ...createFormationParams("pillar", 0, 0, 1), height: 3 };
    expect(fitArch(pillar)).toEqual({ fits: [], formation: pillar });
  });
});
