import { RESOURCE_TIER_MINIMUM_LEVEL } from "@shared/catalog/balance";
import { describe, expect, it } from "vitest";

import { BuildingType } from "../../island-of-settlers-shared/src/building-types";
import {
  type ChoiceIsland, choiceUnlockLevel, hiddenProductionChoices, isChoiceUnlocked, materialChoice, productionChoices
} from "../src/shared/settlement/production-choices";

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
