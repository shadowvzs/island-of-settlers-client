import { describe, expect, it } from "vitest";

import { fellableTrees } from "../src/app/settlement/offline-tree-harvest";
import { getTreeVariant } from "../src/render-common/props/island-trees";
import { WOODCUTTER_TYPE_ID } from "../src/shared/settlement/building-type-ids";
import { plotResourceScore } from "../src/shared/settlement/economy-ai/planner-goal-score";
import { hasStandableTreeApproach, isFellableTree } from "../src/shared/settlement/fellable-trees";
import { makeBuilding } from "../src/shared/settlement/settlement-placement";
import { consumeWorkTarget, findWorkTarget } from "../src/shared/settlement/settlement-resources";
import type { SettlementContext, SettlementPoint } from "../src/shared/settlement/settlement-types";
import { listDecorativeTrees, setDecorativeTreesInBrush } from "../src/shared/world/editing/decorative-trees";
import { placeProp } from "../src/shared/world/editing/prop-placement";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { writeMapFile } from "../src/shared/world/save/map-writer";
import {
  COMPETITION, CONIFER, encodeTreeForm, getFormArchetype, getFormCompetition, isDecorativeTreeForm,
  replaceTreeFormShape, setTreeFormDecorative
} from "../src/shared/world/tree-forms";
import { BUILD, PROP, type WorldData } from "../src/shared/world/world-data";
import { findOpenSpots, SMALL_EDITOR_WORLD } from "./editor-spots";
import { cachedWorld, preloadWorlds } from "./helpers/cached-worlds";

preloadWorlds(SMALL_EDITOR_WORLD);

const SIZE = 40;

interface TreeSpec {
  decorative?: boolean;
  x: number;
  z: number;
}

/** A flat walkable square with the given broadleaf trees (props 0..n-1). */
const createForestWorld = (trees: readonly TreeSpec[]) => {
  const count = trees.length;
  const form = new Uint8Array(trees.map(tree => setTreeFormDecorative(0, tree.decorative === true)));
  return {
    blocking: new Uint8Array(SIZE ** 2),
    buildClass: new Uint8Array(SIZE ** 2).fill(BUILD.large),
    cellsX: SIZE,
    cellsZ: SIZE,
    heights: new Float32Array((SIZE + 1) ** 2),
    props: {
      count,
      form,
      phase: new Float32Array(count),
      rotation: new Float32Array(count),
      scale: new Float32Array(count).fill(1),
      types: new Uint8Array(count).fill(PROP.broadleafTree),
      x: new Float32Array(trees.map(tree => tree.x)),
      y: new Float32Array(count),
      z: new Float32Array(trees.map(tree => tree.z))
    },
    seaLevel: -1,
    seed: 3,
    start: { x: 5.5, z: 5.5 },
    walkCost: new Uint8Array(SIZE ** 2).fill(10)
  } as unknown as WorldData;
};

/** Walls the cells of a square ring (cliff: no walk cost), leaving its inside a closed pocket. */
const wallRing = (world: WorldData, minX: number, minZ: number, maxX: number, maxZ: number) => {
  for (let z = minZ; z <= maxZ; z++)
    for (let x = minX; x <= maxX; x++)
      if (x === minX || x === maxX || z === minZ || z === maxZ) world.walkCost[z * SIZE + x] = 0;
};

/** Blocks the four approach cells around a trunk (a tree standing on a cliff bank). */
const wallApproaches = (world: WorldData, x: number, z: number) => {
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const)
    world.walkCost[Math.floor(z + dz * .8) * SIZE + Math.floor(x + dx * .8)] = 0;
};

const createWoodcutterContext = (world: WorldData, route = (_to: SettlementPoint) => true) => {
  const routes: SettlementPoint[] = [];
  const context: SettlementContext = {
    accumulator: 0,
    actors: [],
    buildings: [],
    nextActor: 0,
    nextBuilding: 0,
    occupied: new Uint8Array(SIZE ** 2),
    options: {
      findWorkerPath: (_from, to) => {
        routes.push(to);
        return route(to) ? [{ ...to }] : null;
      },
      roads: { addRoad: () => true, route: () => null, upgradeRoad: () => true },
      world
    },
    reservations: new Set(),
    resourceAmounts: new Map(),
    scheduling: 0,
    settlers: 20,
    transfers: []
  };
  const woodcutter = makeBuilding(context, WOODCUTTER_TYPE_ID, 20, 20, 0);
  woodcutter.construction = 1;
  woodcutter.worker = 1;
  context.buildings.push(woodcutter);
  return { context, routes, woodcutter };
};

