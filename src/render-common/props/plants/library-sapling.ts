import type { Random } from "../../../shared/world/rng";
import { DRAWN_TREE_MESH, type IslandSpray, type IslandSprayFoliage } from "../../trees/island-tree-mesh";
import type { PropMesh, Vec3 } from "../mesh-builder";
import { createSapling, isBirchSapling } from "./forest-plants";
import { getLeafCell } from "./leaf-library";
import { mergeMeshes, recordRandom } from "./library-shrub-builder";
import { BARK, shaded } from "./plant-colors";
import { addStemTube, branchFrom, createStem, forkShoot, type Stem } from "./plant-parts";
import type { FoliagePoint } from "./shrub-graph";
import { addShrubLeaves, createLeafAttribute, type ShrubLeaf, UPRIGHT_POSTURE } from "./shrub-leaves";
import { shadeByDepth } from "./shrub-light-level";

/**
 * Leaf library sapling (PROP.sapling): the young birch or oak growth stage model's own wood and
 * crown, its painted spray cards replaced by real fine shoots (one per spray, forked like the
 * spray) carrying photographic CC0 species leaves (leaf-library.json: `birchLeaf`, `oakLeaf`).
 *
 * Levels over one vertex buffer: `indices` (detailed), `lodMinimalIndices` (the lean level for
 * Minimal and the zoomed-out view: the trunk and main limbs, coarse, with a few large species leaves
 * along them, about 150-250 triangles; saplings are a gameplay growth stage, never thinned) and
 * `untexturedIndices` (the previous painted sapling, drawn where the plant atlas is missing; also
 * the rollback recipe).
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
/** Leafy shoots of the detailed level (evenly kept sprays). */
const MAX_SHOOTS = 45;
/** Lean level: its leaf count and size per the detailed leaf length. */
const LEAN = { leaves: 34, length: 2.8 } as const;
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

/** One forked leafy shoot per kept spray, as far as its painted spray reached. */
const growShoots = (allSprays: IslandSpray[], reach: number, random: Random): Stem[] => {
  const { grow, sprays } = keepSprays(allSprays, MAX_SHOOTS);
  return sprays.flatMap((spray) => forkShoot(branchFrom(
    { path: 0, position: spray.position },
    { bend: -0.02, direction: spray.growth, length: spray.size * reach * grow, steps: 1, wobble: 0.1 },
    random
  ), random));
};

const getSpecies = (variant: number) => (isBirchSapling(variant) ? BIRCH : OAK);

/** The growth stage model's wood with the foliage `addFoliage` places, depth shaded, with leaf data. */
const buildLevel = (random: Random, variant: number, addFoliage: (records: LeafRecords) => IslandSprayFoliage,
  leanWood: boolean) => {
  const records: LeafRecords = [];
  const options = { ...DRAWN_TREE_MESH, addFoliage: addFoliage(records), leanWood };
  const mesh = shadeByDepth(createSapling(random, variant, options), getSpecies(variant).gain);
  return { ...mesh, leaves: createLeafAttribute(mesh, records) };
};

type LeafRecords = ReturnType<typeof addShrubLeaves>;

/** Detailed foliage: fine forked shoots on the kept sprays, the species leaves along them. */
const detailedFoliage = (variant: number) => (records: LeafRecords): IslandSprayFoliage =>
  (builder, sprays, random) => {
    const species = getSpecies(variant);
    const shoots = growShoots(sprays, species.reach, random);
    const style = shaded(isBirchSapling(variant) ? SHOOT_BARK.birch : SHOOT_BARK.oak, random);
    for (const shoot of shoots) addStemTube(builder, shoot, SHOOT_RADII, 3, style);
    const graph = { foliage: sprays.map(toFoliagePoint), primaries: [], secondaries: [], tips: [], twigs: shoots };
    const leafing = { count: species.leaves, flat: true, leaf: species.leaf, length: species.length };
    records.push(...addShrubLeaves(builder, graph, leafing, random));
  };

/** Lean foliage: a few large species leaves along the trunk top, the main limbs and branches. */
const leanFoliage = (variant: number) => (records: LeafRecords): IslandSprayFoliage =>
  (builder, sprays, random, limbs) => {
    const species = getSpecies(variant);
    const stemsAt = (depth: number) => limbs.filter((limb) => limb.depth === depth)
      .map((limb) => createStem(limb.points));
    const graph = { foliage: sprays.map(toFoliagePoint), primaries: stemsAt(0), secondaries: stemsAt(1), tips: [],
      twigs: stemsAt(2) };
    const leafing = { count: LEAN.leaves, flat: true, leaf: species.leaf, length: species.length * LEAN.length };
    records.push(...addShrubLeaves(builder, graph, leafing, random));
  };

const coreOf = (mesh: PropMesh): PropMesh =>
  ({ ...mesh, indices: mesh.indices.subarray(0, mesh.coreIndexCount ?? mesh.indices.length) });

/** Leaf library sapling of one variant (see the module comment). */
export const createLibrarySapling = (random: Random, variant: number): PropMesh => {
  const tape = recordRandom(random);
  const standIn = createSapling(tape.record, variant);
  const detailed = buildLevel(tape.replay(), variant, detailedFoliage(variant), false);
  const lean = buildLevel(tape.replay(), variant, leanFoliage(variant), true);
  const { levels, ...merged } = mergeMeshes([detailed, lean, coreOf(standIn)]);
  return { ...merged, indices: levels[0]!, lodMinimalIndices: levels[1]!, untexturedIndices: levels[2]! };
};
