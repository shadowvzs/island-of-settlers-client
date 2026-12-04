import { describe, expect, it } from "vitest";

import { createReliefHeights } from "../src/shared/world/cliff-relief";
import { CLIFF_LEVEL_HEIGHT } from "../src/shared/world/constants";
import { countUnreachableBuildable } from "../src/shared/world/editing/cliffs/cliff-reachability";
import { PICK_HEIGHT_RANGE } from "../src/render-common/ground-pick";
import type { CliffBrushSettings } from "../src/shared/world/editing/cliffs/cliff-stroke";
import { MAX_CLIFF_TOP_HEIGHT, MAX_FORMATION_HEIGHT } from "../src/shared/world/editing/cliffs/constants";
import { applyWorldDiff, createWorldSnapshot } from "../src/shared/world/editing/history/world-diff";
import { applyStampChanges, getTerrainApplyRegion } from "../src/shared/world/editing/terrain/terrain-apply";
import { TERRAIN_BRUSH_MODES } from "../src/shared/world/editing/terrain/terrain-brush";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { getCellTerrain } from "../src/shared/world/generation/gameplay";
import { createMapScenario, type MapScenario } from "../src/shared/world/map-scenario";
import { createMountainField } from "../src/shared/world/rock-cover";
import { createFormationParams, validRockFormations } from "../src/shared/world/rock-formations";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { writeMapFile } from "../src/shared/world/save/map-writer";
import { BLOCKING, BUILD, type WorldData } from "../src/shared/world/world-data";
import { brushStroke, findLiftedSpikes, flatWorld, planStroke, SHEER } from "./helpers/cliff-world";

const CENTRE = { x: 32, z: 32 };

const blockingAt = (world: WorldData, x: number, z: number) => getCellTerrain(world, world, x, z).blocking;
const wallCount = (world: WorldData) => world.cliffWall?.reduce((sum, value) => sum + value, 0) ?? 0;
/** Wall cells per CLIFF_STYLES index: [cliff faces, boulder bands]. */
const styleCounts = (world: WorldData) => {
  const counts = [0, 0];
  world.cliffWall?.forEach((wall, cell) => {
    if (wall) counts[world.cliffStyle?.[cell] ?? 0]! += 1;
  });
  return counts;
};

/** Cells along the +x ray from the centre: the first wall cell and the cells inside/outside it. */
const scanRay = (world: WorldData) => {
  const z = CENTRE.z;
  let wall = -1;
  for (let x = CENTRE.x; x < world.cellsX; x += 1) {
    if (world.cliffWall?.[z * world.cellsX + x]) { wall = x; break; }
  }
  return { inside: wall - 2, outside: wall + 2, wall, z };
};

