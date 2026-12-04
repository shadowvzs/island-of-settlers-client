import { describe, expect, it } from "vitest";

import { roadGroundPassable } from "../src/shared/settlement/road-ground-passability";
import type { RoadSegment } from "../src/shared/settlement/road-types";
import { applyWorldDiff, createWorldSnapshot } from "../src/shared/world/editing/history/world-diff";
import { placeProp } from "../src/shared/world/editing/prop-placement";
import { checkRampChange, createRampSculpt } from "../src/shared/world/editing/ramps/ramp-sculpt";
import { applyStampChanges, getTerrainApplyRegion } from "../src/shared/world/editing/terrain/terrain-apply";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { getCellTerrain } from "../src/shared/world/generation/gameplay";
import { RAMP_ROCK_DROP } from "../src/shared/world/cliff-relief";
import { createMapScenario } from "../src/shared/world/map-scenario";
import { RAMP_CELL, RAMP_HIDDEN_WALL, RAMP_RISE } from "../src/shared/world/ramps";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { writeMapFile } from "../src/shared/world/save/map-writer";
import { assignTilePolicies, TILE_ACCESS } from "../src/shared/world/tile-buildable";
import {
  BLOCKING, MATERIAL, MATERIAL_COUNT, PROP, PROP_REMOVED, type WorldData
} from "../src/shared/world/world-data";
import {
  applyRamps, brushStroke as cliffStroke, createTestRamp, flatWorld, RAMP_TOP, SHEER
} from "./helpers/cliff-world";

const TOP = RAMP_TOP;

/** A round tier of `levels` (radius 8, smooth outline) at the map's centre, the tile policies derived. */
const tierWorld = (levels: number) => {
  const world = flatWorld(), state = createTerrainEditState();
  cliffStroke(world, state, { ...SHEER, levels, radius: 8, roughness: 0 }, [{ x: 32, z: 32 }]);
  assignTilePolicies(world);
  return { state, world };
};

const createRamp = createTestRamp;

const cellOf = (world: WorldData, x: number, z: number) => Math.floor(z) * world.cellsX + Math.floor(x);

/** Whether open ground (4-connected, no wall, water or cliff slope) leads from one point to the other. */
const isWalkable = (world: WorldData, from: { x: number; z: number }, to: { x: number; z: number }) => {
  const seen = new Uint8Array(world.cellsX * world.cellsZ), queue = [cellOf(world, from.x, from.z)];
  seen[queue[0]!] = 1;
  for (let next = 0; next < queue.length; next += 1) {
    const cell = queue[next]!, x = cell % world.cellsX, z = Math.floor(cell / world.cellsX);
    if (cell === cellOf(world, to.x, to.z)) return true;
    for (const [nx, nz] of [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]] as const) {
      if (nx < 0 || nz < 0 || nx >= world.cellsX || nz >= world.cellsZ) continue;
      const near = nz * world.cellsX + nx;
      if (seen[near] || getCellTerrain(world, world, nx, nz).blocking !== BLOCKING.free) continue;
      seen[near] = 1;
      queue.push(near);
    }
  }
  return false;
};

/**
 * A 2-level tier (radius 14) with a 2-level tier (radius 6) on its west side: a ramp starting on the upper tier near
 * its south wall runs east down onto the lower one, so the middle tier lies past its top end beside its south shoulder.
 */
const nestedCornerWorld = () => {
  const world = flatWorld(), state = createTerrainEditState();
  cliffStroke(world, state, { ...SHEER, levels: 2, radius: 14, roughness: 0 }, [{ x: 32, z: 32 }]);
  cliffStroke(world, state, { ...SHEER, levels: 2, radius: 6, roughness: 0 }, [{ x: 26, z: 32 }]);
  return { state, world };
};
const CORNER_RAMP_PATH = [{ x: 29, z: 35 }, { x: 37, z: 35 }, { x: 44, z: 35 }];

const listSurfaceCells = (world: WorldData) =>
  [...world.rampCell!.keys()].filter(cell => world.rampCell![cell] === RAMP_CELL.surface);

const getRise = (world: WorldData, cell: number) => {
  const stride = world.cellsX + 1, corner = Math.floor(cell / world.cellsX) * stride + (cell % world.cellsX);
  const corners = [corner, corner + 1, corner + stride, corner + stride + 1].map(vertex => world.heights[vertex]!);
  return Math.max(...corners) - Math.min(...corners);
};

