import { describe, expect, it } from "vitest";

import {
  type CliffRemovalSettings, createCliffRemovalStroke, getCliffRemovalDabRegion, isLiftedVertex
} from "../src/shared/world/editing/cliffs/cliff-removal";
import {
  createCliffRemovalDabSculpt, createCliffRemovalWallSculpt
} from "../src/shared/world/editing/cliffs/cliff-removal-walls";
import { CLIFF_WALL_RISE } from "../src/shared/world/editing/cliffs/constants";
import { applyWorldDiff, createWorldSnapshot } from "../src/shared/world/editing/history/world-diff";
import { placeProp } from "../src/shared/world/editing/prop-placement";
import { applyStampChanges, getTerrainApplyRegion } from "../src/shared/world/editing/terrain/terrain-apply";
import { createTerrainEditState, type TerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { EMPTY_REGION, unionRegions } from "../src/shared/world/grid-geometry";
import { createFormationParams } from "../src/shared/world/rock-formations";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { writeMapFile } from "../src/shared/world/save/map-writer";
import { BLOCKING, PROP, PROP_REMOVED, type WorldData } from "../src/shared/world/world-data";
import { brushStroke, flatWorld, SHEER } from "./helpers/cliff-world";

const CENTRE = { x: 32, z: 32 };
const REMOVE: CliffRemovalSettings = { radius: 6, roughness: 0.4, seed: 11, style: "cliff" };

type Point = { x: number; z: number };

/** One remover stroke's terrain batch jobs, as the editor queues them: the dabs, then the walls on release. */
const planRemoval = (world: WorldData, settings: CliffRemovalSettings, points: readonly Point[]) => {
  const stroke = createCliffRemovalStroke(world, settings);
  const dabs = points.map(point => createCliffRemovalDabSculpt(world, stroke, point));
  const dabCells = points.reduce((cells, point) =>
    unionRegions(cells, getCliffRemovalDabRegion(world, settings, point)), EMPTY_REGION);
  return { sculpts: [...dabs, createCliffRemovalWallSculpt(world, stroke, dabCells)], stroke };
};

const removeStroke = (world: WorldData, state: TerrainEditState, settings: CliffRemovalSettings,
  points: readonly Point[]) => {
  const { sculpts, stroke } = planRemoval(world, settings, points);
  applyStampChanges(world, state, [], null, [], sculpts);
  return stroke;
};

/** A gentle natural hill (no lift) over the whole map, so restored ground is not merely flat. */
const addNaturalRelief = (world: WorldData) => {
  const stride = world.cellsX + 1;
  for (let z = 0; z <= world.cellsZ; z += 1) {
    for (let x = 0; x <= world.cellsX; x += 1) {
      world.heights[z * stride + x] = 2 + 0.37 * Math.sin(x * 0.21) + 0.29 * Math.cos(z * 0.17);
    }
  }
};

const cornersOf = (world: WorldData, cell: number) => {
  const stride = world.cellsX + 1, x = cell % world.cellsX, z = Math.floor(cell / world.cellsX);
  const corner = z * stride + x;
  return [corner, corner + 1, corner + stride, corner + stride + 1];
};

/** Every wall cell stands on the remaining tier: a lifted corner and a corner rise of at least the keep rise. */
const expectWallsOnTier = (world: WorldData) => {
  world.cliffWall!.forEach((wall, cell) => {
    if (!wall) {
      expect(world.cliffStyle![cell]).toBe(0);
      return;
    }
    const corners = cornersOf(world, cell);
    const heights = corners.map(vertex => world.heights[vertex]!);
    expect(corners.some(vertex => isLiftedVertex(world.cliffLift, vertex))).toBe(true);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThanOrEqual(CLIFF_WALL_RISE.keep);
    expect(world.blocking[cell]).toBe(BLOCKING.cliff);
  });
};

/** Every cell between the tier and original ground with a Sheer rise is a wall: the tier edge stays closed. */
const expectClosedTierEdge = (world: WorldData) => {
  world.cliffWall!.forEach((wall, cell) => {
    const corners = cornersOf(world, cell);
    const lifted = corners.filter(vertex => isLiftedVertex(world.cliffLift, vertex)).length;
    const heights = corners.map(vertex => world.heights[vertex]!);
    const edge = lifted > 0 && lifted < 4 && Math.max(...heights) - Math.min(...heights) >= CLIFF_WALL_RISE.sheer;
    if (edge) expect(wall).toBe(1);
  });
};

/**
 * No lifted vertex next to the restored ground is left as a spike or sliver: at most two of its axis neighbours are
 * original ground, never two opposite ones (the Sheer outline may leave its own spikes elsewhere; the remover
 * answers only for its new edge).
 */
const expectNoSpikes = (world: WorldData, restored: ReadonlySet<number>) => {
  const stride = world.cellsX + 1;
  for (let z = 1; z < world.cellsZ; z += 1) {
    for (let x = 1; x < world.cellsX; x += 1) {
      if (!isLiftedVertex(world.cliffLift, z * stride + x)) continue;
      const neighbours = [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]].map(([nx, nz]) => nz! * stride + nx!);
      if (!neighbours.some(vertex => restored.has(vertex))) continue;
      const flat = neighbours.map(vertex => !isLiftedVertex(world.cliffLift, vertex));
      expect(flat.filter(Boolean).length).toBeLessThan(3);
      expect((flat[0] && flat[1]) || (flat[2] && flat[3])).toBe(false);
    }
  }
};

