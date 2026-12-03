import { PROP } from "../../shared/world/world-data";
import type { PropMesh } from "./mesh-builder";

/**
 * Prop kinds whose meshes sample the plant atlas (pack plants, pack-plant-model.ts, and leaf
 * library plants, library-shrubs.ts) instead of the painted foliage atlas: their materials bind
 * that atlas, the impostor bake its small CPU copy; where it fails to load they draw their
 * untextured stand-in.
 */
const PACK_PLANT_KINDS: ReadonlySet<number> = new Set([PROP.broadleafHerb, PROP.bush, PROP.fern, PROP.taro]);

/** Pack fern variants (one per fern of the pack, pack-plants.glb `fern-0..3`). */
export const PACK_FERN_VARIANT_COUNT = 4;

/** Pack taro variants (pack-plants.glb `taro-0..2`: two clumps and a young plant). */
export const PACK_TARO_VARIANT_COUNT = 3;

/** Pack broadleaf herb variants (pack-plants.glb `herb-0..1`). */
export const PACK_HERB_VARIANT_COUNT = 2;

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
    lodMinimalIndices: undefined
  };
};

/** Whether any of the triangles samples a leaf atlas (uv x above the NO_UV / bark range). */
const samplesAtlas = (mesh: PropMesh, indices: Uint16Array) =>
  indices.some((index) => mesh.uvs[index * 2]! > -0.5);

/**
 * The level an impostor sprite bakes with the plant atlas: the textured zoomed-out level where the
 * mesh has one (leaf library shrubs), otherwise the full textured mesh (its untextured Minimal
 * level would bake without leaves). Meshes without a stand-in are returned unchanged.
 */
export const toPlantSpriteSource = (mesh: PropMesh): PropMesh => {
  if (!mesh.untexturedIndices) return mesh;
  const lod = mesh.lodMinimalIndices;
  const indices = lod && samplesAtlas(mesh, lod) ? lod : mesh.indices;
  return { ...mesh, coreIndexCount: undefined, indices, lodMinimalIndices: undefined };
};
