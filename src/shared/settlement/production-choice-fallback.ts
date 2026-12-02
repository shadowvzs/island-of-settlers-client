import type { ColonyStone } from "../world/colony-resource-tiers";
import { isMaterialProducer } from "./advanced-material-production";
import { buildingGateLevel, contextBuildingAvailability } from "./building-availability-rules";
import { BuildingType, FISHERY_TYPE_ID, SAWMILL_TYPE_ID, SHIPYARD_TYPE_ID } from "./building-type-ids";
import { catapultAmmoChoice, DEFAULT_CATAPULT_AMMO, isCatapultAmmoKind } from "./catapult-ammo-kinds";
import { hasStoneDeposit, knowsStoneDeposit } from "./colony-marble-deposits";
import { contextIslandRole } from "./island-role";
import { mixedProductionChoice } from "./mixed-output";
import {
  allowedProductionChoices, type ChoiceIsland, choiceUnlockLevel, hiddenProductionChoices, isChoiceAllowed,
  isChoiceUnlocked, isProductionChoiceAllowed, materialChoice, type ProductionChoice, productionChoices,
  SAWMILL_HANDCART_CHOICE
} from "./production-choices";
import { selectedSawmillRecipe, unlockedSawmillRecipes } from "./sawmill-recipes";
import { isOwnBuilding } from "./settlement-home";
import { buildingNation } from "./settlement-nation";
import { ownerOf, PLAYER_FACTION } from "./settlement-ownership";
import { cancelQueuedAmmoTransfers } from "./settlement-transfer-orders";
import type { SettlementBuilding, SettlementContext } from "./settlement-types";
import type { ShipyardMode } from "./shipyard-recipes";

/**
 * The context side of MAP-AWARE PRODUCTION CHOICES (owner 2026-12-02): the island's rules applied to its buildings.
 * A building whose current choice the map refuses switches to the first allowed (and unlocked) choice, at once and
 * deterministically: after a placement, a load and a change of the home rules.
 */

/**
 * What this island offers `owner`'s material tier choices (`ChoiceIsland`); a computer faction is never gated by
 * the player's level. `survey`: simulation paths (commands, placement, fallback) may survey a colony's deposits;
 * UI and menu queries read only the deposits already known, so they never change state.
 */
export const choiceIsland = (context: SettlementContext, owner = PLAYER_FACTION, survey = false): ChoiceIsland => {
  const colony = contextIslandRole(context) === "colony";
  const playerLevel = owner === PLAYER_FACTION ? buildingGateLevel(context) : undefined;
  return {
    ...(colony ? { colonyTier: context.options.world.colonyResourceTier ?? 1 } : {}),
    ...(owner === PLAYER_FACTION ? {} : { computer: true }),
    hasDeposit: stone => survey ? hasStoneDeposit(context, stone as ColonyStone) : knowsStoneDeposit(context, stone),
    ...(playerLevel === undefined ? {} : { playerLevel })
  };
};

const materialIsland = (context: SettlementContext, building: SettlementBuilding, survey = false) =>
  isMaterialProducer(building.typeId) ? choiceIsland(context, ownerOf(building), survey) : undefined;

const currentChoice = (context: SettlementContext, building: SettlementBuilding) => {
  switch (building.typeId) {
    case BuildingType.Catapult: return catapultAmmoChoice(building);
    case SAWMILL_TYPE_ID:
      return building.handcartMode ? SAWMILL_HANDCART_CHOICE : selectedSawmillRecipe(building).output;
    case SHIPYARD_TYPE_ID: return context.naval?.shipyardMode?.(building.uid);
    case FISHERY_TYPE_ID: return building.fisherMode ?? "rod";
    default: return building.selectedOutput ?? defaultChoice(building.typeId);
  }
};

/** The unsaved default: the first material tier (softwood/stone), else the mixed workshop choice. */
const defaultChoice = (typeId: number) =>
  isMaterialProducer(typeId) ? productionChoices(typeId)[0]!.value : mixedProductionChoice(typeId);

const isUnlocked = (building: SettlementBuilding, choice: ProductionChoice, island?: ChoiceIsland) => {
  if (building.typeId === FISHERY_TYPE_ID) return choice.value === "rod";
  if (choice.tier !== undefined) return isChoiceUnlocked(choice, island);
  if (building.typeId !== SAWMILL_TYPE_ID || choice.value === SAWMILL_HANDCART_CHOICE) return true;
  return unlockedSawmillRecipes(building).some(recipe => recipe.output === choice.value);
};

/**
 * The fallback never resets a material tier for the player's level: the level may be unknown at load (no account
 * yet), and placement and the tier command already enforce it. Other locks (Sawmill recipes, Fishery boat) apply.
 */
const isFallbackUnlocked = (building: SettlementBuilding, choice: ProductionChoice, island?: ChoiceIsland) =>
  choice.tier !== undefined || isUnlocked(building, choice, island);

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
  else building.selectedOutput = value === defaultChoice(typeId) ? undefined : value;
};

