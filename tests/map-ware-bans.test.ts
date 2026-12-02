import { describe, expect, it } from "vitest";

import { BuildingType } from "../../island-of-settlers-shared/src/building-types";
import { withKeyBanToggled } from "../src/app/map-editor/building-availability/ware-deposit-bans";
import { getCatapultAmmoChoices } from "../src/app/settlement-ui/building-details/catapult-ammo-helpers";
import { getFisherModeView } from "../src/app/settlement-ui/building-details/fisher-mode-helpers";
import {
  getOutputRadioChoices, getSawmillRecipeChoices, getSawmillRecipes
} from "../src/app/settlement-ui/building-details/production-mode-helpers";
import type { SettlementBuildingSummary } from "../src/app/settlement-ui/types";
import { NOT_ON_THIS_MAP } from "../src/shared/settlement/building-availability-rules";
import { GROW_POSTURE } from "../src/shared/settlement/economy-ai/constants";
import { steerToolOutput } from "../src/shared/settlement/economy-ai/develop-tools";
import { economyStockOf, economyWareIndex } from "../src/shared/settlement/economy-ai/economy-stock";
import { METALWORKS_TYPE, RANDOM_TOOLS } from "../src/shared/settlement/mixed-output";
import {
  allowedOutputs, hasNoAllowedProduction, hiddenProductionChoices, isProductionChoiceAllowed
} from "../src/shared/settlement/production-choices";
import { PRODUCTION_RULES } from "../src/shared/settlement/production-rules";
import type { SettlementBuilding } from "../src/shared/settlement/settlement-types";
import { availabilityChainIssues } from "../src/shared/world/availability-checks";
import { bannedDepositsPresent, oreDepositKey } from "../src/shared/world/deposit-kinds";
import { createMapScenario, isMapScenario, type MapScenario } from "../src/shared/world/map-scenario";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { writeMapFile } from "../src/shared/world/save/map-writer";
import { ORE } from "../src/shared/world/world-data";
import { SMALL_EDITOR_WORLD } from "./editor-spots";
import { cachedWorld, preloadWorlds } from "./helpers/cached-worlds";
import { workshopUpgradeFixture } from "./helpers/workshop-upgrade-fixture";

preloadWorlds(SMALL_EDITOR_WORLD);

const CATAPULT = BuildingType.Catapult;
const summary = (type: number, fields: Partial<SettlementBuildingSummary> = {}) =>
  ({ id: "7", type, ...fields }) as SettlementBuildingSummary;

describe("ware and deposit bans in the map file", () => {
  it("validate against the catalog and round-trip through save and load", async () => {
    const valid = (availability: MapScenario["availability"]) =>
      isMapScenario({ ...createMapScenario(), availability }, 64, 64);
    expect(valid({ bannedDeposits: ["goldOre", "marbleDeposit"], bannedWares: ["beer", "sword"] })).toBe(true);
    expect(valid({ bannedWares: ["notAWare"] })).toBe(false);
    expect(valid({ bannedDeposits: ["silverOre"] })).toBe(false);
    const world = cachedWorld(SMALL_EDITOR_WORLD);
    world.scenario = { ...createMapScenario(),
      availability: { bannedDeposits: ["goldOre"], bannedWares: ["beer", "wine"], tier: 3 } };
    const input = { animals: [], name: "Bans", savedAt: 1_700_000_000_000, source: "test" };
    const { world: restored } = await readMapFile(await writeMapFile(world, input));
    expect(restored.scenario?.availability).toEqual(world.scenario.availability);
  });

  it("toggle in the editor as unique a-z lists", () => {
    const once = withKeyBanToggled({}, "bannedWares", "wine");
    expect(withKeyBanToggled(once, "bannedWares", "beer").bannedWares).toEqual(["beer", "wine"]);
    expect(withKeyBanToggled(once, "bannedWares", "wine").bannedWares).toEqual([]);
  });

  it("report banned deposits the map still holds", () => {
    const zone = { cellCount: 4, centreX: 1, centreZ: 1, id: 1, ore: ORE.gold, richness: 1, surveyed: false };
    const deposit = { id: 0, material: "granite" as const, remaining: 5, x: 3, z: 3 };
    const world = { colonyStoneDeposits: [deposit], mineZones: [zone, { ...zone, id: 2 }], scenario: undefined };
    expect(oreDepositKey(ORE.gold)).toBe("goldOre");
    expect(bannedDepositsPresent(world, { bannedDeposits: ["goldOre", "graniteDeposit", "ironOre"] }))
      .toEqual([{ count: 2, key: "goldOre" }, { count: 1, key: "graniteDeposit" }]);
    expect(bannedDepositsPresent(world, undefined)).toEqual([]);
  });
});

