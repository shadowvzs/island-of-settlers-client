import { describe, expect, it } from "vitest";

import { getBuildingDefinition } from "../src/render-common/buildings/building-catalog";
import { BuildingType, WOODCUTTER_TYPE_ID } from "../src/shared/settlement/building-type-ids";
import { DECORATIVE_TREE_PLOT_REASON } from "../src/shared/settlement/decorative-tree-plots";
import { createRoadNetwork } from "../src/shared/settlement/road-network";
import { claimBuilding, makeBuilding, placementReason } from "../src/shared/settlement/settlement-placement";
import { ownedPlotReason } from "../src/shared/settlement/settlement-simulation-placement";
import type { SettlementContext } from "../src/shared/settlement/settlement-types";
import { setDecorativeTreesInBrush } from "../src/shared/world/editing/decorative-trees";
import { placeProp } from "../src/shared/world/editing/prop-placement";
import { invalidatePropCellIndex } from "../src/shared/world/prop-cell-index";
import { setTreeFormDecorative } from "../src/shared/world/tree-forms";
import { BUILD, PROP, PROP_REMOVED, type WorldData } from "../src/shared/world/world-data";
import { findOpenSpots, SMALL_EDITOR_WORLD } from "./editor-spots";
import { createAngledBridgeSettlement } from "./helpers/bridge-settlement";
import { cachedWorld, preloadWorlds } from "./helpers/cached-worlds";

preloadWorlds(SMALL_EDITOR_WORLD);

/** A flat open square with one tree prop at (x, z); `decorative` sets its form flag. */
const plotFixture = (x: number, z: number, decorative: boolean) => {
  const size = 64;
  return { options: { world: {
    blocking: new Uint8Array(size ** 2), buildClass: new Uint8Array(size ** 2).fill(BUILD.large),
    cellsX: size, cellsZ: size, heights: new Float32Array((size + 1) ** 2), mineZones: [],
    props: { count: 1, form: new Uint8Array([setTreeFormDecorative(0, decorative)]), phase: new Float32Array(1),
      rotation: new Float32Array(1), scale: new Float32Array([1]), types: new Uint8Array([PROP.broadleafTree]),
      x: new Float32Array([x]), y: new Float32Array(1), z: new Float32Array([z]) },
    walkCost: new Uint8Array(size ** 2).fill(10)
  }, roads: { segments: () => [] } }, buildings: [], nextBuilding: 0, occupied: new Uint8Array(size ** 2)
  } as unknown as SettlementContext;
};

const [PLOT_WIDTH, PLOT_DEPTH] = getBuildingDefinition(WOODCUTTER_TYPE_ID).gridFootprint;
/** A woodcutter plot centre snapped to the cell grid. */
const PLOT = { x: 30 + (PLOT_WIDTH % 2) / 2, z: 30 + (PLOT_DEPTH % 2) / 2 };

/** Adds a (decorative) broadleaf tree to the bridge fixture's prop set at (x, z). */
const addTree = (world: WorldData, x: number, z: number, decorative: boolean) => {
  const { props } = world;
  props.form ??= new Uint8Array(props.types.length);
  props.scale ??= new Float32Array(props.types.length).fill(1);
  props.types[0] = PROP.broadleafTree;
  props.form[0] = setTreeFormDecorative(0, decorative);
  props.x[0] = x;
  props.z[0] = z;
  props.count = 1;
  invalidatePropCellIndex(world);
};

