import { PROP } from "../../shared/world/world-data";
import type { PropMesh } from "./mesh-builder";

/**
 * Prop kinds whose High meshes sample the plant atlas (pack plants, pack-plant-model.ts, and leaf
 * library plants, library-shrubs.ts) instead of the painted foliage atlas: their materials bind that atlas, and where it is not loaded (Minimal) or
 * cannot be sampled (impostor bake) they draw their untextured stand-in.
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