const countWalls = (world: WorldData) => world.cliffWall?.reduce((sum, value) => sum + value, 0) ?? 0;

describe("cliff remover: ground", () => {
  it.each([2, -1])("returns a %i level tier to the ground under it exactly", levels => {
    const world = flatWorld();
    addNaturalRelief(world);
    const original = world.heights.slice();
    const state = createTerrainEditState();
    brushStroke(world, state, { ...SHEER, levels }, [CENTRE]);
    expect(countWalls(world)).toBeGreaterThan(0);
    removeStroke(world, state, { ...REMOVE, radius: 12 }, [CENTRE]);
    // Exact up to one float32 step: the Sheer brush stores its lift as a float32 difference.
    world.heights.forEach((height, vertex) => expect(Math.abs(height - original[vertex]!)).toBeLessThan(1e-6));
    expect(world.cliffLift!.every(lift => lift === 0)).toBe(true);
    expect(countWalls(world)).toBe(0);
    expect(world.cliffStyle!.every(style => style === 0)).toBe(true);
  });

  it("leaves natural hills and ground without lift untouched", () => {
    const world = flatWorld();
    addNaturalRelief(world);
    const original = world.heights.slice();
    const stroke = removeStroke(world, createTerrainEditState(), REMOVE, [CENTRE]);
    // Exact up to one float32 step: the Sheer brush stores its lift as a float32 difference.
    world.heights.forEach((height, vertex) => expect(Math.abs(height - original[vertex]!)).toBeLessThan(1e-6));
    expect(stroke.changed.size).toBe(0);
  });

  it("keeps a closed, valid wall along the remaining tier's new edge after a partial removal", () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    brushStroke(world, state, { ...SHEER, levels: 2, radius: 9 }, [CENTRE]);
    const stroke = removeStroke(world, state, REMOVE,
      [{ x: CENTRE.x + 7, z: CENTRE.z }, { x: CENTRE.x + 7, z: CENTRE.z + 3 }]);
    const stride = world.cellsX + 1;
    expect(isLiftedVertex(world.cliffLift, CENTRE.z * stride + CENTRE.x - 4)).toBe(true);
    expect(isLiftedVertex(world.cliffLift, CENTRE.z * stride + CENTRE.x + 7)).toBe(false);
    expect(world.blocking[CENTRE.z * world.cellsX + CENTRE.x + 7]).toBe(BLOCKING.free);
    expectWallsOnTier(world);
    expectClosedTierEdge(world);
    expectNoSpikes(world, stroke.changed);
  });

  it("refuses lifted ground of authored roads and leaves it raised", () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    brushStroke(world, state, { ...SHEER, levels: 2, radius: 9 }, [CENTRE]);
    world.scenario = { buildings: [], roads: [{ end: { x: 36, z: 32 }, start: { x: 28, z: 32 } }] } as never;
    const stroke = removeStroke(world, state, REMOVE, [CENTRE]);
    expect(stroke.refusal).toBe("blocked");
    expect(isLiftedVertex(world.cliffLift, CENTRE.z * (world.cellsX + 1) + CENTRE.x)).toBe(true);
  });
});