describe("cliff brush: Sheer", () => {
  it.each([1, 2, 3])("raises a +%i plateau whose edge walls block like a cliff", levels => {
    const world = flatWorld();
    brushStroke(world, createTerrainEditState(), { ...SHEER, levels }, [CENTRE]);
    const centre = CENTRE.z * (world.cellsX + 1) + CENTRE.x;
    expect(world.heights[centre]).toBeCloseTo(2 + levels * CLIFF_LEVEL_HEIGHT, 5);
    expect(world.cliffLift![centre]).toBeCloseTo(levels * CLIFF_LEVEL_HEIGHT, 5);
    const { inside, outside, wall, z } = scanRay(world);
    expect(wall).toBeGreaterThan(CENTRE.x);
    expect(blockingAt(world, wall, z)).toBe(BLOCKING.cliff);
    expect(world.blocking[z * world.cellsX + wall]).toBe(BLOCKING.cliff);
    expect(blockingAt(world, inside, z)).toBe(BLOCKING.free);
    expect(blockingAt(world, outside, z)).toBe(BLOCKING.free);
  });

  it("keeps the raised top ordinary buildable land, not mountain rock", () => {
    const world = flatWorld();
    brushStroke(world, createTerrainEditState(), { ...SHEER, levels: 3, radius: 10 }, [CENTRE]);
    const top = CENTRE.z * world.cellsX + CENTRE.x;
    expect(world.heights[CENTRE.z * (world.cellsX + 1) + CENTRE.x]).toBeGreaterThan(5.2);
    expect(world.buildClass[top]).toBe(BUILD.large);
    const mountain = createMountainField(world, createReliefHeights(world));
    expect(mountain[CENTRE.z * (world.cellsX + 1) + CENTRE.x]).toBe(0);
  });

  it("lowers a -1 pit with a blocked rim and a usable floor", () => {
    const world = flatWorld();
    brushStroke(world, createTerrainEditState(), { ...SHEER, levels: -1 }, [CENTRE]);
    expect(world.heights[CENTRE.z * (world.cellsX + 1) + CENTRE.x]).toBeCloseTo(2 - CLIFF_LEVEL_HEIGHT, 5);
    const { inside, wall, z } = scanRay(world);
    expect(blockingAt(world, wall, z)).toBe(BLOCKING.cliff);
    expect(blockingAt(world, inside, z)).toBe(BLOCKING.free);
    expect(world.buildClass[z * world.cellsX + CENTRE.x]).toBe(BUILD.large);
  });

  it("keeps natural steps inside the painted area ordinary ground (walls only on the outline)", () => {
    const world = flatWorld();
    const stride = world.cellsX + 1;
    for (let z = 0; z <= world.cellsZ; z += 1) for (let x = CENTRE.x + 1; x <= world.cellsX; x += 1) {
      world.heights[z * stride + x] = 3.2;
    }
    brushStroke(world, createTerrainEditState(), { ...SHEER, levels: 2, roughness: 0 }, [CENTRE]);
    for (let z = CENTRE.z - 3; z <= CENTRE.z + 3; z += 1) {
      expect(world.cliffWall![z * world.cellsX + CENTRE.x]).toBe(0);
    }
  });

  it("stops stacked +8 strokes at the cliff top cap and reports it", () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    let refusal: string | null = null;
    for (let stroke = 0; stroke < 10 && !refusal; stroke += 1) {
      refusal = brushStroke(world, state, { ...SHEER, levels: 8 }, [CENTRE]).refusal;
    }
    expect(refusal).toBe("tooHigh");
    expect(Math.max(...world.heights)).toBeCloseTo(MAX_CLIFF_TOP_HEIGHT, 5);
    expect(PICK_HEIGHT_RANGE.max).toBeGreaterThan(MAX_CLIFF_TOP_HEIGHT);
  });

  it("lets formations reach the cliff top cap and no higher", () => {
    const formation = createFormationParams("pillar", 32, 32, 1);
    expect(validRockFormations([{ ...formation, height: MAX_FORMATION_HEIGHT }], 64, 64)).toBe(true);
    expect(validRockFormations([{ ...formation, height: MAX_FORMATION_HEIGHT + 0.1 }], 64, 64)).toBe(false);
    expect(MAX_FORMATION_HEIGHT).toBe(MAX_CLIFF_TOP_HEIGHT);
  });

  it("never stacks dabs of one stroke", () => {
    const world = flatWorld();
    brushStroke(world, createTerrainEditState(), SHEER, [CENTRE, { x: 33, z: 32 }, { x: 34, z: 33 }, CENTRE]);
    const highest = world.heights.reduce((top, height) => Math.max(top, height), -Infinity);
    expect(highest).toBeCloseTo(2 + CLIFF_LEVEL_HEIGHT, 5);
  });

  it("refuses to lower ground below sea level", () => {
    const world = flatWorld();
    const stroke = brushStroke(world, createTerrainEditState(), { ...SHEER, levels: -4 }, [CENTRE]);
    expect(stroke.refusal).toBe("belowSea");
    expect(wallCount(world)).toBe(0);
  });

  it("gives identical masks for the same seed and strokes, other outlines for another seed", () => {
    const points = [CENTRE, { x: 36, z: 30 }];
    const first = flatWorld(), second = flatWorld(), other = flatWorld();
    brushStroke(first, createTerrainEditState(), SHEER, points);
    brushStroke(second, createTerrainEditState(), SHEER, points);
    brushStroke(other, createTerrainEditState(), { ...SHEER, seed: 8 }, points);
    expect(second.cliffWall).toEqual(first.cliffWall);
    expect(second.cliffLift).toEqual(first.cliffLift);
    expect(other.cliffWall).not.toEqual(first.cliffWall);
  });

  it("clears buildings and roads on moved ground, units on a new wall; one undo restores them", () => {
    const world = flatWorld(), state = createTerrainEditState();
    const probe = structuredClone(world);
    brushStroke(probe, createTerrainEditState(), SHEER, [CENTRE]);
    const { inside, wall, z } = scanRay(probe);
    const unit = (id: number, x: number) =>
      ({ faction: 2, group: 0, heading: 0, id, rank: 0, type: "shield", x, z });
    world.scenario = {
      ...createMapScenario(),
      buildings: [{ defenders: 0, faction: 2, id: 1, rotation: 0, type: 1, x: 32, z: 32 }], kind: "adventure",
      roads: [
        { end: { x: 30, z: 35 }, start: { x: 28, z: 35 }, tier: "dirt" },
        { end: { x: 30, z: 12 }, start: { x: 28, z: 12 }, tier: "dirt" }
      ],
      units: [unit(2, wall + 0.5), unit(3, inside + 0.5), unit(4, 8.5)]
    } as MapScenario;
    const scenario = structuredClone(world.scenario);
    const snapshot = createWorldSnapshot(world, state);
    const { sculpts, stroke } = planStroke(world, SHEER, [CENTRE]);
    snapshot.capture({ cells: getTerrainApplyRegion(world, state, [], [], sculpts) });
    applyStampChanges(world, state, [], null, [], sculpts);
    expect(stroke.refusal).toBeNull();
    expect(world.heights[32 * (world.cellsX + 1) + 32]).toBeCloseTo(2 + CLIFF_LEVEL_HEIGHT, 5);
    expect(world.scenario!.buildings).toEqual([]);
    expect(world.scenario!.units.map(entry => entry.id)).toEqual([3, 4]);
    expect(world.scenario!.roads!.map(road => road.start.z)).toEqual([12]);
    expect(stroke.cleared).toMatchObject({ buildings: 1, roads: 1, units: 1 });
    applyWorldDiff(world, state, snapshot.diff()!, "before");
    expect(world.scenario).toEqual(scenario);
  });
});

