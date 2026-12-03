import type { Random } from "../../../shared/world/rng";
import { LEAF_SPRAY_RECTS } from "../../trees/foliage-atlas";
import { MeshBuilder } from "../mesh-builder";
import type { ShrubFoliageRecipe } from "./library-shrub-builder";
import { BARK, CARD_TINTS, shaded } from "./plant-colors";
import { shapePlantMesh } from "./plant-mesh-art";
import { addFoliageCards, addShrubWood, type CardFoliage, growShrubGraph, type ShrubShape } from "./shrub-graph";

/** Branch graph recipe of the field shrub (also the leaf library field shrub's skeleton). */
export const getFieldShrubShape = (variant: number): ShrubShape => ({
  branchStart: 0.35,
  elevation: [0.45, 0.85],
  foliagePerBranch: [1, 2],
  primaries: [2 + variant, 3 + variant],
  primaryLength: [0.2, 0.28],
  rootSpread: 0.06,
  secondaryBend: 0.04,
  secondaries: [1, 2],
  secondaryLength: [0.1, 0.14],
  stretch: 1.3,
  twigLength: [0.05, 0.08],
  twigs: [1, 1]
});

const FIELD_SHRUB_FOLIAGE: CardFoliage = { cell: LEAF_SPRAY_RECTS[1]!, size: [0.11, 0.15], tint: CARD_TINTS.field };

const addFieldSprays: ShrubFoliageRecipe = (builder, graph, random) =>
  addFoliageCards(builder, graph.foliage, FIELD_SHRUB_FOLIAGE, random);

/**
 * Low field shrub: two to five short stems, small foliage clusters, wider than tall.
 * `addFoliage` swaps the painted sprays (the leaf library field shrub); the wood stays.
 */
export const createFieldShrub = (random: Random, variant: number, addFoliage = addFieldSprays) => {
  const builder = new MeshBuilder();
  const graph = growShrubGraph(getFieldShrubShape(variant), random);
  addShrubWood(builder, graph, { radius: 0.016, style: shaded(BARK.woody, random) });
  addFoliage(builder, graph, random);
  return shapePlantMesh(builder.finish({ contactRadius: 0.26, flex: 0.3 }), "shrub", variant);
};
