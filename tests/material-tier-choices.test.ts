import {
  MATERIAL_TIER_GROWTH_TIME, MATERIAL_TIER_WORK_TIME, RESOURCE_TIER_MINIMUM_LEVEL, STARTER_STOCK
} from "@shared/catalog/balance";
import { describe, expect, it } from "vitest";

import { BuildingType } from "../../island-of-settlers-shared/src/building-types";
import { getQuarryNote } from "../src/app/settlement-ui/building-details/helpers";
import { getMaterialTierChoices } from "../src/app/settlement-ui/building-details/material-tier-helpers";
import { getProductionWares } from "../src/app/settlement-ui/building-details/production-helpers";
import { getStoneArea } from "../src/app/settlement-ui/building-details/work-area-helpers";
import type { SettlementBuildingSummary } from "../src/app/settlement-ui/types";
import { forestryTier, plantedFor, treeKey, treeKeyTier } from "../src/app/settlement/offline-tree-harvest";
import { getSettlementUiSnapshot } from "../src/app/settlement/settlement-ui-state";
import { getBuildingDefinition } from "../src/render-common/buildings/building-catalog";
import { createRomanBuildingRecipe } from "../src/render-common/buildings/building-recipe";
import { getRomanWareStockSlots, romanWareStockSlotWare } from "../src/render-common/buildings/roman-ware-stock";
import { createTreeGrowth } from "../src/render-common/growth/tree-growth";
import { TREE_GROWTH_SECONDS } from "../src/shared/balance/economy";
import { treeGrowthSeconds, treeGrowthTime } from "../src/shared/balance/tree-growth-time";
import {
  buildingMaterialGroup, cycleMaterialSite, materialPlantingSpecies, materialTargetAllowed
} from "../src/shared/settlement/advanced-material-production";
import { colonyIslandOffers } from "../src/shared/settlement/colony-expedition-rules";
import {
  type ChoiceIsland, choiceUnlockLevel, hiddenProductionChoices, isChoiceUnlocked, materialChoice, productionChoices
} from "../src/shared/settlement/production-choices";
import { getBuildingProductionRule } from "../src/shared/settlement/production-rules";
import { effectiveProductionSeconds, productionTimeScale } from "../src/shared/settlement/production-timing";
import { createRoadNetwork } from "../src/shared/settlement/road-network";
import { createSettlementSimulation } from "../src/shared/settlement/settlement-simulation";
import type { SettlementBuilding, SettlementContext } from "../src/shared/settlement/settlement-types";
import { productionCycleRate } from "../src/shared/settlement/workshop-upgrades";
import { createMapScenario } from "../src/shared/world/map-scenario";
import { BLOCKING, PROP } from "../src/shared/world/world-data";
import { convertTierSpecialists } from "../tools/catalog/convert-tier-specialists";
import { economyCampaignScenario } from "./helpers/economy-factions";
import { fakeColonyConquest } from "./helpers/fake-colony-conquest";
import { huntingWorld } from "./helpers/hunting-world";

const WOODCUTTER = BuildingType.Woodcutter, QUARRY = BuildingType.Quarry, FORESTER = BuildingType.Forester;
const islandOf = ({ stones = [], ...fields }: Partial<ChoiceIsland> & { stones?: string[] } = {}): ChoiceIsland =>
  ({ hasDeposit: stone => stones.includes(stone), ...fields });
const values = (typeId: number) => productionChoices(typeId).map(choice => choice.value);