describe("the shared choice helper", () => {
  it("hides banned and tier-refused choices", () => {
    expect(hiddenProductionChoices({ tier: 1 }, CATAPULT)).toEqual(["basalt", "limestone", "granite", "marble"]);
    expect(hiddenProductionChoices({ bannedWares: ["boat"] }, BuildingType.Shipyard)).toEqual(["boats"]);
    expect(hiddenProductionChoices({ bannedWares: ["boat"] }, BuildingType.Fishery)).toEqual(["boat"]);
    expect(hiddenProductionChoices({ bannedWares: ["handcart"], tier: 2 }, BuildingType.Sawmill))
      .toEqual(["cedarPlanks", "walnutPlanks", "mahoganyPlanks", "handcart"]);
    expect(hiddenProductionChoices({ tier: 5 }, CATAPULT)).toBeUndefined();
    expect(isProductionChoiceAllowed({ bannedWares: ["saw"] }, METALWORKS_TYPE, "saw")).toBe(false);
    expect(isProductionChoiceAllowed({ bannedWares: ["saw"] }, METALWORKS_TYPE, RANDOM_TOOLS)).toBe(true);
  });

  it("drops the mixed choice below two allowed products and rules out a type without any", () => {
    const outputs = PRODUCTION_RULES[METALWORKS_TYPE]!.outputs;
    const allButAxe = outputs.filter(ware => ware !== "axe");
    expect(hiddenProductionChoices({ bannedWares: [...allButAxe].sort() }, METALWORKS_TYPE))
      .toEqual([RANDOM_TOOLS, ...allButAxe]);
    expect(hasNoAllowedProduction({ bannedWares: [...outputs].sort() }, METALWORKS_TYPE)).toBe(true);
    expect(hasNoAllowedProduction({ bannedWares: ["logs"] }, BuildingType.Woodcutter)).toBe(false);
    const everyLog = ["cedarLogs", "hardwoodLogs", "logs", "mahoganyLogs", "walnutLogs"];
    expect(hasNoAllowedProduction({ bannedWares: everyLog }, BuildingType.Woodcutter)).toBe(true);
    expect(hasNoAllowedProduction({ bannedWares: ["logs"] }, BuildingType.Sawmill)).toBe(false);
    expect(hasNoAllowedProduction({ bannedWares: ["basalt", "granite", "limestone", "marble", "stone"] }, CATAPULT))
      .toBe(true);
    expect(allowedOutputs({ bannedWares: ["saw"] }, ["axe", "saw"])).toEqual(["axe"]);
  });

  it("reports what a banned ware breaks in the editor's chain check", () => {
    expect(availabilityChainIssues({ nation: "roman", rules: { bannedWares: ["planks"] } })[0]).toMatchObject({
      banned: [], severity: "error", ware: "planks", wareBanned: true });
    // A tier ware of the merged producers counts as produced, so its ban warns too.
    const marble = availabilityChainIssues({ nation: "roman", rules: { bannedWares: ["marble"] } });
    expect(marble.some(issue => issue.kind === "chain" && issue.ware === "marble")).toBe(true);
  });
});

