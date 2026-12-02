import { afterEach, describe, expect, it } from "vitest";

import { createEditorHistory } from "../src/app/map-editor/editor-history";
import { createEditorStore } from "../src/app/map-editor/editor-store";
import { MAP_EDITOR_MESSAGES as M } from "../src/app/map-editor/messages";
import { createRockFormationEditor } from "../src/app/map-editor/rock-formation-editor";
import { DEFAULT_MATERIAL_OPTIONS, ROCK_MATERIAL_OPTIONS } from "../src/app/map-editor/rock-formation-helpers";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { sampleSmooth } from "../src/shared/world/grid-geometry";
import { createFormationFootprint } from "../src/shared/world/rock-formation-footprint";
import {
  createFormationParams, type FormationParams, MAX_FORMATION_CUTS, MAX_ROCK_FORMATIONS, validRockFormations
} from "../src/shared/world/rock-formations";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { writeMapFile } from "../src/shared/world/save/map-writer";
import { BLOCKING } from "../src/shared/world/world-data";
import { flatWorld } from "./helpers/cliff-world";
import { huntingWorld } from "./helpers/hunting-world";

const noop = () => undefined;

const setup = () => {
  const world = huntingWorld();
  world.rockFormations = undefined;
  world.rockMaterialDefault = undefined;
  const store = createEditorStore();
  const history = createEditorHistory({ animals: { list: () => [], place: () => true, remove: noop },
    flush: noop, isQueued: () => false, rebuild: noop, terrain: createTerrainEditState(), world });
  const refreshed: FormationParams[][] = [];
  const editor = createRockFormationEditor(world, store, history, noop, formations => {
    refreshed.push([...formations]);
  }, () => []);
  return { editor, history, refreshed, store, world };
};

const expectRefusal = (store: ReturnType<typeof createEditorStore>, hint: unknown) =>
  expect(store.getState()).toMatchObject({ hint, hintIsRefusal: true });

