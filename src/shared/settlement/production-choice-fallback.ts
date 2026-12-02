import { contextBuildingAvailability } from "./building-availability-rules";
import { BuildingType, FISHERY_TYPE_ID, SAWMILL_TYPE_ID, SHIPYARD_TYPE_ID } from "./building-type-ids";
import { catapultAmmoChoice, DEFAULT_CATAPULT_AMMO, isCatapultAmmoKind } from "./catapult-ammo-kinds";
import { mixedProductionChoice } from "./mixed-output";
import {
  hiddenProductionChoices, isChoiceAllowed, isProductionChoiceAllowed, type ProductionChoice, productionChoices,
  SAWMILL_HANDCART_CHOICE
} from "./production-choices";
import { selectedSawmillRecipe, unlockedSawmillRecipes } from "./sawmill-recipes";
import { buildingNation } from "./settlement-nation";
import { cancelQueuedAmmoTransfers } from "./settlement-transfer-orders";
import type { SettlementBuilding, SettlementContext } from "./settlement-types";
import type { ShipyardMode } from "./shipyard-recipes";

/**
 * The context side of MAP-AWARE PRODUCTION CHOICES (owner 2026-12-02): the island's rules applied to its buildings.
 * A building whose current choice the map refuses switches to the first allowed (and unlocked) choice, at once and
 * deterministically: after a placement, a load and a change of the home rules.
 */
const currentChoice = (context: SettlementContext, building: SettlementBuilding) => {
  switch (building.typeId) {
    case BuildingType.Catapult: return catapultAmmoChoice(building);
    case SAWMILL_TYPE_ID:
      return building.handcartMode ? SAWMILL_HANDCART_CHOICE : selectedSawmillRecipe(building).output;
    case SHIPYARD_TYPE_ID: return context.naval?.shipyardMode?.(building.uid);
    case FISHERY_TYPE_ID: return building.fisherMode ?? "rod";
    default: return building.selectedOutput ?? mixedProductionChoice(building.typeId);
  }
};

const isUnlocked = (building: SettlementBuilding, choice: ProductionChoice) => {
  if (building.typeId === FISHERY_TYPE_ID) return choice.value === "rod";
  if (building.typeId !== SAWMILL_TYPE_ID || choice.value === SAWMILL_HANDCART_CHOICE) return true;
  return unlockedSawmillRecipes(building).some(recipe => recipe.output === choice.value);
};

const applyCatapultAmmo = (context: SettlementContext, building: SettlementBuilding, value: string) => {
  if (!isCatapultAmmoKind(value)) return;
  if (value === DEFAULT_CATAPULT_AMMO) delete building.catapultAmmo;
  else building.catapultAmmo = value;
  cancelQueuedAmmoTransfers(context, building.uid, value);
};

const applySawmillChoice = (building: SettlementBuilding, value: string) => {
  if (value === SAWMILL_HANDCART_CHOICE) {
    building.handcartMode = true;
    return;
  }
  building.selectedOutput = value;
  building.handcartMode = undefined;
};

/** Writes a fallback choice; the Fishery only ever falls back to rod fishing (the one always allowed choice). */
const applyChoice = (context: SettlementContext, building: SettlementBuilding, value: string) => {
  const { typeId } = building;
  if (typeId === BuildingType.Catapult) applyCatapultAmmo(context, building, value);
  else if (typeId === SAWMILL_TYPE_ID) applySawmillChoice(building, value);
  else if (typeId === SHIPYARD_TYPE_ID) context.naval?.setShipyardMode?.(building.uid, value as ShipyardMode);
  else if (typeId === FISHERY_TYPE_ID) building.fisherMode = undefined;
  else building.selectedOutput = value === mixedProductionChoice(typeId) ? undefined : value;
};

/** Switches one building off a refused choice; no change when the map allows it or nothing allowed is left. */
export const fallBackToAllowedChoice = (context: SettlementContext, building: SettlementBuilding) => {
  const rules = contextBuildingAvailability(context);
  if (!rules) return;
  const nation = buildingNation(context, building);
  const choices = productionChoices(building.typeId, nation);
  if (!choices.length) return;
  const current = currentChoice(context, building);
  if (current === undefined || isProductionChoiceAllowed(rules, building.typeId, current, nation)) return;
  const next = choices.find(choice => isChoiceAllowed(rules, choice) && isUnlocked(building, choice));
  if (next) applyChoice(context, building, next.value);
};

export const fallBackAllChoices = (context: SettlementContext) => {
  if (!contextBuildingAvailability(context)) return;
  for (const building of context.buildings) fallBackToAllowedChoice(context, building);
};

/** The recorded choice commands refuse what the map refuses (unknown buildings and values: the command decides). */
export const isChoiceRefusedByMap = (
  context: SettlementContext, building: SettlementBuilding | undefined, value: string
) => {
  if (!building) return false;
  const rules = contextBuildingAvailability(context);
  return !isProductionChoiceAllowed(rules, building.typeId, value, buildingNation(context, building));
};

/** The choice values the map hides on this building's panel; undefined when it hides none. */
export const hiddenBuildingChoices = (context: SettlementContext, building: SettlementBuilding | undefined) => {
  const rules = contextBuildingAvailability(context);
  if (!rules || !building) return undefined;
  return hiddenProductionChoices(rules, building.typeId, buildingNation(context, building));
};