describe("decorative tree flag in the form byte", () => {
  it("keeps the tree's shape and variant while the flag is set or cleared", () => {
    const shape = encodeTreeForm(CONIFER.mountain, COMPETITION.edge);
    const decorative = setTreeFormDecorative(shape, true);
    expect(isDecorativeTreeForm(decorative)).toBe(true);
    expect(getFormArchetype(decorative)).toBe(CONIFER.mountain);
    expect(getFormCompetition(decorative)).toBe(COMPETITION.edge);
    expect(setTreeFormDecorative(decorative, false)).toBe(shape);
    expect(getTreeVariant(PROP.coniferTree, 1, decorative)).toBe(getTreeVariant(PROP.coniferTree, 1, shape));
    expect(isDecorativeTreeForm(replaceTreeFormShape(decorative, encodeTreeForm(1, 0)))).toBe(true);
  });

  it("brush marks and clears only the trees under it", () => {
    const world = createForestWorld([{ x: 10.5, z: 10.5 }, { x: 11.5, z: 10.5 }, { x: 30.5, z: 30.5 }]);
    expect(setDecorativeTreesInBrush(world, { radius: 2, x: 11, z: 10.5 }, true)).toEqual([0, 1]);
    expect(listDecorativeTrees(world)).toEqual([0, 1]);
    expect(setDecorativeTreesInBrush(world, { radius: 2, x: 11, z: 10.5 }, true)).toEqual([]);
    expect(setDecorativeTreesInBrush(world, { radius: .6, x: 10.5, z: 10.5 }, false)).toEqual([0]);
    expect(listDecorativeTrees(world)).toEqual([1]);
    expect(isFellableTree(world, 0)).toBe(true);
    expect(isFellableTree(world, 1)).toBe(false);
  });

  it("is saved with the map and loaded back", async () => {
    const world = cachedWorld(SMALL_EDITOR_WORLD);
    const [spot] = findOpenSpots(world, 1, 6);
    const id = placeProp(world, { kind: PROP.broadleafTree, seed: 4, x: spot!.x, z: spot!.z });
    if (typeof id !== "number") throw new Error(`tree refused: ${id}`);
    setDecorativeTreesInBrush(world, { radius: .2, x: world.props.x[id]!, z: world.props.z[id]! }, true);
    const loaded = await readMapFile(await writeMapFile(world, {
      animals: [], name: "Decorative", savedAt: 1, source: "test"
    }));
    expect(isDecorativeTreeForm(loaded.world.props.form[id]!)).toBe(true);
    expect(loaded.world.props.form[id]).toBe(world.props.form[id]);
  });
});

describe("woodcutter tree choice", () => {
  it("never picks or fells a decorative tree", () => {
    const world = createForestWorld([{ decorative: true, x: 22.5, z: 20.5 }, { x: 26.5, z: 20.5 }]);
    const { context, woodcutter } = createWoodcutterContext(world);
    expect(findWorkTarget(context, woodcutter, "tree")?.target.id).toBe(1);
    expect(consumeWorkTarget(context, { id: 0, kind: "tree", x: 22.5, z: 20.5 }, woodcutter)).toBe(false);
    expect(world.props.types[0]).toBe(PROP.broadleafTree);
  });

  it("skips a tree no route reaches and takes a reachable one", () => {
    const world = createForestWorld([{ x: 22.5, z: 20.5 }, { x: 26.5, z: 20.5 }]);
    const { context, woodcutter } = createWoodcutterContext(world, to => to.x > 25);
    let found: ReturnType<typeof findWorkTarget> = null;
    for (let retry = 0; retry < 4 && !found; retry++) found = findWorkTarget(context, woodcutter, "tree");
    expect(found?.target.id).toBe(1);
  });

  it("spends no route search on a cliff-bank tree nobody can stand beside", () => {
    const world = createForestWorld([{ x: 22.5, z: 20.5 }, { x: 26.5, z: 20.5 }]);
    wallApproaches(world, 22.5, 20.5);
    expect(hasStandableTreeApproach(world, 0)).toBe(false);
    const { context, routes, woodcutter } = createWoodcutterContext(world);
    expect(findWorkTarget(context, woodcutter, "tree")?.target.id).toBe(1);
    expect(routes.every(point => point.x > 25)).toBe(true);
  });
});

describe("tree estimates", () => {
  it("offline felling skips decorative and walled-off trees", () => {
    const world = createForestWorld([
      { decorative: true, x: 22.5, z: 20.5 }, { x: 30.5, z: 30.5 }, { x: 25.5, z: 23.5 }
    ]);
    wallRing(world, 28, 28, 33, 33);
    const { context, woodcutter } = createWoodcutterContext(world);
    woodcutter.access = { x: 20.5, z: 24.5 };
    expect(fellableTrees(world, context.buildings, [], () => true)).toEqual([2]);
  });

  it("the planner counts neither decorative nor cliff-bank trees", () => {
    const world = createForestWorld([
      { decorative: true, x: 22.5, z: 20.5 }, { x: 24.5, z: 20.5 }, { x: 20.5, z: 24.5 }
    ]);
    wallApproaches(world, 24.5, 20.5);
    const { context } = createWoodcutterContext(world);
    expect(plotResourceScore(context, WOODCUTTER_TYPE_ID, 20, 20)).toBe(1);
  });
});
