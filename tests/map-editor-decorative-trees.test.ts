import { describe, expect, it } from "vitest";

import { applyEditorTool } from "../src/app/map-editor/editor-apply";
import { MAP_EDITOR_MESSAGES as M } from "../src/app/map-editor/messages";
import { createEditGround } from "../src/shared/world/editing/build-refresh";
import { DEFAULT_WORLD_OPTIONS } from "../src/shared/world/generation/generate-world";
import { invalidatePropCellIndex } from "../src/shared/world/prop-cell-index";
import { isDecorativeTreeForm } from "../src/shared/world/tree-forms";
import { PROP } from "../src/shared/world/world-data";
import { cachedWorld } from "./helpers/cached-worlds";

describe("map editor decorative tree brush", () => {
  it("marks the trees under the brush decorative and makes them fellable again", () => {
    const world = cachedWorld({ ...DEFAULT_WORLD_OPTIONS, cellsX: 64, cellsZ: 64, seed: 41 });
    world.props.count = 3;
    world.props.types.set([PROP.broadleafTree, PROP.smallRock, PROP.coniferTree]);
    world.props.form.set([0, 0, 0]);
    world.props.x.set([30, 30.5, 40]);
    world.props.z.set([30, 30, 40]);
    invalidatePropCellIndex(world);
    const context = { firstPlacedProp: world.props.count, ground: createEditGround(world), nextSeed: () => 1,
      placeAnimal: () => false, world };
    const revision = world.buildRevision ?? 0;

    const marked = applyEditorTool(context, { kind: "decorativeTree", value: 1 }, { x: 30, z: 30 }, 2);
    expect(marked.notice).toBe(M.hints.decorativeTreesMarked);
    expect([...world.props.form.subarray(0, 3)].map(isDecorativeTreeForm)).toEqual([true, false, false]);
    expect(world.buildRevision).toBe(revision + 1);

    const again = applyEditorTool(context, { kind: "decorativeTree", value: 1 }, { x: 30, z: 30 }, 2);
    expect(again.notice).toBe(M.hints.decorativeTreesNone);

    const cleared = applyEditorTool(context, { kind: "decorativeTree", value: 0 }, { x: 30, z: 30 }, 2);
    expect(cleared.notice).toBe(M.hints.decorativeTreesCleared);
    expect(isDecorativeTreeForm(world.props.form[0]!)).toBe(false);
  });
});
