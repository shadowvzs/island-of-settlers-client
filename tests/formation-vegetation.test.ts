import { describe, expect, it } from "vitest";

import { placeFormationVegetation } from "../src/render-common/formations/formation-vegetation";
import { getMeshKind } from "../src/render-common/props/prop-meshes";
import { createFormationParams, hasCrownTile } from "../src/shared/world/rock-formations";
import { PROP } from "../src/shared/world/world-data";

const ground = () => 2;

describe("formation crown vegetation", () => {
  it("puts render-only grass, plants and the asked trees on the crown, above the ground", () => {
    const formation = { ...createFormationParams("butte", 30, 30, 6311), crownTrees: 3 };
    const raw = placeFormationVegetation(formation, ground);
    expect(raw.length).toBeGreaterThan(30);
    expect(raw.every((instance) => instance.sourceIndex === -1)).toBe(true);
    const treeKinds = new Set<number>([PROP.coniferTree, PROP.birchTree]);
    const trees = raw.filter((instance) => treeKinds.has(getMeshKind(instance.meshId)));
    expect(trees).toHaveLength(3);
    expect(raw.every((instance) => instance.y > ground() + formation.height * 0.5)).toBe(true);
  });

  it("lays no tiles or plants on a pillar crown of 1 or less (the saved tile stays)", () => {
    const formation = { ...createFormationParams("pillar", 30, 30, 4101), crownRadius: 1, crownTile: "grass" as const,
      crownTrees: 2 };
    expect(hasCrownTile(formation)).toBe(false);
    expect(placeFormationVegetation(formation, ground)).toHaveLength(0);
    expect(hasCrownTile({ ...formation, crownRadius: 1.2 })).toBe(true);
  });

  it("leaves a bare rocky crown empty and is deterministic", () => {
    const rocky = { ...createFormationParams("pillar", 30, 30, 4101), crownTile: "none" as const };
    expect(placeFormationVegetation(rocky, ground)).toHaveLength(0);
    const formation = createFormationParams("pillar", 30, 30, 4101);
    expect(placeFormationVegetation(formation, ground)).toEqual(placeFormationVegetation(formation, ground));
  });
});
