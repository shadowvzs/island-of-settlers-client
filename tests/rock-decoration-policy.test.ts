import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createGeologyMap } from "../src/render-common/rocks/geology";
import { createLabCliffTerrain } from "../src/render-common/rocks/lab-cliff";
import {
  buildMountainMasses,
  DEFAULT_MOUNTAIN_BUILDER
} from "../src/render-common/rocks/mountain-builder";
import {
  isDecorativeRockRole,
  ROCK_ROLE
} from "../src/render-common/rocks/rock-instances";
import { placeRocks } from "../src/render-common/rocks/rock-placement";
import {
  GROUND_VARIANT_LAYERS_GLSL,
  SCREE_DETAIL_ENABLED
} from "../src/render-common/shaders/ground-variant-layers-glsl";

const cliff = { erosion: 0.1, geology: "mountain" as const, height: 10, seed: 38192 };
const mountainTerrain = createLabCliffTerrain(cliff);
const geology = createGeologyMap(mountainTerrain, cliff.seed, { forced: "mountain" });
const cliffFace = { erosion: 0.3, geology: "layered" as const, height: 5, seed: 38192 };
const cliffTerrain = createLabCliffTerrain(cliffFace);

const STRUCTURAL = [ROCK_ROLE.slab, ROCK_ROLE.plate, ROCK_ROLE.lip] as const;
const DECORATIVE = [ROCK_ROLE.rubble, ROCK_ROLE.outcrop, ROCK_ROLE.pebble] as const;

describe("decorative rock generator policy", () => {
  it("names exactly the loose decorative rock roles", () => {
    for (const role of DECORATIVE) expect(isDecorativeRockRole(role)).toBe(true);
    for (const role of [...STRUCTURAL, ROCK_ROLE.mass] as const) expect(isDecorativeRockRole(role)).toBe(false);
  });

  it("removes rubble and talus outcrops but keeps slabs, plates and lips", () => {
    const all = placeRocks(cliffTerrain, { decorative: true, geology: "layered", seed: cliffFace.seed });
    const structuralOnly = placeRocks(cliffTerrain, { decorative: false, geology: "layered", seed: cliffFace.seed });
    expect(all.some(({ role }) => isDecorativeRockRole(role))).toBe(true);
    for (const role of STRUCTURAL) expect(structuralOnly.some(rock => rock.role === role)).toBe(true);
    for (const role of DECORATIVE) expect(structuralOnly.some(rock => rock.role === role)).toBe(false);
    // Structural instances are identical; only the loose roles disappear.
    expect(structuralOnly).toEqual(all.filter(({ role }) => !isDecorativeRockRole(role)));
    // The catalog's `tile:rock` default (`decorative: false`) is what production uses.
    expect(placeRocks(cliffTerrain, { geology: "layered", seed: cliffFace.seed })).toEqual(structuralOnly);
  });

  it("folds the shader scree detail with the same tile:rock policy", () => {
    expect(SCREE_DETAIL_ENABLED).toBe(false);
    expect(GROUND_VARIANT_LAYERS_GLSL).toContain("float scree = 0.0;");
    // WebGPU parity: the TSL ground variants read the same flag instead of always drawing scree.
    const tsl = readFileSync(new URL("../src/renderers/webgpu/tsl/terrain-variants.ts", import.meta.url), "utf8");
    expect(tsl).toContain("if (!SCREE_DETAIL_ENABLED) return float(0)");
    expect(GROUND_VARIANT_LAYERS_GLSL).not.toContain("getScreeMask(surface.z");
  });

  it("removes the mountain scree but keeps the summit masses", () => {
    const all = buildMountainMasses(mountainTerrain, geology, {
      ...DEFAULT_MOUNTAIN_BUILDER, decorative: true, seed: cliff.seed, summit: 1
    });
    const structuralOnly = buildMountainMasses(mountainTerrain, geology, {
      ...DEFAULT_MOUNTAIN_BUILDER, decorative: false, seed: cliff.seed, summit: 1
    });
    expect(all.some(({ role }) => role === ROCK_ROLE.rubble || role === ROCK_ROLE.pebble)).toBe(true);
    expect(structuralOnly.length).toBeGreaterThan(0);
    expect(structuralOnly.every(({ role }) => role === ROCK_ROLE.mass)).toBe(true);
    expect(structuralOnly).toEqual(all.filter(({ role }) => role === ROCK_ROLE.mass));
  });
});
