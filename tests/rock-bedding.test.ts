import { describe, expect, it } from "vitest";

import { createPropStones } from "../src/render-common/rocks/meadow-stones";
import { getBeddingShape, isSliver, settlePlacedRock } from "../src/render-common/rocks/rock-bedding";
import { createUprightFrame, ROCK_ROLE, type RockInstance, scaleFrame } from "../src/render-common/rocks/rock-instances";
import { ROCK_FAMILY } from "../src/render-common/rocks/rock-shapes";
import type { RockTerrain } from "../src/render-common/rocks/rock-terrain";
import { createRandom } from "../src/shared/world/rng";
import { PROP } from "../src/shared/world/world-data";

/** Rolling ground with a slope in both directions and a bump, so footprints never lie on a plane. */
const createTerrain = (slopeX: number, slopeZ: number): RockTerrain => ({
  cellsX: 64,
  cellsZ: 64,
  height: (x, z) => 3 + slopeX * x + slopeZ * z + 0.25 * Math.sin(x * 1.7) * Math.cos(z * 1.3),
  moisture: () => 0.3,
  mountain: () => 0,
  visibility: () => 1
});

const toWorld = (rock: RockInstance, index: number) => {
  const shape = getBeddingShape(rock);
  const [x, y, z] = [shape.positions[index]!, shape.positions[index + 1]!, shape.positions[index + 2]!];
  return [0, 1, 2].map((axis) => rock.centre[axis]! + rock.axes[0][axis]! * x +
    rock.axes[1][axis]! * y + rock.axes[2][axis]! * z);
};

/** Highest clearance of a stone's base (lowest fifth of its unit shape) over the terrain under it. */
const getBaseClearance = (rock: RockInstance, terrain: RockTerrain) => {
  const shape = getBeddingShape(rock);
  let clearance = -Infinity;
  for (let index = 0; index < shape.positions.length; index += 3) {
    if (shape.positions[index + 1]! > -0.3) continue;
    const [x, y, z] = toWorld(rock, index);
    clearance = Math.max(clearance, y! - terrain.height(x!, z!));
  }
  return clearance;
};

describe("boulder bedding", () => {
  it.each([[0, 0], [0.25, 0.1], [-0.45, 0.3], [0.6, -0.2]])(
    "no base vertex of a meadow cluster hovers above the terrain (slope %s, %s)", (slopeX, slopeZ) => {
      const terrain = createTerrain(slopeX, slopeZ);
      for (let seed = 1; seed <= 12; seed += 1) {
        for (const kind of [PROP.smallRock, PROP.largeRock]) {
          const place = { scale: 1.2, x: 20 + seed, yaw: seed * 0.9, z: 30 - seed };
          const stones = createPropStones(kind, place, { random: createRandom(seed), terrain, tint: () => 0 });
          expect(stones.length).toBeGreaterThan(3);
          for (const stone of stones) expect(getBaseClearance(stone, terrain)).toBeLessThan(0);
        }
      }
    });

  it("buries big stones deeper and lays them along the slope, long axis down the fall line", () => {
    const terrain = createTerrain(0.4, 0);
    const [main] = createPropStones(PROP.largeRock, { scale: 1.5, x: 20, yaw: Math.PI / 2, z: 20 },
      { random: createRandom(7), terrain, tint: () => 0 });
    const up = main!.axes[1].map((value) => value / Math.hypot(...main!.axes[1]));
    expect(up[0]!).toBeLessThan(-0.15);
    const along = main!.axes[0];
    expect(Math.abs(along[0]) / Math.hypot(along[0], along[2])).toBeGreaterThan(0.8);
  });

  it("keeps the cluster inside the envelope road footprints reserve", () => {
    const terrain = createTerrain(0.3, 0.2);
    for (let seed = 1; seed <= 20; seed += 1) {
      const place = { scale: 1, x: 30, yaw: seed, z: 30 };
      for (const stone of createPropStones(PROP.largeRock, place, { random: createRandom(seed), terrain, tint: () => 0 })) {
        const shape = getBeddingShape(stone);
        for (let index = 0; index < shape.positions.length; index += 3) {
          const [x, , z] = toWorld(stone, index);
          expect(Math.max(Math.abs(x! - 30), Math.abs(z! - 30))).toBeLessThan(1.55);
        }
      }
    }
  });

  it("settles a placed stone hovering on a slope for the render only", () => {
    const terrain = createTerrain(0.7, 0);
    const placed: RockInstance = {
      axes: scaleFrame(createUprightFrame([1, 0, 0]), [0.8, 0.5, 0.6]), centre: [20, terrain.height(20, 20) + 0.25, 20],
      exposure: 0, family: ROCK_FAMILY.blocky, high: false, moss: 0, role: ROCK_ROLE.lip, slab: -1, tint: 0, variant: 1
    };
    expect(getBaseClearance(placed, terrain)).toBeGreaterThan(0);
    const settled = settlePlacedRock(placed, terrain);
    expect(getBaseClearance(settled, terrain)).toBeLessThan(0);
    expect(placed.centre[1]).toBe(terrain.height(20, 20) + 0.25);
    expect([settled.centre[0], settled.centre[2]]).toEqual([20, 20]);
  });

  it("leans an upright fin into the slope within its footprint", () => {
    const terrain = createTerrain(0.7, 0);
    const fin: RockInstance = {
      axes: scaleFrame(createUprightFrame([0, 0, 1]), [0.2, 0.9, 0.6]), centre: [20, terrain.height(20, 20), 20],
      exposure: 0, family: ROCK_FAMILY.slab, high: false, moss: 0, role: ROCK_ROLE.lip, slab: -1, tint: 0, variant: 0
    };
    const settled = settlePlacedRock(fin, terrain);
    const up = settled.axes[1].map((value) => value / Math.hypot(...settled.axes[1]));
    expect(up[0]!).toBeGreaterThan(0.1);
    const halfExtent = (rock: RockInstance, axis: number) =>
      rock.axes.reduce((total, vector) => total + Math.abs(vector[axis]!), 0) / 2;
    for (const axis of [0, 2]) {
      expect(halfExtent(settled, axis)).toBeLessThanOrEqual(halfExtent(fin, axis) + 0.15 + 1e-9);
    }
    expect(getBaseClearance(settled, terrain)).toBeLessThan(0);
  });

  it("draws no companion or chip that shows only a blade", () => {
    const terrain = createTerrain(0.45, 0.3);
    for (let seed = 1; seed <= 12; seed += 1) {
      const place = { scale: 1.3, x: 20 + seed, yaw: seed, z: 30 - seed };
      const stones = createPropStones(PROP.largeRock, place, { random: createRandom(seed), terrain, tint: () => 0 });
      for (const stone of stones.slice(1)) expect(isSliver(stone, terrain)).toBe(false);
    }
  });
});