describe("material tier choices (the merged specialists)", () => {
  it("list one choice per tier: logs for cutting and planting, stone for the quarry", () => {
    expect(values(WOODCUTTER)).toEqual(["logs", "hardwoodLogs", "cedarLogs", "walnutLogs", "mahoganyLogs"]);
    expect(values(FORESTER)).toEqual(values(WOODCUTTER));
    expect(values(QUARRY)).toEqual(["stone", "marble", "limestone", "basalt", "granite"]);
    expect(materialChoice(QUARRY, "marble")).toMatchObject({ deposit: "marble", tier: 1 });
    expect(materialChoice(QUARRY, "hardwoodLogs")).toBeUndefined();
  });

  it("offer the home island only the base tier, and a quarry tier where its deposit lies", () => {
    expect(hiddenProductionChoices(undefined, WOODCUTTER, "roman", islandOf()))
      .toEqual(["hardwoodLogs", "cedarLogs", "walnutLogs", "mahoganyLogs"]);
    expect(hiddenProductionChoices(undefined, QUARRY, "roman", islandOf({ stones: ["marble"] })))
      .toEqual(["limestone", "basalt", "granite"]);
  });

  it("refuse a quarry tier whose deposit kind the map bans", () => {
    const stones = islandOf({ stones: ["marble", "basalt"] });
    expect(hiddenProductionChoices({ bannedDeposits: ["marbleDeposit"] }, QUARRY, "roman", stones))
      .toEqual(["marble", "limestone", "granite"]);
  });

  it("offer a colony only its own pair", () => {
    const colony = islandOf({ colonyTier: 2, stones: ["limestone", "marble"] });
    expect(hiddenProductionChoices(undefined, FORESTER, "roman", colony))
      .toEqual(["logs", "hardwoodLogs", "walnutLogs", "mahoganyLogs"]);
    expect(hiddenProductionChoices(undefined, QUARRY, "roman", colony)).toEqual(["stone", "marble", "basalt",
      "granite"]);
    expect(hiddenProductionChoices(undefined, QUARRY, "roman", islandOf({ colonyTier: 2 }))).toHaveLength(5);
  });

  it("unlock each tier at the old specialist's player level", () => {
    const cedar = materialChoice(WOODCUTTER, "cedarLogs")!;
    expect(choiceUnlockLevel(cedar)).toBe(RESOURCE_TIER_MINIMUM_LEVEL[2]);
    expect(isChoiceUnlocked(cedar, islandOf({ playerLevel: RESOURCE_TIER_MINIMUM_LEVEL[2] - 1 }))).toBe(false);
    expect(isChoiceUnlocked(cedar, islandOf({ playerLevel: RESOURCE_TIER_MINIMUM_LEVEL[2] }))).toBe(true);
    expect(isChoiceUnlocked(cedar, islandOf())).toBe(true);
    expect(isChoiceUnlocked(materialChoice(WOODCUTTER, "logs")!, islandOf({ playerLevel: 1 }))).toBe(true);
  });
});

