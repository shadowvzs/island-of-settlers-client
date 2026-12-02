import { describe, expect, it } from "vitest";

import { createClearFog } from "../src/render-common/rocks/island-rock-instances";
import type { RockInstance } from "../src/render-common/rocks/rock-instances";
import { placeRocks } from "../src/render-common/rocks/rock-placement";
import { createWorldRockTerrain, type RockTerrain } from "../src/render-common/rocks/rock-terrain";
import { isCliffFaceCell, measureCliffDistance } from "../src/shared/world/cliff-relief";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import type { WorldData } from "../src/shared/world/world-data";
import { brushStroke, flatWorld, SHEER } from "./helpers/cliff-world";

/** Least gap the rock placement keeps between a rock's footprint and a cliff-face wall cell. */
const CLEARANCE = 0.3;

/** Rolling ground steep enough for natural faces (slabs, plates, lip stones, rubble) around a Sheer plateau. */
const hillyPlateauWorld = () => {
  const world = flatWorld();
  const stride = world.cellsX + 1;
  world.heights.forEach((height, vertex) => {
    const x = vertex % stride, z = Math.floor(vertex / stride);
    world.heights[vertex] = height + 2.4 * Math.sin(x * 0.45) * Math.cos(z * 0.4) + 0.8 * Math.sin((x + z) * 0.9);
  });
  brushStroke(world, createTerrainEditState(), { ...SHEER, levels: 2, radius: 7 }, [{ x: 32, z: 32 }]);
  return world;
};

/** The gap between the rock's footprint (its widest horizontal half extent) and the nearest cliff-face wall. */
const measureFaceGap = (world: WorldData, rock: RockInstance) => {
  const half = [0, 2].map(axis => rock.axes.reduce((sum, vector) => sum + Math.abs(vector[axis]!), 0) / 2);
  const reach = Math.max(...half) + CLEARANCE + 1;
  return measureCliffDistance(world, rock.centre[0], rock.centre[2], reach, isCliffFaceCell) - Math.max(...half);
};

// a seed whose unguarded placement crowds the face (the guard test needs rocks to keep back)
const place = (terrain: RockTerrain) => placeRocks(terrain, { decorative: true, seed: 4253 });

describe("rock placement next to Cliff brush walls", () => {
  it("keeps every rock's footprint clear of a cliff-face wall's break line and face", () => {
    const world = hillyPlateauWorld();
    const terrain = createWorldRockTerrain(world, createClearFog(world));
    const unguarded = place({ ...terrain, cliffFaceDistance: undefined });
    expect(unguarded.some(rock => measureFaceGap(world, rock) < CLEARANCE)).toBe(true);
    const rocks = place(terrain);
    expect(rocks.length).toBeGreaterThan(0);
    expect(rocks.filter(rock => measureFaceGap(world, rock) < CLEARANCE - 1e-6)).toEqual([]);
  });
});