/** The flat test world on rolling ground (two crossing waves up to about a level high). */
const unevenWorld = () => {
  const world = flatWorld();
  const stride = world.cellsX + 1;
  world.heights.forEach((height, vertex) => {
    const x = vertex % stride, z = Math.floor(vertex / stride);
    world.heights[vertex] = height + 0.9 * Math.sin(x * 0.7) * Math.cos(z * 0.55) + 0.4 * Math.sin((x + z) * 1.3);
  });
  return world;
};

describe("cliff brush: Sheer on uneven ground", () => {
  it.each([[3, 0.4], [7, 1], [11, 1], [19, 0.8]])("leaves no lifted tooth or one-vertex sliver (seed %i)",
    (seed, roughness) => {
      const world = unevenWorld();
      const raise = [{ x: 22, z: 24 }, { x: 25.5, z: 26.5 }, { x: 29, z: 25 }, { x: 33, z: 28.5 }];
      const lower = [{ x: 30, z: 38 }, { x: 34, z: 40.5 }, { x: 38, z: 39 }];
      brushStroke(world, createTerrainEditState(), { ...SHEER, radius: 3.5, roughness, seed }, raise);
      brushStroke(world, createTerrainEditState(), { ...SHEER, levels: -1, radius: 3.5, roughness, seed }, lower);
      expect(findLiftedSpikes(world)).toEqual([]);
      expect(wallCount(world)).toBeGreaterThan(0);
    });
});

describe("cliff brush: Auto cliff", () => {
  it("turns a tall soft rise into walls only on release", () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    const settings: CliffBrushSettings = { ...SHEER, mode: "auto", radius: 3, strength: 0.5 };
    const { sculpts } = planStroke(world, settings, Array.from({ length: 24 }, () => CENTRE));
    applyStampChanges(world, state, [], null, [], sculpts.slice(0, -1));
    expect(wallCount(world)).toBe(0);
    applyStampChanges(world, state, [], null, [], sculpts.slice(-1));
    expect(wallCount(world)).toBeGreaterThan(0);
    expect(world.cliffLift![CENTRE.z * (world.cellsX + 1) + CENTRE.x]).toBeGreaterThan(2.2);
  });
});

