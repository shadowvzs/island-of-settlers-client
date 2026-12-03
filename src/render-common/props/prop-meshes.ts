import type { Random } from "../../shared/world/rng";
import { PROP } from "../../shared/world/world-data";
import { profileStep } from "../load-profile";
import { ADVENTURE_PROP } from "./adventure-prop-kinds";
import { createIslandTreePropMesh } from "./island-trees";
import { MeshBuilder, type PropMesh } from "./mesh-builder";
import { createBiomeGrassMesh } from "./plants/biome-grass-mesh";
import { createCactus } from "./plants/cactus";
import { createCattail } from "./plants/cattail-model";
import { createFlowerClump, createThistle, createWildflower } from "./plants/field-flowers";
import {
  createClover,
  createDryTuft,
  createFieldWeed,
  createSavannaGrass,
  createSeedGrass,
  createShortGrass,
  createTallGrass,
  createUnderstoryPlant
} from "./plants/field-grasses";
import { createFern, getUnderstoryFernShape } from "./plants/forest-plants";
import { createLibrarySapling } from "./plants/library-sapling";
import {
  createLibraryBerryBush,
  createLibraryBroadleafShrub,
  createLibraryFieldShrub,
  createLibraryRiverShrub,
  createLibraryWillowShrub,
  createWoodyShrubVariant
} from "./plants/library-shrubs";
import { createMushrooms } from "./plants/mushrooms";
import { createWorldFern } from "./plants/pack-plants";
import { createReeds, createSedge } from "./plants/riverbank-plants";
import { createCoverHerb, createWorldHerb, createWorldTaro } from "./plants/rosette-plants";
import { createSparseSwampTree } from "./plants/swamp-tree";
import { createWaterLily } from "./plants/water-lily";
import { COVER, getVariantCount, PROP_KIND_COUNT } from "./prop-mesh-layout";
import { propMeshRandom, treeModelSeed } from "./prop-mesh-seed";
import { createSeashell } from "./shells/bivalve-shells";
import { createOpenShell } from "./shells/open-shells";
import { createSeaStar } from "./shells/sea-star";
import { createSeaSnailShell, createSnailShell } from "./shells/spiral-shells";

export { COVER, getMeshId, getMeshKind, getMeshVariant, getVariantCount,GRASS_KIND, PROP_MESH_COUNT } from "./prop-mesh-layout";

/** Trees come from the procedural species models (variant = growth stage). */
const tree = (kind: number) => (random: Random, variant: number) =>
  createIslandTreePropMesh(kind, variant, treeModelSeed(random));

/** Understory pieces are planted by the grass density, so keep them much smaller than a world shrub. */
const scaleUnderstory = (mesh: PropMesh, scale: number) => {
  for (let index = 0; index < mesh.positions.length; index += 1)
    mesh.positions[index] = mesh.positions[index]! * scale;
  mesh.height *= scale;
  mesh.radius *= scale;
  if (mesh.contactRadius !== undefined) mesh.contactRadius *= scale;
  return mesh;
};

/** Biome grass whose field model is the authored grass mesh (savanna's field model is procedural). */
const AUTHORED_FIELD_GRASS: ReadonlySet<number> = new Set([COVER.forestGrass, COVER.jungleGrass]);

/** Whether a cover kind's first field model is the authored grass mesh (its hero mesh is the same model). */
export const hasAuthoredGrassModel = (kind: number) => AUTHORED_FIELD_GRASS.has(kind);

/** Jungle cover mixes the authored broad grass with broadleaf herb clumps and small ferns. */
const createJungleCover = (random: Random, variant: number) => {
  if (variant < 4) return createBiomeGrassMesh(COVER.jungleGrass, variant);
  if (variant < 6) return createCoverHerb(random, variant - 4);
  return scaleUnderstory(createFern(random, variant, getUnderstoryFernShape(variant)), 0.42);
};

/** Forest cover mixes shade grass with small ferns and low broadleaf understory. */
const createForestCover = (random: Random, variant: number) => {
  if (variant < 4) return createBiomeGrassMesh(COVER.forestGrass, variant);
  if (variant < 6) return scaleUnderstory(createFern(random, variant, getUnderstoryFernShape(variant)), 0.38);
  return createUnderstoryPlant(random, variant);
};

