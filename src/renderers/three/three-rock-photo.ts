import { NoColorSpace, RepeatWrapping, type Texture } from "three";
import type { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

import rockMaterials from "../../../assets/textures/rocks/rock-materials.json";
import type { PhotoRockType } from "../../shared/world/rock-formations";

/**
 * GPU textures of the selectable photo rock materials (plan v2, Q19): loaded lazily, only the materials a map
 * actually uses, at the quality tier of the preset (High 1024², Minimal 512²: sharp up close too; KTX2 / Basis).
 */
export interface RockPhotoTextures {
  albedo: Texture;
  /** World units per texture repeat. */
  scale: number;
  surface: Texture;
}

export type RockPhotoTier = "high" | "minimal";

const textureUrl = (id: string, map: "albedo" | "surface", tier: RockPhotoTier) =>
  new URL(`../../../assets/textures/rocks/${id}-${map}.${tier}.ktx2`, import.meta.url).href;

/** Both maps are sampled raw: the rock shader works in display colour (as the island lights), no sRGB decode. */
const prepare = (texture: Texture, anisotropy: number) => {
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.colorSpace = NoColorSpace;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
};

export const createRockPhotoLibrary = (loader: KTX2Loader, tier: RockPhotoTier, anisotropy: number) => {
  const loaded = new Map<PhotoRockType, Promise<RockPhotoTextures>>();
  const load = (id: PhotoRockType): Promise<RockPhotoTextures> => {
    const cached = loaded.get(id);
    if (cached) return cached;
    const entry = rockMaterials.materials.find((material) => material.id === id);
    if (!entry) return Promise.reject(new Error(`Unknown rock material ${id}`));
    const pending = Promise.all([
      loader.loadAsync(textureUrl(id, "albedo", tier)),
      loader.loadAsync(textureUrl(id, "surface", tier))
    ]).then(([albedo, surface]) => ({
      albedo: prepare(albedo, anisotropy),
      scale: entry.scale,
      surface: prepare(surface, anisotropy)
    }));
    loaded.set(id, pending);
    return pending;
  };
  const dispose = () => {
    loaded.forEach((pending) => void pending.then(({ albedo, surface }) => {
      albedo.dispose();
      surface.dispose();
    }));
    loaded.clear();
  };
  return { dispose, load };
};

export type RockPhotoLibrary = ReturnType<typeof createRockPhotoLibrary>;
