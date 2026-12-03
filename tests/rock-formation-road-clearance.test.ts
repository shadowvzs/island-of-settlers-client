import { describe, expect, it } from "vitest";

import { planRoadDecorationPlacement } from "../src/shared/settlement/road-decoration-placement";
import { createRoadNetwork, type RoadWorld } from "../src/shared/settlement/road-network";
import { getCellTerrain } from "../src/shared/world/generation/gameplay";
import {
  doesLineCrossTightRock, FORMATION_ROAD, formationRoadAt, isAreaUnderRock, isRoadStepTooTight,
  refreshFormationLayers, ROAD_ROCK_CLEARANCE
} from "../src/shared/world/rock-formation-road-clearance";
import { ARCH_LIMITS } from "../src/shared/world/rock-arch";
import { createFormationParams, type FormationParams } from "../src/shared/world/rock-formations";
import { BLOCKING } from "../src/shared/world/world-data";

const SIZE = 64;

/** A flat island with the formations' derived layers and their footprint as cliff blocking. */
const gateWorld = (formations: FormationParams[]) => {
  const world = {
    blocking: new Uint8Array(SIZE * SIZE), cellsX: SIZE, cellsZ: SIZE,
    formationFootprint: undefined as Uint8Array | undefined,
    formationRoadClearance: undefined as Uint8Array | undefined,
    heights: new Float32Array((SIZE + 1) * (SIZE + 1)).fill(2), rockFormations: formations,
    waterDepth: new Float32Array((SIZE + 1) * (SIZE + 1))
  };
  refreshFormationLayers(world);
  world.formationFootprint!.forEach((rock, cell) => { if (rock) world.blocking[cell] = BLOCKING.cliff; });
  return world;
};

/** A point `along` the passage and `across` it from the gate's centre. */
const gatePoint = (centre: number, angle: number, along: number, across: number) => ({
  x: centre + Math.cos(angle) * along - Math.sin(angle) * across,
  z: centre + Math.sin(angle) * along + Math.cos(angle) * across
});

const snap = (point: { x: number; z: number }) =>
  ({ x: Math.round(point.x * 2) / 2, z: Math.round(point.z * 2) / 2 });

const wideArch = (centre = 32, angle = 0): FormationParams => ({
  ...createFormationParams("arch", centre, centre, 9001), archWidth: 16, gateHeight: 4, gateWidth: 7,
  passageAngle: angle
});

const narrowArch = (centre = 32, angle = 0): FormationParams => ({
  ...createFormationParams("arch", centre, centre, 4242), archWidth: 6, gateHeight: ARCH_LIMITS.clearance,
  gateWidth: ARCH_LIMITS.gateWidth.min, passageAngle: angle
});

/**
 * Farthest a roadable node of the narrowest gate lies off its centre line: half the gate less the verge
 * reach, plus the rough widening of the opening and the bevelled mouths.
 */
const NARROW_CENTRE_BAND = ARCH_LIMITS.gateWidth.min / 2 - ROAD_ROCK_CLEARANCE.sideHalfWidth + 0.25;

/** Every road node under the formation's rock, with its offset from the gate's centre line. */
const nodesUnderRock = (world: ReturnType<typeof gateWorld>, centre: number, angle: number) => {
  const nodes: { across: number; value: number }[] = [];
  for (let z = centre - 8; z <= centre + 8; z += 0.5) {
    for (let x = centre - 8; x <= centre + 8; x += 0.5) {
      const value = formationRoadAt(world, x, z);
      if (value === FORMATION_ROAD.open) continue;
      nodes.push({ across: -(x - centre) * Math.sin(angle) + (z - centre) * Math.cos(angle), value });
    }
  }
  return nodes;
};

