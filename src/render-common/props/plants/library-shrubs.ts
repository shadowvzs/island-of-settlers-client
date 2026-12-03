import type { Random } from "../../../shared/world/rng";
import { LEAF_SPRAY_RECTS } from "../../trees/foliage-atlas";
import type { PropMesh } from "../mesh-builder";
import { LIBRARY_SHRUB_VARIANT_COUNT } from "../pack-plant-kinds";
import { BERRY_BUSH_SHAPE, createBerryBush, withLeafyShoots } from "./berry-bush";
import { BROADLEAF_STEM_COLOR, createBroadleafShrub, growBroadleafStems } from "./broadleaf-shrub";
import { createFieldShrub, getFieldShrubShape } from "./field-shrub";
import { createWoodyShrub, getWoodyShrubShape } from "./forest-plants";
import { getLeafCell } from "./leaf-library";
import {
  createLibraryShrub,
  fitIntoEnvelope,
  type LibraryShrubRecipe,
  mergeMeshes,
  recordRandom
} from "./library-shrub-builder";
import { BARK, CARD_TINTS } from "./plant-colors";
import { createRiverShrub, createWillowShrub, getRiverShrubShape, getWillowShrubShape } from "./river-shrubs";
import { growShrubGraph } from "./shrub-graph";
import { GLOSSY_LEAF, type LeafPosture, type ShrubLeaf, UPRIGHT_POSTURE } from "./shrub-leaves";
import { buildShrubLightLevel, LEAN_CARDS, type LightLevelLeaves } from "./shrub-light-level";

/**
 * Leaf library shrub kinds (library-shrub-builder.ts): each on its previous procedural shrub's
 * skeleton and wood. Woody shrubs (PROP.bush): the first LIBRARY_SHRUB_VARIANT_COUNT variants are
 * leaf library shrubs, the others keep the previous procedural shrub with its painted sprays.
 */

/** Shapes the variants share (the woody shrub recipe's three). */
const SHAPE_VARIANTS = 3;
/** The kept procedural shrub's light level: its painted spray and card tint, no extra gain. */
const PROCEDURAL_LIGHT_LEAVES: LightLevelLeaves = { base: CARD_TINTS.forest, cell: LEAF_SPRAY_RECTS[2]!,
  tint: [1, 1, 1] };
const WOODY_BODY = { bark: BARK.woody, contactRadius: 0.36, flex: 0.35 };

/**
 * Leaf library woody shrub: ~500 individual leaves (4 triangles each, besides 650-850 of the kept
 * wood) inside about 3k triangles close up (owner), fewer where the wood leaves less room.
 */
const WOODY_RECIPE: LibraryShrubRecipe = {
  body: WOODY_BODY,
  build: createWoodyShrub,
  grow: (shape, random) => growShrubGraph(getWoodyShrubShape(shape), random),
  leafing: { count: 500, leaf: GLOSSY_LEAF, length: 0.17 },
  triangles: 3000
};

/** The kept procedural shrub, unchanged close up, with a light level for the zoomed-out view. */
const createProceduralWoodyShrub = (random: Random, shape: number) => {
  const tape = recordRandom(random);
  const detailed = createWoodyShrub(tape.record, shape);
  const graph = growShrubGraph(getWoodyShrubShape(shape), tape.replay());
  const light = buildShrubLightLevel(graph, shape, PROCEDURAL_LIGHT_LEAVES, tape.replay(), WOODY_BODY);
  const lean = fitIntoEnvelope(
    buildShrubLightLevel(graph, shape, PROCEDURAL_LIGHT_LEAVES, tape.replay(), WOODY_BODY, LEAN_CARDS),
    [detailed, light]
  );
  const { levels, ...merged } = mergeMeshes([{ ...detailed, leaves: undefined }, light, lean]);
  return { ...merged, indices: levels[0]!, lodLeanIndices: levels[2]!, lodMinimalIndices: levels[1]! };
};

/** Woody shrub variant: library shrubs first, then the kept procedural shrubs. */
export const createWoodyShrubVariant = (random: Random, variant: number): PropMesh =>
  variant < LIBRARY_SHRUB_VARIANT_COUNT
    ? createLibraryShrub(WOODY_RECIPE, random, variant % SHAPE_VARIANTS)
    : createProceduralWoodyShrub(random, (variant - LIBRARY_SHRUB_VARIANT_COUNT) % SHAPE_VARIANTS);

/** Red-barked shrub leaf: a small fresh green oval, about the painted spray's leaf size. */
const RED_BARKED_LEAF: ShrubLeaf = { cell: getLeafCell("glossyGreen"), posture: UPRIGHT_POSTURE, width: 1 };

/**
 * Red-barked shrub (PROP.berryBush, fruitless): its open, twiggy red-barked dome keeps its form, with
 * an airy mass of ~1,100 small flat oval leaves (2 triangles each) along fine red shoots grown where
 * its painted sprays sat (same reach); the light level keeps the stems with fewer, larger leaves.
 */
const RED_BARKED_RECIPE: LibraryShrubRecipe = {
  body: { bark: BARK.red, contactRadius: 0.32, flex: 0.4 },
  build: (random, variant, addFoliage) =>
    createBerryBush(random, variant, addFoliage && withLeafyShoots(addFoliage)),
  grow: (_shape, random) => growShrubGraph(BERRY_BUSH_SHAPE, random),
  leafGain: [0.95, 0.95, 1.05],
  leafing: { count: 1200, flat: true, leaf: RED_BARKED_LEAF, length: 0.042 },
  leanLight: { count: 22, scale: 2.8 },
  sparseLight: { count: 100, scale: 1.4 },
  triangles: 3000
};