const RECIPES: Record<number, (random: Random, variant: number) => PropMesh> = {
  [ADVENTURE_PROP.cactus]: createCactus,
  [ADVENTURE_PROP.sparseOak]: (random, variant) => createSparseSwampTree(PROP.broadleafTree, variant,
    Math.floor(random() * 1_000_000)),
  [ADVENTURE_PROP.sparseBirch]: (random, variant) => createSparseSwampTree(PROP.birchTree, variant,
    Math.floor(random() * 1_000_000)),
  [PROP.broadleafTree]: tree(PROP.broadleafTree),
  [PROP.coniferTree]: tree(PROP.coniferTree),
  [PROP.palmTree]: tree(PROP.palmTree),
  [PROP.birchTree]: tree(PROP.birchTree),
  [PROP.cedarTree]: tree(PROP.cedarTree),
  [PROP.walnutTree]: tree(PROP.walnutTree),
  [PROP.mahoganyTree]: tree(PROP.mahoganyTree),
  [PROP.hardwoodTree]: tree(PROP.hardwoodTree),
  [PROP.bush]: createWoodyShrubVariant,
  /** Meadow rocks are drawn by the rock layer (rocks/meadow-stones.ts): no prop mesh. */
  [PROP.smallRock]: () => new MeshBuilder().finish(),
  [PROP.largeRock]: () => new MeshBuilder().finish(),
  [PROP.pebbles]: () => new MeshBuilder().finish(),
  [PROP.flowers]: createFlowerClump,
  [PROP.mushrooms]: createMushrooms,
  [PROP.reeds]: createReeds,
  [PROP.cattail]: createCattail,
  [PROP.riverShrub]: createLibraryRiverShrub,
  [PROP.willowShrub]: createLibraryWillowShrub,
  [PROP.sedge]: createSedge,
  [PROP.berryBush]: createLibraryBerryBush,
  [PROP.fern]: createWorldFern,
  [PROP.taro]: createWorldTaro,
  [PROP.broadleafHerb]: createWorldHerb,
  [PROP.sapling]: createLibrarySapling,
  [PROP.broadleafShrub]: createLibraryBroadleafShrub,
  [PROP.fieldShrub]: createLibraryFieldShrub,
  [PROP.waterLily]: createWaterLily,
  [COVER.forestGrass]: createForestCover,
  [COVER.jungleGrass]: createJungleCover,
  [COVER.savannaGrass]: createSavannaGrass,
  [COVER.shortGrass]: createShortGrass,
  [COVER.tallGrass]: createTallGrass,
  [COVER.dryTuft]: createDryTuft,
  [COVER.seedGrass]: createSeedGrass,
  [COVER.clover]: createClover,
  [COVER.fieldWeed]: createFieldWeed,
  [COVER.yellowFlower]: createWildflower("yellow"),
  [COVER.whiteFlower]: createWildflower("white"),
  [COVER.pinkFlower]: createWildflower("pink"),
  [COVER.thistle]: createThistle,
  [COVER.seashell]: createSeashell,
  [COVER.snailShell]: createSnailShell,
  [COVER.seaStar]: createSeaStar,
  [COVER.seaSnailShell]: createSeaSnailShell,
  [COVER.openShell]: createOpenShell
};

/** Kind names (load profile). */
const KIND_NAMES = Object.fromEntries(
  Object.entries({ ...PROP, ...COVER, ...ADVENTURE_PROP }).map(([name, kind]) => [kind, name])
);

/** One prop mesh (kind, variant) of the set `seed` makes. Deterministic. */
export const createPropMesh = (seed: number, kind: number, variant: number) =>
  RECIPES[kind]!(propMeshRandom(seed, kind, variant), variant);

/** Every prop mesh, indexed by getMeshId(kind, variant). Deterministic. */
export const createPropMeshes = (seed: number): PropMesh[] => {
  const meshes: PropMesh[] = [];
  for (let kind = 0; kind < PROP_KIND_COUNT; kind += 1) {
    profileStep(`prop meshes ${KIND_NAMES[kind]} x${getVariantCount(kind)}`, () => {
      for (let variant = 0; variant < getVariantCount(kind); variant += 1) {
        meshes.push(createPropMesh(seed, kind, variant));
      }
    });
  }
  return meshes;
};
