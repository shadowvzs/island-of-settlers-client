import type { Random } from "../../../shared/world/rng";
import { LEAF_SPRAY_RECTS } from "../../trees/foliage-atlas";
import { MeshBuilder, normalize, SEASONAL_LEAF_UV } from "../mesh-builder";
import { add, scale } from "../tree-parts";
import type { ShrubFoliageRecipe } from "./library-shrub-builder";
import { BARK, CARD_TINTS, pickTone, RIVER_GREENS, RIVER_ROOT_SHADE, shaded } from "./plant-colors";
import { shapePlantMesh } from "./plant-mesh-art";
import { addLeaf, attachAlong, getHeading, horizontal, type Stem } from "./plant-parts";
import { addFoliageCards, addShrubWood, type CardFoliage, growShrubGraph, type ShrubShape } from "./shrub-graph";

/** Branch graph recipe of the river shrub (also the leaf library river shrub's skeleton). */
export const getRiverShrubShape = (variant: number): ShrubShape => ({
  branchStart: 0.3,
  elevation: [0.6, 1.15],
  foliagePerBranch: [1, 3],
  primaries: [4 + variant, 6 + variant],
  primaryLength: [0.3, 0.44],
  rootSpread: 0.12,
  secondaryBend: 0.03,
  secondaries: [2, 4],
  secondaryLength: [0.13, 0.2],
  stretch: 1.4,
  twigLength: [0.07, 0.1],
  twigs: [1, 2]
});

const RIVER_SHRUB_FOLIAGE: CardFoliage = { cell: LEAF_SPRAY_RECTS[1]!, size: [0.15, 0.22], tint: CARD_TINTS.river };

const addRiverSprays: ShrubFoliageRecipe = (builder, graph, random) =>
  addFoliageCards(builder, graph.foliage, RIVER_SHRUB_FOLIAGE, random);

/**
 * River shrub: low, broad and asymmetric; woody stems, many twigs, olive leaf clusters.
 * `addFoliage` swaps the painted sprays (the leaf library river shrub); the wood stays.
 */
export const createRiverShrub = (random: Random, variant: number, addFoliage = addRiverSprays) => {
  const builder = new MeshBuilder();
  const graph = growShrubGraph(getRiverShrubShape(variant), random);
  addShrubWood(builder, graph, { radius: 0.022, style: shaded(BARK.grey, random, RIVER_ROOT_SHADE) });
  addFoliage(builder, graph, random);
  return shapePlantMesh(builder.finish({ contactRadius: 0.38, flex: 0.4 }), "shrub", variant);
};

/** Branch graph recipe of the willow shrub: thin stems without twigs, leaves along the stems. */
export const getWillowShrubShape = (variant: number): ShrubShape => ({
  branchStart: 0.4,
  elevation: [0.95, 1.3],
  foliagePerBranch: [0, 0],
  primaries: [4 + variant, 6 + variant],
  primaryLength: [0.45, 0.62],
  rootSpread: 0.08,
  secondaryBend: -0.12,
  secondaries: [2, 3],
  secondaryLength: [0.16, 0.24],
  stretch: 1.1,
  twigLength: [0, 0],
  twigs: [0, 0]
});

/** Narrow willow leaves hanging along a twig. */
const addHangingLeaves = (builder: MeshBuilder, twig: Stem, count: number, random: Random) => {
  for (let leaf = 0; leaf < count; leaf += 1) {
    builder.detail = leaf % 2 === 1;
    const fraction = 0.25 + (0.75 * (leaf + 0.5)) / count;
    const side = horizontal(random() * Math.PI * 2);
    const direction = normalize(add(add(getHeading(twig, fraction), scale(side, 0.8)), [0, -0.5, 0]));
    addLeaf(
      builder,
      attachAlong(twig, fraction),
      { direction, droop: 0.015, length: 0.08 + random() * 0.04, width: 0.024 },
      shaded(pickTone(RIVER_GREENS, random, 0.04), random, RIVER_ROOT_SHADE),
      1,
      SEASONAL_LEAF_UV
    );
  }
  builder.detail = false;
};

const addWillowLeaves: ShrubFoliageRecipe = (builder, graph, random) => {
  for (const twig of graph.secondaries) addHangingLeaves(builder, twig, 8, random);
  for (const stem of graph.primaries) addHangingLeaves(builder, stem, 6, random);
};

/**
 * Young willow-like shrub: thin flexible stems branching outwards, drooping leafy tips.
 * `addFoliage` swaps the painted leaves (the leaf library willow shrub); the wood stays.
 */
export const createWillowShrub = (random: Random, variant: number, addFoliage = addWillowLeaves) => {
  const builder = new MeshBuilder();
  const graph = growShrubGraph(getWillowShrubShape(variant), random);
  addShrubWood(builder, graph, { radius: 0.014, style: shaded(BARK.red, random, RIVER_ROOT_SHADE) });
  addFoliage(builder, graph, random);
  return shapePlantMesh(builder.finish({ contactRadius: 0.3, flex: 0.65 }), "shrub", variant);
};
