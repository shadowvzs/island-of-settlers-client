import { describe, expect, it } from "vitest";

import { getThemeParameters } from "../src/shared/world/generation/island-themes";
import {
  chooseShoreProp,
  chooseUndergrowth,
  getTaroWeight,
  type PropSample
} from "../src/shared/world/generation/prop-rules";
import { createRandom } from "../src/shared/world/rng";
import { PROP } from "../src/shared/world/world-data";

/** A moist river bank spot in the river shrub band (about three cells from the river). */
const BANK: PropSample = {
  cluster: 0.6,
  coast: 3,
  curvature: 0,
  depth: 0,
  exposure: 0,
  forest: 0,
  forestSlopeX: 0,
  forestSlopeZ: 0,
  grain: 0.4,
  grove: 0,
  heatLoad: 0.5,
  height: 0.6,
  moisture: 0.9,
  mountainDistance: 30,
  patches: 0,
  plateau: 0,
  riverDistance: 3.3,
  rock: 0,
  rockSkin: 0,
  sand: 0,
  seaDistance: 20,
  slope: 0.05,
  species: 0,
  stand: 0,
  surfaceSlope: 0.05,
  trunkDistance: 0.8,
  vegetation: getThemeParameters("meadow").vegetation
};
const SNOWY_BANK: PropSample = { ...BANK, vegetation: getThemeParameters("snowy").vegetation };
const WET_FOREST: PropSample = { ...BANK, forest: 0.8, riverDistance: 2 };
const DRY_FOREST: PropSample = { ...WET_FOREST, moisture: 0.3, riverDistance: 20 };

const draw = (choose: (sample: PropSample, random: () => number) => number, sample: PropSample) => {
  const random = createRandom(23);
  return Array.from({ length: 4000 }, () => choose(sample, random));
};

describe("taro and broadleaf herb placement", () => {
  it("grows only where it is warm and wet near a river", () => {
    expect(getTaroWeight(BANK)).toBeGreaterThan(0.5);
    expect(getTaroWeight(SNOWY_BANK)).toBe(0);
    expect(getTaroWeight(DRY_FOREST)).toBe(0);
  });

  it("joins the river shrubs on a warm bank, never on a cold one", () => {
    expect(draw(chooseShoreProp, BANK)).toContain(PROP.taro);
    expect(draw(chooseShoreProp, SNOWY_BANK)).not.toContain(PROP.taro);
  });

  it("grows with the broadleaf herb in the wet forest understory, not on dry forest ground", () => {
    for (const kind of [PROP.taro, PROP.broadleafHerb]) {
      expect(draw(chooseUndergrowth, WET_FOREST)).toContain(kind);
      expect(draw(chooseUndergrowth, DRY_FOREST)).not.toContain(kind);
      expect(draw(chooseUndergrowth, { ...WET_FOREST, vegetation: SNOWY_BANK.vegetation })).not.toContain(kind);
    }
  });
});
