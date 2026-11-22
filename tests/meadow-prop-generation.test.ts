import { propEntryByCode } from "@shared/catalog";
import { describe, expect, it } from "vitest";

import { getThemeParameters } from "../src/shared/world/generation/island-themes";
import { chooseMeadowProp, NONE, type PropSample } from "../src/shared/world/generation/prop-rules";
import { PROP } from "../src/shared/world/world-data";

/** Open meadow with no competing cover rolls: the small-rock roll is the only one left. */
const sample: PropSample = {
  cluster: -1,
  coast: 14,
  curvature: 0,
  depth: 0,
  exposure: 0,
  forest: 0,
  forestSlopeX: 0,
  forestSlopeZ: 0,
  grain: -1,
  grove: 0,
  heatLoad: 0.5,
  height: 1.6,
  moisture: 1,
  mountainDistance: 30,
  patches: 1,
  plateau: 0,
  riverDistance: 20,
  rock: 0,
  rockSkin: 0,
  sand: 0,
  seaDistance: 40,
  slope: 0,
  species: 0,
  stand: 0,
  surfaceSlope: 0,
  trunkDistance: 2,
  vegetation: { ...getThemeParameters("meadow").vegetation, flowers: 0, tufts: 0 }
};

describe("meadow prop generation", () => {
  it("keeps small rocks out of random meadow placement", () => {
    expect(propEntryByCode(PROP.smallRock)?.prop.generator?.randomPlacement).toBe(false);
    expect(chooseMeadowProp(sample, () => 0.985)).toBe(NONE);
  });
});
