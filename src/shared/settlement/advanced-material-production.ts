import { colonyResourcePair, type ColonyResourceTier, type ColonyStone } from "../world/colony-resource-tiers";
import { PROP } from "../world/world-data";
import { FORESTER_TYPE_ID, QUARRY_TYPE_ID, WOODCUTTER_TYPE_ID } from "./building-type-ids";
import { isMaterialProducer } from "./production-choices";
import type { ProductionRule, ResourceTarget, SettlementBuilding, SettlementContext } from "./settlement-types";

const BASE_PRODUCERS: ReadonlySet<number> = new Set([
  FORESTER_TYPE_ID, QUARRY_TYPE_ID, WOODCUTTER_TYPE_ID
]);

/**
 * The base Forester, Quarry and Woodcutter: refused to the player on colonies (`allowsMaterialBuilding`), always
 * open to a computer faction's economy (its colony town needs them, EAI3a).
 */
export const isBaseProducer = (id: number) => BASE_PRODUCERS.has(id);

/** Retained colony producers; all timber tiers use the shared Sawmill (33). */
export const MATERIAL_BUILDING_GROUPS = [
  { tier: 1, forester: 41, woodcutter: 42, quarry: 43,
    tree: "hardwoodTree", logs: "hardwoodLogs", planks: "hardwoodPlanks", stone: "marble" },
  { tier: 2, forester: 45, woodcutter: 46, quarry: 47,
    tree: "cedarTree", logs: "cedarLogs", planks: "cedarPlanks", stone: "limestone" },
  { tier: 3, forester: 49, woodcutter: 50, quarry: 51,
    tree: "walnutTree", logs: "walnutLogs", planks: "walnutPlanks", stone: "basalt" },
  { tier: 4, forester: 53, woodcutter: 54, quarry: 55,
    tree: "mahoganyTree", logs: "mahoganyLogs", planks: "mahoganyPlanks", stone: "granite" }
] as const;
export const materialBuildingGroup = (id: number) => MATERIAL_BUILDING_GROUPS.find(group =>
  group.forester === id || group.woodcutter === id || group.quarry === id);
type MaterialSite = Pick<SettlementBuilding, "selectedOutput" | "typeId">;
type MaterialGroup = (typeof MATERIAL_BUILDING_GROUPS)[number];

const GROUP_BY_WARE: ReadonlyMap<string, MaterialGroup> = new Map(MATERIAL_BUILDING_GROUPS.flatMap(group =>
  [[group.logs, group], [group.stone, group]] as const));

/**
 * The material tier group a producer works (owner 2026-12-02): a base Forester, Woodcutter or Quarry by its tier
 * choice (`selectedOutput`, the tier's logs or stone), a remaining tier specialist by its type. Undefined for the
 * base tier and every other building.
 */
export const buildingMaterialGroup = (building: MaterialSite): MaterialGroup | undefined => {
  const specialist = materialBuildingGroup(building.typeId);
  if (specialist) return specialist;
  if (!isMaterialProducer(building.typeId) || building.selectedOutput === undefined) return undefined;
  return GROUP_BY_WARE.get(building.selectedOutput);
};
const isOfKind = (building: MaterialSite, base: number, kind: "forester" | "quarry" | "woodcutter") => {
  const group = buildingMaterialGroup(building);
  return !!group && (building.typeId === base || group[kind] === building.typeId);
};
export const isMaterialForester = (building: MaterialSite) => isOfKind(building, FORESTER_TYPE_ID, "forester");
export const isMaterialQuarry = (building: MaterialSite) => isOfKind(building, QUARRY_TYPE_ID, "quarry");
export const isMaterialWoodcutter = (building: MaterialSite) => isOfKind(building, WOODCUTTER_TYPE_ID, "woodcutter");
/** A Forester, Woodcutter or Quarry of any tier (base or remaining specialist). */
export const isMaterialProducerSite = (building: Pick<SettlementBuilding, "typeId">) =>
  isMaterialProducer(building.typeId) || !!materialBuildingGroup(building.typeId);
/** Any woodcutter: the base one (every tier) and a remaining tier specialist. */
export const isWoodcutter = (typeId: number) => typeId === WOODCUTTER_TYPE_ID ||
  MATERIAL_BUILDING_GROUPS.some(group => group.woodcutter === typeId);
/** Any forester: the base one (every tier) and a remaining tier specialist. */
export const isForester = (typeId: number) => typeId === FORESTER_TYPE_ID ||
  MATERIAL_BUILDING_GROUPS.some(group => group.forester === typeId);
/** The tree species a forester of a material tier plants; undefined for the base tier. */
export const materialPlantingSpecies = (building: MaterialSite) =>
  isMaterialForester(building) ? buildingMaterialGroup(building)!.tree : undefined;
/** A woodcutter's and a quarry's cycle makes its tier's logs or stone (the base rule names the base ware). */
export const materialProductionRule = (building: MaterialSite, base: ProductionRule): ProductionRule => {
  const group = buildingMaterialGroup(building);
  if (!group || base.outputs.length !== 1) return base;
  return { ...base, outputs: [isMaterialQuarry(building) ? group.stone : group.logs] };
};
/**
 * The same policy serves the menu, placement and debug construction tools. A specialist quarry follows
 * its stone on home maps, including authored deposits. On colonies, all three resource producers
 * must match the island's committed resource pair. `hasDeposit`: the island has that stone.
 */
export const allowsMaterialBuilding = (
  context: SettlementContext, id: number, colony: boolean, hasDeposit: (stone: ColonyStone) => boolean
) => {
  const group = materialBuildingGroup(id);
  if (!group) return !colony || !BASE_PRODUCERS.has(id);
  const pair = colonyResourcePair(context.options.world.colonyResourceTier ?? 1);
  if (colony && group.stone !== pair.stone) return false;
  if (group.quarry === id) return hasDeposit(group.stone);
  return colony && group.tier === (context.options.world.colonyResourceTier ?? 1);
};
/** Why `allowsMaterialBuilding` refused the type. */
export const materialBuildingRefusal = (id: number, tier?: ColonyResourceTier) => {
  const group = materialBuildingGroup(id);
  if (tier !== undefined) {
    const pair = colonyResourcePair(tier);
    if (!group || group.tier !== tier)
      return `This colony requires producers for its ${pair.wood} and ${pair.stone} resource pair`;
  }
  if (group?.quarry === id) return `This quarry needs a ${group.stone} deposit on the island`;
  return "This specialist requires a colony with its matching resource pair";
};
export const materialTargetAllowed = (
  context: SettlementContext, building: SettlementBuilding, target: ResourceTarget
) => {
  if (target.kind !== "tree" || !isWoodcutter(building.typeId)) return true;
  const type = context.options.world.props.types[target.id]!;
  // A woodcutter of a material tier fells only its species; the base tier never fells a tier species.
  const group = buildingMaterialGroup(building);
  if (group) return type === PROP[group.tree];
  return !MATERIAL_BUILDING_GROUPS.some(candidate => type === PROP[candidate.tree]);
};

/** Freeze a stone mine's actual island material at cycle start, including restored legacy cycles. */
export const materialMineOutput = (context: SettlementContext, building: SettlementBuilding, ware: string): string =>
  building.typeId === 10 && ware === "stone" && context.options.world.colonyResourceTier
    ? colonyResourcePair(context.options.world.colonyResourceTier).stone : ware;
