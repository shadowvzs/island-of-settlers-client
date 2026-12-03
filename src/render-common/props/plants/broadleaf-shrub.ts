import type { Random } from "../../../shared/world/rng";
import { MeshBuilder, normalize, SEASONAL_LEAF_UV, type Vec3 } from "../mesh-builder";
import { add, fromAngles } from "../tree-parts";
import { BASE_SHADE } from "./forest-plants";
import type { ShrubFoliageRecipe } from "./library-shrub-builder";
import { FOREST_GREENS, pickTone, shaded } from "./plant-colors";
import { shapePlantMesh } from "./plant-mesh-art";
import { addLeaf, addStemTube, attachAlong, getHeading, growStem, horizontal } from "./plant-parts";
import type { FoliagePoint, ShrubGraph } from "./shrub-graph";

/** Where the broad leaves sit along a stem (share of its length): from here to the tip. */
const LEAFY_FROM = 0.45;
/** Foliage points per stem for the light level's cards. */
const FOLIAGE_POINTS = 3;

/** Green-brown stem colour (also its light level's stems). */
export const BROADLEAF_STEM_COLOR: Vec3 = [0.22, 0.26, 0.12];

/**
 * The broadleaf shrub's skeleton as a branch graph: its short stems from the root crown as
 * primaries, foliage points along their leafy part (the light level's card clusters).
 */
export const growBroadleafStems = (variant: number, random: Random): ShrubGraph => {
  const stems = 6 + variant;
  const graph: ShrubGraph = { foliage: [], primaries: [], secondaries: [], tips: [], twigs: [] };
  for (let index = 0; index < stems; index += 1) {
    const stem = growStem(
      {
        bend: 0.04,
        direction: fromAngles((index / stems) * Math.PI * 2 + random() * 0.6, 0.5 + random() * 0.5),
        length: 0.13 + random() * 0.08,
        start: [(random() - 0.5) * 0.05, -0.01, (random() - 0.5) * 0.05],
        steps: 2,
        wobble: 0.1
      },
      random
    );
    graph.primaries.push(stem);
    for (let point = 0; point < FOLIAGE_POINTS; point += 1) {
      const t = LEAFY_FROM + ((1 - LEAFY_FROM) * point) / (FOLIAGE_POINTS - 1);
      const foliage: FoliagePoint = { ...attachAlong(stem, t), heading: getHeading(stem, t) };
      graph.foliage.push(foliage);
    }
  }
  return graph;
};

/** The previous broad leaves: three or four untextured seasonal leaves per stem. */
const addBroadLeaves: ShrubFoliageRecipe = (builder, graph, random) => {
  for (const stem of graph.primaries) {
    const leaves = 3 + Math.floor(random() * 2);
    for (let leaf = 0; leaf < leaves; leaf += 1) {
      builder.detail = leaf === leaves - 1;
      const t = LEAFY_FROM + ((1 - LEAFY_FROM) * leaf) / Math.max(1, leaves - 1);
      const out = normalize(add(getHeading(stem, t), add(horizontal(random() * Math.PI * 2), [0, 0.25, 0])));
      const length = 0.11 + random() * 0.05;
      addLeaf(
        builder,
        attachAlong(stem, t),
        { direction: out, droop: 0.025, length, width: length * 0.62 },
        shaded(pickTone(FOREST_GREENS, random, 0.04), random, { floor: 0.5, reach: 0.07 }),
        1,
        SEASONAL_LEAF_UV
      );
    }
  }
  builder.detail = false;
};

/**
 * Low broadleaf shrub: short stems, layered overlapping broad leaves, dark centre, wide.
 * `addFoliage` swaps the previous broad leaves (the leaf library broadleaf shrub); the stems stay.
 */
export const createBroadleafShrub = (random: Random, variant: number, addFoliage = addBroadLeaves) => {
  const builder = new MeshBuilder();
  const graph = growBroadleafStems(variant, random);
  for (const stem of graph.primaries) {
    addStemTube(builder, stem, [0.01, 0.005], 3, shaded(BROADLEAF_STEM_COLOR, random, BASE_SHADE));
  }
  addFoliage(builder, graph, random);
  return shapePlantMesh(builder.finish({ contactRadius: 0.3, flex: 0.3 }), "shrub", variant);
};
