import { MATERIAL_TIER_GROWTH_TIME, RESOURCE_TIERS } from "@shared/catalog/balance";

import { PROP } from "../world/world-data";
import { TREE_GROWTH_SECONDS } from "./economy";

/** The material tier of each tier tree species (hardwood 1 … mahogany 4); every other tree is tier 0. */
const TIER_BY_TREE: ReadonlyMap<number, number> = new Map(RESOURCE_TIERS.filter(pair => pair.tier > 0)
  .map(pair => [PROP[`${pair.wood}Tree` as keyof typeof PROP], pair.tier]));

/**
 * Growth time factor of a tree prop type (owner 2026-12-02): its species' material tier's balance `growthTime`
 * (higher tiers grow slower); 1 for ordinary trees.
 */
export const treeGrowthTime = (propType: number) => MATERIAL_TIER_GROWTH_TIME[TIER_BY_TREE.get(propType) ?? 0]!;

/** Seconds from sprout to the mature tree of this prop type at growth speed 1. */
export const treeGrowthSeconds = (propType: number) => TREE_GROWTH_SECONDS * treeGrowthTime(propType);