describe("cliff layers", () => {
  it.each([...TERRAIN_BRUSH_MODES, "reset"] as const)("are masked out of the Terrain-tab %s brush", mode => {
    const world = flatWorld();
    const state = createTerrainEditState();
    brushStroke(world, state, SHEER, [CENTRE]);
    const { wall, z } = scanRay(world);
    const before = world.heights.slice();
    applyStampChanges(world, state, [], null, [{ mode, radius: 6, strength: 2, targetHeight: 5, x: wall, z }]);
    const stride = world.cellsX + 1;
    for (const vertex of [z * stride + wall, z * stride + wall + 1, (z + 1) * stride + wall + 1]) {
      expect(world.heights[vertex]).toBe(before[vertex]);
    }
    expect(world.cliffWall![z * world.cellsX + wall]).toBe(1);
    expect(blockingAt(world, wall, z)).toBe(BLOCKING.cliff);
  });

  it.each(["map", "game"] as const)("survive a %s save and load", async profile => {
    const world = flatWorld();
    brushStroke(world, createTerrainEditState(), { ...SHEER, levels: 2 }, [CENTRE]);
    const input = { animals: [], name: "cliffs", savedAt: 0, source: "test" };
    const loaded = (await readMapFile(await writeMapFile(world, input, { profile }))).world;
    expect(loaded.cliffWall).toEqual(world.cliffWall);
    expect(loaded.cliffLift).toEqual(world.cliffLift);
    const { wall, z } = scanRay(loaded);
    expect(blockingAt(loaded, wall, z)).toBe(BLOCKING.cliff);
  });

  it("are restored with the heights by one undo step", () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    const heights = world.heights.slice();
    const snapshot = createWorldSnapshot(world, state);
    const { sculpts } = planStroke(world, { ...SHEER, levels: 2 }, [CENTRE]);
    snapshot.capture({ cells: getTerrainApplyRegion(world, state, [], [], sculpts) });
    applyStampChanges(world, state, [], null, [], sculpts);
    const diff = snapshot.diff()!;
    const wall = scanRay(world);
    applyWorldDiff(world, state, diff, "before");
    expect(world.heights).toEqual(heights);
    expect(wallCount(world)).toBe(0);
    expect(world.cliffLift!.every(value => value === 0)).toBe(true);
    expect(world.blocking[wall.z * world.cellsX + wall.wall]).not.toBe(BLOCKING.cliff);
    applyWorldDiff(world, state, diff, "after");
    expect(wallCount(world)).toBeGreaterThan(0);
    expect(world.blocking[wall.z * world.cellsX + wall.wall]).toBe(BLOCKING.cliff);
  });

  it("write the stroke's wall style, keep other walls' style and mix both styles on one map", () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    brushStroke(world, state, { ...SHEER, levels: 2, radius: 4 }, [{ x: 20, z: 32 }]);
    const [faces] = styleCounts(world);
    brushStroke(world, state, { ...SHEER, levels: 2, radius: 4, style: "boulders" }, [{ x: 44, z: 32 }]);
    expect(faces).toBeGreaterThan(0);
    expect(styleCounts(world)).toEqual([faces, expect.any(Number)]);
    expect(styleCounts(world)[1]).toBeGreaterThan(0);
    expect(world.cliffStyle!.every((style, cell) => style === 0 || world.cliffWall![cell] === 1)).toBe(true);
  });

  it.each(["map", "game"] as const)("keep the wall style through a %s save and load", async profile => {
    const world = flatWorld();
    brushStroke(world, createTerrainEditState(), { ...SHEER, levels: 2, style: "boulders" }, [CENTRE]);
    const input = { animals: [], name: "cliff styles", savedAt: 0, source: "test" };
    const loaded = (await readMapFile(await writeMapFile(world, input, { profile }))).world;
    expect(loaded.cliffStyle).toEqual(world.cliffStyle);
    expect(styleCounts(loaded)[1]).toBeGreaterThan(0);
  });

  it("restore the wall style by undo and redo", () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    brushStroke(world, state, { ...SHEER, levels: 2 }, [CENTRE]);
    const before = world.cliffStyle!.slice();
    const snapshot = createWorldSnapshot(world, state);
    const { sculpts } = planStroke(world, { ...SHEER, levels: 1, style: "boulders" }, [CENTRE]);
    snapshot.capture({ cells: getTerrainApplyRegion(world, state, [], [], sculpts) });
    applyStampChanges(world, state, [], null, [], sculpts);
    const after = world.cliffStyle!.slice();
    expect(after).not.toEqual(before);
    const diff = snapshot.diff()!;
    applyWorldDiff(world, state, diff, "before");
    expect(world.cliffStyle).toEqual(before);
    applyWorldDiff(world, state, diff, "after");
    expect(world.cliffStyle).toEqual(after);
  });

  it("report buildable land a ring of walls cuts off from the start", () => {
    const world = flatWorld();
    expect(countUnreachableBuildable(world)).toBe(0);
    brushStroke(world, createTerrainEditState(), { ...SHEER, levels: 2, roughness: 0 }, [CENTRE]);
    expect(countUnreachableBuildable(world)).toBeGreaterThan(20);
  });
});