/**
 * Switches one building off a refused or locked choice to the first allowed, unlocked one; no change when the
 * current choice stays allowed or nothing allowed is left. A colony's material producer takes its pair this way.
 */
export const fallBackToAllowedChoice = (context: SettlementContext, building: SettlementBuilding) => {
  const rules = contextBuildingAvailability(context), island = materialIsland(context, building, true);
  if (!rules && !island) return;
  const nation = buildingNation(context, building);
  const choices = productionChoices(building.typeId, nation);
  if (!choices.length) return;
  const value = currentChoice(context, building);
  const current = choices.find(choice => choice.value === value);
  if (value === undefined || !current) return;
  if (isChoiceAllowed(rules, current, island) && isFallbackUnlocked(building, current, island)) return;
  const next = choices.find(choice =>
    isChoiceAllowed(rules, choice, island) && isFallbackUnlocked(building, choice, island));
  if (next) applyChoice(context, building, next.value);
};

export const fallBackAllChoices = (context: SettlementContext) => {
  for (const building of context.buildings) fallBackToAllowedChoice(context, building);
};

/** The recorded choice commands refuse what the map or the island refuses (unknown values: the command decides). */
export const isChoiceRefusedByMap = (
  context: SettlementContext, building: SettlementBuilding | undefined, value: string
) => {
  if (!building) return false;
  const rules = contextBuildingAvailability(context);
  return !isProductionChoiceAllowed(rules, building.typeId, value, buildingNation(context, building),
    materialIsland(context, building, true));
};

/** A material tier the player's level does not unlock yet (the tier command refuses it). */
export const isChoiceLocked = (context: SettlementContext, building: SettlementBuilding, value: string) => {
  const choice = productionChoices(building.typeId).find(entry => entry.value === value);
  return !!choice && !isUnlocked(building, choice, materialIsland(context, building));
};

/**
 * The recorded tier command of the player's own Forester, Woodcutter or Quarry: an offered, unlocked tier; the base
 * tier is stored as no choice. A committed cycle keeps its tier (as Sawmill recipes do).
 */
export const setMaterialTier = (context: SettlementContext, building: SettlementBuilding, value: string) => {
  const choice = materialChoice(building.typeId, value);
  if (!choice || !isOwnBuilding(building) || isChoiceRefusedByMap(context, building, value) ||
    isChoiceLocked(context, building, value)) return false;
  building.selectedOutput = choice.tier === 0 ? undefined : value;
  return true;
};

/** The choice values the map or the island hides on this building's panel; undefined when it hides none. */
export const hiddenBuildingChoices = (context: SettlementContext, building: SettlementBuilding | undefined) => {
  if (!building) return undefined;
  const rules = contextBuildingAvailability(context), island = materialIsland(context, building);
  return hiddenProductionChoices(rules, building.typeId, buildingNation(context, building), island);
};

/** The tier choices `owner` may use on this island (map rules and island sources), locked ones included. */
const islandMaterialChoices = (context: SettlementContext, typeId: number, owner = PLAYER_FACTION, survey = false) =>
  allowedProductionChoices(contextBuildingAvailability(context), typeId, undefined,
    choiceIsland(context, owner, survey));

/**
 * A Forester, Woodcutter or Quarry needs at least one tier this island offers (every other type: true). `survey`:
 * a placement command may survey a colony's deposits; the menu reads only the known ones.
 */
export const hasIslandMaterialChoice = (
  context: SettlementContext, typeId: number, owner = PLAYER_FACTION, survey = false
) => !isMaterialProducer(typeId) || islandMaterialChoices(context, typeId, owner, survey).length > 0;

/**
 * The player level a material producer still needs when every tier this island offers is locked (the lowest of
 * their unlock levels, the old specialists' requirement); null otherwise.
 */
export const materialProducerLockLevel = (context: SettlementContext, typeId: number) => {
  if (!isMaterialProducer(typeId)) return null;
  const island = choiceIsland(context), choices = islandMaterialChoices(context, typeId);
  if (!choices.length || choices.some(choice => isChoiceUnlocked(choice, island))) return null;
  return Math.min(...choices.map(choiceUnlockLevel));
};

/** Why the island offers no tier to this producer (a colony quarry without its pair's deposit). */
export const materialProducerRefusal = (context: SettlementContext, typeId: number) => {
  const { colonyTier } = choiceIsland(context);
  const quarryStone = colonyTier === undefined ? undefined : materialChoice(typeId, undefined, colonyTier)?.deposit;
  if (quarryStone) return `This quarry needs a ${quarryStone} deposit on the island`;
  return "This island offers no material tier for this building";
};

/** The material tiers shown but still locked by the player's level; undefined when none. */
export const lockedBuildingChoices = (context: SettlementContext, building: SettlementBuilding | undefined) => {
  if (!building || !isMaterialProducer(building.typeId)) return undefined;
  const island = materialIsland(context, building);
  const locked = productionChoices(building.typeId).filter(choice => !isUnlocked(building, choice, island))
    .map(choice => choice.value);
  return locked.length ? locked : undefined;
};