describe("ramps (terrain tiers plan v2, A2)", () => {
  it.each([1, 3])("join a %i-level tier's top to the ground below: walkable, no wall on the surface", levels => {
    const { state, world } = tierWorld(levels);
    expect(isWalkable(world, TOP, { x: 46, z: 32 })).toBe(false);
    applyRamps(world, state, [createRamp()]);
    expect(isWalkable(world, TOP, { x: 46, z: 32 })).toBe(true);
    const surface = listSurfaceCells(world);
    expect(surface.length).toBeGreaterThan(30);
    for (const cell of surface) {
      expect(world.cliffWall![cell]).not.toBe(1);
      expect(getRise(world, cell)).toBeLessThanOrEqual(RAMP_RISE.road);
    }
    expect(world.cliffWall!.some(wall => wall === RAMP_HIDDEN_WALL)).toBe(true);
    expect(world.cliffWall!.some(wall => wall === 1)).toBe(true);
  });

  it("carries a road from the top to the foot", () => {
    const { state, world } = tierWorld(3);
    applyRamps(world, state, [createRamp()]);
    const roads: RoadSegment[] = Array.from({ length: 16 }, (_, step) => ({
      end: { x: TOP.x + step + 1, z: 32 }, start: { x: TOP.x + step, z: 32 }, tier: "dirt"
    }));
    expect(roadGroundPassable(world, roads)).toBe(true);
    for (const cell of listSurfaceCells(world)) expect(world.tileAccess![cell]! & TILE_ACCESS.road).not.toBe(0);
  });

  it("makes every surface cell steeper than 20 degrees road-only (no buildings, no fields), gentler ones not", () => {
    const { state, world } = tierWorld(3);
    applyRamps(world, state, [createRamp()]);
    const surface = listSurfaceCells(world);
    const steep = surface.filter(cell => getRise(world, cell) > RAMP_RISE.buildable);
    const gentle = surface.filter(cell => getRise(world, cell) <= RAMP_RISE.buildable);
    expect(steep.length).toBeGreaterThan(0);
    expect(gentle.length).toBeGreaterThan(0);
    for (const cell of steep) {
      expect(world.tileBuildable![cell]).toBe(0);
      expect(world.tileAccess![cell]! & TILE_ACCESS.field).toBe(0);
    }
    expect(gentle.some(cell => world.tileBuildable![cell] !== 0)).toBe(true);
  });

  it("refuses a ramp that does not lead from a tier's top to lower ground, or is too steep", () => {
    const { world } = tierWorld(3);
    const flat = createRamp({ path: [{ x: 44, z: 20 }, { x: 54, z: 20 }] });
    expect(checkRampChange(world, [], [flat]).refusal).toBe("rampEnds");
    const short = createRamp({ path: [{ x: 37, z: 32 }, { x: 42, z: 32 }] });
    expect(checkRampChange(world, [], [short]).refusal).toBe("rampSteep");
    const upward = createRamp({ path: [{ x: 46, z: 32 }, { x: 37, z: 32.3 }, TOP] });
    expect(checkRampChange(world, [], [upward]).refusal).toBeNull();
  });

  it.each([["top first", CORNER_RAMP_PATH], ["foot first", [...CORNER_RAMP_PATH].reverse()]])(
    "grades its shoulder past the top end down onto the lower tier there, with no thin rock step (%s)",
    (_, path) => {
      const { state, world } = nestedCornerWorld();
      const middleLift = world.cliffLift![42 * (world.cellsX + 1) + 36]!;
      applyRamps(world, state, [createRamp({ path })]);
      const stride = world.cellsX + 1;
      // the cells west of the top end and south of the upper tier's wall, all four corners on the middle tier
      for (let z = 38; z < 44; z += 1) {
        for (let x = 20; x < 29; x += 1) {
          const corner = z * stride + x;
          const corners = [corner, corner + 1, corner + stride, corner + stride + 1];
          if (corners.some(vertex => world.cliffLift![vertex]! !== middleLift)) continue;
          expect(getRise(world, z * world.cellsX + x)).toBeLessThan(RAMP_ROCK_DROP);
        }
      }
      // the shoulder reaches onto the middle tier past the end: its corner is graded, not cut square
      expect(world.heights[38 * stride + 27]!).toBeGreaterThan(world.heights[38 * stride + 24]! + 1);
    });

  it("gives the ground and the walls back when it is removed", () => {
    const { state, world } = tierWorld(2);
    const heights = world.heights.slice(), walls = world.cliffWall!.slice();
    applyRamps(world, state, [createRamp()]);
    expect(world.heights).not.toEqual(heights);
    applyRamps(world, state, []);
    world.heights.forEach((height, vertex) => expect(height).toBeCloseTo(heights[vertex]!, 5));
    expect(world.cliffWall).toEqual(walls);
    expect(world.ramps).toBeUndefined();
  });

  it("paints its surface with its tile, and a changed tile repaints it", () => {
    const { state, world } = tierWorld(2);
    const centre = 32 * (world.cellsX + 1) + 41;
    const materialAt = (vertex: number) => world.splat.subarray(vertex * MATERIAL_COUNT, (vertex + 1) * MATERIAL_COUNT);
    applyRamps(world, state, [createRamp()]);
    expect(materialAt(centre)[MATERIAL.dirt]).toBe(255);
    applyRamps(world, state, [createRamp({ tile: MATERIAL.gravel })]);
    expect(materialAt(centre)[MATERIAL.gravel]).toBe(255);
    expect(materialAt(centre)[MATERIAL.dirt]).toBe(0);
  });

  it("is undone and redone in one step", () => {
    const { state, world } = tierWorld(2);
    const heights = world.heights.slice(), splat = world.splat.slice();
    const snapshot = createWorldSnapshot(world, state);
    const sculpts = [createRampSculpt(world, [], [createRamp()])];
    snapshot.capture({ cells: getTerrainApplyRegion(world, state, [], [], sculpts) });
    applyStampChanges(world, state, [], null, [], sculpts);
    const after = world.heights.slice();
    const diff = snapshot.diff()!;
    applyWorldDiff(world, state, diff, "before");
    expect(world.heights).toEqual(heights);
    expect(world.splat).toEqual(splat);
    expect(world.ramps).toBeUndefined();
    applyWorldDiff(world, state, diff, "after");
    expect(world.heights).toEqual(after);
    expect(world.ramps).toHaveLength(1);
  });

  it("clears authored objects and props on its surface and shoulders; one undo step restores them", () => {
    const { state, world } = tierWorld(2);
    const tree = placeProp(world, { kind: PROP.broadleafTree, seed: 3, x: 41.5, z: 32.5 });
    const rock = placeProp(world, { kind: PROP.largeRock, seed: 4, x: 43.5, z: 30.5 });
    const far = placeProp(world, { kind: PROP.broadleafTree, seed: 5, x: 50.5, z: 50.5 });
    const unit = (id: number, x: number, z: number) =>
      ({ faction: 2, group: 0, heading: 0, id, rank: 0, type: "shield" as const, x, z });
    world.scenario = {
      ...createMapScenario(),
      buildings: [{ defenders: 0, faction: 2, id: 1, rotation: 0, type: 1, x: 42, z: 32 }], kind: "adventure",
      units: [unit(2, 44.5, 33.5), unit(3, 10.5, 10.5)]
    };
    const scenario = structuredClone(world.scenario), types = world.props.types.slice();
    const snapshot = createWorldSnapshot(world, state);
    const sculpts = [createRampSculpt(world, [], [createRamp()])];
    snapshot.capture({ cells: getTerrainApplyRegion(world, state, [], [], sculpts) });
    applyStampChanges(world, state, [], null, [], sculpts);
    expect(world.ramps).toHaveLength(1);
    expect(world.scenario.buildings).toEqual([]);
    expect(world.scenario.units.map(entry => entry.id)).toEqual([3]);
    for (const index of [tree, rock]) expect(world.props.types[index as number]).toBe(PROP_REMOVED);
    expect(world.props.types[far as number]).toBe(PROP.broadleafTree);
    expect(sculpts[0]!.getCleared()).toMatchObject({ buildings: 1, stones: 1, trees: 1, units: 1 });
    applyWorldDiff(world, state, snapshot.diff()!, "before");
    expect(world.scenario).toEqual(scenario);
    expect(world.props.types).toEqual(types);
  });

  it.each(["map", "game"] as const)("survives a %s save and load", async profile => {
    const { state, world } = tierWorld(2);
    applyRamps(world, state, [createRamp()]);
    const input = { animals: [], name: "ramps", savedAt: 0, source: "test" };
    const loaded = (await readMapFile(await writeMapFile(world, input, { profile }))).world;
    expect(loaded.ramps).toEqual(world.ramps);
    expect(loaded.rampDelta).toEqual(world.rampDelta);
    expect(loaded.rampCell).toEqual(world.rampCell);
    expect(loaded.splat).toEqual(world.splat);
    expect(loaded.cliffWall).toEqual(world.cliffWall);
  });
});