describe("a producer working its tier", () => {
  const site = (typeId: number, selectedOutput?: string) => ({ selectedOutput, typeId }) as SettlementBuilding;

  it("makes, plants and fells the tier's material", () => {
    expect(getBuildingProductionRule(site(WOODCUTTER, "cedarLogs"))?.outputs).toEqual(["cedarLogs"]);
    expect(getBuildingProductionRule(site(QUARRY, "basalt"))?.outputs).toEqual(["basalt"]);
    expect(getBuildingProductionRule(site(WOODCUTTER))?.outputs).toEqual(["logs"]);
    expect(materialPlantingSpecies(site(FORESTER, "walnutLogs"))).toBe("walnutTree");
    expect(materialPlantingSpecies(site(FORESTER))).toBeUndefined();
    expect(buildingMaterialGroup(site(QUARRY, "marble"))?.tier).toBe(1);
    const types = [PROP.hardwoodTree, PROP.broadleafTree];
    const context = { options: { world: { props: { types } } } } as unknown as SettlementContext;
    const tree = (id: number) => ({ id, kind: "tree" as const, x: 0, z: 0 });
    expect(materialTargetAllowed(context, site(WOODCUTTER, "hardwoodLogs"), tree(0))).toBe(true);
    expect(materialTargetAllowed(context, site(WOODCUTTER, "hardwoodLogs"), tree(1))).toBe(false);
    expect(materialTargetAllowed(context, site(WOODCUTTER), tree(0))).toBe(false);
    expect(materialTargetAllowed(context, site(WOODCUTTER), tree(1))).toBe(true);
  });

  it("works and grows slower on higher tiers, by the balance data", () => {
    expect(MATERIAL_TIER_WORK_TIME).toEqual([1, 1.2, 1.4, 1.6, 1.8]);
    expect(productionTimeScale("mahoganyLogs") / productionTimeScale("logs")).toBeCloseTo(1.8);
    expect(productionTimeScale("hardwoodLogs") / productionTimeScale()).toBeCloseTo(1.2);
    expect(treeGrowthTime(PROP.cedarTree)).toBe(MATERIAL_TIER_GROWTH_TIME[2]);
    expect(treeGrowthTime(PROP.broadleafTree)).toBe(1);
  });

  it("grows a tier tree for its longer growth time", () => {
    const types: Record<number, number> = { 1: PROP.broadleafTree, 2: PROP.mahoganyTree };
    const growth = createTreeGrowth([], 1, () => true, id => treeGrowthTime(types[id]!));
    growth.start();
    growth.update(0);
    growth.plant(1);
    growth.plant(2);
    growth.update(TREE_GROWTH_SECONDS + 1);
    expect(growth.frame.isGrown(1)).toBe(true);
    expect(growth.frame.isGrowing(2)).toBe(true);
    expect(growth.nextBoundary(TREE_GROWTH_SECONDS + 1)).toBeCloseTo(TREE_GROWTH_SECONDS * 1.8 * 3 / 4);
    growth.update(TREE_GROWTH_SECONDS * 1.8 + 1);
    expect(growth.frame.isGrown(2)).toBe(true);
  });
});

/** A conquered tier-1 (hardwood + marble) colony, or the home island; `level`: the player's level. */
const island = (colony: boolean, level?: number) => {
  const world = huntingWorld();
  if (colony) {
    world.seaLevel = .5; world.start = { x: 10, z: 31 };
    for (let z = 40; z <= 64; z++) for (let x = 0; x <= 64; x++) world.heights[z * 65 + x] = -1;
    for (let z = 40; z < 64; z++) for (let x = 0; x < 64; x++) {
      const cell = z * 64 + x; world.walkCost[cell] = 0; world.blocking[cell] = BLOCKING.water;
      world.buildClass[cell] = 0;
    }
  }
  const simulation = createSettlementSimulation({ world, roads: createRoadNetwork(world), initialSettlers: 12,
    homeBuilding: colony ? 39 : 0, initialStock: STARTER_STOCK, canWorkerEnterPlot: () => true,
    ...(level === undefined ? {} : { playerLevel: () => level }) });
  if (colony) {
    const offer = { ...colonyIslandOffers(1234)[0]!, resourceTier: 1 as const };
    expect(simulation.startColony({ island: offer, landed: STARTER_STOCK, troops: [] }).ok).toBe(true);
    fakeColonyConquest(simulation);
  }
  return simulation;
};

describe("material producers on the island", () => {
  it("take the colony's pair on their own: no selector, the specialist's level still required", () => {
    const colony = island(true);
    const placed = colony.placeBuilding(WOODCUTTER, 22, 17);
    expect(placed.ok, placed.reason).toBe(true);
    expect(placed.building!.selectedOutput).toBe("hardwoodLogs");
    expect(colony.hiddenProductionChoices(placed.building!.uid)).toEqual(["logs", "cedarLogs", "walnutLogs",
      "mahoganyLogs"]);
    const early = island(true, RESOURCE_TIER_MINIMUM_LEVEL[1] - 1);
    expect(early.buildingLockLevel(FORESTER)).toBe(RESOURCE_TIER_MINIMUM_LEVEL[1]);
    expect(early.placeBuilding(FORESTER, 22, 17)).toMatchObject({ ok: false,
      reason: `Reach level ${RESOURCE_TIER_MINIMUM_LEVEL[1]} to build this` });
  });

  it("answers menu and panel queries without changing the island (no deposit survey)", () => {
    const colony = island(true), before = JSON.stringify(colony.saveState());
    for (const type of [WOODCUTTER, QUARRY, FORESTER]) {
      colony.offersBuilding(type);
      colony.buildingLockLevel(type);
    }
    expect(JSON.stringify(colony.saveState())).toBe(before);
  });

  it("quarry the colony's own stone deposit; home producers keep the base tier", () => {
    const quarry = island(true).placeBuilding(QUARRY, 22, 17);
    expect(quarry.ok, quarry.reason).toBe(true);
    expect(quarry.building!.selectedOutput).toBe("marble");
    const home = island(false);
    const placed = home.placeBuilding(WOODCUTTER, 22, 17);
    expect(placed.ok, placed.reason).toBe(true);
    expect(placed.building!.selectedOutput).toBeUndefined();
    expect(home.hiddenProductionChoices(placed.building!.uid)).toHaveLength(4);
  });
});

