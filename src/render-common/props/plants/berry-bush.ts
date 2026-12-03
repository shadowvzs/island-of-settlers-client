import type { Random } from "../../../shared/world/rng";
import { LEAF_SPRAY_RECTS } from "../../trees/foliage-atlas";
import { MeshBuilder, normalize, type Vec3 } from "../mesh-builder";
import { add, scale, subtract } from "../tree-parts";
import { BASE_SHADE } from "./forest-plants";
import type { ShrubExtras } from "./library-shrub-builder";
import { BARK, CARD_TINTS, shaded } from "./plant-colors";
import { shapePlantMesh } from "./plant-mesh-art";
import { addSpindle, addStemTube, type Attach, getTip, growStem, horizontal, roundProfile } from "./plant-parts";
import { addFoliageCards, addShrubWood, type CardFoliage, growShrubGraph, type ShrubGraph, type ShrubShape }
  from "./shrub-graph";
import { getCardClusters } from "./shrub-light-level";

const BERRY_COLORS: Vec3[] = [
  [0.62, 0.08, 0.1],
  [0.7, 0.14, 0.12],
  [0.16, 0.12, 0.3]
];
/**
 * Leaf library berry bush: berries on the twig ends in the outer crown (beyond this reach), at most
 * this many clusters (the twigs follow the primaries round the crown).
 */
const OUTER_TWIG_REACH = 0.55;
const BERRY_CLUSTERS = 6;
/** Berry tessellation: the previous shrub's (stand-in), and the rounded leaf library berries. */
const PREVIOUS_BERRY = { rings: 2, sides: 4 } as const;
const ROUND_BERRY = { rings: 3, sides: 6 } as const;
const ROUND_LIGHT_BERRY = { rings: 3, sides: 5 } as const;
/** Light level berry size, and where on its card cluster's outer card it sits (share of the card size). */
const LIGHT_BERRY = { length: 0.046, out: 0.35, radius: 0.026 } as const;
/** Light level berries: at most this many card clusters carry one (Minimal triangle budget). */
const LIGHT_BERRY_CLUSTERS = 5;

/** Branch graph recipe of the berry bush (also the leaf library berry bush's skeleton). */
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

const getBerryColor = (variant: number) => BERRY_COLORS[variant % BERRY_COLORS.length]!;

/** Two to four berries on short stalks at a twig end (never loose in the air). */
const addBerryCluster = (builder: MeshBuilder, tip: Attach, color: Vec3, random: Random,
  berry: { rings: number; sides: number } = PREVIOUS_BERRY) => {
  const berries = 2 + Math.floor(random() * 2);
  for (let index = 0; index < berries; index += 1) {
    const direction = normalize(add(horizontal(random() * Math.PI * 2), [0, -0.6, 0]));
    const stalk = growStem(
      { bend: 0, direction, length: 0.03, start: tip.position, steps: 1, wobble: 0 },
      random,
      tip.path
    );
    addStemTube(builder, stalk, [0.003, 0.002], 3, shaded(BARK.red, random));
    addSpindle(
      builder,
      getTip(stalk),
      { axis: direction, length: 0.03, profile: roundProfile(0.017), ...berry },
      shaded(color, random, BASE_SHADE, 0.2)
    );
  }
};

/** The previous painted sprays with berries at every third branch end. */
const addSpraysAndBerries = (variant: number) => (builder: MeshBuilder, graph: ShrubGraph, random: Random) => {
  addFoliageCards(builder, graph.foliage, BERRY_BUSH_FOLIAGE, random);
  const color = getBerryColor(variant);
  graph.tips.forEach((tip, index) => {
    if (index % 3 === 0) addBerryCluster(builder, tip, color, random);
  });
};

/**
 * Berry bush: thin branchy uneven dome, leaf clusters, sparse berries on the twig ends.
 * `addFoliage` swaps the painted sprays and their berries (the leaf library berry bush); the wood stays.
 */
export const createBerryBush = (random: Random, variant: number,
  addFoliage = addSpraysAndBerries(variant)) => {
  const builder = new MeshBuilder();
  const graph = growShrubGraph(BERRY_BUSH_SHAPE, random);
  addShrubWood(builder, graph, { radius: 0.017, style: shaded(BARK.red, random, BASE_SHADE) });
  addFoliage(builder, graph, random);
  return shapePlantMesh(builder.finish({ contactRadius: 0.32, flex: 0.4 }), "shrub", variant);
};

const getTwigCentre = (ends: Attach[]) =>
  scale(ends.reduce<Vec3>((sum, end) => add(sum, end.position), [0, 0, 0]), 1 / Math.max(1, ends.length));

/** Twig ends in the outer crown, where the berries show outside the leaves. */
const getOuterTwigEnds = (graph: ShrubGraph) => {
  const ends = graph.twigs.map(getTip);
  const centre = getTwigCentre(ends);
  const reachOf = (end: Attach) => Math.hypot(...subtract(end.position, centre));
  const reach = Math.max(0.05, ...ends.map(reachOf));
  const outer = ends.filter((end) => reachOf(end) > reach * OUTER_TWIG_REACH);
  const stride = Math.max(1, outer.length / BERRY_CLUSTERS);
  return Array.from({ length: Math.min(outer.length, BERRY_CLUSTERS) }, (_, index) =>
    outer[Math.floor(index * stride)]!);
};

/**
 * Leaf library berry bush berries: stalked clusters on the outer twig ends (detailed); one berry
 * on the outer card of up to five card clusters (light level: the twig ends lie inside its cards).
 */
export const LIBRARY_BERRIES: { detailed: ShrubExtras; light: ShrubExtras } = {
  detailed: (builder, graph, random, shape) => {
    const color = getBerryColor(shape);
    for (const end of getOuterTwigEnds(graph)) addBerryCluster(builder, end, color, random, ROUND_BERRY);
  },
  light: (builder, graph, random, shape) => {
    const color = getBerryColor(shape);
    for (const cluster of getCardClusters(graph).slice(0, LIGHT_BERRY_CLUSTERS)) {
      const position = add(cluster.centre, scale(cluster.outward, cluster.size * LIGHT_BERRY.out));
      const axis = normalize(add(horizontal(random() * Math.PI * 2), [0, -0.6, 0]));
      const profile = roundProfile(LIGHT_BERRY.radius);
      const berry = { axis, length: LIGHT_BERRY.length, profile, ...ROUND_LIGHT_BERRY };
      addSpindle(builder, { path: cluster.path, position }, berry, shaded(color, random, BASE_SHADE, 0.2));
    }
  }
};
