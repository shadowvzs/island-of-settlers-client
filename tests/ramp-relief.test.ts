import { describe, expect, it } from "vitest";

import { createReliefHeights } from "../src/shared/world/cliff-relief";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { applyRamps, brushStroke, createTestRamp, flatWorld, SHEER } from "./helpers/cliff-world";

describe("ramp relief (owner 2026-12-04: a ramp reads its tiers' snow)", () => {
  it("leaves the relief of the ground under a ramp as it was without the ramp", () => {
    const world = flatWorld(), state = createTerrainEditState();
    brushStroke(world, state, { ...SHEER, levels: 3, radius: 8, roughness: 0 }, [{ x: 32, z: 32 }]);
    const before = Float32Array.from(createReliefHeights(world));
    applyRamps(world, state, [createTestRamp()]);
    expect(world.rampDelta?.some(delta => Math.abs(delta) > 1)).toBe(true);
    const after = createReliefHeights(world);
    const drift = after.reduce((most, height, vertex) => Math.max(most, Math.abs(height - before[vertex]!)), 0);
    expect(drift).toBeLessThan(1e-3);
  });
});
