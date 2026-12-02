import { afterEach, describe, expect, it } from "vitest";

import { createEditorHistory } from "../src/app/map-editor/editor-history";
import { createEditorStore } from "../src/app/map-editor/editor-store";
import { MAP_EDITOR_MESSAGES as M } from "../src/app/map-editor/messages";
import { createRockFormationEditor } from "../src/app/map-editor/rock-formation-editor";
import {
  type BuildingSite, FORMATION_BUILDING_CLEARANCE, isFormationNearBuilding, toBuildingSite
} from "../src/shared/world/editing/formation-building-clearance";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { markFormationFootprint } from "../src/shared/world/rock-formation-footprint";
import { createFormationParams, type FormationParams } from "../src/shared/world/rock-formations";
import { huntingWorld } from "./helpers/hunting-world";

const noop = () => undefined;
/** The headquarters facing +z: its flag stands south of the plot, the west side has no entrance. */
const SITE = toBuildingSite({ rotation: 0, typeId: 0, x: 32, z: 32 });
const world = huntingWorld();

/** A slim pillar whose blocking cells end `gap` units west of the plot (rows level with the plot). */
const pillarWestOf = (site: BuildingSite, gap: number): FormationParams => {
  const probe = createFormationParams("pillar", 10.5, site.plot.top + 2.5, 77);
  const footprint = new Uint8Array(world.cellsX * world.cellsZ);
  markFormationFootprint(world, probe, footprint);
  let east = -1;
  footprint.forEach((rock, cell) => { if (rock) east = Math.max(east, cell % world.cellsX); });
  const reach = east + 1 - probe.x;
  return { ...probe, x: site.plot.left - gap - reach };
};

/** The same pillar with its blocking cells `gap` units in front (south) of the flag cell. */
const pillarInFrontOfFlag = (site: BuildingSite, gap: number): FormationParams => {
  const probe = createFormationParams("pillar", site.entrance!.flag.x, 10.5, 77);
  const footprint = new Uint8Array(world.cellsX * world.cellsZ);
  markFormationFootprint(world, probe, footprint);
  let north = world.cellsZ;
  footprint.forEach((rock, cell) => { if (rock) north = Math.min(north, Math.floor(cell / world.cellsX)); });
  const reach = probe.z - north;
  return { ...probe, z: Math.floor(site.entrance!.flag.z) + 1 + gap + reach };
};

describe("formations keep clear of buildings", () => {
  afterEach(() => { world.rockFormations = undefined; });

  it("faces the flag away from the plot", () => {
    expect(SITE.entrance!.facing).toEqual({ x: 0, z: 1 });
    expect(SITE.entrance!.flag.z).toBeGreaterThan(SITE.plot.bottom);
  });

  it("refuses rock 1 unit from a plot and accepts it 2 units away on a side without a flag", () => {
    expect(isFormationNearBuilding(world, pillarWestOf(SITE, 1), [SITE])).toBe(true);
    expect(isFormationNearBuilding(world, pillarWestOf(SITE, FORMATION_BUILDING_CLEARANCE.plot), [SITE]))
      .toBe(false);
  });

  it("refuses rock within 4 units in front of the flag (its entrance corridor), accepts it beyond", () => {
    expect(isFormationNearBuilding(world, pillarInFrontOfFlag(SITE, 3), [SITE])).toBe(true);
    expect(isFormationNearBuilding(world, pillarInFrontOfFlag(SITE, 1), [SITE])).toBe(true);
    expect(isFormationNearBuilding(world, pillarInFrontOfFlag(SITE, FORMATION_BUILDING_CLEARANCE.flag), [SITE]))
      .toBe(false);
  });

  it("refuses an arch from two clicks that would clip the building, keeping the tool armed", () => {
    const store = createEditorStore();
    const history = createEditorHistory({ animals: { list: () => [], place: () => true, remove: noop },
      flush: noop, isQueued: () => false, rebuild: noop, terrain: createTerrainEditState(), world });
    const editor = createRockFormationEditor(world, store, history, noop, noop, () => [SITE]);
    editor.archSpan.pick();
    editor.archSpan.click({ x: SITE.plot.left - 4, z: SITE.plot.top - 1 });
    editor.archSpan.click({ x: SITE.plot.right + 4, z: SITE.plot.top - 1 });
    expect(world.rockFormations).toBeUndefined();
    expect(store.getState().hint).toBe(M.rocks.hints.nearBuilding);
    expect(store.getState().tool).toEqual({ kind: "rockArchSpan", value: 0 });
    editor.archSpan.click({ x: 8, z: 12 });
    editor.archSpan.click({ x: 20, z: 12 });
    expect(world.rockFormations).toHaveLength(1);
  });
});
