import { RESOURCE_TIERS } from "@shared/catalog/balance";

import { wareResourceTier } from "../../../../island-of-settlers-shared/src/game-settings/building-availability";
import { colonyResourcePair, type ColonyResourceTier, type ColonyStone } from "../world/colony-resource-tiers";
import { PROP } from "../world/world-data";
import { FORESTER_TYPE_ID, QUARRY_TYPE_ID, WOODCUTTER_TYPE_ID } from "./building-type-ids";
import type {
  ProductionRule, ResourceTarget, SettlementActor, SettlementBuilding, SettlementContext
} from "./settlement-types";

/**
 * The colony material tiers 1..4 a Forester, Woodcutter or Quarry can work (owner 2026-12-02: the twelve tier
 * specialists merged into them); every timber tier is sawn by the shared Sawmill (33).
 */
/** A colony material tier's tree species (`<wood>Tree`, a prop kind). */
type MaterialTree = "hardwoodTree" | "cedarTree" | "walnutTree" | "mahoganyTree";
export interface MaterialTierGroup {
  logs: string;
  planks: string;
  stone: ColonyStone;
  tier: ColonyResourceTier;
  tree: MaterialTree;
}
export const MATERIAL_TIER_GROUPS: readonly MaterialTierGroup[] = Object.freeze(RESOURCE_TIERS
  .filter(pair => pair.tier > 0)
  .map(({ logs, planks, stone, tier, wood }) => Object.freeze({ logs, planks, stone: stone as ColonyStone,
    tier: tier as ColonyResourceTier, tree: `${wood}Tree` as MaterialTree })));
/** The Forester, Woodcutter and Quarry choose their material tier (the 12 tier specialists merged into them). */
const MATERIAL_PRODUCER_TYPES: ReadonlySet<number> = new Set([FORESTER_TYPE_ID, QUARRY_TYPE_ID, WOODCUTTER_TYPE_ID]);
export const isMaterialProducer = (typeId: number) => MATERIAL_PRODUCER_TYPES.has(typeId);

type MaterialSite = Pick<SettlementBuilding, "selectedOutput" | "typeId">;

/**
 * The material tier group a Forester, Woodcutter or Quarry works: its tier choice (`selectedOutput`, the tier's
 * logs or stone). Undefined for the base tier and every other building.
 */
export const buildingMaterialGroup = (building: MaterialSite): MaterialTierGroup | undefined => {
  if (!isMaterialProducer(building.typeId) || building.selectedOutput === undefined) return undefined;
  const tier = wareResourceTier(building.selectedOutput);
  return tier ? MATERIAL_TIER_GROUPS[tier - 1] : undefined;
};
const isOfTier = (building: MaterialSite, typeId: number) =>
  building.typeId === typeId && !!buildingMaterialGroup(building);
export const isMaterialForester = (building: MaterialSite) => isOfTier(building, FORESTER_TYPE_ID);
export const isMaterialQuarry = (building: MaterialSite) => isOfTier(building, QUARRY_TYPE_ID);
export const isMaterialWoodcutter = (building: MaterialSite) => isOfTier(building, WOODCUTTER_TYPE_ID);
export const isWoodcutter = (typeId: number) => typeId === WOODCUTTER_TYPE_ID;
export const isForester = (typeId: number) => typeId === FORESTER_TYPE_ID;
/**
 * The tier a cycle works: while a worker's cycle runs (`productionSeconds` set), its committed ware
 * (`productionOutput`) decides, so a choice changed mid-cycle (command or load fallback) never wastes the cycle;
 * otherwise the building's current choice.
 */
export const cycleMaterialSite = (
  building: MaterialSite, worker?: Pick<SettlementActor, "productionOutput" | "productionSeconds">
): MaterialSite => {
  if (!worker || worker.productionSeconds === undefined || !isMaterialProducer(building.typeId)) return building;
  return { selectedOutput: worker.productionOutput, typeId: building.typeId };
};
/** The tree species a forester of a material tier plants; undefined for the base tier. */
export const materialPlantingSpecies = (building: MaterialSite) =>
  isMaterialForester(building) ? buildingMaterialGroup(building)!.tree : undefined;
/** A woodcutter's and a quarry's cycle makes its tier's logs or stone (the base rule names the base ware). */
export const materialProductionRule = (building: MaterialSite, base: ProductionRule): ProductionRule => {
  const group = buildingMaterialGroup(building);
  if (!group || base.outputs.length !== 1) return base;
  return { ...base, outputs: [isMaterialQuarry(building) ? group.stone : group.logs] };
};
export const materialTargetAllowed = (context: SettlementContext, building: MaterialSite, target: ResourceTarget) => {
  if (target.kind !== "tree" || !isWoodcutter(building.typeId)) return true;
  const type = context.options.world.props.types[target.id]!;
  // A woodcutter of a material tier fells only its species; the base tier never fells a tier species.
  const group = buildingMaterialGroup(building);
  if (group) return type === PROP[group.tree];
  return !MATERIAL_TIER_GROUPS.some(candidate => type === PROP[candidate.tree]);
};

/** Freeze a stone mine's actual island material at cycle start, including restored legacy cycles. */
export const materialMineOutput = (context: SettlementContext, building: SettlementBuilding, ware: string): string =>
  building.typeId === 10 && ware === "stone" && context.options.world.colonyResourceTier
    ? colonyResourcePair(context.options.world.colonyResourceTier).stone : ware;
