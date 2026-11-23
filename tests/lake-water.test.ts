import { describe, expect, it } from "vitest";

import {
  createVertexAttributes,
  createVertexFog,
  createVertexSampler
} from "../src/render-common/chunk-sampling";
import { createWaterReflectionFragmentGlsl } from "../src/render-common/shaders/frame-water-reflection-glsl";
import { WATER_GLSL } from "../src/render-common/shaders/water-glsl";
import { WATER_VERTEX_GLSL } from "../src/renderers/three/three-materials";
import { DEFAULT_WORLD_OPTIONS } from "../src/shared/world/generation/generate-world";
import { cachedWorld } from "./helpers/cached-worlds";

/**
 * A lake is fresh, still water: it keeps the shared wind ripples and sky reflection, but no sea
 * swell, surf, shore-swell bands or foam. The water shader reads the field's stillness channel
 * (water-field alpha), while the water vertex stage needs a per-vertex calm mask: chunk-sampling
 * packs it into normal.y (the water material uses normal.xz as the seaward direction only).
 */
describe("lake water stays calm", () => {
  it("packs stillness into the water vertex normal and keeps the ground normal intact", () => {
    const world = cachedWorld({ ...DEFAULT_WORLD_OPTIONS, cellsX: 64, cellsZ: 64, seed: 31 });
    world.waterfalls = [];
    world.lakeWater = new Uint8Array(world.heights.length);
    const lakeX = 32, lakeZ = 32, lakeVertex = lakeZ * (world.cellsX + 1) + lakeX;
    world.lakeWater[lakeVertex] = 1;
    world.waterSurface[lakeVertex] = world.seaLevel + 1;
    const fog = createVertexFog(world);
    const water = createVertexSampler(world, fog, "water");
    const ground = createVertexSampler(world, fog, "terrain");
    const attributes = createVertexAttributes(2);
    water(attributes, 0, lakeX, lakeZ);
    expect(attributes.normals[1]).toBeCloseTo(0, 5);
    water(attributes, 1, lakeX + 1, lakeZ);
    expect(attributes.normals[4]).toBeGreaterThan(0.5);
    // The terrain surface must not lose its lighting normal.
    ground(attributes, 0, lakeX, lakeZ);
    expect(attributes.normals[1]).toBeGreaterThan(0);
  });

  it("suppresses sea swell, swell bands and foam in the shared shaders", () => {
    expect(WATER_VERTEX_GLSL).toContain("float still = 1.0 - clamp(normal.y, 0.0, 1.0);");
    expect(WATER_VERTEX_GLSL).toContain("(1.0 - still)");
    expect(WATER_GLSL).toContain(
      "float getShoreSwellMask(float depth, vec2 flow, float coast, float still)"
    );
    expect(WATER_GLSL).toContain(
      "float waterFoamCover(vec2 xz, float depth, float coast, vec2 flow, float still, float time)"
    );
    expect(WATER_GLSL).toContain("(1.0 - clamp(still, 0.0, 1.0)) * 0.8");
    // Fragments read the calm-water share from the water field (field.w), not a varying.
    expect(createWaterReflectionFragmentGlsl(false)).not.toContain("vStill");
    expect(createWaterReflectionFragmentGlsl(false)).toContain("getShoreSwellSlope(vWorld.xz, field.y, depth, vWater.zw, still");
  });
});
