import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createWaterReflectionFragmentGlsl } from "../src/render-common/shaders/frame-water-reflection-glsl";
import { SHORE_SWELL, WATER_GLSL } from "../src/render-common/shaders/water-glsl";
import { WATER_VERTEX_GLSL } from "../src/renderers/three/three-materials";

/**
 * The coastal swell layer is render-only and compile-time switchable (lane/shore-water-motion):
 * these guards catch a lost wiring between the shared GLSL, the water vertex and the reflection
 * twin; the TSL port imports the same tuning object and mirrors the same functions.
 */
describe("coastal swell prototype wiring", () => {
  it("is enabled by default and interpolates its switch into the shared shader", () => {
    expect(SHORE_SWELL.enabled).toBe(true);
    expect(WATER_GLSL).toContain(`const float SHORE_SWELL_ENABLED = ${SHORE_SWELL.enabled ? "1.0" : "0.0"};`);
  });

  it("folds the layer away with the lite foam of Low and Minimal, in both renderers", () => {
    expect(WATER_GLSL).toMatch(/#ifdef WATER_FOAM_LITE\nconst float SHORE_SWELL_ENABLED = 0\.0;/);
    const tsl = readFileSync(new URL("../src/renderers/webgpu/tsl/water.ts", import.meta.url), "utf8");
    expect(tsl).toContain("shoreSwell: !liteFoam");
  });

  it("carries the shore normal through the water vertex and reflection pass", () => {
    expect(WATER_VERTEX_GLSL).toContain("in vec3 normal;");
    expect(WATER_VERTEX_GLSL).toContain("out vec2 vSeaward;");
    expect(WATER_VERTEX_GLSL).toContain("vSeaward = normal.xz;");
    expect(createWaterReflectionFragmentGlsl(false)).toContain("in vec2 vSeaward;");
    expect(createWaterReflectionFragmentGlsl(false)).toContain("getShoreSwellSlope");
  });

  it("keeps the swelling, leading foam and waterline foam functions in the shared GLSL", () => {
    expect(WATER_GLSL).toContain("float getShoreSwellProfile");
    expect(WATER_GLSL).toContain("vec2 getShoreSwellSlope");
    expect(WATER_GLSL).toContain("float getShoreSwellLine");
    expect(WATER_GLSL).toContain("float getShoreWaterlineFoam");
  });
});