describe("the tier selector", () => {
  const summary = (fields: Partial<SettlementBuildingSummary>) =>
    ({ id: "3", type: QUARRY, ...fields }) as SettlementBuildingSummary;

  it("shows the offered tiers as icons; a locked tier stays visible with its level", () => {
    const choices = getMaterialTierChoices(summary({ hiddenChoices: ["limestone", "basalt", "granite"],
      lockedChoices: ["marble"] }));
    expect(choices.map(choice => choice.ware)).toEqual(["stone", "marble"]);
    expect(choices[0]).toMatchObject({ disabled: false, selected: true });
    expect(choices[1]).toMatchObject({ disabled: true, selected: false });
    expect(choices[1]!.title).toContain(String(RESOURCE_TIER_MINIMUM_LEVEL[1]));
  });

  it("shows nothing with a single offered tier, or for other buildings", () => {
    expect(getMaterialTierChoices(summary({ hiddenChoices: ["stone", "limestone", "basalt", "granite"],
      selectedOutput: "marble" }))).toEqual([]);
    expect(getMaterialTierChoices(summary({ type: BuildingType.Sawmill }))).toEqual([]);
  });

  it("names the panel's output, gathering heading and stored stock after the chosen tier", () => {
    const outputNames = (fields: Partial<SettlementBuildingSummary>) =>
      getProductionWares(summary({ completed: true, ...fields }))?.output?.cells.map(cell => cell.ware);
    expect(outputNames({ selectedOutput: "granite" })).toEqual(["granite"]);
    expect(outputNames({})).toEqual(["stone"]);
    expect(outputNames({ selectedOutput: "cedarLogs", type: WOODCUTTER })).toEqual(["cedarLogs"]);
    const granite = getStoneArea(summary({ selectedOutput: "granite", stoneOutput: 2 }));
    expect(granite).toMatchObject({ counts: [{ label: "Stored granite", value: "2 / 6" }],
      heading: "Granite gathering" });
    expect(getStoneArea(summary({}))).toMatchObject({ counts: [{ label: "Stored stone" }],
      heading: "Stone gathering" });
    expect(getQuarryNote(summary({ marbleRemaining: 50, selectedOutput: "granite" })))
      .toMatch(/^Finite granite outcrops: 50 blocks/);
  });

  it("changes a home quarry's tier only where its deposit lies and once the level allows it", () => {
    const unlock = RESOURCE_TIER_MINIMUM_LEVEL[1];
    for (const [level, allowed] of [[unlock - 1, false], [unlock, true]] as const) {
      const world = huntingWorld();
      world.colonyStoneDeposits = [{ id: 0, material: "marble", remaining: 50, x: 40, z: 40 }];
      const simulation = createSettlementSimulation({ world, roads: createRoadNetwork(world), initialSettlers: 4,
        initialStock: STARTER_STOCK, playerLevel: () => level, canWorkerEnterPlot: () => true });
      const placed = simulation.placeBuilding(QUARRY, 22, 17);
      expect(placed.ok, placed.reason).toBe(true);
      const uid = placed.building!.uid;
      expect(simulation.setProductionMode(uid, "granite")).toBe(false);
      expect(simulation.setProductionMode(uid, "marble")).toBe(allowed);
      expect(placed.building!.selectedOutput).toBe(allowed ? "marble" : undefined);
      expect(simulation.lockedProductionChoices(uid)?.includes("marble") ?? false).toBe(!allowed);
      expect(simulation.setProductionMode(uid, "stone")).toBe(true);
      expect(placed.building!.selectedOutput).toBeUndefined();
    }
  });
});

