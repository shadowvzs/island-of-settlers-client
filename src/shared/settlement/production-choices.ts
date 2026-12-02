import { wareEntries } from "@shared/catalog";
import { RESOURCE_TIER_MINIMUM_LEVEL, RESOURCE_TIERS, SAWMILL_RECIPES } from "@shared/catalog/balance";

import {
  type BuildingAvailability, isDepositBanned, isWareAllowed
} from "../../../../island-of-settlers-shared/src/game-settings/building-availability";
import type { WorkerNation } from "../../render-common/workers/worker-unit";
import { stoneDepositKey } from "../world/deposit-kinds";
import {
  ARMORY_TYPE_ID, BuildingType, FISHERY_TYPE_ID, FORESTER_TYPE_ID, QUARRY_TYPE_ID, SAWMILL_TYPE_ID, SHIPYARD_TYPE_ID,
  WOODCUTTER_TYPE_ID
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
  /** A quarry tier's stone: it needs a deposit of it on the island. */
  deposit?: string;
  /** How many of `wares` the map must allow (0: always allowed; 2: a mixed choice needs two products). */
  minimumAllowed: number;
  /** A Quarry tier (its base tier quarries ordinary rocks, which a colony never offers). */
  quarry?: true;
  /** The material tier (0 softwood/stone … 4 mahogany/granite) of a Forester, Woodcutter or Quarry choice. */
  tier?: number;
  value: string;
  wares: readonly string[];
}

/**
 * What an island offers the material tier choices, the old specialists' rules kept (owner 2026-12-02): a colony
 * offers its own resource pair; a computer colony town also keeps the base wood tier (its ordinary logs build the
 * town, EAI3a), but its quarry works the pair (a colony has no ordinary rock quarrying); a quarry tier needs its
 * stone deposit on the island; the wood tiers grow only on their colony. `playerLevel`: the level that unlocks the tiers
 * (`RESOURCE_TIER_MINIMUM_LEVEL`, the specialists' unlock levels); undefined when nothing gates them (computer
 * factions, sandbox and all-unlocked maps).
 */
export interface ChoiceIsland {
  colonyTier?: number;
  computer?: boolean;
  /** Whether the island holds a deposit of this stone; read only for quarry tiers (lazy, pure). */
  hasDeposit: (stone: string) => boolean;
  playerLevel?: number;
}

/** The Forester, Woodcutter and Quarry choose their material tier (the 12 tier specialists merged into them). */
export const MATERIAL_PRODUCER_TYPES: ReadonlySet<number> = new Set([FORESTER_TYPE_ID, QUARRY_TYPE_ID,
  WOODCUTTER_TYPE_ID]);
export const isMaterialProducer = (typeId: number) => MATERIAL_PRODUCER_TYPES.has(typeId);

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

/** Woodcutter and Forester: the tier's logs (the Forester plants that species); Quarry: the tier's stone. */
const materialChoices = (typeId: number): ProductionChoice[] => RESOURCE_TIERS.map(pair => {
  const ware = typeId === QUARRY_TYPE_ID ? pair.stone : pair.logs;
  if (typeId !== QUARRY_TYPE_ID) return { ...single(ware, ware), tier: pair.tier };
  const deposit = pair.tier > 0 ? { deposit: pair.stone } : {};
  return { ...single(ware, ware), ...deposit, quarry: true, tier: pair.tier };
});

