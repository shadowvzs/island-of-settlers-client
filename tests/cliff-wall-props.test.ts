import { describe, expect, it } from "vitest";

import {
  createCliffRemovalStroke, getCliffRemovalDabRegion
} from "../src/shared/world/editing/cliffs/cliff-removal";
import {
  createCliffRemovalDabSculpt, createCliffRemovalWallSculpt
} from "../src/shared/world/editing/cliffs/cliff-removal-walls";
import { isInCliffWallZone } from "../src/shared/world/editing/cliffs/cliff-wall-props";
import { ROCK_MOVE_REACH } from "../src/shared/world/editing/cliffs/constants";
import { applyWorldDiff, createWorldSnapshot } from "../src/shared/world/editing/history/world-diff";
import { placeProp } from "../src/shared/world/editing/prop-placement";
import {
  nativeFeatureStoneRadius
} from "../src/shared/world/editing/terrain/generated-feature-prop-bounds";
import { applyStampChanges, getTerrainApplyRegion } from "../src/shared/world/editing/terrain/terrain-apply";
import { createTerrainEditState, type TerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { BLOCKING, PROP, PROP_REMOVED, type WorldData } from "../src/shared/world/world-data";
import { brushStroke, flatWorld, planStroke, SHEER } from "./helpers/cliff-world";

const CENTRE = { x: 32, z: 32 };
const SETTINGS = { ...SHEER, levels: 2 };

/**
 * The first wall cell east (or west) of the centre on its row that the stroke makes on a flat world (found on a
 * copy, so props can be placed there first).
 */
const findWallCell = (world: WorldData, step = 1) => {
  const probe = structuredClone(world);
  brushStroke(probe, createTerrainEditState(), SETTINGS, [CENTRE]);
  const row = CENTRE.z;
  for (let x = CENTRE.x; x >= 0 && x < probe.cellsX; x += step) {
    if (probe.cliffWall![row * probe.cellsX + x] === 1) return { x, z: row };
  }
  throw new Error("the stroke made no wall on its centre row");
};

/** The wall cell's row east of the centre: the last top cell before the wall and the first foot cell after it. */
const findWallSides = (world: WorldData) => {
  const probe = structuredClone(world);
  brushStroke(probe, createTerrainEditState(), SETTINGS, [CENTRE]);
  const wall = findWallCell(world);
  let footX = wall.x;
  while (probe.cliffWall![wall.z * probe.cellsX + footX] === 1) footX += 1;
  return { footX, topX: wall.x - 1, z: wall.z };
};

/** Mean Cliff brush lift of the cell under the prop. */
const readPropCellLift = (world: WorldData, index: number) => {
  const stride = world.cellsX + 1;
  const corner = Math.floor(world.props.z[index]!) * stride + Math.floor(world.props.x[index]!);
  const lift = world.cliffLift!;
  return (lift[corner]! + lift[corner + 1]! + lift[corner + stride]! + lift[corner + stride + 1]!) / 4;
};

const place = (world: WorldData, kind: number, x: number, z: number) => {
  const index = placeProp(world, { kind, seed: Math.round(x * 31 + z * 7), x, z });
  if (typeof index !== "number") throw new Error(`could not place prop ${kind}: ${index}`);
  return index;
};

describe("cliff brush: props in new walls", () => {
  it("removes small stones, pebbles, trees and plants in a wall cell and keeps those on the top and the foot", () => {
    const world = flatWorld();
    const wall = findWallCell(world);
    const westWall = findWallCell(world, -1);
    const swallowed = [
      place(world, PROP.smallRock, wall.x + 0.3, wall.z + 0.3),
      place(world, PROP.pebbles, wall.x + 0.7, wall.z + 0.3),
      place(world, PROP.broadleafTree, westWall.x + 0.5, westWall.z + 0.5)
    ];
    const kept = [
      place(world, PROP.smallRock, CENTRE.x + 0.5, CENTRE.z + 0.5),
      place(world, PROP.bush, CENTRE.x - 1.5, CENTRE.z + 0.5),
      place(world, PROP.coniferTree, wall.x + 5.5, wall.z + 0.5)
    ];
    brushStroke(world, createTerrainEditState(), SETTINGS, [CENTRE]);
    for (const index of swallowed) expect(world.props.types[index]).toBe(PROP_REMOVED);
    for (const index of kept) expect(world.props.types[index]).not.toBe(PROP_REMOVED);
  });

  it("moves a quarry rock whose stones overhang the top's break line inward onto the top", () => {
    const world = flatWorld();
    const { topX, z } = findWallSides(world);
    const rock = place(world, PROP.largeRock, topX + 0.5, z + 0.5);
    expect(isInCliffWallZone(world, topX + 0.5, z + 0.5)).toBe(false);
    const stroke = brushStroke(world, createTerrainEditState(), SETTINGS, [CENTRE]);
    expect(stroke.refusal).toBeNull();
    expect(world.props.types[rock]).toBe(PROP.largeRock);
    const x = world.props.x[rock]!;
    expect(x).toBeLessThan(topX + 0.5);
    expect(isInCliffWallZone(world, x, world.props.z[rock]!, nativeFeatureStoneRadius(world, rock))).toBe(false);
    expect(readPropCellLift(world, rock)).toBeCloseTo(SETTINGS.levels * 1.1, 1);
  });

  it("removes small stones overhanging the top's edge or reaching into the face from the foot", () => {
    const world = flatWorld();
    const { footX, topX, z } = findWallSides(world);
    const stones = [
      place(world, PROP.smallRock, topX + 0.45, z + 0.5),
      place(world, PROP.smallRock, footX + 0.55, z + 0.5)
    ];
    const tree = place(world, PROP.coniferTree, footX + 0.6, z - 0.5);
    for (const stone of stones) {
      expect(isInCliffWallZone(world, world.props.x[stone]!, world.props.z[stone]!)).toBe(false);
    }
    brushStroke(world, createTerrainEditState(), SETTINGS, [CENTRE]);
    for (const stone of stones) expect(world.props.types[stone]).toBe(PROP_REMOVED);
    expect(world.props.types[tree]).toBe(PROP.coniferTree);
  });

  it("moves a quarry rock off the wall to the nearest free cell and keeps it a resource", () => {
    const world = flatWorld();
    const wall = findWallCell(world);
    const rock = place(world, PROP.largeRock, wall.x + 0.5, wall.z + 0.5);
    const stroke = brushStroke(world, createTerrainEditState(), SETTINGS, [CENTRE]);
    expect(stroke.refusal).toBeNull();
    expect(world.props.types[rock]).toBe(PROP.largeRock);
    const x = world.props.x[rock]!, z = world.props.z[rock]!;
    const cell = Math.floor(z) * world.cellsX + Math.floor(x);
    expect(isInCliffWallZone(world, x, z, nativeFeatureStoneRadius(world, rock))).toBe(false);
    expect(Math.max(Math.abs(Math.floor(x) - wall.x), Math.abs(Math.floor(z) - wall.z)))
      .toBeLessThanOrEqual(ROCK_MOVE_REACH);
    expect(world.blocking[cell]).toBe(BLOCKING.prop);
    expect(world.props.y[rock]).toBeCloseTo(world.heights[Math.floor(z) * (world.cellsX + 1) + Math.floor(x)]!, 0);
  });

  it("refuses the cell of a quarry rock without free ground around it: it stays on unlifted ground", () => {
    const world = flatWorld();
    const wall = findWallCell(world);
    const rock = place(world, PROP.largeRock, wall.x + 0.5, wall.z + 0.5);
    for (let z = wall.z - ROCK_MOVE_REACH; z <= wall.z + ROCK_MOVE_REACH; z += 1) {
      for (let x = wall.x - ROCK_MOVE_REACH; x <= wall.x + ROCK_MOVE_REACH; x += 1) {
        if (x === wall.x && z === wall.z) continue;
        placeProp(world, { kind: PROP.bush, seed: x * 3 + z, x: x + 0.5, z: z + 0.5 });
      }
    }
    const stroke = brushStroke(world, createTerrainEditState(), SETTINGS, [CENTRE]);
    expect(stroke.refusal).toBe("quarryRock");
    expect(world.props.types[rock]).toBe(PROP.largeRock);
    expect(world.props.x[rock]).toBe(wall.x + 0.5);
    expect(world.cliffWall![wall.z * world.cellsX + wall.x]).toBe(0);
    const stride = world.cellsX + 1, corner = wall.z * stride + wall.x;
    for (const vertex of [corner, corner + 1, corner + stride, corner + stride + 1]) {
      expect(world.cliffLift![vertex]).toBeCloseTo(0, 5);
    }
  });

  it("undoes the moved rock and the removed stones with the stroke's one undo step", () => {
    const world = flatWorld();
    const wall = findWallCell(world);
    const rock = place(world, PROP.largeRock, wall.x + 0.5, wall.z + 0.5);
    const westWall = findWallCell(world, -1);
    const stone = place(world, PROP.smallRock, westWall.x + 0.5, westWall.z + 0.5);
    const state = createTerrainEditState();
    const before = structuredClone({ heights: world.heights, types: world.props.types, x: world.props.x,
      z: world.props.z });
    const snapshot = createWorldSnapshot(world, state);
    const { sculpts } = planStroke(world, SETTINGS, [CENTRE]);
    snapshot.capture({ cells: getTerrainApplyRegion(world, state, [], [], sculpts) });
    applyStampChanges(world, state, [], null, [], sculpts);
    expect(world.props.types[stone]).toBe(PROP_REMOVED);
    expect(world.props.x[rock]).not.toBe(wall.x + 0.5);
    applyWorldDiff(world, state, snapshot.diff()!, "before");
    expect(world.props.types).toEqual(before.types);
    expect(world.props.x).toEqual(before.x);
    expect(world.props.z).toEqual(before.z);
    expect(world.heights).toEqual(before.heights);
  });
});

/** A remover dab east of the centre, with its release (as the editor queues them). */
const removeEast = (world: WorldData, state: TerrainEditState) => {
  const settings = { radius: 6, roughness: 0.4, seed: 11, style: "cliff" as const };
  const point = { x: CENTRE.x + 7, z: CENTRE.z };
  const stroke = createCliffRemovalStroke(world, settings);
  const cells = getCliffRemovalDabRegion(world, settings, point);
  applyStampChanges(world, state, [], null, [], [createCliffRemovalDabSculpt(world, stroke, point),
    createCliffRemovalWallSculpt(world, stroke, cells)]);
};

describe("cliff remover: props in the remaining tier's new walls", () => {
  it("removes a small stone the new edge wall would swallow", () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    brushStroke(world, state, { ...SETTINGS, radius: 9 }, [CENTRE]);
    const probe = structuredClone(world);
    removeEast(probe, structuredClone(state));
    const newWall = probe.cliffWall!.findIndex((wall, cell) => wall === 1 && world.cliffWall![cell] === 0);
    expect(newWall).toBeGreaterThanOrEqual(0);
    const stone = place(world, PROP.smallRock, (newWall % world.cellsX) + 0.5,
      Math.floor(newWall / world.cellsX) + 0.5);
    removeEast(world, state);
    expect(world.props.types[stone]).toBe(PROP_REMOVED);
  });
});
