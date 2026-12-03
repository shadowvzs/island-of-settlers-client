import type { Random } from "../../../shared/world/rng";
import { BIRCH, BROADLEAF } from "../../../shared/world/tree-forms";
import { PROP } from "../../../shared/world/world-data";
import { LEAF_SPRAY_RECTS } from "../../trees/foliage-atlas";
import { DRAWN_TREE_MESH } from "../../trees/island-tree-mesh";
import { SAPLING_STAGE } from "../../trees/tree-model";
import { createIslandTreeStageMesh } from "../island-trees";
import { MeshBuilder, normalize } from "../mesh-builder";
import { treeModelSeed } from "../prop-mesh-seed";
import { add, fromAngles, scale } from "../tree-parts";
import type { ShrubFoliageRecipe } from "./library-shrub-builder";
import { BARK, CARD_TINTS, FOREST_GREENS, pickTone, shaded } from "./plant-colors";
import { shapePlantMesh } from "./plant-mesh-art";
import {
  addLeaf,
  addStemTube,
  attachAlong,
  getAxisFrame,
  getHeading,
  growStem,
  horizontal,
  type Stem
} from "./plant-parts";
import {
  addFoliageCards,
  addShrubWood,
  type CardFoliage,
  growShrubGraph,
  type ShrubGraph,
  type ShrubShape
} from "./shrub-graph";

/** Shade range of the forest plants' vertex colours (darker towards the ground). */
export const BASE_SHADE = { floor: 0.36, reach: 0.18 };

/** A few brown dead leaves inside the crown (restrained: the plant must look healthy). */
const addDeadLeaves = (builder: MeshBuilder, graph: ShrubGraph, count: number, random: Random) => {
  for (let index = 0; index < count; index += 1) {
    const point = graph.foliage[Math.floor(random() * graph.foliage.length)]!;
    addLeaf(
      builder,
      point,
      { direction: horizontal(random() * Math.PI * 2), droop: 0.02, length: 0.07, width: 0.04 },
      shaded(pickTone(FOREST_GREENS, random, 1), random, BASE_SHADE)
    );
  }
};

/** Branch graph recipe of the woody shrub (also the leaf library shrub's skeleton). */
export const getWoodyShrubShape = (variant: number): ShrubShape => ({
  branchStart: 0.3,
  elevation: [0.75, 1.3],
  foliagePerBranch: [1, 1],
  primaries: [6, 7 + variant],
  primaryLength: [0.32, 0.44],
  rootSpread: 0.1,
  secondaryBend: 0.05,
  secondaries: [2, 3],
  secondaryLength: [0.14, 0.2],
  stretch: 1.25,
  twigLength: [0.07, 0.11],
  twigs: [2, 2]
});

const WOODY_SHRUB_FOLIAGE: CardFoliage = { cell: LEAF_SPRAY_RECTS[2]!, size: [0.2, 0.28], tint: CARD_TINTS.forest };

const addWoodySprays: ShrubFoliageRecipe = (builder, graph, random) =>
  addFoliageCards(builder, graph.foliage, WOODY_SHRUB_FOLIAGE, random);

/**
 * Woody forest shrub (hornbeam-hazel): several woody stems from the root crown, bare low down,
 * forking into branches and leafy twigs; overlapping sprays build a dense, rounded crown.
 * `addFoliage` swaps the painted sprays (the leaf library shrub); the wood stays the same.
 */
export const createWoodyShrub = (random: Random, variant: number, addFoliage = addWoodySprays) => {
  const builder = new MeshBuilder();
  const graph = growShrubGraph(getWoodyShrubShape(variant), random);
  addShrubWood(builder, graph, { radius: 0.018, style: shaded(BARK.woody, random, BASE_SHADE) });
  addFoliage(builder, graph, random);
  addDeadLeaves(builder, graph, 3, random);
  return shapePlantMesh(builder.finish({ contactRadius: 0.36, flex: 0.35 }), "shrub", variant);
};