describe("road room under rock formations", () => {
  it("derives the clearance from the road, its verges and twice the settler height", () => {
    expect(ROAD_ROCK_CLEARANCE.roadHeight).toBeCloseTo(2.125);
    expect(ROAD_ROCK_CLEARANCE.roadHalfWidth).toBeCloseTo(0.65);
    expect(ROAD_ROCK_CLEARANCE.sideHalfWidth).toBeCloseTo(1.15);
  });

  it("lets a road and its carriers' route run through a wide, high arch gate", () => {
    const world = gateWorld([wideArch()]);
    const roads = createRoadNetwork(world as RoadWorld);
    const start = { x: 22, z: 32 }, end = { x: 42, z: 32 };
    expect(roads.addRoad(start, end)).toBe(true);
    const underRock = roads.segments().filter((segment) =>
      formationRoadAt(world, segment.start.x, segment.start.z) === FORMATION_ROAD.roadable);
    expect(underRock.length).toBeGreaterThan(4);
    expect(roads.route(start, end)?.points.length).toBeGreaterThan(20);
  });

  it("refuses a road beside the centre of the narrowest, lowest gate but keeps it walkable", () => {
    const world = gateWorld([narrowArch()]);
    const inside = { x: 32, z: 32.5 };
    expect(formationRoadAt(world, inside.x, inside.z)).toBe(FORMATION_ROAD.tooTight);
    expect(world.formationFootprint![32 * SIZE + 32]).toBe(0);
    expect(getCellTerrain(world, world, 32, 32).blocking).toBe(BLOCKING.free);
    expect(isRoadStepTooTight(world, { x: 31.5, z: 32.5 }, inside)).toBe(true);
    expect(createRoadNetwork(world as RoadWorld).planRoad({ x: 24, z: 32.5 }, inside)).toBeNull();
    expect(doesLineCrossTightRock(world, { x: 24, z: 32.5 }, { x: 40, z: 32.5 })).toBe(true);
  });

  it("keeps only the narrowest gate's centre line roadable, at any angle and grid offset", () => {
    for (const [angle, centre] of [[0, 32], [0.4, 32.25], [0.785, 32.5], [1.2, 32]] as const) {
      const nodes = nodesUnderRock(gateWorld([narrowArch(centre, angle)]), centre, angle);
      const roadable = nodes.filter(({ value }) => value === FORMATION_ROAD.roadable);
      expect(nodes.length, `${angle}`).toBeGreaterThan(10);
      for (const { across } of roadable) expect(Math.abs(across), `${angle}`).toBeLessThan(NARROW_CENTRE_BAND);
    }
  });

  it("builds roads through a wide gate at any angle and grid offset", () => {
    for (const [angle, centre] of [[0.4, 32.25], [0.785, 32.5], [1.2, 32], [2.6, 32.5]] as const) {
      const world = gateWorld([wideArch(centre, angle)]);
      const start = snap(gatePoint(centre, angle, -9, 0)), end = snap(gatePoint(centre, angle, 9, 0));
      const roads = createRoadNetwork(world as RoadWorld);
      expect(roads.addRoad(start, end), `${angle}`).toBe(true);
      const nodes = nodesUnderRock(world, centre, angle);
      for (const { across, value } of nodes) {
        if (Math.abs(across) < 2) expect(value, `${angle} ${across}`).toBe(FORMATION_ROAD.roadable);
      }
    }
  });

  it("applies the same rule to gates carved through a butte", () => {
    const carve = (width: number, height: number): FormationParams => ({
      ...createFormationParams("butte", 32, 32, 5150),
      cuts: [{ angle: 0.3, dx: 0, dz: 0, height, shape: "gate", width }]
    });
    const wide = gateWorld([carve(7, 4)]);
    expect(formationRoadAt(wide, 32, 32)).toBe(FORMATION_ROAD.roadable);
    const start = snap(gatePoint(32, 0.3, -9, 0)), end = snap(gatePoint(32, 0.3, 9, 0));
    expect(createRoadNetwork(wide as RoadWorld).addRoad(start, end)).toBe(true);
    const nodes = nodesUnderRock(gateWorld([carve(3, ARCH_LIMITS.clearance)]), 32, 0.3);
    expect(nodes.some(({ value }) => value === FORMATION_ROAD.tooTight)).toBe(true);
    for (const { across, value } of nodes) {
      if (value === FORMATION_ROAD.roadable) expect(Math.abs(across)).toBeLessThan(NARROW_CENTRE_BAND);
    }
  });

  it("keeps road decorations out from under the rock", () => {
    const world = gateWorld([wideArch()]);
    expect(isAreaUnderRock(world, 31.6, 31.6, 32.4, 32.4)).toBe(true);
    expect(isAreaUnderRock(world, 20, 20, 21, 21)).toBe(false);
    const context = {
      heightAt: () => 2, isFree: () => true, isOwned: () => true, nation: "roman" as const, roads: [],
      isUnderRock: (bounds: { max: readonly number[]; min: readonly number[] }) =>
        isAreaUnderRock(world, bounds.min[0]!, bounds.min[2]!, bounds.max[0]!, bounds.max[2]!)
    };
    const order = { decoration: "viking-timber-portal", yaw: 0 };
    expect(planRoadDecorationPlacement({ ...order, position: { x: 32, z: 32 } }, context))
      .toEqual({ ok: false, reason: "under-rock" });
    expect(planRoadDecorationPlacement({ ...order, position: { x: 20, z: 32 } }, context).ok).toBe(true);
  });
});
