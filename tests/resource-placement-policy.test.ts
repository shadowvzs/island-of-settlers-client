import { propEntryByCode } from "@shared/catalog";
import { describe, expect, it } from "vitest";

import {
  filterResourceBoulderKinds,
  isPropRandomlyPlaced,
  isResourcePlacementAllowed
} from "../src/shared/world/generation/prop-rules";
import { MATERIAL, PROP } from "../src/shared/world/world-data";

describe("resource-boulder generator policy", () => {
  it("keeps random scatter and the resource guarantee separate in the catalog", () => {
    expect(propEntryByCode(PROP.smallRock)?.prop.generator?.randomPlacement).toBe(false);
    expect(propEntryByCode(PROP.smallRock)?.prop.generator?.resourcePlacement).toBe("none");
    expect(propEntryByCode(PROP.largeRock)?.prop.generator?.resourcePlacement).toBe("rocky");
    expect(isPropRandomlyPlaced(PROP.smallRock)).toBe(false);
    expect(isPropRandomlyPlaced(PROP.largeRock)).toBe(true);
  });

  it("accepts only rock, dirt, gravel and mine ground for a rocky resource policy", () => {
    for (const material of [MATERIAL.rock, MATERIAL.dirt, MATERIAL.gravel, MATERIAL.mine])
      expect(isResourcePlacementAllowed("rocky", material)).toBe(true);
    for (const material of [MATERIAL.grass, MATERIAL.lushGrass, MATERIAL.forestFloor, MATERIAL.sand, MATERIAL.snow])
      expect(isResourcePlacementAllowed("rocky", material)).toBe(false);
    expect(isResourcePlacementAllowed("none", MATERIAL.mine)).toBe(false);
    expect(isResourcePlacementAllowed("any", MATERIAL.grass)).toBe(true);
  });

  it("gates the home boulder kind list by the policy on the sampled ground", () => {
    const kinds = [PROP.largeRock, PROP.smallRock];
    // `smallRock` opts out of resource passes (none); `largeRock` is rocky-ground only.
    expect(filterResourceBoulderKinds(kinds, MATERIAL.grass)).toEqual([]);
    expect(filterResourceBoulderKinds(kinds, MATERIAL.mine)).toEqual([PROP.largeRock]);
    expect(filterResourceBoulderKinds(kinds, MATERIAL.dirt)).toEqual([PROP.largeRock]);

    // The injectable policy proves both the rocky-only and the none rule on the same pass helper.
    const boulders = [PROP.largeRock];
    expect(filterResourceBoulderKinds(boulders, MATERIAL.grass, () => "none")).toEqual([]);
    expect(filterResourceBoulderKinds(boulders, MATERIAL.grass, () => "rocky")).toEqual([]);
    expect(filterResourceBoulderKinds(boulders, MATERIAL.mine, () => "rocky")).toEqual(boulders);
    expect(filterResourceBoulderKinds(boulders, MATERIAL.dirt, () => "rocky")).toEqual(boulders);
    expect(filterResourceBoulderKinds(boulders, MATERIAL.gravel, () => "rocky")).toEqual(boulders);
    expect(filterResourceBoulderKinds(boulders, MATERIAL.rock, () => "rocky")).toEqual(boulders);
  });
});
