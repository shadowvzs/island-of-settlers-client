import { isDecorativeTreeForm } from "../world/tree-forms";
import { PROP, type WorldData } from "../world/world-data";
import { resourceApproaches } from "./settlement-resource-approaches";

/** Every tree kind a woodcutter fells (the material tiers fell their own species of these). */
export const TREE_TYPES: ReadonlySet<number> = new Set<number>([
  PROP.hardwoodTree, PROP.cedarTree, PROP.walnutTree, PROP.mahoganyTree,
  PROP.broadleafTree,
  PROP.coniferTree,
  PROP.palmTree,
  PROP.birchTree
]);

/** Smallest tree scale a woodcutter fells. */
export const FELLABLE_TREE_SCALE = 0.7;

/** The map maker marked the tree decorative: never felled, never counted as wood. */
export const isDecorativeTree = (world: WorldData, id: number) =>
  isDecorativeTreeForm(world.props.form[id] ?? 0);

/** A grown, non-decorative tree of one of `types`, as the props store it (growth is checked separately). */
export const isFellableTree = (world: WorldData, id: number, types: ReadonlySet<number> = TREE_TYPES) =>
  types.has(world.props.types[id]!) && world.props.scale[id]! >= FELLABLE_TREE_SCALE &&
  !isDecorativeTree(world, id);

const isWalkableCell = (world: WorldData, point: { x: number; z: number }) => {
  if (point.x < 0 || point.z < 0 || point.x >= world.cellsX || point.z >= world.cellsZ) return false;
  return world.walkCost[Math.floor(point.z) * world.cellsX + Math.floor(point.x)]! > 0;
};

/**
 * A woodcutter can stand beside the trunk: one of its approach points lies on walkable ground.
 * A static terrain test (cliff banks, water, large rocks); connectivity is the route search's job.
 */
export const hasStandableTreeApproach = (world: WorldData, id: number) =>
  resourceApproaches({ id, kind: "tree", x: world.props.x[id]!, z: world.props.z[id]! })
    .some(point => isWalkableCell(world, point));
