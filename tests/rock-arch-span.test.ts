import { afterEach, describe, expect, it } from "vitest";

import { createEditorHistory } from "../src/app/map-editor/editor-history";
import { createEditorStore } from "../src/app/map-editor/editor-store";
import { MAP_EDITOR_MESSAGES as M } from "../src/app/map-editor/messages";
import { toArchSpan, toArchSpanFormation } from "../src/app/map-editor/rock-arch-span";
import { createRockFormationEditor } from "../src/app/map-editor/rock-formation-editor";
import { ARCH_PILLAR_OFFSET, getMinArchHeight } from "../src/render-common/formations/formation-arch";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { ARCH_PASSAGE_HALF_WIDTH, validRockFormations } from "../src/shared/world/rock-formations";
import { huntingWorld } from "./helpers/hunting-world";

const noop = () => undefined;

/** Where the arch recipe stands its pillars: centre ± (-sin, cos) of the passage angle x the pillar offset. */
const pillarsOf = (centre: { x: number; z: number }, angle: number, halfWidth: number) => {
  const offset = halfWidth * ARCH_PILLAR_OFFSET;
  const along = { x: -Math.sin(angle) * offset, z: Math.cos(angle) * offset };
  return [{ x: centre.x + along.x, z: centre.z + along.z }, { x: centre.x - along.x, z: centre.z - along.z }];
};

describe("two-point arch span", () => {
  it.each([[{ x: 20, z: 20 }, { x: 30, z: 26 }], [{ x: 40, z: 12 }, { x: 33, z: 12 }]])(
    "puts the recipe's pillars on the two clicks (%o, %o)", (pillarA, pillarB) => {
      const span = toArchSpan(pillarA, pillarB);
      expect(span.clamp).toBeNull();
      const pillars = pillarsOf(span.centre, span.angle, span.halfWidth);
      const near = (point: { x: number; z: number }) =>
        pillars.some(pillar => Math.hypot(pillar.x - point.x, pillar.z - point.z) < 0.05);
      expect(near(pillarA)).toBe(true);
      expect(near(pillarB)).toBe(true);
    });

  it("clamps too close and too far pillars to the passage limits", () => {
    const short = toArchSpan({ x: 20, z: 20 }, { x: 20.5, z: 20 });
    expect(short).toMatchObject({ clamp: "short", halfWidth: ARCH_PASSAGE_HALF_WIDTH.min });
    const long = toArchSpan({ x: 20, z: 20 }, { x: 60, z: 20 });
    expect(long).toMatchObject({ clamp: "long", halfWidth: ARCH_PASSAGE_HALF_WIDTH.max });
    expect(long.pillarB.x).toBeCloseTo(20 + 2 * ARCH_PILLAR_OFFSET * ARCH_PASSAGE_HALF_WIDTH.max, 5);
  });

  it("makes a wide arch tall enough for its span", () => {
    const formation = toArchSpanFormation(toArchSpan({ x: 20, z: 20 }, { x: 42, z: 20 }), 5);
    expect(formation.height).toBeGreaterThanOrEqual(getMinArchHeight(formation.passageHalfWidth, 1.6) - 0.01);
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
    const editor = createRockFormationEditor(world, store, history, noop, noop);
    return { editor, history, store, world };
  };

  it("places one arch from two clicks as one undo step", () => {
    const { editor, history, store, world } = setup();
    editor.archSpan.pick();
    expect(store.getState().tool).toEqual({ kind: "rockArchSpan", value: 0 });
    editor.archSpan.click({ x: 20, z: 20 });
    expect(store.getState().hint).toBe(M.rocks.hints.archSecondPillar);
    expect(editor.archSpan.getPreview({ x: 28, z: 20 })).toMatchObject({ clamp: null });
    editor.archSpan.click({ x: 28, z: 20 });
    expect(world.rockFormations).toHaveLength(1);
    expect(world.rockFormations![0]).toMatchObject({ kind: "arch", x: 24, z: 20 });
    expect(store.getState().hint).toBe(M.rocks.hints.archPlaced);
    expect(editor.archSpan.getPreview({ x: 30, z: 20 })).toBeNull();
    history.undo();
    expect(world.rockFormations).toBeUndefined();
  });

  it("drops pillar A on Escape and refuses a pillar off the map", () => {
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
