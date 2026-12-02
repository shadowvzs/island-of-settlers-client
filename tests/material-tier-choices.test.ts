import {
  MATERIAL_TIER_GROWTH_TIME, MATERIAL_TIER_WORK_TIME, RESOURCE_TIER_MINIMUM_LEVEL
} from "@shared/catalog/balance";
import { describe, expect, it } from "vitest";

import { BuildingType } from "../../island-of-settlers-shared/src/building-types";
import { createTreeGrowth } from "../src/render-common/growth/tree-growth";
import { TREE_GROWTH_SECONDS } from "../src/shared/balance/economy";
import { treeGrowthTime } from "../src/shared/balance/tree-growth-time";
import {
  buildingMaterialGroup, materialPlantingSpecies, materialTargetAllowed
} from "../src/shared/settlement/advanced-material-production";
import {
  type ChoiceIsland, choiceUnlockLevel, hiddenProductionChoices, isChoiceUnlocked, materialChoice, productionChoices
} from "../src/shared/settlement/production-choices";
import { getBuildingProductionRule } from "../src/shared/settlement/production-rules";
import { productionTimeScale } from "../src/shared/settlement/production-timing";
import type { SettlementBuilding, SettlementContext } from "../src/shared/settlement/settlement-types";
import { PROP } from "../src/shared/world/world-data";

const WOODCUTTER = BuildingType.Woodcutter, QUARRY = BuildingType.Quarry, FORESTER = BuildingType.Forester;
const island = (fields: Partial<ChoiceIsland> = {}): ChoiceIsland => ({ depositStones: new Set(), ...fields });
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
    expect(hiddenProductionChoices(undefined, WOODCUTTER, "roman", island()))
      .toEqual(["hardwoodLogs", "cedarLogs", "walnutLogs", "mahoganyLogs"]);
    expect(hiddenProductionChoices(undefined, QUARRY, "roman", island({ depositStones: new Set(["marble"]) })))
      .toEqual(["limestone", "basalt", "granite"]);
  });

  it("offer a colony only its own pair; a computer town keeps the base tier", () => {
    const colony = island({ colonyTier: 2, depositStones: new Set(["limestone", "marble"]) });
    expect(hiddenProductionChoices(undefined, FORESTER, "roman", colony))
      .toEqual(["logs", "hardwoodLogs", "walnutLogs", "mahoganyLogs"]);
    expect(hiddenProductionChoices(undefined, QUARRY, "roman", colony)).toEqual(["stone", "marble", "basalt",
      "granite"]);
    expect(hiddenProductionChoices(undefined, QUARRY, "roman", island({ colonyTier: 2 }))).toHaveLength(5);
    expect(hiddenProductionChoices(undefined, WOODCUTTER, "roman", { ...colony, computer: true }))
      .toEqual(["hardwoodLogs", "walnutLogs", "mahoganyLogs"]);
  });

  it("unlock each tier at the old specialist's player level", () => {
    const cedar = materialChoice(WOODCUTTER, "cedarLogs")!;
    expect(choiceUnlockLevel(cedar)).toBe(RESOURCE_TIER_MINIMUM_LEVEL[2]);
    expect(isChoiceUnlocked(cedar, island({ playerLevel: RESOURCE_TIER_MINIMUM_LEVEL[2] - 1 }))).toBe(false);
    expect(isChoiceUnlocked(cedar, island({ playerLevel: RESOURCE_TIER_MINIMUM_LEVEL[2] }))).toBe(true);
    expect(isChoiceUnlocked(cedar, island())).toBe(true);
    expect(isChoiceUnlocked(materialChoice(WOODCUTTER, "logs")!, island({ playerLevel: 1 }))).toBe(true);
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
    const scale = (typeId: number, ware?: string) => productionTimeScale(typeId, ware);
    expect(scale(WOODCUTTER, "mahoganyLogs") / scale(WOODCUTTER, "logs")).toBeCloseTo(1.8);
    expect(scale(FORESTER, "hardwoodLogs") / scale(FORESTER)).toBeCloseTo(1.2);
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