describe("rock formation editor", () => {
  /** The hunting world is cached across files: leave it without formations or water marks. */
  afterEach(() => {
    const world = huntingWorld();
    world.rockFormations = undefined;
    world.rockMaterialDefault = undefined;
  });

  it("arms a kind and places its defaults at the click with a deterministic seed", () => {
    const { editor, refreshed, store, world } = setup();
    editor.pick("hoodoo");
    expect(store.getState().tool).toEqual({ kind: "rockFormation", value: 1 });
    editor.stamp({ x: 20.123, z: 30.456 });
    const placed = world.rockFormations![0]!;
    expect(placed).toMatchObject({ kind: "hoodoo", rockType: "sandstone", x: 20.12, z: 30.46 });
    expect(Number.isInteger(placed.seed)).toBe(true);
    expect(refreshed).toEqual([[placed]]);
    expect(editor.section.get()).toMatchObject({ height: "8.2", kind: "hoodoo", selected: "0", x: "20.12" });
    expect(store.getState().hint).toBe(M.rocks.hints.placed);
    editor.pick("hoodoo");
    expect(store.getState().tool).toBeNull();
  });

  it("uses the map default material for new formations and falls back to the kind default", () => {
    const { editor, history, store, world } = setup();
    editor.setDefaultMaterial("mossyStone");
    expect(world.rockMaterialDefault).toBe("mossyStone");
    store.selectTool("rockFormation", 0);
    editor.stamp({ x: 10, z: 10 });
    expect(world.rockFormations![0]!.rockType).toBe("mossyStone");
    editor.setDefaultMaterial("");
    expect(world.rockMaterialDefault).toBeUndefined();
    editor.stamp({ x: 40, z: 40 });
    expect(world.rockFormations![1]!.rockType).toBe("granite");
    history.undo();
    history.undo();
    expect(world.rockMaterialDefault).toBe("mossyStone");
    expect(editor.section.get().defaultMaterial).toBe("mossyStone");
  });

  it("offers the grey boulder and basalt photo rocks as formation and map default materials", () => {
    const photoRocks = [
      { label: M.rocks.materials.basalt, value: "basalt" },
      { label: M.rocks.materials.greyBoulder, value: "greyBoulder" }
    ];
    expect(ROCK_MATERIAL_OPTIONS).toEqual(expect.arrayContaining(photoRocks));
    expect(DEFAULT_MATERIAL_OPTIONS).toEqual(expect.arrayContaining(photoRocks));
    const { editor, world } = setup();
    editor.setDefaultMaterial("greyBoulder");
    expect(world.rockMaterialDefault).toBe("greyBoulder");
  });

  it("validates and round-trips the grey boulder and basalt materials in a saved map", async () => {
    const world = flatWorld();
    world.rockFormations = [{ ...createFormationParams("butte", 20, 20, 1), rockType: "basalt" }];
    world.rockMaterialDefault = "greyBoulder";
    expect(validRockFormations(world.rockFormations, world.cellsX, world.cellsZ)).toBe(true);
    const input = { animals: [], name: "photo rocks", savedAt: 0, source: "test" };
    const loaded = (await readMapFile(await writeMapFile(world, input, { profile: "map" }))).world;
    expect(loaded.rockFormations![0]!.rockType).toBe("basalt");
    expect(loaded.rockMaterialDefault).toBe("greyBoulder");
  });

  it("places the picked crown tile and applies a new one to the selected formation", () => {
    const { editor, store, world } = setup();
    editor.toggleCrownPicker();
    expect(editor.section.get().crownPickerOpen).toBe(true);
    editor.pickCrownTile("none");
    expect(editor.section.get()).toMatchObject({ crownPickerOpen: false, crownTile: "none" });
    store.selectTool("rockFormation", 2);
    editor.stamp({ x: 14, z: 14 });
    expect(world.rockFormations![0]!.crownTile).toBe("none");
    editor.pickCrownTile("moss");
    editor.apply();
    expect(world.rockFormations![0]!.crownTile).toBe("moss");
  });

  it("places and applies crown plants and trees, keeping kind defaults on a bare crown", () => {
    const { editor, store, world } = setup();
    expect(editor.section.get()).toMatchObject({ crownPlants: "0.6", crownTrees: "2" });
    editor.section.update({ crownPlants: "0.25", crownTrees: "7" });
    store.selectTool("rockFormation", 2);
    editor.stamp({ x: 14, z: 14 });
    expect(world.rockFormations![0]).toMatchObject({ crownPlants: 0.25, crownTrees: 7 });
    editor.section.update({ crownPlants: "1", crownTrees: "12" });
    editor.apply();
    expect(world.rockFormations![0]).toMatchObject({ crownPlants: 1, crownTrees: 12 });
    editor.pickCrownTile("none");
    editor.section.update({ crownPlants: "0", crownTrees: "0" });
    editor.stamp({ x: 30, z: 30 });
    expect(world.rockFormations![1]).toMatchObject({ crownPlants: 0.6, crownTile: "none", crownTrees: 3 });
  });

  it("refuses crown plants and trees outside their limits", () => {
    const { editor, store, world } = setup();
    store.selectTool("rockFormation", 0);
    editor.section.update({ crownPlants: "1.5", crownTrees: "2.5" });
    editor.stamp({ x: 14, z: 14 });
    expect(world.rockFormations![0]).toMatchObject({ crownPlants: 0.6, crownTrees: 2 });
    for (const change of [{ crownPlants: "1.5" }, { crownTrees: "13" }, { crownTrees: "2.5" }]) {
      editor.section.update({ crownPlants: "0.5", crownTrees: "4", ...change });
      editor.apply();
      expectRefusal(store, M.rocks.hints.invalid);
    }
    expect(world.rockFormations![0]).toMatchObject({ crownPlants: 0.6, crownTrees: 2 });
  });

  it("applies the shape fields, rerolls the seed and refuses out-of-range values", () => {
    const { editor, refreshed, store, world } = setup();
    store.selectTool("rockFormation", 4);
    editor.stamp({ x: 12, z: 12 });
    editor.section.update({ height: "12.5", passageAngle: "90", rockType: "redSandstone" });
    editor.apply();
    expect(world.rockFormations![0]).toMatchObject({ height: 12.5, kind: "arch", rockType: "redSandstone" });
    expect(world.rockFormations![0]!.passageAngle).toBeCloseTo(Math.PI / 2);
    expect(refreshed).toHaveLength(2);
    const seed = world.rockFormations![0]!.seed;
    editor.newSeed();
    expect(world.rockFormations![0]!.seed).not.toBe(seed);
    expect(editor.section.get().seed).toBe(String(world.rockFormations![0]!.seed));
    editor.section.update({ height: "99" });
    editor.apply();
    expectRefusal(store, M.rocks.hints.invalid);
    expect(world.rockFormations![0]!.height).toBe(12.5);
  });

  it("clamps an arch's gate in a lowered arch and grows the arch around a widened gate, with a hint", () => {
    const { editor, store, world } = setup();
    store.selectTool("rockFormation", 4);
    editor.stamp({ x: 12, z: 12 });
    editor.section.update({ height: "5" });
    editor.apply();
    expect(world.rockFormations![0]).toMatchObject({ gateHeight: 3.5, height: 5 });
    expect(store.getState().hint).toMatchObject({ descriptor: M.rocks.hints.archFitted, values: { gateHeight: 3.5 } });
    editor.section.update({ gateWidth: "9" });
    editor.apply();
    expect(world.rockFormations![0]).toMatchObject({ archWidth: 12, gateWidth: 9 });
    expect(store.getState().hint).toMatchObject({ descriptor: M.rocks.hints.archFitted, values: { width: 12 } });
    editor.section.update({ height: "3" });
    editor.apply();
    expectRefusal(store, M.rocks.hints.invalid);
    expect(world.rockFormations![0]!.height).toBe(5);
  });

  it("moves and deletes the selected formation, refusing the map edge and water", () => {
    const { editor, history, refreshed, store, world } = setup();
    store.selectTool("rockFormation", 2);
    editor.stamp({ x: 12, z: 12 });
    editor.section.update({ x: "0.5", z: "20" });
    editor.move();
    expectRefusal(store, M.refusal.outside);
    world.blocking[20 * world.cellsX + 30] = BLOCKING.water;
    editor.section.update({ x: "30.5", z: "20.5" });
    editor.move();
    expectRefusal(store, M.refusal.water);
    editor.section.update({ x: "31.5", z: "20.5" });
    editor.move();
    expect(world.rockFormations![0]).toMatchObject({ kind: "butte", x: 31.5, z: 20.5 });
    expect(refreshed.at(-1)!.map(({ x }) => x)).toEqual([12, 31.5]);
    editor.remove();
    expect(world.rockFormations).toBeUndefined();
    expect(store.getState().hint).toBe(M.rocks.hints.removed);
    editor.remove();
    expectRefusal(store, M.rocks.hints.chooseFormation);
    history.undo();
    expect(world.rockFormations).toHaveLength(1);
    expect(editor.section.get().options).toHaveLength(1);
  });

  it("refuses clicks outside the map, in water and beyond the formation limit", () => {
    const { editor, store, world } = setup();
    store.selectTool("rockFormation", 0);
    editor.stamp({ x: world.cellsX - .5, z: 10 });
    expectRefusal(store, M.refusal.outside);
    world.blocking[10 * world.cellsX + 10] = BLOCKING.water;
    editor.stamp({ x: 10.5, z: 10.5 });
    expectRefusal(store, M.refusal.water);
    expect(world.rockFormations).toBeUndefined();
    world.rockFormations = Array.from({ length: MAX_ROCK_FORMATIONS }, () =>
      createFormationParams("crag", 30, 30, 1));
    editor.stamp({ x: 40, z: 40 });
    expect(store.getState().hintIsRefusal).toBe(true);
    expect(world.rockFormations).toHaveLength(MAX_ROCK_FORMATIONS);
  });

  it("adds, removes and applies terraces within the load-time limits", () => {
    const { editor, store, world } = setup();
    store.selectTool("rockFormation", 0);
    editor.stamp({ x: 20, z: 20 });
    expect(editor.section.get().terraces).toEqual([{ angle: "100.27", heightShare: "0.52", reach: "1.55",
      width: "1.7" }]);
    editor.addTerrace();
    expect(editor.section.get().terraces[1]).toEqual({ angle: "90", heightShare: "0.5", reach: "1.5", width: "1.7" });
    expect(store.getState().hint).toBe(M.rocks.hints.terraceAdded);
    editor.setTerraceField(1, "reach", "2.25");
    editor.apply();
    const [first, second] = world.rockFormations![0]!.terraces;
    expect(first!.angle).toBeCloseTo(1.75, 3);
    expect(second).toMatchObject({ heightShare: 0.5, reach: 2.25, width: 1.7 });
    expect(second!.angle).toBeCloseTo(Math.PI / 2);
    editor.addTerrace();
    editor.addTerrace();
    editor.addTerrace();
    expect(store.getState().hintIsRefusal).toBe(true);
    expect(editor.section.get().terraces).toHaveLength(4);
    editor.setTerraceField(3, "width", "9");
    editor.apply();
    expectRefusal(store, M.rocks.hints.invalid);
    expect(world.rockFormations![0]!.terraces).toHaveLength(2);
    editor.removeTerrace(3);
    editor.removeTerrace(0);
    editor.apply();
    expect(world.rockFormations![0]!.terraces.map(({ reach }) => reach)).toEqual([2.25, 1.5]);
  });

  it("carves cuts into the nearest formation, one undo step per stroke", () => {
    const { editor, history, refreshed, store, world } = setup();
    world.rockFormations = [createFormationParams("butte", 20, 20, 1), createFormationParams("crag", 30, 20, 2)];
    editor.pickCarve();
    expect(store.getState()).toMatchObject({ hint: M.rocks.hints.carveClick, tool: { kind: "rockCarve", value: 0 } });
    editor.carve({ x: 26, z: 20 }, true);
    history.endStroke();
    const ground = (x: number, z: number) => sampleSmooth(world, world.heights, x, z);
    const [cut] = world.rockFormations[1]!.cuts;
    expect(cut).toMatchObject({ dx: -4, dz: 0, radius: 1.2, shape: "sphere" });
    expect(cut!.shape === "sphere" && cut!.dy).toBeCloseTo(ground(26, 20) + 1.5 - ground(30, 20), 1);
    expect(editor.section.get()).toMatchObject({ cutCount: 1, selected: "1" });
    expect(refreshed).toEqual([[world.rockFormations[1]]]);
    editor.section.update({ carveHeight: "3", carveRadius: "2" });
    editor.carve({ x: 20, z: 22 }, true);
    editor.carve({ x: 20, z: 22.5 }, false);
    editor.carve({ x: 20, z: 23.5 }, false);
    history.endStroke();
    expect(world.rockFormations[0]!.cuts.map(({ dz }) => dz)).toEqual([2, 3.5]);
    expect(editor.section.get().selected).toBe("0");
    history.undo();
    expect(world.rockFormations[0]!.cuts).toHaveLength(0);
    expect(world.rockFormations[1]!.cuts).toHaveLength(1);
  });

  it("refuses carving without a formation in reach, beyond the cut limit or with invalid fields", () => {
    const { editor, store, world } = setup();
    editor.carve({ x: 40, z: 40 }, true);
    expectRefusal(store, M.rocks.hints.carveNoFormation);
    const cuts = Array.from({ length: MAX_FORMATION_CUTS },
      () => ({ dx: 0, dy: 1, dz: 0, radius: 1, shape: "sphere" as const }));
    world.rockFormations = [{ ...createFormationParams("crag", 20, 20, 1), cuts }];
    editor.carve({ x: 20 + 3 + 1.4, z: 20 }, true);
    expect(store.getState().hintIsRefusal).toBe(true);
    expect(world.rockFormations[0]!.cuts).toHaveLength(MAX_FORMATION_CUTS);
    world.rockFormations = [createFormationParams("crag", 20, 20, 1)];
    editor.carve({ x: 20 + 3 + 1.6, z: 20 }, true);
    expectRefusal(store, M.rocks.hints.carveNoFormation);
    editor.section.update({ carveRadius: "7" });
    editor.carve({ x: 21, z: 20 }, true);
    expectRefusal(store, M.rocks.hints.carveInvalid);
    expect(world.rockFormations[0]!.cuts).toHaveLength(0);
  });

  it("carves a walkable gate through a butte: a click runs it through the centre, a drag turns it", () => {
    const { editor, history, store, world } = setup();
    world.rockFormations = [{ ...createFormationParams("butte", 20, 20, 1), crownTile: "none" }];
    world.formationFootprint = createFormationFootprint(world);
    expect(world.formationFootprint![20 * world.cellsX + 20]).toBe(1);
    editor.section.update({ carveGateHeight: "3.5", carveGateWidth: "4", carveShape: "gate" });
    editor.pickCarve();
    editor.carve({ x: 16, z: 20 }, true);
    expect(world.rockFormations[0]!.cuts).toEqual([{ angle: 0, dx: -4, dz: 0, height: 3.5, shape: "gate", width: 4 }]);
    editor.carve({ x: 16, z: 23 }, false);
    history.endStroke();
    expect(world.rockFormations[0]!.cuts).toHaveLength(1);
    expect(world.rockFormations[0]!.cuts[0]).toMatchObject({ angle: 1.57, dx: -4, shape: "gate" });
    history.undo();
    expect(world.rockFormations[0]!.cuts).toHaveLength(0);
    history.redo();
    editor.section.update({ carveShape: "gate" });
    editor.carve({ x: 24, z: 20 }, true);
    history.endStroke();
    world.formationFootprint = createFormationFootprint(world);
    // the second gate runs through the centre along x: its cells are walkable again
    for (let x = 14; x <= 26; x++) expect(world.formationFootprint![20 * world.cellsX + x], `x ${x}`).toBe(0);
    expect(validRockFormations(world.rockFormations, world.cellsX, world.cellsZ)).toBe(true);
    expect(store.getState().hintIsRefusal).toBe(false);
  });

  it("undoes the last cut and clears the cuts of the selected formation", () => {
    const { editor, history, store, world } = setup();
    world.rockFormations = [createFormationParams("butte", 20, 20, 1)];
    editor.carve({ x: 22, z: 20 }, true);
    editor.carve({ x: 18, z: 20 }, true);
    history.endStroke();
    editor.undoLastCut();
    expect(world.rockFormations[0]!.cuts.map(({ dx }) => dx)).toEqual([2]);
    expect(store.getState().hint).toBe(M.rocks.hints.cutUndone);
    editor.clearCuts();
    expect(world.rockFormations[0]!.cuts).toEqual([]);
    expect(editor.section.get().cutCount).toBe(0);
    editor.clearCuts();
    expectRefusal(store, M.rocks.hints.noCuts);
  });
});