const typeChoices = (typeId: number, nation: WorkerNation): ProductionChoice[] => {
  if (isMaterialProducer(typeId)) return materialChoices(typeId);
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

/** Whether the island offers a material tier choice (every other choice: always). */
export const isChoiceOnIsland = (choice: ProductionChoice, island: ChoiceIsland | undefined) => {
  const { tier } = choice;
  if (tier === undefined || !island) return true;
  if (tier === 0) return island.colonyTier === undefined || (!!island.computer && !choice.quarry);
  if (island.colonyTier !== undefined && island.colonyTier !== tier) return false;
  if (choice.deposit) return island.hasDeposit(choice.deposit);
  return island.colonyTier === tier;
};

/** The player level a material tier needs (the old specialists' unlock level); 1 for every other choice. */
export const choiceUnlockLevel = (choice: ProductionChoice) =>
  choice.tier ? RESOURCE_TIER_MINIMUM_LEVEL[choice.tier as keyof typeof RESOURCE_TIER_MINIMUM_LEVEL] : 1;

/** A material tier unlocks at the player level its specialist needed (owner 2026-12-02); other choices: always. */
export const isChoiceUnlocked = (choice: ProductionChoice, island?: ChoiceIsland) =>
  island?.playerLevel === undefined || island.playerLevel >= choiceUnlockLevel(choice);

/**
 * The map (ware bans + tier, and a quarry tier's banned deposit kind) and, for material tiers, the island allow
 * the choice.
 */
export const isChoiceAllowed = (
  rules: BuildingAvailability | undefined, choice: ProductionChoice, island?: ChoiceIsland
) => {
  if (!isChoiceOnIsland(choice, island)) return false;
  if (choice.deposit && isDepositBanned(rules, stoneDepositKey(choice.deposit))) return false;
  if (!rules || choice.minimumAllowed === 0) return true;
  let allowed = 0;
  for (const ware of choice.wares) if (isWareAllowed(rules, ware)) allowed++;
  return allowed >= choice.minimumAllowed;
};

/** True unless the map refuses this known choice of the type (unknown values are left to the command). */
export const isProductionChoiceAllowed = (
  rules: BuildingAvailability | undefined, typeId: number, value: string, nation?: WorkerNation,
  island?: ChoiceIsland
) => {
  const choice = productionChoices(typeId, nation).find(entry => entry.value === value);
  return !choice || isChoiceAllowed(rules, choice, island);
};

export const allowedProductionChoices = (
  rules: BuildingAvailability | undefined, typeId: number, nation?: WorkerNation, island?: ChoiceIsland
) => productionChoices(typeId, nation).filter(choice => isChoiceAllowed(rules, choice, island));

/** The choice values the map or the island hides on this type's panel; undefined when it hides none. */
export const hiddenProductionChoices = (
  rules: BuildingAvailability | undefined, typeId: number, nation?: WorkerNation, island?: ChoiceIsland
): string[] | undefined => {
  if (!rules && !island) return undefined;
  const hidden = productionChoices(typeId, nation).filter(choice => !isChoiceAllowed(rules, choice, island))
    .map(choice => choice.value);
  return hidden.length ? hidden : undefined;
};

/**
 * The material tier choice of a ware (`hardwoodLogs`, `marble`) for this producer type, or of a tier number;
 * undefined for every other type.
 */
export const materialChoice = (typeId: number, value: string | undefined, tier?: number) => {
  if (!isMaterialProducer(typeId)) return undefined;
  return productionChoices(typeId).find(choice => choice.value === value || choice.tier === tier);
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

/** Types whose products are their choices (every plank recipe and hand carts, every material tier). */
const CHOICE_PRODUCT_TYPES: readonly number[] = [QUARRY_TYPE_ID, SAWMILL_TYPE_ID, WOODCUTTER_TYPE_ID];

/** The wares a type produces: its choices' wares for `CHOICE_PRODUCT_TYPES`, else its rule's outputs. */
export const buildingProducts = (typeId: number, nation?: WorkerNation): readonly string[] => {
  if (CHOICE_PRODUCT_TYPES.includes(typeId)) return productionChoices(typeId).flatMap(choice => choice.wares);
  return getProductionRule(typeId, nation)?.outputs ?? [];
};

let producible: readonly string[] | undefined;
/** Every ware some building makes (any nation's rules and the choice products), in catalog order. */
export const producibleWares = (): readonly string[] => {
  if (producible) return producible;
  const made = new Set([...ALL_PRODUCTION_RULES.flatMap(rule => rule.outputs),
    ...CHOICE_PRODUCT_TYPES.flatMap(typeId => buildingProducts(typeId))]);
  producible = Object.freeze(wareEntries().map(entry => entry.key).filter(ware => made.has(ware)));
  return producible;
};

/**
 * No allowed production: every product of the type is refused, or every choice it has (a Catapult Tower without
 * any allowed ammunition). Such a type cannot be built on this map.
 */
export const hasNoAllowedProduction = (
  rules: BuildingAvailability | undefined, typeId: number, nation?: WorkerNation
) => {
  if (!rules?.bannedWares?.length) return false;
  const products = buildingProducts(typeId, nation);
  if (products.length && !products.some(ware => isWareAllowed(rules, ware))) return true;
  const choices = productionChoices(typeId, nation);
  return choices.length > 0 && !choices.some(choice => isChoiceAllowed(rules, choice));
};