describe("loading a tier choice", () => {
  it("keeps a level-locked tier when the load does not know the real level; the command still checks it", () => {
    const world = huntingWorld();
    world.colonyStoneDeposits = [{ id: 0, material: "marble", remaining: 20, x: 40, z: 40 }];
    let level = 30;
    const after = createSettlementSimulation({ world, roads: createRoadNetwork(world), initialSettlers: 4,
      initialStock: STARTER_STOCK, playerLevel: () => level, canWorkerEnterPlot: () => true });
    const quarry = after.placeBuilding(QUARRY, 22, 17).building!;
    expect(after.setProductionMode(quarry.uid, "marble")).toBe(true);
    const saved = after.saveState();
    level = 1;
    expect(after.loadState(saved).ok).toBe(true);
    const loaded = after.buildings().find(building => building.uid === quarry.uid)!;
    expect(loaded.selectedOutput).toBe("marble");
    expect(after.setProductionMode(quarry.uid, "stone")).toBe(true);
    expect(after.setProductionMode(quarry.uid, "marble")).toBe(false);
  });
});

describe("computer factions", () => {
  it("keep the base wood tier on a colony (EAI3a) and quarry its pair, without the player's level gate", () => {
    const world = huntingWorld();
    world.colonyResourceTier = 2;
    world.scenario = economyCampaignScenario([2], "maintain", "colony");
    const simulation = createSettlementSimulation({ world, roads: createRoadNetwork(world), initialSettlers: 8,
      homeBuilding: 0, canWorkerEnterPlot: () => true, playerLevel: () => 1 });
    expect(simulation.aiPlace(2, { typeId: 0, x: 47, z: 46 }, { settlers: 4,
      stock: { axe: 1, hammer: 2, logs: 12, planks: 12, stone: 12 } }).ok).toBe(true);
    expect(simulation.aiPlace(2, { typeId: WOODCUTTER, x: 52, z: 46 }).ok).toBe(true);
    const cutter = simulation.buildings().find(building => building.typeId === WOODCUTTER)!;
    expect(cutter.selectedOutput).toBeUndefined();
    expect(simulation.hiddenProductionChoices(cutter.uid)).toEqual(["hardwoodLogs", "walnutLogs", "mahoganyLogs"]);
    expect(simulation.setProductionMode(cutter.uid, "cedarLogs")).toBe(false); // not the player's building
    const computerColony = islandOf({ colonyTier: 2, computer: true, stones: ["limestone"] });
    expect(hiddenProductionChoices(undefined, QUARRY, "roman", computerColony))
      .toEqual(["stone", "marble", "basalt", "granite"]);
  });
});

describe("offline forestry by tier", () => {
  const site = (typeId: number, selectedOutput?: string) => ({ selectedOutput, typeId }) as SettlementBuilding;

  it("keys trees by the tier a woodcutter fells and a forester plants", () => {
    expect(forestryTier(site(WOODCUTTER, "walnutLogs"))).toBe(3);
    expect(treeKey(0)).toBe("~tree");
    expect(treeKeyTier(treeKey(3))).toBe(3);
    expect(plantedFor(site(FORESTER, "cedarLogs"))).toBe(2);
    expect(plantedFor(site(FORESTER))).toBe(0);
    expect(plantedFor(site(WOODCUTTER))).toBeUndefined();
    expect(treeGrowthSeconds(PROP.walnutTree)).toBeCloseTo(TREE_GROWTH_SECONDS * MATERIAL_TIER_GROWTH_TIME[3]!);
  });
});

