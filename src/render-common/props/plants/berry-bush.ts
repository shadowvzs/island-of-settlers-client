import type { Random } from "../../../shared/world/rng";
import { LEAF_SPRAY_RECTS } from "../../trees/foliage-atlas";
import { MeshBuilder } from "../mesh-builder";
import { add, scale } from "../tree-parts";
import { BASE_SHADE } from "./forest-plants";
import type { ShrubFoliageRecipe } from "./library-shrub-builder";
import { BARK, CARD_TINTS, shaded } from "./plant-colors";
import { shapePlantMesh } from "./plant-mesh-art";
import { addStemTube, forkShoot, getHeading, type Stem } from "./plant-parts";
import {
  addFoliageCards,
  addShrubWood,
  type CardFoliage,
  growShrubGraph,
  growSprayShoots,
  type ShrubGraph,
  type ShrubShape
} from "./shrub-graph";

/**
 * Red-barked shrub (PROP.berryBush keeps its internal name; it bears no fruit): branch graph recipe,
 * also the leaf library shrub's skeleton.
 */
export const BERRY_BUSH_SHAPE: ShrubShape = {
  branchStart: 0.25,
  elevation: [0.7, 1.2],
  foliagePerBranch: [1, 1],
  primaries: [5, 7],
  primaryLength: [0.28, 0.38],
  rootSpread: 0.1,
  secondaryBend: 0.02,
  secondaries: [2, 3],
  secondaryLength: [0.12, 0.18],
  stretch: 1.15,
  twigLength: [0.06, 0.09],
  twigs: [1, 2]
};

const BERRY_BUSH_FOLIAGE: CardFoliage = { cell: LEAF_SPRAY_RECTS[3]!, size: [0.15, 0.21], tint: CARD_TINTS.forest };

const addSprays: ShrubFoliageRecipe = (builder, graph, random) =>
  addFoliageCards(builder, graph.foliage, BERRY_BUSH_FOLIAGE, random);

/** The leaf library shrub's shoots: the painted sprays' reach (their card size), fine twig radii. */
const LEAFY_SHOOT_LENGTH = BERRY_BUSH_FOLIAGE.size;
const LEAFY_SHOOT_RADII: [number, number] = [0.0018, 0.0008];

/**
 * Leaf library foliage on real fine red shoots grown where the painted sprays sat: all its many
 * small leaves crowd along them (not the bare wood), keeping the sprayed crown's airy mass and outline.
 */
export const withLeafyShoots = (addLeaves: ShrubFoliageRecipe): ShrubFoliageRecipe => (builder, graph, random) => {
  const shoots = growSprayShoots(graph, LEAFY_SHOOT_LENGTH, random).flatMap((shoot) => forkShoot(shoot, random));
  const bark = shaded(BARK.red, random, BASE_SHADE);
  for (const shoot of shoots) addStemTube(builder, shoot, LEAFY_SHOOT_RADII, 3, bark);
  addLeaves(builder, { ...graph, primaries: [], secondaries: [], twigs: shoots }, random);
};

/** Light level reach added to each branch end: the leafy shoots' mean length. */
const LIGHT_REACH = (LEAFY_SHOOT_LENGTH[0] + LEAFY_SHOOT_LENGTH[1]) / 2;

/** Stretches a stem's last segment by the reach (no extra ring, so the light wood keeps its cost). */
const extendStem = (stem: Stem): Stem => {
  const last = stem.points.length - 1;
  const tip = add(stem.points[last]!, scale(getHeading(stem, 1), LIGHT_REACH));
  return {
    paths: stem.paths.map((path, index) => index === last ? path + LIGHT_REACH : path),
    points: stem.points.map((point, index) => index === last ? tip : point)
  };
};

/**
 * The light and lean levels' graph: each primary and secondary's tip reaches on by a leafy shoot's length,
 * so their few larger leaves reach the detailed crown's outline (its shoots).
 */
export const growRedBarkedLightGraph = (random: Random): ShrubGraph => {
  const graph = growShrubGraph(BERRY_BUSH_SHAPE, random);
  return { ...graph, primaries: graph.primaries.map(extendStem), secondaries: graph.secondaries.map(extendStem) };
};

/**
 * Red-barked shrub: thin, branchy, open uneven dome with small leaf sprays on the twigs.
 * `addFoliage` swaps the painted sprays (the leaf library shrub); the wood stays.
 */
export const createBerryBush = (random: Random, variant: number, addFoliage = addSprays) => {
  const builder = new MeshBuilder();
  const graph = growShrubGraph(BERRY_BUSH_SHAPE, random);
  addShrubWood(builder, graph, { radius: 0.017, style: shaded(BARK.red, random, BASE_SHADE) });
  addFoliage(builder, graph, random);
  return shapePlantMesh(builder.finish({ contactRadius: 0.32, flex: 0.4 }), "shrub", variant);
};
