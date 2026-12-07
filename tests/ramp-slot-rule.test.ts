import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { RAMP_ROCK_DROP } from "../src/shared/world/cliff-relief";
import { CLIFF_LEVEL_HEIGHT } from "../src/shared/world/constants";
import { RAMP_MIN_DROP, RAMP_SLOT_WIDTH } from "../src/shared/world/editing/ramps/constants";
import { checkRampChange, hasRampSlots } from "../src/shared/world/editing/ramps/ramp-sculpt";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import type { RampParams } from "../src/shared/world/ramps";
import type { WorldData } from "../src/shared/world/world-data";
import { applyRamps, brushStroke, createTestRamp, flatWorld, rampedTierWorld, SHEER } from "./helpers/cliff-world";

/**
 * The ramp review's straight width-6 layout (tools/review/ramp-review.ts, straight-w6): a rough +3 plateau whose
 * staircase nose stands a cell off the ramp's side, and the ramp laid by the Straight layout from its lip.
 */
interface SlotFixture {
  cliffLift: number[][];
  cliffStyle: number[][];
  cliffWall: number[][];
  ground: number;
  origin: [number, number];
  ramp: RampParams;
}

const readFixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8")) as SlotFixture;

const FIXTURE = readFixture("ramp-slot-straight");

/**
 * The ramp review's switchback16 layout (switchback16-w24): a +16 terraced hill the ramp winds up. Its shaping finds
 * slots by the hill's tall walls, all too deep to close, so nothing visible changes there.
 */
const SWITCHBACK_FIXTURE = readFixture("ramp-slot-switchback16");

/** A fixture's plateau on a flat world of `size` cells (no ramp yet). */
const createSlotWorld = (fixture = FIXTURE, size = 128) => {
  const world = flatWorld(size), stride = world.cellsX + 1, [originX, originZ] = fixture.origin;
  world.heights.fill(fixture.ground);
  world.cliffLift = new Float32Array(world.heights.length);
  world.cliffWall = new Uint8Array(world.cellsX * world.cellsZ);
  world.cliffStyle = new Uint8Array(world.cellsX * world.cellsZ);
  fixture.cliffLift.forEach((row, dz) => row.forEach((lift, dx) => {
    const vertex = (originZ + dz) * stride + originX + dx;
    world.cliffLift![vertex] = lift;
    world.heights[vertex] = fixture.ground + lift;
  }));
  fixture.cliffWall.forEach((row, dz) => row.forEach((wall, dx) => {
    const cell = (originZ + dz) * world.cellsX + originX + dx;
    world.cliffWall![cell] = wall;
    world.cliffStyle![cell] = fixture.cliffStyle[dz]![dx]!;
  }));
  return world;
};

/** The two ways along each axis and diagonal. */
const AXES = [[[1, 0], [-1, 0]], [[0, 1], [0, -1]], [[1, 1], [-1, -1]], [[1, -1], [-1, 1]]] as const;

/**
 * Lower-tier vertices the ramp shaped around that stand in a rock-faced slot: a drop of RAMP_ROCK_DROP up to the
 * ramp's ground one way and up to a higher tier the other way, the rims at most RAMP_SLOT_WIDTH + 1 cells apart.
 */
const findRockSlots = (world: WorldData) => {
  const stride = world.cellsX + 1, slots: [number, number][] = [];
  const read = (x: number, z: number) => ({
    height: world.heights[z * stride + x]!, lift: world.cliffLift![z * stride + x]!,
    raised: (world.rampDelta?.[z * stride + x] ?? 0) > 0.15
  });
  const findRim = (x: number, z: number, [dx, dz]: readonly [number, number],
    isRim: (rimX: number, rimZ: number) => boolean) => {
    for (let steps = 1; steps <= RAMP_SLOT_WIDTH; steps += 1) if (isRim(x + dx * steps, z + dz * steps)) return steps;
    return 0;
  };
  for (let z = 2; z < world.cellsZ - 2; z += 1) for (let x = 2; x < world.cellsX - 2; x += 1) {
    const here = read(x, z), face = here.height + RAMP_ROCK_DROP;
    const isRamp = (rx: number, rz: number) => read(rx, rz).raised && read(rx, rz).height >= face;
    const isTier = (tx: number, tz: number) =>
      read(tx, tz).lift - here.lift >= RAMP_MIN_DROP && read(tx, tz).height >= face;
    const boxed = AXES.some(([forward, backward]) => [[forward, backward], [backward, forward]].some(([a, b]) => {
      const ramp = findRim(x, z, a!, isRamp), tier = ramp && findRim(x, z, b!, isTier);
      return tier > 0 && ramp + tier <= RAMP_SLOT_WIDTH + 1;
    }));
    if (boxed) slots.push([x, z]);
  }
  return slots;
};

describe("ramp slots (owner 2026-12-05: no crevice between a ramp's rock and a cliff)", () => {
  it("leaves no rock-faced slot beside the straight layout's ramp", () => {
    const world = createSlotWorld();
    applyRamps(world, createTerrainEditState(), [FIXTURE.ramp]);
    expect(findRockSlots(world)).toEqual([]);
  });

  it("grades the slot under the plateau's nose up to the ramp instead of leaving it at the meadow", () => {
    const world = createSlotWorld(), stride = world.cellsX + 1;
    applyRamps(world, createTerrainEditState(), [FIXTURE.ramp]);
    expect(world.heights[40 * stride + 51]! - FIXTURE.ground).toBeGreaterThan(CLIFF_LEVEL_HEIGHT);
  });

  it("tells the editor that the ramp left a slot it filled", () => {
    const world = createSlotWorld(), after = [FIXTURE.ramp];
    expect(hasRampSlots(checkRampChange(world, [], after).plan, [], after)).toBe(true);
  });

  it("stays silent where the slots it finds are too deep to fill (nothing visible changes)", () => {
    const world = createSlotWorld(SWITCHBACK_FIXTURE, 320), after = [SWITCHBACK_FIXTURE.ramp];
    expect(hasRampSlots(checkRampChange(world, [], after).plan, [], after)).toBe(false);
  }, 30_000);

  it("does not warn for a ramp that leaves no slot", () => {
    const world = flatWorld(), after = [createTestRamp()];
    brushStroke(world, createTerrainEditState(), { ...SHEER, levels: 3, radius: 8, roughness: 0 }, [{ x: 32, z: 32 }]);
    expect(hasRampSlots(checkRampChange(world, [], after).plan, [], after)).toBe(false);
  });
});

describe("ramp shoulders behind a higher tier (owner 2026-12-05)", () => {
  it("bank down from the graded shoulder beside them instead of a rock step at the wall's end", () => {
    const world = createSlotWorld(), stride = world.cellsX + 1;
    applyRamps(world, createTerrainEditState(), [FIXTURE.ramp]);
    // the straight layout's top corner: the shoulder grades down past the plateau's corner, the ground behind it stops
    for (let x = 61; x <= 62; x += 1) {
      expect(world.heights[52 * stride + x]! - world.heights[53 * stride + x]!).toBeLessThan(RAMP_ROCK_DROP);
    }
  });

  it("leave the meadow behind the plateau's far wall as it was", () => {
    const world = rampedTierWorld(), stride = world.cellsX + 1;
    // the test ramp is cut into a centred +3 tier; the meadow north and south of the tier lies behind its walls
    for (const z of [21, 22, 42, 43]) for (let x = 29; x <= 35; x += 1) {
      expect(world.rampDelta?.[z * stride + x] ?? 0).toBe(0);
    }
  });
});
