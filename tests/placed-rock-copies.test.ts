import { describe, expect, it } from "vitest";

import { createClearFog, getIslandRocks } from "../src/render-common/rocks/island-rock-instances";
import { drawPlacedRocks, getInsideShare } from "../src/render-common/rocks/placed-rock-copies";
import {
  createUprightFrame, isQuarryRock, ROCK_ROLE, type RockInstance, scaleFrame
} from "../src/render-common/rocks/rock-instances";
import { ROCK_FAMILY } from "../src/render-common/rocks/rock-shapes";
import { createWorldRockTerrain, type RockTerrain } from "../src/render-common/rocks/rock-terrain";
import { measureVisibleSolid } from "../src/render-common/rocks/rock-visible-solid";
import { DEFAULT_WORLD_OPTIONS } from "../src/shared/world/generation/generate-world";
import { cachedWorld } from "./helpers/cached-worlds";

const terrain: RockTerrain = {
  cellsX: 64,
  cellsZ: 64,
  height: (x) => 3 + 0.6 * x,
  moisture: () => 0.3,
  mountain: () => 0,
  visibility: () => 1
};

const createSlab = (x: number, z: number, size: [number, number, number], facing: [number, number, number]) => ({
  axes: scaleFrame(createUprightFrame(facing), size), centre: [x, terrain.height(x, z), z],
  exposure: 0, family: ROCK_FAMILY.slab, high: false, moss: 0, role: ROCK_ROLE.slab, slab: -1, tint: 0, variant: 0
}) as RockInstance;

const getLengths = (rock: RockInstance) => rock.axes.map((axis) => Math.hypot(...axis)).sort((a, b) => a - b);

describe("drawn copies of placed rocks", () => {
  it("draws a thin plate standing on end as a chunkier stone within its footprint", () => {
    const plate = createSlab(20, 20, [0.15, 1, 0.8], [0, 0, 1]);
    const [drawn] = drawPlacedRocks([plate], [plate], terrain);
    const [thin, middle] = getLengths(drawn!);
    expect(thin! / middle!).toBeGreaterThan(0.45);
    expect(plate.centre).toEqual([20, terrain.height(20, 20), 20]);
  });

  it("parts a smaller copy fused into a larger neighbour", () => {
    const large = createSlab(20, 20, [1.8, 0.6, 1], [1, 0, 0]);
    const small = createSlab(20.7, 20.3, [0.9, 0.4, 0.6], [0, 0, 1]);
    const placed = [large, small];
    const [drawnLarge, drawnSmall] = drawPlacedRocks(placed, placed, terrain);
    const [alone] = drawPlacedRocks([small], [small], terrain);
    const [largeAlone] = drawPlacedRocks([large], [large], terrain);
    expect(getInsideShare(alone!, largeAlone!, terrain)).toBeGreaterThan(0.06);
    expect(getInsideShare(drawnSmall!, drawnLarge!, terrain)).toBeLessThanOrEqual(0.06);
    expect(drawPlacedRocks(placed, [small], terrain)[0]).toEqual(drawnSmall);
  });

  it("always draws a quarry rock, as a small stand-in where its copy would be dropped", () => {
    const large = createSlab(20, 20, [2.4, 1.2, 1.6], [1, 0, 0]);
    const quarry = createSlab(20.1, 20, [0.8, 0.5, 0.7], [0, 0, 1]);
    const rubble = { ...createSlab(19.9, 20, [0.5, 0.3, 0.4], [0, 0, 1]), role: ROCK_ROLE.rubble };
    expect(isQuarryRock(quarry)).toBe(true);
    expect(drawPlacedRocks([large, quarry, rubble], [quarry], terrain)).toHaveLength(1);
    expect(drawPlacedRocks([large, quarry, rubble], [rubble], terrain)).toHaveLength(0);
  });

  it("draws a copy of every quarry rock of a generated island", () => {
    const world = cachedWorld({ ...DEFAULT_WORLD_OPTIONS, cellsX: 128, cellsZ: 128, seed: 123 });
    const islandTerrain = createWorldRockTerrain(world, createClearFog(world));
    const placed = getIslandRocks(world, islandTerrain);
    const undrawn = placed.filter((rock) =>
      isQuarryRock(rock) && drawPlacedRocks(placed, [rock], islandTerrain).length === 0);
    expect(undrawn).toHaveLength(0);
  });
});

describe("visible solid of a stone", () => {
  const flat: RockTerrain = { ...terrain, height: () => 0 };
  const createBlock = (y: number) =>
    ({ ...createSlab(10, 10, [1, 1, 1], [0, 0, 1]), centre: [10, y, 10] }) as RockInstance;

  it("reads a block sunk until only its top face shows as a thin sheet", () => {
    const solid = measureVisibleSolid(createBlock(-0.3), flat)!;
    expect(solid.thickness / solid.length).toBeLessThan(0.15);
  });

  it("reads a half buried block as a solid stone", () => {
    const solid = measureVisibleSolid(createBlock(0), flat)!;
    expect(solid.thickness / solid.length).toBeGreaterThan(0.3);
  });
});
