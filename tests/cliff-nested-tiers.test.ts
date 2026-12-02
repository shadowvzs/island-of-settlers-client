import { beforeAll, describe, expect, it } from "vitest";

import { createCliffSkirtField } from "../src/render-common/formations/cliff-skirt-field";
import { formationMeshReady } from "../src/render-common/formations/formation-mesh";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import type { WorldData } from "../src/shared/world/world-data";
import { collectSkirts, collectTerrain } from "./helpers/cliff-scene";
import { brushStroke, flatWorld, SHEER } from "./helpers/cliff-world";
import { castRay, mergeScenes, sceneOf, upwardOf, type Vec3 } from "./helpers/ray-scene";

const WHOLE = { maxX: 64, maxZ: 64, minX: 0, minZ: 0 };

/** Owner 2026-12-02 (review spot terrace-3): a wide +5, a +3 off its centre, a +4 half on each. */
const terraceWorld = () => {
  const world = flatWorld(), state = createTerrainEditState();
  brushStroke(world, state, { ...SHEER, levels: 5, radius: 7 }, [{ x: 32, z: 32 }]);
  brushStroke(world, state, { ...SHEER, levels: 3, radius: 4 }, [{ x: 29.5, z: 32 }]);
  brushStroke(world, state, { ...SHEER, levels: 4, radius: 3.5 }, [{ x: 35, z: 32 }]);
  return world;
};

/** Twelve view directions 45 degrees down. */
const DOWN_VIEWS: readonly Vec3[] = Array.from({ length: 12 }, (_, step) => {
  const angle = (step / 12) * Math.PI * 2;
  return [Math.cos(angle) * Math.SQRT1_2, -Math.SQRT1_2, Math.sin(angle) * Math.SQRT1_2] as const;
});

/** View rays (45 degrees down, from over the highest top) that first meet a steep drawn terrain triangle. */
const countSteepTerrain = (world: WorldData, set: "full" | "lite") => {
  const terrain = sceneOf(collectTerrain(world));
  const scene = mergeScenes(terrain, sceneOf(collectSkirts(world)[set]));
  const terrainTriangles = terrain.corners.length / 9, top = Math.max(...world.heights) + 1;
  let steep = 0;
  for (const [dx, dy, dz] of DOWN_VIEWS) for (let x = 20; x <= 44; x += 0.4) for (let z = 20; z <= 44; z += 0.4) {
    // aimed at the point (x, z) at the top's level, from 12 units back along the ray
    const origin: Vec3 = [x - dx * 12, top - dy * 12, z - dz * 12];
    const { drawn } = castRay(scene, origin, [dx, dy, dz]);
    if (drawn && drawn.triangle < terrainTriangles) steep += Number(upwardOf(scene, drawn.triangle) < 0.7);
  }
  return steep;
};

beforeAll(() => formationMeshReady);

/** Raised vertices standing over a lower top without a 2x2-cell window of their own level around them. */
const findNarrowSteps = (world: WorldData) => {
  const stride = world.cellsX + 1, narrow: number[] = [];
  const isLevelWindow = (left: number, top: number, floor: number) => {
    for (let dz = 0; dz <= 2; dz += 1) for (let dx = 0; dx <= 2; dx += 1) {
      if (world.heights[(top + dz) * stride + left + dx]! < floor) return false;
    }
    return true;
  };
  for (let z = 2; z < world.cellsZ - 2; z += 1) for (let x = 2; x < world.cellsX - 2; x += 1) {
    const vertex = z * stride + x, floor = world.heights[vertex]! - 0.05;
    const overLowerTop = [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dx, dz]) => {
      const neighbour = (z + dz!) * stride + x + dx!;
      return world.heights[neighbour]! < floor && world.cliffLift![neighbour]! > 0;
    });
    if (!overLowerTop) continue;
    let wide = false;
    for (let top = z - 2; top <= z && !wide; top += 1) for (let left = x - 2; left <= x; left += 1) {
      wide ||= isLevelWindow(left, top, floor);
    }
    if (!wide) narrow.push(vertex);
  }
  return narrow;
};

describe("nested cliff tiers (a wall standing on a lower tier's top)", () => {
  it("leaves no pillar or sliver narrower than two cells on a lower top (Sheer strokes over lifted ground)", () => {
    expect(findNarrowSteps(terraceWorld())).toEqual([]);
  });

  it("gives every step its own skirt grid", () => {
    const field = createCliffSkirtField(terraceWorld(), { overlap: 1.2, rect: WHOLE })!;
    expect(field.grids.length).toBeGreaterThanOrEqual(2);
  });

  it.each(["full", "lite"] as const)("draws almost no steep terrain wall on the %s set", set => {
    const steep = countSteepTerrain(terraceWorld(), set);
    expect(steep).toBeLessThan(10);
  }, 120_000);
});