/** The frond layout of a fern: frond count, leaflet pairs per frond and rachis segments. */
export interface FernShape {
  fronds: number;
  pairs: number;
  steps: number;
}

/** The world fern prop: 6..8 full fronds by variant. */
const getWorldFernShape = (variant: number): FernShape => ({ fronds: 6 + variant, pairs: 10, steps: 5 });

/**
 * A ground-cover fern (jungle/forest understory, planted by the grass density): four or five lighter
 * fronds with fewer leaflets, so a dense understory stays inside the phone triangle budget.
 */
export const getUnderstoryFernShape = (variant: number): FernShape =>
  ({ fronds: 4 + (variant % 2), pairs: 6, steps: 3 });

/** Pairs of leaflets along a frond, longest in the middle, shortest at the tip. */
const addPinnae = (builder: MeshBuilder, rachis: Stem, random: Random, pairs: number) => {
  for (let pair = 0; pair < pairs; pair += 1) {
    builder.detail = pair % 2 === 1;
    const t = 0.14 + (0.84 * pair) / pairs;
    const heading = getHeading(rachis, t);
    const { first } = getAxisFrame(heading);
    const side = normalize([first[0], 0, first[2]]);
    const length = 0.085 * Math.sin(Math.PI * (0.15 + t * 0.8)) + 0.012;
    const color = pickTone(FOREST_GREENS, random, 0.03);
    for (const sign of [-1, 1]) {
      const direction = normalize(add(add(scale(side, sign), scale(heading, 0.55)), [0, 0.05, 0]));
      addLeaf(
        builder,
        attachAlong(rachis, t),
        { direction, droop: 0.008, length, width: length * 0.32 },
        shaded(scale(color, 1.12), random, BASE_SHADE)
      );
    }
  }
  builder.detail = false;
};

/** Fern: fronds from one root crown, curved rachis, leaflets in a radial arching fan. */
export const createFern = (random: Random, variant: number, shape = getWorldFernShape(variant)) => {
  const builder = new MeshBuilder();
  const { fronds, pairs, steps } = shape;
  const turn = random() * Math.PI * 2;
  for (let index = 0; index < fronds; index += 1) {
    const azimuth = turn + (index / fronds) * Math.PI * 2 + (random() - 0.5) * 0.5;
    const rachis = growStem(
      {
        bend: -0.09,
        direction: fromAngles(azimuth, 0.95 + random() * 0.35),
        length: 0.32 + random() * 0.14,
        start: [(random() - 0.5) * 0.03, -0.01, (random() - 0.5) * 0.03],
        steps,
        wobble: 0.04
      },
      random
    );
    addStemTube(builder, rachis, [0.006, 0.002], 3, shaded([0.24, 0.3, 0.12], random, BASE_SHADE));
    addPinnae(builder, rachis, random, pairs);
  }
  return builder.finish({ contactRadius: 0.26, flex: 0.45 });
};

/** Decoration saplings: young trees of the island's own species and forms (variant order). */
const SAPLING_TREES: readonly (readonly [number, number])[] = [
  [PROP.birchTree, BIRCH.young],
  [PROP.broadleafTree, BROADLEAF.oak],
  [PROP.birchTree, BIRCH.classic]
];

/** Whether a sapling variant is a young birch (else a young oak). */
export const isBirchSapling = (variant: number) =>
  SAPLING_TREES[variant % SAPLING_TREES.length]![0] === PROP.birchTree;

/**
 * Sapling (about one cell tall): the last sapling growth stage model of a birch or oak (tapering
 * bark trunk, connected limbs, the species' leaf sprays and wind), so a meadow sapling reads as the
 * tree it grows into. `options` may swap the painted sprays (the leaf library sapling).
 */
export const createSapling = (random: Random, variant: number, options = DRAWN_TREE_MESH) => {
  const [kind, form] = SAPLING_TREES[variant % SAPLING_TREES.length]!;
  return createIslandTreeStageMesh(kind, SAPLING_STAGE, form, treeModelSeed(random), options);
};
