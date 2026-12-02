import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { COLOR_TRANSFORM_GLSL } from "../src/render-common/shaders/color-output-glsl";
import { FOG_OF_WAR_GLSL, NOISE_GLSL } from "../src/render-common/shaders/common-glsl";
import { GROUND_CLIFF_GLSL } from "../src/render-common/shaders/ground-cliff-glsl";
import { GROUND_GLSL } from "../src/render-common/shaders/ground-glsl";
import { WATER_GLSL } from "../src/render-common/shaders/water-glsl";

/**
 * The generated GLSL is the WebGL contract; these hashes are the pre-WG-FIX-2 baseline. WATER_GLSL:
 * SURF_TIMING (own surf period, TOOL-8 reference tuner, 2026-11-17; seasons-6: winter palette on the season
 * ice ramp). GROUND_CLIFF_GLSL and GROUND_GLSL:
 * GROUND-PALETTE (island sand/soil palette, grey wall stone and apron, white-blue summit snow, 2026-11-17;
 * ground-palette-3: Minimal packed snow paths and later the rock palette; seasons-4: season meadow tint, season snow distribution share;
 * seasons-5: the snow keep returns season snow to the stone it covered).
 * WATER_GLSL also carries the coastal swell layer folded away by WATER_FOAM_LITE and the waterline foam on
 * slow-current water and names every swell tuning number in SHORE_SWELL (2026-11-23), and the clear shallows
 * (WATER_SHALLOW_CLARITY, 2026-11-30). GROUND_GLSL: the summit snow reads the relief height without the cliff lift
 * (sampleGround's reliefWorld, terrain tiers v2, 2026-12-02).
 * The exploration hashes are the TSL-3 baseline (constants moved to render-common, bytes unchanged).
 */
const SHADER_HASHES = {
  COLOR_TRANSFORM_GLSL: "f12a1b05617a89bb38ec133ab10b91f8bfaab1267a3f4418494e66ed896da3f7",
  FOG_OF_WAR_GLSL: "04330ab521d799e21144d835fc39972b006d0667da1eb08a3f95b1b8e77551c0",
  GROUND_CLIFF_GLSL: "e20803b316af3ecc82d69d77323165caee2d247f642c6256e5295249e5554bfe",
  GROUND_GLSL: "d1092a434e2d855f211b8a3ad854734991999675972538f816737c1787f8d33a",
  NOISE_GLSL: "dc545f86792552352717ce822d49f24df48e2328d458c10056f365e06667f9d1",
  WATER_GLSL: "b979a560ee2e9a1dbce8c8801412ed4bea13bf1326d8134fa77a828f644d7431"
} as const;

const hash = (source: string) => createHash("sha256").update(source).digest("hex");

describe("WG-FIX-2 shared shader source", () => {
  it("keeps the generated GLSL byte-identical", () => {
    const sources = {
      COLOR_TRANSFORM_GLSL,
      FOG_OF_WAR_GLSL,
      GROUND_CLIFF_GLSL,
      GROUND_GLSL,
      NOISE_GLSL,
      WATER_GLSL
    };
    for (const [name, source] of Object.entries(sources))
      expect(hash(source), name).toBe(SHADER_HASHES[name as keyof typeof SHADER_HASHES]);
  });
});