describe("decorative trees block player and computer placement", () => {
  it("refuses a player building over a decorative tree and keeps the tree", () => {
    const { simulation, world } = createAngledBridgeSettlement();
    const [width, depth] = getBuildingDefinition(BuildingType.Woodcutter).gridFootprint;
    let plot: { x: number; z: number } | undefined;
    for (let x = 1; x < 9 && !plot; x++) for (let z = 4; z < 28 && !plot; z++) {
      const candidate = { x: x + (width % 2) / 2, z: z + (depth % 2) / 2 };
      const reason = simulation.validatePlacement(BuildingType.Woodcutter, candidate.x, candidate.z, 0);
      if (reason === null) plot = candidate;
    }
    if (!plot) throw new Error("no free woodcutter plot");
    addTree(world, plot.x, plot.z, true);
    expect(simulation.validatePlacement(BuildingType.Woodcutter, plot.x, plot.z, 0))
      .toBe(DECORATIVE_TREE_PLOT_REASON);
    expect(simulation.placeBuilding(BuildingType.Woodcutter, plot.x, plot.z, 0))
      .toMatchObject({ ok: false, reason: DECORATIVE_TREE_PLOT_REASON });
    expect(world.props.types[0]).toBe(PROP.broadleafTree);
    addTree(world, plot.x, plot.z, false);
    expect(simulation.validatePlacement(BuildingType.Woodcutter, plot.x, plot.z, 0)).toBeNull();
  });

  it("refuses a computer faction plot (the planner's plot check) over a decorative tree", () => {
    const decorative = plotFixture(PLOT.x, PLOT.z, true);
    const site = makeBuilding(decorative, WOODCUTTER_TYPE_ID, PLOT.x, PLOT.z, 0);
    expect(ownedPlotReason(decorative, site, 1)).toBe(DECORATIVE_TREE_PLOT_REASON);
    const ordinary = plotFixture(PLOT.x, PLOT.z, false);
    expect(ownedPlotReason(ordinary, makeBuilding(ordinary, WOODCUTTER_TYPE_ID, PLOT.x, PLOT.z, 0), 1))
      .not.toBe(DECORATIVE_TREE_PLOT_REASON);
  });

  it("refuses a decorative tree on the entrance road cells too", () => {
    const probe = plotFixture(0, 0, true);
    const site = makeBuilding(probe, WOODCUTTER_TYPE_ID, PLOT.x, PLOT.z, 0);
    const context = plotFixture(site.access.x, site.access.z, true);
    expect(ownedPlotReason(context, makeBuilding(context, WOODCUTTER_TYPE_ID, PLOT.x, PLOT.z, 0), 1))
      .toBe(DECORATIVE_TREE_PLOT_REASON);
  });

  it("lets authored (map editor and scenario) placement clear a decorative tree as before", () => {
    const world = cachedWorld(SMALL_EDITOR_WORLD);
    const context = { ...plotFixture(0, 0, false), occupied: new Uint8Array(world.cellsX * world.cellsZ) };
    context.options = { ...context.options, world };
    let site: ReturnType<typeof makeBuilding> | undefined;
    for (let cell = 0; cell < world.cellsX * world.cellsZ && !site; cell += 7) {
      const draft = makeBuilding(context, WOODCUTTER_TYPE_ID, cell % world.cellsX + (PLOT_WIDTH % 2) / 2,
        Math.floor(cell / world.cellsX) + (PLOT_DEPTH % 2) / 2, 0);
      if (placementReason(context, draft) === null) site = draft;
    }
    if (!site) throw new Error("no free authored plot");
    const id = placeProp(world, { kind: PROP.broadleafTree, seed: 5, x: site.x + .2, z: site.z + .2 });
    if (typeof id !== "number") throw new Error(`tree refused: ${id}`);
    setDecorativeTreesInBrush(world, { radius: .1, x: world.props.x[id]!, z: world.props.z[id]! }, true);
    expect(ownedPlotReason(context, site, 1)).toBe(DECORATIVE_TREE_PLOT_REASON);
    expect(placementReason(context, site)).toBeNull();
    claimBuilding(context, site);
    expect(world.props.types[id]).toBe(PROP_REMOVED);
  });

  it("player and computer roads route around a decorative tree", () => {
    const world = cachedWorld(SMALL_EDITOR_WORLD);
    const [spot] = findOpenSpots(world, 1, 6);
    const id = placeProp(world, { kind: PROP.broadleafTree, seed: 2, x: spot!.x, z: spot!.z });
    if (typeof id !== "number") throw new Error(`tree refused: ${id}`);
    setDecorativeTreesInBrush(world, { radius: .2, x: world.props.x[id]!, z: world.props.z[id]! }, true);
    const treeCell = Math.floor(world.props.z[id]!) * world.cellsX + Math.floor(world.props.x[id]!);
    const plan = createRoadNetwork(world).planRoad({ x: spot!.x - 4, z: spot!.z }, { x: spot!.x + 4, z: spot!.z });
    expect(plan).not.toBeNull();
    const cellAt = (x: number, z: number) => Math.floor(z) * world.cellsX + Math.floor(x);
    const cells = plan!.segments.flatMap(({ end, start }) => [0, .25, .5, .75, 1].map(step =>
      cellAt(start.x + (end.x - start.x) * step, start.z + (end.z - start.z) * step)));
    expect(cells).not.toContain(treeCell);
    expect(world.props.types[id]).toBe(PROP.broadleafTree);
  });
});
