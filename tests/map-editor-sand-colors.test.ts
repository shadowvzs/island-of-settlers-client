import { describe, expect, it } from "vitest";

import { applyEditorTool } from "../src/app/map-editor/editor-apply";
import { createEditGround } from "../src/shared/world/editing/build-refresh";
import { DEFAULT_WORLD_OPTIONS } from "../src/shared/world/generation/generate-world";
import { getDominantMaterial } from "../src/shared/world/ground-buffer";
import { SAND_PALETTES } from "../src/shared/world/ground-palette";
import { SAND_COLOR_TILE_BASE } from "../src/shared/world/tile-materials";
import { MATERIAL } from "../src/shared/world/world-data";
import { cachedWorld } from "./helpers/cached-worlds";

describe("Sandy shore colour tiles", () => {
  it("paints sand and applies the chosen island-wide sand palette", () => {
    const world = cachedWorld({ ...DEFAULT_WORLD_OPTIONS, cellsX: 64, cellsZ: 64, seed: 43 });
    const white = SAND_PALETTES.indexOf("white");
    expect(white).toBeGreaterThanOrEqual(0);
    const outcome = applyEditorTool({
      firstPlacedProp: world.props.count,
      ground: createEditGround(world),
      nextSeed: () => 1,
      placeAnimal: () => false,
      world
    }, { kind: "ground", value: SAND_COLOR_TILE_BASE + white }, { x: 32, z: 32 }, 3);
    expect(outcome.ground).toBe(true);
    expect(world.groundPalette?.sand).toBe("white");
    const vertex = 32 * (world.cellsX + 1) + 32;
    expect(getDominantMaterial(world.splat, vertex)).toBe(MATERIAL.sand);
  });
});