describe("map conversion of the retired specialists", () => {
  it("turns specialists into base producers, a banned cutter into a ware ban, and reports the rest", () => {
    const building = { defenders: 0, faction: 1, id: 1, rotation: 0, type: 46, x: 10, z: 10 };
    const scenario = { ...createMapScenario(), availability: { banned: [3, 42], levelCaps: [{ level: 2, type: 51 }] },
      buildings: [building], disabledBuildings: [43, 7] };
    const { notes, scenario: converted } = convertTierSpecialists(scenario);
    expect(converted.buildings[0]!.type).toBe(WOODCUTTER);
    expect(converted.availability).toEqual({ banned: [3], bannedWares: ["hardwoodLogs"], levelCaps: [] });
    expect(converted.disabledBuildings).toEqual([7]);
    expect(notes).toHaveLength(3);
    const plain = createMapScenario();
    expect(convertTierSpecialists(plain).scenario).toBe(plain);
  });
});

describe("the wares a tier switch shows", () => {
  it("draws every stocked item as the ware it is, old and new tier side by side", () => {
    const recipe = createRomanBuildingRecipe(getBuildingDefinition(WOODCUTTER));
    const slots = getRomanWareStockSlots(recipe).filter(slot => slot.stock.kind !== "input" &&
      slot.stock.wares?.includes("mahoganyLogs"));
    expect(slots.length).toBeGreaterThan(2);
    const inventory = { logs: 1, mahoganyLogs: 2 };
    const shown = [0, 1, 2, 3].map(index => romanWareStockSlotWare(slots.find(slot => slot.stock.slot === index)!,
      inventory));
    expect(shown).toEqual(["logs", "mahoganyLogs", "mahoganyLogs", undefined]);
    const quarry = createRomanBuildingRecipe(getBuildingDefinition(QUARRY));
    expect(getRomanWareStockSlots(quarry).some(slot => slot.stock.wares?.includes("marble"))).toBe(true);
  });

  it("counts a tier quarry's stored stone of every tier in its work-area panel", () => {
    const world = huntingWorld();
    const simulation = createSettlementSimulation({ world, roads: createRoadNetwork(world), initialSettlers: 4,
      initialStock: STARTER_STOCK, canWorkerEnterPlot: () => true });
    const quarry = simulation.placeBuilding(QUARRY, 22, 17).building!;
    Object.assign(quarry, { construction: 1, output: { marble: 2, stone: 1 }, required: {} });
    const summary = getSettlementUiSnapshot(simulation, []).buildings?.find(entry => entry.id === String(quarry.uid));
    expect(summary?.stoneOutput).toBe(3);
  });

  it("commits every cycle after a switch to the new tier's ware (stock and carried ware follow it)", () => {
    const world = huntingWorld();
    world.colonyStoneDeposits = [{ id: 0, material: "marble", remaining: 50, x: 27.5, z: 24.5 }];
    const simulation = createSettlementSimulation({ world, roads: createRoadNetwork(world), initialSettlers: 8,
      initialStock: STARTER_STOCK, canWorkerEnterPlot: () => true });
    const placed = simulation.placeBuilding(QUARRY, 22, 17);
    expect(placed.ok, placed.reason).toBe(true);
    const quarry = placed.building!;
    Object.assign(quarry, { construction: 1, foundationProgress: 1, required: {} });
    expect(simulation.connectRoads(simulation.headquarters.access, quarry.access)).toBe(true);
    expect(simulation.setProductionMode(quarry.uid, "marble")).toBe(true);
    const worker = () => simulation.frames().find(actor => actor.building === quarry.uid && actor.productionOutput);
    for (let step = 0; step < 6000 && !worker(); step++) simulation.update(.05);
    expect(worker()?.productionOutput).toBe("marble");
  });
});