export const createLibraryBerryBush = (random: Random, variant: number): PropMesh =>
  createLibraryShrub(RED_BARKED_RECIPE, random, variant);

/** Broadleaf shrub leaf: the deep green glossy leaf, a little longer, lifted on a short stalk. */
const BROADLEAF_LEAF: ShrubLeaf = { ...GLOSSY_LEAF, petiole: { color: BROADLEAF_STEM_COLOR, share: 0.22 },
  width: 0.85 };

/**
 * Broadleaf shrub (jungle understory): its short stems carry rosettes of large glossy leaves
 * layered up to the stem tips, a low, wide and dense mound.
 */
const BROADLEAF_RECIPE: LibraryShrubRecipe = {
  body: { bark: BROADLEAF_STEM_COLOR, contactRadius: 0.3, flex: 0.3 },
  build: createBroadleafShrub,
  grow: growBroadleafStems,
  leafGain: [0.95, 0.98, 1.2],
  leafing: { count: 90, leaf: BROADLEAF_LEAF, length: 0.185 },
  triangles: 3000
};

export const createLibraryBroadleafShrub = (random: Random, variant: number): PropMesh =>
  createLibraryShrub(BROADLEAF_RECIPE, random, variant);

/** Field shrub leaf: a small, narrow, fresh green lanceolate leaf (its petiole at the cell top). */
const FIELD_LEAF: ShrubLeaf = {
  baseAtV1: true, cell: getLeafCell("herbLeaf"), posture: UPRIGHT_POSTURE, width: 1
};

/**
 * Field shrub: its few short open stems keep their twiggy form, with small narrow fresh leaves along
 * the twigs and branch ends in airy sprays; the light level keeps the stems with fewer, larger leaves.
 */
const FIELD_RECIPE: LibraryShrubRecipe = {
  body: { bark: BARK.woody, contactRadius: 0.26, flex: 0.3 },
  build: createFieldShrub,
  grow: (shape, random) => growShrubGraph(getFieldShrubShape(shape), random),
  leafGain: [0.96, 0.95, 1.12],
  leafing: { count: 220, leaf: FIELD_LEAF, length: 0.052 },
  leanLight: { count: 16, scale: 2.4 },
  sparseLight: { count: 36, scale: 1.7 },
  triangles: 3000
};

export const createLibraryFieldShrub = (random: Random, variant: number): PropMesh =>
  createLibraryShrub(FIELD_RECIPE, random, variant);

/** River shrub leaf: a willow-like narrow olive leaf, a little longer than the field shrub's. */
const RIVER_LEAF: ShrubLeaf = {
  baseAtV1: true, cell: getLeafCell("herbLeaf"), posture: UPRIGHT_POSTURE, width: 0.8
};

/**
 * River shrub: the broad, low dome of grey stems keeps its many twigs, dense with narrow olive
 * leaves; the light level keeps the stems with fewer, larger leaves.
 */
const RIVER_RECIPE: LibraryShrubRecipe = {
  body: { bark: BARK.grey, contactRadius: 0.38, flex: 0.4 },
  build: createRiverShrub,
  grow: (shape, random) => growShrubGraph(getRiverShrubShape(shape), random),
  leafGain: [1.2, 0.94, 1],
  leafing: { count: 520, leaf: RIVER_LEAF, length: 0.075 },
  leanLight: { count: 22, scale: 3.6 },
  sparseLight: { count: 90, scale: 2.4 },
  triangles: 3000
};

export const createLibraryRiverShrub = (random: Random, variant: number): PropMesh =>
  createLibraryShrub(RIVER_RECIPE, random, variant);

/** Willow leaves leave the stem sideways and droop: they never point up to the sky. */
const DROOPING_POSTURE: LeafPosture = { lowest: { inner: -0.9, outer: -0.9 },
  skyPull: { inner: -0.25, outer: -0.4 } };

/** Willow shrub leaf: long, very narrow lanceolate, yellowish olive green. */
const WILLOW_LEAF: ShrubLeaf = {
  baseAtV1: true, cell: getLeafCell("herbLeaf"), posture: DROOPING_POSTURE, width: 0.6
};

/**
 * Willow shrub: its thin red stems stay open and upright, with long narrow drooping leaves along
 * the outer stems; the light level keeps the stems with fewer, larger leaves.
 */
const WILLOW_RECIPE: LibraryShrubRecipe = {
  body: { bark: BARK.red, contactRadius: 0.3, flex: 0.65 },
  build: createWillowShrub,
  grow: (shape, random) => growShrubGraph(getWillowShrubShape(shape), random),
  leafGain: [1.65, 1, 0.6],
  leafing: { count: 260, leaf: WILLOW_LEAF, length: 0.11 },
  leanLight: { count: 24, scale: 2.4 },
  sparseLight: { count: 80, scale: 2.1 },
  triangles: 3000
};

export const createLibraryWillowShrub = (random: Random, variant: number): PropMesh =>
  createLibraryShrub(WILLOW_RECIPE, random, variant);
