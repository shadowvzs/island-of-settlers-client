import { describe, expect, it } from "vitest";

import { createRampPathInput } from "../src/app/map-editor/ramp-path-input";
import { findWallNormal, readCellLift } from "../src/shared/world/editing/ramps/ramp-layout-fit";
import { layoutRamp, type RampLayoutMode } from "../src/shared/world/editing/ramps/ramp-layout";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { DEFAULT_RAMP, RAMP_RISE, type RampParams } from "../src/shared/world/ramps";
import type { WorldData } from "../src/shared/world/world-data";
import { brushStroke, flatWorld, SHEER } from "./helpers/cliff-world";

/** A round plateau of `levels` (stacked +8 strokes) at a world's centre. */
const plateauWorld = (levels: number, radius: number, size = 128) => {
  const world = flatWorld(size), state = createTerrainEditState(), centre = { x: size / 2, z: size / 2 };
  for (let left = levels; left > 0; left -= 8) {
    brushStroke(world, state, { ...SHEER, levels: Math.min(8, left), radius, roughness: 0 }, [centre]);
  }
  return world;
};

const newRamp = (width: number): RampParams => ({ ...DEFAULT_RAMP, id: 9, path: [], width });

const lay = (world: WorldData, mode: RampLayoutMode, width: number, start: { x: number; z: number },
  aim: { x: number; z: number }) => layoutRamp(world, [], { aim, mode, ramp: newRamp(width), start })!;

const steepest = (layout: ReturnType<typeof lay>) =>
  Math.max(...(layout.plan!.shapes.get(9)?.rises.values() ?? [Infinity]));

describe("ramp smart layout (owner Q21)", () => {
  it("lays a straight width-6 ramp down a 3-level wall: buildable, ending on the lower ground", () => {
    const world = plateauWorld(3, 10);
    const started = performance.now();
    const layout = lay(world, "straight", 6, { x: 72, z: 64 }, { x: 80, z: 64 });
    console.log(`straight w6: ${(performance.now() - started).toFixed(1)} ms, ${layout.path.length} points`);
    expect(layout.refusal).toBeNull();
    expect(steepest(layout)).toBeLessThanOrEqual(RAMP_RISE.buildable);
    const end = layout.path.at(-1)!;
    expect(readCellLift(world, end.x, end.z)).toBeCloseTo(0, 3);
  });

  it.each([["turnLeft", -1], ["turnRight", 1]] as const)("turns %s along the wall's foot", (mode, sign) => {
    const world = plateauWorld(5, 14);
    const layout = lay(world, mode, 6, { x: 76, z: 64 }, { x: 84, z: 64 });
    expect(layout.refusal).toBeNull();
    expect(Math.sign(layout.path.at(-1)!.z - 64)).toBe(sign);
    expect(steepest(layout)).toBeLessThanOrEqual(RAMP_RISE.buildable);
  });

  it("lays a width-24 switchback down a tall wall with level hairpins", () => {
    const world = plateauWorld(16, 18, 256);
    const started = performance.now();
    const layout = lay(world, "switchback", 24, { x: 144, z: 128 }, { x: 152, z: 128 });
    console.log(`switchback w24: ${(performance.now() - started).toFixed(1)} ms, refusal ${layout.refusal}`);
    expect(layout.refusal).toBeNull();
    expect(steepest(layout)).toBeLessThanOrEqual(RAMP_RISE.buildable);
  });

  it("faces the wall's normal unless the direction is free (Shift)", () => {
    const world = plateauWorld(3, 10);
    const request = { aim: { x: 80, z: 70 }, mode: "straight" as const, ramp: newRamp(6), start: { x: 72, z: 64 } };
    const snapped = layoutRamp(world, [], request)!.path, free = layoutRamp(world, [], { ...request, free: true })!.path;
    const heading = (path: readonly { x: number; z: number }[]) =>
      Math.atan2(path.at(-1)!.z - path[0]!.z, path.at(-1)!.x - path[0]!.x);
    expect(Math.abs(heading(snapped))).toBeLessThan(0.2);
    expect(heading(free)).toBeCloseTo(Math.atan2(6, 8), 1);
  });

  it("turns the wall's normal only a little for a start moved a little on a rough lip", () => {
    const world = flatWorld(), state = createTerrainEditState();
    brushStroke(world, state, { ...SHEER, levels: 5, radius: 10, roughness: 0.3, seed: 1408867118 }, [{ x: 32, z: 32 }]);
    const aim = { x: 1, z: 0 }, base = findWallNormal(world, { x: 40, z: 32 }, aim)!;
    for (const [dx, dz] of [[0.05, 0], [-0.05, 0], [0, 0.05], [0, -0.05]]) {
      const moved = findWallNormal(world, { x: 40 + dx!, z: 32 + dz! }, aim)!;
      expect(Math.acos(Math.min(1, base.x * moved.x + base.z * moved.z))).toBeLessThan(0.05);
    }
  });

  it("refuses a start off a lip and a layout that runs off the map", () => {
    const world = plateauWorld(3, 10);
    expect(lay(world, "straight", 6, { x: 30, z: 30 }, { x: 38, z: 30 }).refusal).toBe("rampLayoutStart");
    const edge = plateauWorld(8, 10, 64);
    expect(lay(edge, "straight", 6, { x: 40, z: 32 }, { x: 48, z: 32 }).refusal).toBe("rampLayoutEdge");
  });
});

describe("ramp path input for a smart layout", () => {
  it("finishes on the second click and keeps only a drag's ends", () => {
    const input = createRampPathInput({ isTwoPoint: () => true });
    input.add({ x: 1, z: 1 }, true);
    expect(input.release()).toBeNull();
    input.add({ x: 5, z: 1 }, true);
    expect(input.release()).toEqual([{ x: 1, z: 1 }, { x: 5, z: 1 }]);
    input.add({ x: 0, z: 0 }, true);
    input.add({ x: 2, z: 1 }, false);
    input.add({ x: 4, z: 0 }, false);
    expect(input.release()).toEqual([{ x: 0, z: 0 }, { x: 4, z: 0 }]);
  });
});