describe("cliff remover: objects", () => {
  it("removes the formations touching the brush and keeps the others", () => {
    const world = flatWorld();
    const near = createFormationParams("pillar", CENTRE.x + 2, CENTRE.z, 1);
    const far = createFormationParams("butte", 12, 12, 2);
    world.rockFormations = [near, far];
    const stroke = removeStroke(world, createTerrainEditState(), REMOVE, [CENTRE]);
    expect(world.rockFormations).toEqual([far]);
    expect(stroke.formations).toEqual([near]);
  });

  it("removes only small stones and pebbles; trees, plants and quarry rocks stay", () => {
    const world = flatWorld();
    const place = (kind: number, dx: number) =>
      placeProp(world, { kind, seed: dx + 5, x: CENTRE.x + dx + 0.5, z: CENTRE.z + 0.5 }) as number;
    const rocks = [place(PROP.smallRock, -2), place(PROP.pebbles, -1)];
    const kept = [place(PROP.largeRock, 0), place(PROP.broadleafTree, 1), place(PROP.bush, 2)];
    const outside = placeProp(world, { kind: PROP.smallRock, seed: 3, x: 6.5, z: 6.5 }) as number;
    const stroke = removeStroke(world, createTerrainEditState(), REMOVE, [CENTRE]);
    expect([...stroke.props].sort((a, b) => a - b)).toEqual([...rocks].sort((a, b) => a - b));
    for (const index of rocks) expect(world.props.types[index]).toBe(PROP_REMOVED);
    for (const index of [...kept, outside]) expect(world.props.types[index]).not.toBe(PROP_REMOVED);
  });
});

describe("cliff remover: history and saves", () => {
  it("restores heights, lift, walls, styles, formations and props with one undo step", () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    brushStroke(world, state, { ...SHEER, levels: 2, radius: 9, style: "boulders" }, [CENTRE]);
    world.rockFormations = [createFormationParams("hoodoo", CENTRE.x + 5, CENTRE.z, 4)];
    const stone = placeProp(world, { kind: PROP.smallRock, seed: 4, x: CENTRE.x + 6.5, z: CENTRE.z + 0.5 });
    const before = structuredClone({ formations: world.rockFormations, heights: world.heights,
      lift: world.cliffLift, style: world.cliffStyle, types: world.props.types, wall: world.cliffWall });
    const snapshot = createWorldSnapshot(world, state);
    const points = [{ x: CENTRE.x + 7, z: CENTRE.z }];
    const { sculpts } = planRemoval(world, REMOVE, points);
    snapshot.capture({ cells: getTerrainApplyRegion(world, state, [], [], sculpts) });
    applyStampChanges(world, state, [], null, [], sculpts);
    expect(world.rockFormations).toBeUndefined();
    expect(world.props.types[stone as number]).toBe(PROP_REMOVED);
    const after = structuredClone({ heights: world.heights, lift: world.cliffLift, wall: world.cliffWall });
    const diff = snapshot.diff()!;
    applyWorldDiff(world, state, diff, "before");
    expect(world.heights).toEqual(before.heights);
    expect(world.cliffLift).toEqual(before.lift);
    expect(world.cliffWall).toEqual(before.wall);
    expect(world.cliffStyle).toEqual(before.style);
    expect(world.rockFormations).toEqual(before.formations);
    expect(world.props.types).toEqual(before.types);
    applyWorldDiff(world, state, diff, "after");
    expect(world.heights).toEqual(after.heights);
    expect(world.cliffLift).toEqual(after.lift);
    expect(world.cliffWall).toEqual(after.wall);
    expect(world.rockFormations).toBeUndefined();
  });

  it("survives a map save and load after a partial removal", async () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    brushStroke(world, state, { ...SHEER, levels: 2, radius: 9 }, [CENTRE]);
    removeStroke(world, state, REMOVE, [{ x: CENTRE.x + 7, z: CENTRE.z }]);
    const input = { animals: [], name: "removed cliffs", savedAt: 0, source: "test" };
    const loaded = (await readMapFile(await writeMapFile(world, input, { profile: "map" }))).world;
    expect(loaded.cliffWall).toEqual(world.cliffWall);
    expect(loaded.cliffLift).toEqual(world.cliffLift);
    expect(loaded.heights).toEqual(world.heights);
  });
});
