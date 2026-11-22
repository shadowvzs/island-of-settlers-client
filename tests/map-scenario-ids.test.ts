import { describe, expect, it } from "vitest";

import type { RoadDecorationItemId } from "../../island-of-settlers-shared/src/road-decoration-items";
import {
  allocateAuthoredObjectId, assignAuthoredObjectIds, findAuthoredObject, listAuthoredObjects,
  type MapAuthoredObjects, MAX_AUTHORED_OBJECT_ID, validAuthoredObjectIds
} from "../src/shared/world/authored-object-ids";
import { createMapScenario, isMapScenario, type MapScenario, type ScenarioUnit } from "../src/shared/world/map-scenario";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { writeMapFile } from "../src/shared/world/save/map-writer";
import { SMALL_EDITOR_WORLD } from "./editor-spots";
import { cachedWorld, preloadWorlds } from "./helpers/cached-worlds";

preloadWorlds(SMALL_EDITOR_WORLD);

const POT: RoadDecorationItemId = "roadDecoration:indigenous-flower-pot:native";
const unit = (id: number, x = 10): ScenarioUnit =>
  ({ faction: 1, group: 0, heading: 0, id, rank: 0, type: "shield", x, z: 10 });
const adventure = (change: Partial<MapScenario>): MapScenario =>
  ({ ...createMapScenario(), kind: "adventure", ...change });

describe("stable map-file object ids (ACT1)", () => {
  it("never hands out a deleted object's id again", () => {
    const scenario = adventure({ units: [unit(1), unit(2)] });
    const objects = { scenario };
    const third = allocateAuthoredObjectId(objects)!;
    scenario.units.push(unit(third));
    expect(third).toBe(3);
    scenario.units = scenario.units.filter(entry => entry.id !== third);
    const fourth = allocateAuthoredObjectId(objects);
    expect(fourth).toBe(4);
    expect(fourth).not.toBe(third);
  });

  it("starts above every existing id and stops at the end of the id space", () => {
    const objects = { nextAuthoredObjectId: 2, scenario: adventure({ units: [unit(9)] }) };
    expect(allocateAuthoredObjectId(objects)).toBe(10);
    expect(allocateAuthoredObjectId({ nextAuthoredObjectId: MAX_AUTHORED_OBJECT_ID + 1 })).toBeNull();
  });

  it("assigns decoration ids deterministically and leaves maps without objects untouched", () => {
    const legacy = () => ({ authoredDecorations: [
      { item: POT, x: 3, yaw: 0, z: 4 }, { id: 7, item: POT, x: 6, yaw: 0, z: 4 },
      { item: POT, x: 9, yaw: 0, z: 4 }
    ] });
    const first: MapAuthoredObjects = legacy(), second: MapAuthoredObjects = legacy();
    expect(assignAuthoredObjectIds(first)).toBe(true);
    assignAuthoredObjectIds(second);
    expect(first).toEqual(second);
    expect(first.authoredDecorations!.map(row => row.id)).toEqual([8, 7, 9]);
    expect(first.nextAuthoredObjectId).toBe(10);
    expect(assignAuthoredObjectIds(first)).toBe(false);
    const empty = { authoredDecorations: [] };
    expect(assignAuthoredObjectIds(empty)).toBe(false);
    expect(assignAuthoredObjectIds({})).toBe(false);
    expect(listAuthoredObjects(first).map(row => `${row.kind}:${row.id}`))
      .toEqual(["decoration:8", "decoration:7", "decoration:9"]);
    expect(findAuthoredObject(first, 9)).toMatchObject({ kind: "decoration", x: 9 });
  });

  it("validates one id space across units, buildings and decorations, and the counter", () => {
    const decoration = (id: number) => ({ id, item: POT, x: 3, yaw: 0, z: 4 });
    expect(validAuthoredObjectIds({ nextAuthoredObjectId: 3, scenario: adventure({ units: [unit(1)] }),
      authoredDecorations: [decoration(2)] })).toBe(true);
    expect(validAuthoredObjectIds({ nextAuthoredObjectId: 3, scenario: adventure({ units: [unit(1)] }),
      authoredDecorations: [decoration(1)] })).toBe(false);
    expect(validAuthoredObjectIds({ nextAuthoredObjectId: 2, scenario: adventure({ units: [unit(4)] }) })).toBe(false);
    expect(validAuthoredObjectIds({ authoredDecorations: [decoration(0)] })).toBe(false);
    expect(validAuthoredObjectIds({ nextAuthoredObjectId: 0 })).toBe(false);
    expect(isMapScenario(adventure({ units: [unit(4)] }), 64, 64)).toBe(true);
    expect(isMapScenario(adventure({ units: [unit(4), unit(4)] }), 64, 64)).toBe(false);
  });

  it("round-trips map decorations without an authored scenario", async () => {
    const world = cachedWorld(SMALL_EDITOR_WORLD);
    world.authoredDecorations = [{ id: 1, item: POT, x: 30.25, yaw: 1.5, z: 31.75 }];
    world.nextAuthoredObjectId = 2;
    expect(world.scenario).toBeUndefined();
    const input = { animals: [], name: "Scenery", savedAt: 1_700_000_000_000, source: "test" };
    const { world: restored } = await readMapFile(await writeMapFile(world, input));
    expect(restored.authoredDecorations).toEqual(world.authoredDecorations);
    expect(restored.nextAuthoredObjectId).toBe(2);
    expect(restored.scenario).toBeUndefined();
  });

  it("keeps ids and the counter through a map file round trip", async () => {
    const world = cachedWorld(SMALL_EDITOR_WORLD);
    world.scenario = adventure({ units: [unit(1, 20), unit(4, 22)] });
    world.authoredDecorations = [{ id: 5, item: POT, x: 30.25, yaw: 1.5, z: 31.75 }];
    world.nextAuthoredObjectId = 6;
    const input = { animals: [], name: "Ids", savedAt: 1_700_000_000_000, source: "test" };
    const { world: restored } = await readMapFile(await writeMapFile(world, input));
    expect(restored.scenario).toEqual(world.scenario);
    expect(restored.authoredDecorations).toEqual(world.authoredDecorations);
    expect(restored.nextAuthoredObjectId).toBe(6);
    expect(allocateAuthoredObjectId(restored)).toBe(6);
  });
});
