import { describe, expect, it } from "vitest";

import { isNearCliffWall } from "../src/shared/world/cliff-relief";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { sampleSmooth } from "../src/shared/world/grid-geometry";
import { BUILD } from "../src/shared/world/world-data";
import { brushStroke, flatWorld, SHEER } from "./helpers/cliff-world";

/** A +2 Sheer plateau on the flat test world (its top is at height 4.2). */
const plateau = () => {
  const world = flatWorld();
  brushStroke(world, createTerrainEditState(), { ...SHEER, levels: 2 }, [{ x: 32, z: 32 }]);
  return world;
};

describe("smooth heights next to Cliff brush walls (owner 2026-12-02: no lip ridge)", () => {
  it("never rise above the top level or dip under the foot next to a wall", () => {
    const world = plateau();
    const top = Math.max(...world.heights), foot = Math.min(...world.heights);
    for (let z = 20; z <= 44; z += 0.125) for (let x = 20; x <= 44; x += 0.125) {
      const height = sampleSmooth(world, world.heights, x, z);
      expect(height).toBeLessThanOrEqual(top + 1e-6);
      expect(height).toBeGreaterThanOrEqual(foot - 1e-6);
    }
  });

  it("keep the heights far from walls unchanged", () => {
    const world = plateau();
    const plain = { ...world, cliffWall: undefined };
    for (let z = 0.3; z < 64; z += 0.7) for (let x = 0.3; x < 64; x += 0.7) {
      if (isNearCliffWall(world, x, z, 3)) continue;
      expect(sampleSmooth(world, world.heights, x, z)).toBe(sampleSmooth(plain, world.heights, x, z));
    }
  });

  it("keep the top next to the wall buildable", () => {
    const world = plateau();
    let checked = 0;
    for (let z = 26; z <= 38; z += 1) for (let x = 26; x <= 38; x += 1) {
      if (!isNearCliffWall(world, x + 0.5, z + 0.5, 2.5) || isNearCliffWall(world, x + 0.5, z + 0.5, 1.5)) continue;
      if (world.heights[z * (world.cellsX + 1) + x]! < 4) continue;
      checked += 1;
      expect(world.buildClass[z * world.cellsX + x]).toBeGreaterThanOrEqual(BUILD.small);
    }
    expect(checked).toBeGreaterThan(0);
  });
});
