import { PROP } from "../../shared/world/world-data";
import type { PropMesh } from "./mesh-builder";

/**
 * Prop kinds whose meshes sample the plant atlas (pack plants, pack-plant-model.ts, and leaf
 * library plants, library-shrubs.ts) instead of the painted foliage atlas: their materials bind
 * that atlas, the impostor bake its small CPU copy; where it fails to load they draw their
 * untextured stand-in.
 */
const PACK_PLANT_KINDS: ReadonlySet<number> = new Set([PROP.broadleafHerb, PROP.bush, PROP.fern, PROP.taro]);

/** Shrubs that Minimal draws as their light 3D level instead of a baked sprite (render-only). */
const LOD_SHRUB_KINDS: ReadonlySet<number> = new Set([PROP.bush]);

/** Share of those shrubs Minimal draws: render-only thinning, world data and clearance unchanged. */
export const LOD_SHRUB_KEEP = 0.55;

export const isLodShrubKind = (kind: number) => LOD_SHRUB_KINDS.has(kind);

/** Deterministic per world prop (integer hash of its index): the same shrubs show on every load. */
export const keepsLodShrub = (sourceIndex: number) => {
  let hash = Math.imul(sourceIndex ^ (sourceIndex >>> 16), 0x45d9f3b);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 0x100000000 < LOD_SHRUB_KEEP;
};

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

/**
 * The level an impostor sprite bakes with the plant atlas: the full textured mesh (its sprite then
 * matches the 3D plant's fullness; the bake cost does not depend on triangles). Meshes without a
 * stand-in are returned unchanged.
 */
export const toPlantSpriteSource = (mesh: PropMesh): PropMesh => {
  if (!mesh.untexturedIndices) return mesh;
  return { ...mesh, coreIndexCount: undefined, lodMinimalIndices: undefined };
};
