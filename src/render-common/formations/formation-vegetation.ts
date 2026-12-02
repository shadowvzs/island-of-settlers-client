import { sampleSmooth } from "../../shared/world/grid-geometry";
import { type FormationParams, hasCrownTile, rockFormations } from "../../shared/world/rock-formations";
import { PROP, type WorldData } from "../../shared/world/world-data";
import { getTreeInstanceScale, getTreeVariant } from "../props/island-trees";
import { COVER, getMeshId, getVariantCount } from "../props/prop-meshes";
import { type PropInstances, type RawInstance, toInstances } from "../props/prop-instances";
import type { FormationSolid } from "./column-recipe";
import { createFormationSolid } from "./formation-recipes";
import { createRandom } from "./sdf-math";
import { sdfGradient } from "./sdf-mesher";

/**
 * Decorative vegetation on formation crowns and terraces (plan v2, 4.4; owner 2026-12-02): grass tufts, plants and
 * trees from the island's own prop meshes, standing on the actual rock surface. Render only (sourceIndex -1): they
 * never enter `world.props`, so woodcutters, foresters and felling cannot see them, and units cannot reach them.
 * Deterministic per formation seed; renderer-neutral (plain instance arrays).
 */

/** Grass tufts per square unit at full density; plants are sparser. */
const GRASS_PER_UNIT = 5;
const PLANT_PER_UNIT = 0.25;
const TREE_SPACING = 2.2;
const GRASS_KINDS = [COVER.shortGrass, COVER.shortGrass, COVER.tallGrass, COVER.seedGrass, COVER.dryTuft];
const PLANT_KINDS = [PROP.fern, PROP.bush, PROP.flowers, PROP.fieldShrub, PROP.broadleafShrub];
const TREE_KINDS = [PROP.coniferTree, PROP.coniferTree, PROP.birchTree];

interface CrownSpot {
  x: number;
  y: number;
  z: number;
}

/** Height of the rock surface under (x, z) on a crown or terrace (top-facing, covered), or null. */
const findCrownSurface = (solid: FormationSolid, x: number, z: number): number | null => {
  let above = solid.top + 2;
  for (let y = above; y > solid.foot + 1; y -= 0.25) {
    if (solid.sdf(x, y, z) >= 0) {
      above = y;
      continue;
    }
    let low = y, high = above;
    for (let step = 0; step < 5; step++) {
      const middle = (low + high) / 2;
      if (solid.sdf(x, middle, z) < 0) low = middle;
      else high = middle;
    }
    const surface = (low + high) / 2;
    const normal = sdfGradient(solid.sdf, x, surface, z, 0.08);
    if (normal[1] < 0.82 || solid.coverAt(x, surface, z, normal[1]) < 0.5) return null;
    return surface;
  }
  return null;
};

/** Covered crown and terrace spots on a jittered lattice of `step` units. */
const listCrownSpots = (solid: FormationSolid, step: number, random: () => number): CrownSpot[] => {
  const spots: CrownSpot[] = [];
  for (let z = solid.bounds.min[2]; z < solid.bounds.max[2]; z += step) {
    for (let x = solid.bounds.min[0]; x < solid.bounds.max[0]; x += step) {
      const px = x + random() * step, pz = z + random() * step;
      const y = findCrownSurface(solid, px, pz);
      if (y !== null) spots.push({ x: px, y, z: pz });
    }
  }
  return spots;
};

const pick = <T>(list: readonly T[], random: () => number): T => list[Math.floor(random() * list.length)]!;

const grassInstance = (spot: CrownSpot, random: () => number): RawInstance => {
  const kind = pick(GRASS_KINDS, random);
  return {
    meshId: getMeshId(kind, Math.floor(random() * getVariantCount(kind))), phase: random() * Math.PI * 2,
    rotation: random() * Math.PI * 2, scale: 0.8 + random() * 0.35, sourceIndex: -1, stretch: 0.9 + random() * 0.25,
    tint: [1, 1, 1], x: spot.x, y: spot.y - 0.02, z: spot.z
  };
};

const plantInstance = (spot: CrownSpot, random: () => number): RawInstance => {
  const kind = pick(PLANT_KINDS, random);
  const shade = 0.94 + random() * 0.12;
  return {
    meshId: getMeshId(kind, Math.floor(random() * getVariantCount(kind))), phase: random() * Math.PI * 2,
    rotation: random() * Math.PI * 2, scale: 0.7 + random() * 0.4, sourceIndex: -1, stretch: 0.86 + random() * 0.3,
    tint: [shade, shade, shade], x: spot.x, y: spot.y - 0.05, z: spot.z
  };
};

const treeInstance = (spot: CrownSpot, random: () => number): RawInstance => {
  const kind = pick(TREE_KINDS, random);
  const scale = 0.7 + random() * 0.3;
  const variant = getTreeVariant(kind, scale, 0);
  return {
    meshId: getMeshId(kind, variant), phase: random() * Math.PI * 2, rotation: random() * Math.PI * 2,
    scale: getTreeInstanceScale(kind, scale, variant), sourceIndex: -1, stretch: 1, tint: [1, 1, 1],
    x: spot.x, y: spot.y - 0.1, z: spot.z
  };
};

/** The crown vegetation of one formation as raw instances. */
export const placeFormationVegetation = (formation: FormationParams, ground: (x: number, z: number) => number) => {
  if (!hasCrownTile(formation)) return [];
  const solid = createFormationSolid(formation, ground);
  const random = createRandom(formation.seed + 7331);
  const raw: RawInstance[] = [];
  const grassStep = 1 / Math.sqrt(GRASS_PER_UNIT * Math.max(formation.crownPlants, 0.05));
  if (formation.crownPlants > 0) {
    for (const spot of listCrownSpots(solid, grassStep, random)) raw.push(grassInstance(spot, random));
    for (const spot of listCrownSpots(solid, 1 / Math.sqrt(PLANT_PER_UNIT * formation.crownPlants), random)) {
      raw.push(plantInstance(spot, random));
    }
  }
  const trees: CrownSpot[] = [];
  // seeded shuffle: trees spread over the whole crown instead of the lattice's first (edge) rows
  const treeSpots = listCrownSpots(solid, 0.9, random).map((spot) => ({ order: random(), spot }))
    .sort((a, b) => a.order - b.order).map(({ spot }) => spot);
  for (const spot of treeSpots) {
    if (trees.length >= formation.crownTrees) break;
    if (trees.every((tree) => Math.hypot(tree.x - spot.x, tree.z - spot.z) > TREE_SPACING)) trees.push(spot);
  }
  for (const spot of trees) raw.push(treeInstance(spot, random));
  return raw;
};

/** Every formation's crown vegetation as one render-only instance layer (far to near like the props). */
export const buildFormationVegetation = (world: WorldData, fog: Float32Array): PropInstances => {
  const ground = (x: number, z: number) => sampleSmooth(world, world.heights, x, z);
  const raw = rockFormations(world).flatMap((formation) => placeFormationVegetation(formation, ground));
  const instances = toInstances(world, fog, raw);
  // crowns stand above the terrain's baked shade: lit like open ground (the real-time sun shadow still applies)
  instances.sunVisibility.fill(1);
  return instances;
};
