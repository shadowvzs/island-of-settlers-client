import { DMath } from "../../shared/math/deterministic-math";
import {
  buildingMaterialGroup, isForester, isMaterialWoodcutter, isWoodcutter, MATERIAL_TIER_GROUPS
} from "../../shared/settlement/advanced-material-production";
import { isFellableTree, TREE_TYPES } from "../../shared/settlement/fellable-trees";
import { createTerrainReach } from "../../shared/settlement/settlement-terrain-reach";
import type { SettlementActor, SettlementBuilding } from "../../shared/settlement/settlement-types";
import { resourceWorkRadius } from "../../shared/settlement/settlement-work-ranges";
import { PROP, type WorldData } from "../../shared/world/world-data";

/** Reach margin beyond the work radius: a route may bend round a pond or a rock to a tree in range. */
const REACH_MARGIN = 3;

/** The material tier a woodcutter or forester works: its tier choice (0 = ordinary trees). */
export const forestryTier = (building: Pick<SettlementBuilding, "selectedOutput" | "typeId">) =>
  buildingMaterialGroup(building)?.tier ?? 0;

/** The tree props a woodcutter of this tier fells: its species, or every ordinary tree. */
const treesFelledBy = (tier: number): ReadonlySet<number> => {
  const group = MATERIAL_TIER_GROUPS.find(entry => entry.tier === tier);
  return group ? new Set([PROP[group.tree]]) : TREE_TYPES;
};

/** The flow key of the trees a woodcutter tier fells (`~tree` for ordinary trees, `~tree:<tier>` otherwise). */
export const treeKey = (tier: number) => tier === 0 ? "~tree" : `~tree:${tier}`;

/** The material tier of a flow key made by `treeKey`. */
export const treeKeyTier = (key: string) => key === "~tree" ? 0 : Number(key.slice("~tree:".length));

/** The tier whose trees a forester plants; undefined for every other building. */
export const plantedFor = (building: Pick<SettlementBuilding, "selectedOutput" | "typeId">) =>
  isForester(building.typeId) ? forestryTier(building) : undefined;

const isWorkingWoodcutter = (building: SettlementBuilding, tier: number) =>
  isWoodcutter(building.typeId) && forestryTier(building) === tier && building.construction === 1 &&
  building.worker !== undefined;

/** Distance to the nearest woodcutter in range whose worker can walk beside the tree; Infinity when none. */
const nearestReachingWoodcutter = (
  world: WorldData, woodcutters: readonly SettlementBuilding[], id: number, range: number,
  accessible: ReturnType<typeof createTerrainReach>["accessible"]
) => {
  const x = world.props.x[id]!, z = world.props.z[id]!, target = { id, kind: "tree" as const, x, z };
  let nearest = Infinity;
  for (const building of woodcutters) {
    const distance = DMath.hypot(x - building.x, z - building.z);
    if (distance < nearest && distance <= range && accessible(building, target)) nearest = distance;
  }
  return nearest;
};

/**
 * Mature trees the island's woodcutters of a tier would fell next, nearest to a woodcutter that can
 * walk to them first, never a decorative one or one an actor is already working on: a jump fells
 * these when the measured forest shrinks.
 */
export const fellableTrees = (
  world: WorldData, buildings: readonly SettlementBuilding[], actors: readonly SettlementActor[],
  canHarvest: (id: number) => boolean, tier = 0
) => {
  const woodcutters = buildings.filter(building => isWorkingWoodcutter(building, tier));
  const range = resourceWorkRadius("tree"), types = treesFelledBy(tier);
  const { accessible } = createTerrainReach(world, range + REACH_MARGIN);
  const targeted = new Set(actors.flatMap(actor => actor.target?.kind === "tree" ? [actor.target.id] : []));
  const trees: { distance: number; id: number }[] = [];
  for (let id = 0; id < world.props.count && woodcutters.length; id++) {
    if (!isFellableTree(world, id, types) || targeted.has(id) || !canHarvest(id)) continue;
    const distance = nearestReachingWoodcutter(world, woodcutters, id, range, accessible);
    if (distance <= range) trees.push({ distance, id });
  }
  return trees.sort((a, b) => a.distance - b.distance || a.id - b.id).map(tree => tree.id);
};

/** Whether a shrinking forest is felled only by woodcutters a skip can stand in for. */
export const hasOnlyPlainWoodcutters = (buildings: readonly SettlementBuilding[]) =>
  !buildings.some(building => building.construction === 1 && isMaterialWoodcutter(building));
