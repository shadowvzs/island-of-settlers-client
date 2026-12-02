import {
  availabilityTier, type BuildingAvailability, buildingLevelLimit, type HomeBuildingRules, isBuildingBanned,
  isHomeBuildingRules, MAX_BUILDING_TIER, narrowBuildingAvailability
} from "../../../../island-of-settlers-shared/src/game-settings/building-availability";
import { contextIslandRole } from "./island-role";
import { hasNoAllowedProduction } from "./production-choices";
import { nationOf } from "./settlement-nation";
import { PLAYER_FACTION } from "./settlement-ownership";
import type { SettlementContext } from "./settlement-types";
import { contextPlayerLevel } from "./sim-rules";

/**
 * MAP BUILDING AVAILABILITY at runtime (owner 2026-11-17). The island's rules are the map file's
 * `availability` narrowed by a campaign map's blacklist, or, on the home island, the player's own saved
 * home rules (`homeBuildingRules`, changed only by the recorded `setHomeBuildingRules`). Placement and
 * upgrade requests read them; existing buildings stay, only a production choice the new rules refuse falls back
 * to an allowed one (`production-choice-fallback`). Choices the map refuses (ware bans, the map tier cap) are
 * hidden; tiers the player's level still locks stay visible, greyed (owner 2026-12-02).
 */
export type { BuildingAvailability, HomeBuildingRules };
export { isHomeBuildingRules };

export const NOT_ON_THIS_MAP = "Not available on this map";

const cache = new WeakMap<SettlementContext, { key: unknown[]; rules: BuildingAvailability | undefined }>();

const mapAvailability = (context: SettlementContext) => {
  const scenario = context.options.world.scenario;
  const campaignBans = scenario?.kind === "campaign" && scenario.disabledBuildings?.length
    ? { banned: [...scenario.disabledBuildings] } : undefined;
  return narrowBuildingAvailability(scenario?.availability, campaignBans);
};

/** The rules this island plays with now; undefined = nothing narrowed. Cached per source object. */
export const contextBuildingAvailability = (context: SettlementContext): BuildingAvailability | undefined => {
  const scenario = context.options.world.scenario, home = homeOverride(context);
  const key = [scenario, scenario?.availability, scenario?.disabledBuildings, home];
  const cached = cache.get(context);
  if (cached && cached.key.every((value, index) => value === key[index])) return cached.rules;
  const rules = home ?? mapAvailability(context);
  cache.set(context, { key, rules });
  return rules;
};

/** The home override only counts on the home island (a colony or campaign run keeps its map rules). */
const homeOverride = (context: SettlementContext) =>
  contextIslandRole(context) === "home" ? context.homeBuildingRules : undefined;

/** The home sandbox unlock: the player's level no longer gates buildings on the home island. */
export const homeUnlocksAll = (context: SettlementContext) => !!homeOverride(context)?.unlockAll;

/**
 * The player level that gates buildings and material tiers on this island; undefined when nothing gates them
 * (development unlock, a map that unlocks every building, the home sandbox).
 */
export const buildingGateLevel = (context: SettlementContext) => {
  const { options } = context;
  if (options.unlockAllBuildings || options.world.scenario?.buildingUnlocks === "all" || homeUnlocksAll(context))
    return undefined;
  return contextPlayerLevel(context);
};

/**
 * A type the map rules out: banned itself, or every product (or every choice) of it is a refused ware. `owner` picks
 * the nation whose production rules count (the player by default).
 */
const isRuledOut = (context: SettlementContext, rules: BuildingAvailability | undefined, typeId: number,
  owner = PLAYER_FACTION) =>
  isBuildingBanned(rules, typeId) || hasNoAllowedProduction(rules, typeId, nationOf(context, owner));

export const availabilityBanReason = (context: SettlementContext, typeId: number) =>
  isRuledOut(context, contextBuildingAvailability(context), typeId) ? NOT_ON_THIS_MAP : null;

/**
 * Why the map refuses a computer faction's new building (its bans and banned products). The material tier is a
 * choice of the producer now (`production-choices`), never a building requirement.
 */
export const factionAvailabilityRefusal = (context: SettlementContext, faction: number, typeId: number) => {
  const rules = contextBuildingAvailability(context);
  return rules && isRuledOut(context, rules, typeId, faction) ? NOT_ON_THIS_MAP : null;
};

/** Why the next level (saved `savedLevel` + 1, shown + 2) is beyond this map's cap; null when allowed. */
export const upgradeCapReason = (context: SettlementContext, typeId: number, savedLevel: number) => {
  const limit = buildingLevelLimit(contextBuildingAvailability(context), typeId);
  return savedLevel + 2 > limit ? `This map allows building level ${limit} at most.` : null;
};

/** The same cap for bridges: a bridge's level follows the building levels (level N = material tier N − 1). */
export const bridgeUpgradeCapped = (context: SettlementContext, savedLevel: number) =>
  savedLevel + 2 > availabilityTier(contextBuildingAvailability(context));

export const saveHomeBuildingRules = (context: SettlementContext) =>
  context.homeBuildingRules ? { homeBuildingRules: structuredClone(context.homeBuildingRules) } : {};

export const restoreHomeBuildingRules = (context: SettlementContext, saved: unknown) => {
  context.homeBuildingRules = isHomeBuildingRules(saved) ? structuredClone(saved) : undefined;
};

/** Normalised home rules: empty parts dropped; undefined when nothing differs from the map. */
const normalizedHomeRules = (rules: HomeBuildingRules): HomeBuildingRules | undefined => {
  const next: HomeBuildingRules = {};
  if (rules.unlockAll) next.unlockAll = true;
  if (rules.banned?.length) next.banned = [...rules.banned];
  if (rules.bannedDeposits?.length) next.bannedDeposits = [...rules.bannedDeposits];
  if (rules.bannedWares?.length) next.bannedWares = [...rules.bannedWares];
  if (rules.levelCaps?.length) next.levelCaps = rules.levelCaps.map(cap => ({ ...cap }));
  if (rules.tier !== undefined && rules.tier < MAX_BUILDING_TIER) next.tier = rules.tier;
  return Object.keys(next).length ? next : undefined;
};

/**
 * The home rules with the sandbox unlock switched on or off; the player's other home rules stay. The UI sends the
 * result through the recorded `setHomeBuildingRules` (switching off with nothing else set restores the map's rules).
 */
export const withHomeSandbox = (rules: HomeBuildingRules | undefined, enabled: boolean): HomeBuildingRules => {
  const { unlockAll: _unlockAll, ...rest } = rules ?? {};
  return enabled ? { ...rest, unlockAll: true } : rest;
};

/**
 * The recorded `setHomeBuildingRules` (owner: the player may change the home defaults, no penalty): home island
 * only; existing buildings stay (a refused production choice falls back), new placements and upgrades follow.
 */
export const setHomeBuildingRules = (context: SettlementContext, rules: unknown): true | string => {
  if (contextIslandRole(context) !== "home") return "Only the home island's building rules can be changed";
  if (!isHomeBuildingRules(rules)) return "Invalid building rules";
  context.homeBuildingRules = normalizedHomeRules(rules);
  return true;
};
