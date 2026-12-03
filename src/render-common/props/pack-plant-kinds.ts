import { PROP } from "../../shared/world/world-data";
import type { PropMesh } from "./mesh-builder";

/**
 * Prop kinds whose meshes sample the plant atlas (the pack fern, pack-plant-model.ts, and leaf
 * library plants, library-shrub-builder.ts and rosette-plants.ts) instead of the painted foliage atlas: their materials bind
 * that atlas, the impostor bake its small CPU copy; where it fails to load they draw their
 * untextured stand-in.
 */
const PACK_PLANT_KINDS: ReadonlySet<number> = new Set([PROP.berryBush, PROP.broadleafHerb,
  PROP.broadleafShrub, PROP.bush, PROP.fern, PROP.fieldShrub, PROP.riverShrub, PROP.sapling, PROP.taro,
  PROP.willowShrub]);

/** Shrubs that Minimal draws as their light 3D level instead of a baked sprite (render-only). */
const LOD_SHRUB_KINDS: ReadonlySet<number> = new Set([PROP.berryBush, PROP.broadleafShrub, PROP.bush,
  PROP.fieldShrub, PROP.riverShrub, PROP.willowShrub]);

/** LOD shrubs: Minimal thins them (prop-instances.ts) and draws their lean level. */
export const isLodShrubKind = (kind: number) => LOD_SHRUB_KINDS.has(kind);

/**
 * Plants Minimal draws in 3D (their lean level) instead of a baked sprite: the LOD shrubs and the
 * saplings (a visible gameplay growth stage: drawn lean, never thinned).
 */
const MINIMAL_3D_KINDS: ReadonlySet<number> = new Set([...LOD_SHRUB_KINDS, PROP.sapling]);

export const isMinimal3dKind = (kind: number) => MINIMAL_3D_KINDS.has(kind);

/** Woody shrub variants: the leaf library shrubs first, then the kept procedural shrubs (1 in 3). */
export const LIBRARY_SHRUB_VARIANT_COUNT = 4;
export const WOODY_SHRUB_VARIANT_COUNT = 6;

/** Pack fern variants (one per fern of the pack, pack-plants.glb `fern-0..3`). */
export const PACK_FERN_VARIANT_COUNT = 4;

/** Leaf builder taro variants (rosette-plants.ts: two tall clumps and a low, dense one). */
export const TARO_VARIANT_COUNT = 3;

/** Leaf builder broadleaf herb variants (rosette-plants.ts: a tall and a low clump). */
export const HERB_VARIANT_COUNT = 2;

export const isPackPlantKind = (kind: number) => PACK_PLANT_KINDS.has(kind);

/**
 * The mesh as drawn without the pack atlas: only its untextured stand-in triangles, no detail
 * levels (they would reach the textured triangles). Other meshes are returned unchanged.
 */
export const withoutPackTexture = (mesh: PropMesh): PropMesh => {
  if (!mesh.untexturedIndices) return mesh;
  return {
    ...mesh,
    coreIndexCount: undefined,
    indices: mesh.untexturedIndices,
    lodLeanIndices: undefined,
    lodMinimalIndices: undefined
  };
};

/** Minimal: the LOD shrubs draw their lean level in place of the light level. */
export const withLeanShrubLevel = (mesh: PropMesh): PropMesh =>
  mesh.lodLeanIndices ? { ...mesh, lodMinimalIndices: mesh.lodLeanIndices } : mesh;

/**
 * The level an impostor sprite bakes: for the LOD shrubs their light level (the one the zoomed-out
 * 3D view hands over from), for the other pack plants the full textured mesh (its sprite then
 * matches the 3D plant's fullness; the bake cost does not depend on triangles). Other meshes are
 * returned unchanged.
 */
export const toPlantSpriteSource = (mesh: PropMesh, kind: number): PropMesh => {
  const light = isLodShrubKind(kind) ? mesh.lodMinimalIndices : undefined;
  if (!mesh.untexturedIndices && !light) return mesh;
  return { ...mesh, coreIndexCount: undefined, indices: light ?? mesh.indices, lodMinimalIndices: undefined };
};