describe("a tier switch in the middle of a cycle", () => {
  const quarrySite = () => {
    const world = huntingWorld();
    world.colonyStoneDeposits = [{ id: 0, material: "marble", remaining: 50, x: 27.5, z: 24.5 }];
    world.props.types[0] = PROP.largeRock; world.props.x[0] = 16.5; world.props.z[0] = 24.5;
    world.props.scale[0] = 1; world.props.count = 1; world.blocking[24 * world.cellsX + 16] = BLOCKING.prop;
    const simulation = createSettlementSimulation({ world, roads: createRoadNetwork(world), initialSettlers: 8,
      initialStock: STARTER_STOCK, canWorkerEnterPlot: () => true });
    const quarry = simulation.placeBuilding(QUARRY, 22, 17).building!;
    Object.assign(quarry, { construction: 1, foundationProgress: 1, required: {} });
    expect(simulation.connectRoads(simulation.headquarters.access, quarry.access)).toBe(true);
    const worker = () => simulation.frames().find(actor => actor.building === quarry.uid && actor.target);
    const until = (done: () => boolean) => {
      for (let step = 0; step < 8000 && !done(); step++) simulation.update(.05);
      return done();
    };
    const made = (ware: string) => (quarry.output[ware] ?? 0) +
      simulation.frames().filter(actor => actor.ware === ware).length;
    return { made, quarry, simulation, until, worker };
  };

  it("finishes a marble cycle when the quarry switches to stone", () => {
    const { made, quarry, simulation, until, worker } = quarrySite();
    expect(simulation.setProductionMode(quarry.uid, "marble")).toBe(true);
    expect(until(() => worker()?.productionOutput === "marble")).toBe(true);
    expect(simulation.setProductionMode(quarry.uid, "stone")).toBe(true);
    expect(until(() => made("marble") > 0)).toBe(true);
  });

  it("finishes a stone cycle when the quarry switches to marble", () => {
    const { made, quarry, simulation, until, worker } = quarrySite();
    expect(until(() => worker()?.productionOutput === "stone")).toBe(true);
    expect(simulation.setProductionMode(quarry.uid, "marble")).toBe(true);
    expect(until(() => made("stone") > 0)).toBe(true);
  });

  it("fells and plants the committed tier, whatever the choice is now", () => {
    const types = [PROP.hardwoodTree, PROP.broadleafTree];
    const context = { options: { world: { props: { types } } } } as unknown as SettlementContext;
    const tree = (id: number) => ({ id, kind: "tree" as const, x: 0, z: 0 });
    const cutter = { selectedOutput: undefined, typeId: WOODCUTTER };
    const hardwoodCycle = cycleMaterialSite(cutter, { productionOutput: "hardwoodLogs", productionSeconds: 6 });
    expect(materialTargetAllowed(context, hardwoodCycle, tree(0))).toBe(true);
    expect(materialTargetAllowed(context, hardwoodCycle, tree(1))).toBe(false);
    expect(cycleMaterialSite(cutter, { productionOutput: "hardwoodLogs", productionSeconds: undefined })).toBe(cutter);
    const forester = { selectedOutput: "cedarLogs", typeId: FORESTER };
    expect(materialPlantingSpecies(cycleMaterialSite(forester, { productionOutput: undefined, productionSeconds: 8 })))
      .toBeUndefined();
    expect(materialPlantingSpecies(cycleMaterialSite(forester, {
      productionOutput: "walnutLogs", productionSeconds: 8 }))).toBe("walnutTree");
  });

  it("fells a tier at the tier's own pace, as the offline model counts it", () => {
    const rate = (ware: string) => productionCycleRate({ typeId: WOODCUTTER }, 0, ware);
    const offline = (ware: string) => effectiveProductionSeconds(6, ware);
    expect(rate("logs") / rate("mahoganyLogs")).toBeCloseTo(offline("mahoganyLogs") / offline("logs"));
    expect(rate("logs") / rate("mahoganyLogs")).toBeCloseTo(MATERIAL_TIER_WORK_TIME[4]!);
  });
});
