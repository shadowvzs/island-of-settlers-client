import { describe, expect, it } from "vitest";

import { applyEditorTool } from "../src/app/map-editor/editor-apply";
import { getPaintedCoverKind, isCoverSuppressed } from "../src/render-common/props/cover-paint";
import { createEditGround } from "../src/shared/world/editing/build-refresh";
import { DEFAULT_WORLD_OPTIONS } from "../src/shared/world/generation/generate-world";
import { PROP, PROP_REMOVED } from "../src/shared/world/world-data";
import { cachedWorld } from "./helpers/cached-worlds";

describe("map editor remove grass and vegetation", () => {
  it("clears understory plants and painted cover but keeps stones, trees and saplings", () => {
    const world = cachedWorld({ ...DEFAULT_WORLD_OPTIONS, cellsX: 64, cellsZ: 64, seed: 41 });
    world.props.count = 4;
    world.props.types.set([
      PROP.bush,
      PROP.smallRock,
      PROP.broadleafTree,
      PROP.sapling
    ]);
    world.props.x.set([30, 30, 30, 30]);
    world.props.z.set([30, 30, 30, 30]);
    world.coverPaint = new Uint8Array(world.cellsX * world.cellsZ);
    world.coverDensity = new Uint8Array(world.coverPaint.length);
    const cell = 30 * world.cellsX + 30;
    world.coverPaint[cell] = 1;
    world.coverDensity[cell] = 8;

    const outcome = applyEditorTool({
      firstPlacedProp: world.props.count,
      ground: createEditGround(world),
      nextSeed: () => 1,
      placeAnimal: () => false,
      world
    }, { kind: "cover", value: -1 }, { x: 30, z: 30 }, 2);

    expect(outcome.removed).toEqual([0]);
    expect(world.props.types[0]).toBe(PROP_REMOVED);
    expect(world.props.types[1]).toBe(PROP.smallRock);
    expect(world.props.types[2]).toBe(PROP.broadleafTree);
    expect(world.props.types[3]).toBe(PROP.sapling);
    expect(isCoverSuppressed(world, cell)).toBe(true);
    expect(outcome.ground).toBe(true);
  });

  it("restores the island's natural grass mix where cover was painted or removed", () => {
    const world = cachedWorld({ ...DEFAULT_WORLD_OPTIONS, cellsX: 64, cellsZ: 64, seed: 41 });
    const context = { firstPlacedProp: world.props.count, ground: createEditGround(world), nextSeed: () => 1,
      placeAnimal: () => false, world };
    const cell = 30 * world.cellsX + 30;
    applyEditorTool(context, { kind: "cover", value: -1 }, { x: 30, z: 30 }, 2);
    expect(isCoverSuppressed(world, cell)).toBe(true);
    const outcome = applyEditorTool(context, { kind: "cover", value: 0 }, { x: 30, z: 30 }, 2);
    expect(outcome.ground).toBe(true);
    expect(world.coverPaint![cell]).toBe(0);
    expect(getPaintedCoverKind(world, cell)).toBeNull();
  });
});
