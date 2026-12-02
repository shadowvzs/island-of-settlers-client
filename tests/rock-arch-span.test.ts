import { afterEach, describe, expect, it } from "vitest";

import { createEditorHistory } from "../src/app/map-editor/editor-history";
import { createEditorStore } from "../src/app/map-editor/editor-store";
import { MAP_EDITOR_MESSAGES as M } from "../src/app/map-editor/messages";
import { readArchShape, toArchSpan, toArchSpanFormation } from "../src/app/map-editor/rock-arch-span";
import { createRockFormationEditor } from "../src/app/map-editor/rock-formation-editor";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { ARCH_LIMITS } from "../src/shared/world/rock-arch";
import { FORMATION_DEFAULTS, validRockFormations } from "../src/shared/world/rock-formations";
import { huntingWorld } from "./helpers/hunting-world";

const noop = () => undefined;

/** Where the arch recipe puts its outer ends: centre ± (-sin, cos) of the passage angle x half the width. */
const endsOf = (centre: { x: number; z: number }, angle: number, width: number) => {
  const along = { x: -Math.sin(angle) * width / 2, z: Math.cos(angle) * width / 2 };
  return [{ x: centre.x + along.x, z: centre.z + along.z }, { x: centre.x - along.x, z: centre.z - along.z }];
};

describe("two-point arch span", () => {
  it.each([[{ x: 20, z: 20 }, { x: 30, z: 26 }], [{ x: 40, z: 12 }, { x: 33, z: 12 }]])(
    "puts the arch's outer ends on the two clicks (%o, %o)", (endA, endB) => {
      const span = toArchSpan(endA, endB);
      expect(span.clamp).toBeNull();
      const ends = endsOf(span.centre, span.angle, span.width);
      const near = (point: { x: number; z: number }) =>
        ends.some(end => Math.hypot(end.x - point.x, end.z - point.z) < 0.05);
      expect(near(endA)).toBe(true);
      expect(near(endB)).toBe(true);
    });

  it("clamps too close and too far ends to the arch width limits", () => {
    const short = toArchSpan({ x: 20, z: 20 }, { x: 22, z: 20 });
    expect(short).toMatchObject({ clamp: "short", width: ARCH_LIMITS.width.min });
    const long = toArchSpan({ x: 20, z: 20 }, { x: 60, z: 20 });
    expect(long).toMatchObject({ clamp: "long", width: ARCH_LIMITS.width.max });
    expect(long.endB.x).toBeCloseTo(20 + ARCH_LIMITS.width.max, 5);
  });

  it("takes the arch's height, thickness and gate from the panel, the defaults where a field is invalid", () => {
    expect(readArchShape({ archThickness: "5", gateHeight: "5", gateWidth: "8", height: "12" }))
      .toEqual({ archThickness: 5, gateHeight: 5, gateWidth: 8, height: 12 });
    const { arch } = FORMATION_DEFAULTS;
    expect(readArchShape({ archThickness: "1", gateHeight: "2", gateWidth: "x", height: "" })).toEqual({
      archThickness: arch.archThickness, gateHeight: arch.gateHeight, gateWidth: arch.gateWidth, height: arch.height
    });
    const formation = toArchSpanFormation(toArchSpan({ x: 20, z: 20 }, { x: 36, z: 20 }), 5,
      { archThickness: 5, gateHeight: 5, gateWidth: 8, height: 12 });
    expect(formation).toMatchObject({ archWidth: 16, gateHeight: 5, gateWidth: 8, height: 12 });
    expect(validRockFormations([formation], 128, 128)).toBe(true);
  });
});

describe("two-point arch placement in the editor", () => {
  afterEach(() => { huntingWorld().rockFormations = undefined; });

  const setup = () => {
    const world = huntingWorld();
    world.rockFormations = undefined;
    const store = createEditorStore();
    const history = createEditorHistory({ animals: { list: () => [], place: () => true, remove: noop },
      flush: noop, isQueued: () => false, rebuild: noop, terrain: createTerrainEditState(), world });
    const editor = createRockFormationEditor(world, store, history, noop, noop, () => []);
    return { editor, history, store, world };
  };

  it("places one arch from two clicks as one undo step", () => {
    const { editor, history, store, world } = setup();
    editor.archSpan.pick();
    expect(store.getState().tool).toEqual({ kind: "rockArchSpan", value: 0 });
    editor.archSpan.click({ x: 20, z: 20 });
    expect(store.getState().hint).toBe(M.rocks.hints.archSecondEnd);
    expect(editor.archSpan.getPreview({ x: 28, z: 20 })).toMatchObject({ clamp: null });
    editor.archSpan.click({ x: 28, z: 20 });
    expect(world.rockFormations).toHaveLength(1);
    expect(world.rockFormations![0]).toMatchObject({ kind: "arch", x: 24, z: 20 });
    expect(store.getState().hint).toBe(M.rocks.hints.archPlaced);
    expect(editor.archSpan.getPreview({ x: 30, z: 20 })).toBeNull();
    history.undo();
    expect(world.rockFormations).toBeUndefined();
  });

  it("grows a new arch around the panel's gate when the ends or the height leave too little rock", () => {
    const { editor, store, world } = setup();
    editor.section.update({ gateHeight: "5.5", gateWidth: "6", height: "6" });
    editor.archSpan.pick();
    editor.archSpan.click({ x: 20, z: 20 });
    editor.archSpan.click({ x: 28, z: 20 });
    expect(world.rockFormations![0]).toMatchObject({ archWidth: 9, gateHeight: 5.5, gateWidth: 6, height: 7 });
    expect(store.getState().hint).toMatchObject({ descriptor: M.rocks.hints.archFitted });
  });

  it("drops end A on Escape and refuses an end off the map", () => {
    const { editor, store, world } = setup();
    editor.archSpan.pick();
    editor.archSpan.click({ x: 20, z: 20 });
    expect(editor.archSpan.cancel()).toBe(true);
    expect(editor.archSpan.cancel()).toBe(false);
    expect(editor.archSpan.getPreview({ x: 25, z: 20 })).toBeNull();
    editor.archSpan.click({ x: 2, z: 20 });
    editor.archSpan.click({ x: -6, z: 20 });
    expect(world.rockFormations).toBeUndefined();
    expect(store.getState().hintIsRefusal).toBe(true);
  });
});
