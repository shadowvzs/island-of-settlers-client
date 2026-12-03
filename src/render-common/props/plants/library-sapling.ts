import type { Random } from "../../../shared/world/rng";
import { DRAWN_TREE_MESH, type IslandSpray, type IslandSprayFoliage } from "../../trees/island-tree-mesh";
import type { PropMesh, Vec3 } from "../mesh-builder";
import { createSapling, isBirchSapling } from "./forest-plants";
import { getLeafCell } from "./leaf-library";
import { mergeMeshes, recordRandom } from "./library-shrub-builder";
import { BARK, shaded } from "./plant-colors";
import { addStemTube, branchFrom, forkShoot, type Stem } from "./plant-parts";
import type { FoliagePoint } from "./shrub-graph";
import { addShrubLeaves, createLeafAttribute, type ShrubLeaf, UPRIGHT_POSTURE } from "./shrub-leaves";
import { shadeByDepth } from "./shrub-light-level";

/**
 * Leaf library sapling (PROP.sapling): the young birch or oak growth stage model's own wood and
 * crown, its painted spray cards replaced by real fine shoots (one per spray, forked like the
 * spray) carrying photographic CC0 species leaves (leaf-library.json: `birchLeaf`, `oakLeaf`).
 *
 * Levels over one vertex buffer: `indices` (detailed), `lodMinimalIndices` (fewer, larger leaves
 * on the core wood: Minimal and the zoomed-out view) and `untexturedIndices` (the previous painted
 * sapling, drawn where the plant atlas is missing; also the rollback recipe).
 */

interface SaplingSpecies {
  /** Leaf colour gain over the scan (after the depth shading). */
  gain: Vec3;
  leaf: ShrubLeaf;
  /** Largest leaf length (island units) of the detailed level. */
  length: number;
  /** Detailed leaves; the light level carries a third, larger. */
  leaves: number;
  /** Shoot length per painted spray size. */
  reach: number;
}

const BIRCH: SaplingSpecies = {
  gain: [0.9, 0.94, 0.92],
  leaf: { cell: getLeafCell("birchLeaf"), posture: UPRIGHT_POSTURE, width: 1 },
  leaves: 650,
  length: 0.055,
  reach: 0.7
};
const OAK: SaplingSpecies = {
  gain: [0.72, 0.8, 0.86],
  leaf: { cell: getLeafCell("oakLeaf"), posture: UPRIGHT_POSTURE, width: 1 },
  leaves: 520,
  length: 0.085,
  reach: 0.6
};
/** Leafy shoots per level (evenly kept sprays; the light level's shoots do not fork). */
const SHOOTS = { detailed: 45, light: 20 } as const;
/** Light level: leaf share and size per the detailed level's. */
const LIGHT = { leaves: 1 / 3, length: 1.45 } as const;
/**
 * Kept shoots grow so the thinned crown stays as closed (the island tree mesh's spray rule), at
 * most by `max` so the crown keeps its envelope.
 */
const GROW = { exponent: 0.42, max: 1.6 } as const;
/** Fine shoot radii (island units): thinner than the sapling's finest twig. */
const SHOOT_RADII: [number, number] = [0.003, 0.0012];
/** The young birch's light grey-brown twigs and the oak's brown ones. */
const SHOOT_BARK = { birch: [0.42, 0.33, 0.27], oak: BARK.woody } as const satisfies Record<string, Vec3>;

const toFoliagePoint = ({ growth, position }: IslandSpray): FoliagePoint => ({ heading: growth, path: 0, position });

/** Evenly spread sprays, at most `max`, and how much their shoots grow to keep the crown closed. */
const keepSprays = (sprays: IslandSpray[], max: number) => {
  const kept = Math.min(1, max / Math.max(1, sprays.length));
  const chosen = sprays.filter((_, index) => Math.floor((index + 1) * kept) !== Math.floor(index * kept));
  return { grow: Math.min(GROW.max, Math.pow(1 / kept, GROW.exponent)), sprays: chosen };
};

/** One leafy shoot per kept spray (forked on the detailed level), as far as its painted spray reached. */
const growShoots = (allSprays: IslandSpray[], reach: number, detailed: boolean, random: Random): Stem[] => {
  const { grow, sprays } = keepSprays(allSprays, detailed ? SHOOTS.detailed : SHOOTS.light);
  return sprays.flatMap((spray) => {
    const shoot = branchFrom(
      { path: 0, position: spray.position },
      { bend: -0.02, direction: spray.growth, length: spray.size * reach * grow, steps: 1, wobble: 0.1 },
      random
    );
    return detailed ? forkShoot(shoot, random) : [shoot];
  });
};

/** One level: the growth stage model's wood with `count` species leaves of `length` on its shoots. */
const buildLevel = (random: Random, variant: number, detailed: boolean) => {
  const species = isBirchSapling(variant) ? BIRCH : OAK;
  const count = detailed ? species.leaves : Math.round(species.leaves * LIGHT.leaves);
  const length = detailed ? species.length : species.length * LIGHT.length;
  const bark = isBirchSapling(variant) ? SHOOT_BARK.birch : SHOOT_BARK.oak;
  let records: ReturnType<typeof addShrubLeaves> = [];
  const addFoliage: IslandSprayFoliage = (builder, sprays, leafRandom) => {
    const shoots = growShoots(sprays, species.reach, detailed, leafRandom);
    const style = shaded(bark, leafRandom);
    for (const shoot of shoots) addStemTube(builder, shoot, SHOOT_RADII, 3, style);
    const graph = { foliage: sprays.map(toFoliagePoint), primaries: [], secondaries: [], tips: [], twigs: shoots };
    records = addShrubLeaves(builder, graph, { count, flat: true, leaf: species.leaf, length }, leafRandom);
  };
  const mesh = shadeByDepth(createSapling(random, variant, { ...DRAWN_TREE_MESH, addFoliage }), species.gain);
  return { ...mesh, leaves: createLeafAttribute(mesh, records) };
};

const coreOf = (mesh: PropMesh): PropMesh =>
  ({ ...mesh, indices: mesh.indices.subarray(0, mesh.coreIndexCount ?? mesh.indices.length) });

/** Leaf library sapling of one variant (see the module comment). */
export const createLibrarySapling = (random: Random, variant: number): PropMesh => {
  const tape = recordRandom(random);
  const standIn = createSapling(tape.record, variant);
  const detailed = buildLevel(tape.replay(), variant, true);
  const light = buildLevel(tape.replay(), variant, false);
  const { levels, ...merged } = mergeMeshes([detailed, coreOf(light), coreOf(standIn)]);
  return { ...merged, indices: levels[0]!, lodMinimalIndices: levels[1]!, untexturedIndices: levels[2]! };
};
