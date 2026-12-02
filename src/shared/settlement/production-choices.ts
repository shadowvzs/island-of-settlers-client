import { wareEntries } from "@shared/catalog";
import { SAWMILL_RECIPES } from "@shared/catalog/balance";

import {
  type BuildingAvailability, isWareAllowed
} from "../../../../island-of-settlers-shared/src/game-settings/building-availability";
import type { WorkerNation } from "../../render-common/workers/worker-unit";
import {
  ARMORY_TYPE_ID, BuildingType, FISHERY_TYPE_ID, SAWMILL_TYPE_ID, SHIPYARD_TYPE_ID
} from "./building-type-ids";
import { CATAPULT_AMMO_KINDS } from "./catapult-ammo-kinds";
import { mixedProductionChoice } from "./mixed-output";
import { ALL_PRODUCTION_RULES, getProductionRule } from "./production-rules";

/**
 * MAP-AWARE PRODUCTION CHOICES (owner 2026-12-02). Every per-building choice (catapult ammo, sawmill recipe or
 * hand carts, shipyard boats/ships, fishery rod/boat, multi-output workshop products) as data: a choice names the
 * wares it makes or needs, and the map allows it through the one ware rule `isWareAllowed` (bans + tier). The
 * simulation commands, the fallback, the AI and the building panel all read these helpers. Pure: rules in, no context.
 */
export interface ProductionChoice {
  /** How many of `wares` the map must allow (0: always allowed; 2: a mixed choice needs two products). */
  minimumAllowed: number;
  value: string;
  wares: readonly string[];
}

/** The Sawmill's hand-cart choice (`setSawmillMode("handcart")`); its product is the `handcart` ware. */
export const SAWMILL_HANDCART_CHOICE = "handcart";

const single = (value: string, ware?: string): ProductionChoice =>
  ({ minimumAllowed: ware ? 1 : 0, value, wares: ware ? [ware] : [] });

const workshopChoices = (typeId: number, nation: WorkerNation): ProductionChoice[] => {
  const outputs = getProductionRule(typeId, nation)?.outputs ?? [];
  if (typeId === ARMORY_TYPE_ID || outputs.length < 2) return [];
  const mixed = { minimumAllowed: 2, value: mixedProductionChoice(typeId), wares: outputs };
  return [mixed, ...outputs.map(ware => single(ware, ware))];
};

const typeChoices = (typeId: number, nation: WorkerNation): ProductionChoice[] => {
  if (typeId === BuildingType.Catapult) return CATAPULT_AMMO_KINDS.map(kind => single(kind, kind));
  if (typeId === SAWMILL_TYPE_ID) return [...SAWMILL_RECIPES.map(recipe => single(recipe.output, recipe.output)),
    single(SAWMILL_HANDCART_CHOICE, SAWMILL_HANDCART_CHOICE)];
  if (typeId === SHIPYARD_TYPE_ID) return [single("boats", "boat"), single("ships")];
  if (typeId === FISHERY_TYPE_ID) return [single("rod"), single("boat", "boat")];
  return workshopChoices(typeId, nation);
};

const cache = new Map<string, readonly ProductionChoice[]>();

/** The building type's choices in panel order; the first allowed one is the fallback. Empty: no choice. */
export const productionChoices = (typeId: number, nation: WorkerNation = "roman"): readonly ProductionChoice[] => {
  const key = `${typeId}:${nation}`;
  let choices = cache.get(key);
  if (!choices) cache.set(key, choices = Object.freeze(typeChoices(typeId, nation)));
  return choices;
};

export const isChoiceAllowed = (rules: BuildingAvailability | undefined, choice: ProductionChoice) => {
  if (!rules || choice.minimumAllowed === 0) return true;
  let allowed = 0;
  for (const ware of choice.wares) if (isWareAllowed(rules, ware)) allowed++;
  return allowed >= choice.minimumAllowed;
};

/** True unless the map refuses this known choice of the type (unknown values are left to the command). */
export const isProductionChoiceAllowed = (
  rules: BuildingAvailability | undefined, typeId: number, value: string, nation?: WorkerNation
) => {
  const choice = productionChoices(typeId, nation).find(entry => entry.value === value);
  return !choice || isChoiceAllowed(rules, choice);
};

export const allowedProductionChoices = (
  rules: BuildingAvailability | undefined, typeId: number, nation?: WorkerNation
) => productionChoices(typeId, nation).filter(choice => isChoiceAllowed(rules, choice));

/** The choice values the map hides on this type's panel; undefined when it hides none. */
export const hiddenProductionChoices = (
  rules: BuildingAvailability | undefined, typeId: number, nation?: WorkerNation
): string[] | undefined => {
  if (!rules) return undefined;
  const hidden = productionChoices(typeId, nation).filter(choice => !isChoiceAllowed(rules, choice))
    .map(choice => choice.value);
  return hidden.length ? hidden : undefined;
};

/**
 * The outputs a mixed cycle may make: the allowed ones (the same array when the map refuses none). A building
 * whose every product is banned keeps its outputs: the rules never stop an existing building.
 */
export const allowedOutputs = (rules: BuildingAvailability | undefined, outputs: readonly string[]) => {
  if (!rules || outputs.every(ware => isWareAllowed(rules, ware))) return outputs;
  const allowed = outputs.filter(ware => isWareAllowed(rules, ware));
  return allowed.length ? allowed : outputs;
};

let producible: readonly string[] | undefined;
/** Every ware some building makes (any nation's rules, plank recipes, hand carts, boats), in catalog order. */
export const producibleWares = (): readonly string[] => {
  if (producible) return producible;
  const choiceWares = [SAWMILL_TYPE_ID, SHIPYARD_TYPE_ID]
    .flatMap(typeId => productionChoices(typeId).flatMap(choice => choice.wares));
  const made = new Set([...ALL_PRODUCTION_RULES.flatMap(rule => rule.outputs), ...choiceWares]);
  producible = Object.freeze(wareEntries().map(entry => entry.key).filter(ware => made.has(ware)));
  return producible;
};

/** The wares a type produces: the Sawmill's are its choices (every plank recipe and hand carts). */
const productWares = (typeId: number, nation?: WorkerNation): readonly string[] => {
  if (typeId === SAWMILL_TYPE_ID) return productionChoices(typeId).flatMap(choice => choice.wares);
  return getProductionRule(typeId, nation)?.outputs ?? [];
};

/**
 * No allowed production: every product of the type is refused, or every choice it has (a Catapult Tower without
 * any allowed ammunition). Such a type cannot be built on this map.
 */
export const hasNoAllowedProduction = (
  rules: BuildingAvailability | undefined, typeId: number, nation?: WorkerNation
) => {
  if (!rules?.bannedWares?.length) return false;
  const products = productWares(typeId, nation);
  if (products.length && !products.some(ware => isWareAllowed(rules, ware))) return true;
  const choices = productionChoices(typeId, nation);
  return choices.length > 0 && !choices.some(choice => isChoiceAllowed(rules, choice));
};