describe("choice panels", () => {
  it("hide banned choices", () => {
    const choices = getOutputRadioChoices(summary(METALWORKS_TYPE, { hiddenChoices: ["saw"] }))!;
    expect(choices.map(choice => choice.value)).not.toContain("saw");
    expect(choices.map(choice => choice.value)).toContain(RANDOM_TOOLS);
    const sawmill = summary(BuildingType.Sawmill, { hiddenChoices: ["hardwoodPlanks", "handcart"] });
    const recipes = getSawmillRecipeChoices(sawmill, getSawmillRecipes(sawmill), true);
    expect(recipes.map(choice => choice.value)).toEqual(["planks", "cedarPlanks", "walnutPlanks", "mahoganyPlanks"]);
  });

  it("show no selector when a single choice is left", () => {
    expect(getCatapultAmmoChoices(["basalt", "limestone", "granite", "marble"])).toEqual([]);
    expect(getCatapultAmmoChoices()).toHaveLength(5);
    expect(getFisherModeView({ mode: "rod" }, undefined, ["boat"]).choices).toEqual([]);
    const outputs = PRODUCTION_RULES[METALWORKS_TYPE]!.outputs;
    const hidden = [RANDOM_TOOLS, ...outputs.filter(ware => ware !== "axe")];
    expect(getOutputRadioChoices(summary(METALWORKS_TYPE, { hiddenChoices: hidden }))).toBeNull();
  });
});

describe("choices in the simulation", () => {
  it("refuses a banned choice and falls back to the first allowed one, also with a single choice left", () => {
    const { building, simulation } = workshopUpgradeFixture(CATAPULT, {});
    expect(simulation.setCatapultAmmo(building.uid, "basalt")).toBe(true);
    expect(simulation.setHomeBuildingRules({ tier: 1 })).toBe(true);
    expect(simulation.catapultAmmo(building.uid)).toBe("stone");
    expect(simulation.setCatapultAmmo(building.uid, "marble")).toBe(false);
    const hidden = simulation.hiddenProductionChoices(building.uid);
    expect(hidden).toEqual(["basalt", "limestone", "granite", "marble"]);
    expect(getCatapultAmmoChoices(hidden)).toEqual([]);
  });

  it("switches a workshop off its banned product deterministically", () => {
    const { building, simulation } = workshopUpgradeFixture(METALWORKS_TYPE, {});
    expect(simulation.setProductionMode(building.uid, "saw")).toBe(true);
    expect(simulation.setHomeBuildingRules({ bannedWares: ["saw"] })).toBe(true);
    expect(building.selectedOutput).toBeUndefined();
    expect(simulation.setProductionMode(building.uid, "saw")).toBe(false);
    expect(simulation.setProductionMode(building.uid, "axe")).toBe(true);
  });

  it("makes a type whose every product is banned unavailable", () => {
    const { simulation } = workshopUpgradeFixture(METALWORKS_TYPE, {});
    expect(simulation.setHomeBuildingRules({ bannedWares: ["fish"] })).toBe(true);
    expect(simulation.placeBuilding(BuildingType.Fishery, 40, 30)).toEqual({ ok: false, reason: NOT_ON_THIS_MAP });
    expect(simulation.offersBuilding(BuildingType.Fishery)).toBe(false);
  });
});

describe("the computer economy", () => {
  it("never steers a Metalworks to a banned tool", () => {
    const stock = economyStockOf("balanced");
    const targets = stock.targets[GROW_POSTURE]!;
    stock.pooled.fill(50);
    stock.promised.fill(0);
    stock.pooled[economyWareIndex("pickaxe")] = 0;
    stock.pooled[economyWareIndex("saw")] = 3;
    const building = { typeId: METALWORKS_TYPE } as SettlementBuilding;
    steerToolOutput(stock, building, allowedOutputs({ bannedWares: ["pickaxe"] }, ["axe", "saw", "pickaxe"]), targets);
    expect(building.selectedOutput).toBe("saw");
  });
});
