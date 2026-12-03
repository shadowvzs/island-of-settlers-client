import { type IUniform, NoColorSpace, type Texture } from "three";
import type { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

import { isPackPlantKind } from "../../../render-common/props/pack-plant-kinds";
import { createSeasonalPropMaterials } from "../seasonal-prop-materials";

/**
 * GPU side of the plant atlas (assets/textures/plants, TOOL-2 KTX2: the leaf library with the pack
 * plant atlas in its lower left; leaf-library.ts, pack-plant-model.ts): the albedo (display colour
 * with the leaf alpha) and the leaf normal map, on every preset (Minimal loads the 1024² tier). The
 * untextured stand-ins remain for impostor bakes and a failed load. Both are sampled raw, like the
 * painted foliage atlas they stand in for.
 */
export interface PackPlantAtlas {
  albedo: Texture;
  dispose: () => void;
  normal: Texture;
}

/** Atlas tier: the 2048² plant atlas (High presets) or its 1024² copy (Minimal). */
export type PlantAtlasTier = "atlas" | "high";

const textureUrl = (map: "albedo" | "normal", tier: PlantAtlasTier) =>
  tier === "atlas"
    ? new URL(`../../../../assets/textures/plants/plant-atlas-${map}.atlas.ktx2`, import.meta.url).href
    : new URL(`../../../../assets/textures/plants/plant-atlas-${map}.high.ktx2`, import.meta.url).href;

const prepare = (texture: Texture, anisotropy: number) => {
  texture.colorSpace = NoColorSpace;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return texture;
};

export const loadPackPlantAtlas = async (loader: KTX2Loader, anisotropy: number,
  tier: PlantAtlasTier = "atlas"): Promise<PackPlantAtlas> => {
  const [albedo, normal] = await Promise.all([
    loader.loadAsync(textureUrl("albedo", tier)),
    loader.loadAsync(textureUrl("normal", tier))
  ]);
  return {
    albedo: prepare(albedo, anisotropy),
    dispose: () => {
      albedo.dispose();
      normal.dispose();
    },
    normal: prepare(normal, anisotropy)
  };
};

/** Vegetation uniforms with the pack atlas in place of the painted foliage atlas (shared otherwise). */
export const createPackPlantUniforms = (uniforms: Record<string, IUniform>, atlas: PackPlantAtlas) => ({
  ...uniforms,
  uLeafAtlas: { value: atlas.albedo },
  uLeafNormals: { value: atlas.normal }
});

/**
 * Vegetation prop materials per kind: the pack plant kinds get their own (same programs, the pack
 * atlas bound) where the atlas is loaded; every other kind, and every kind without it, the plain ones.
 */
export const createPackAwarePropMaterials = (uniforms: Record<string, IUniform>, atlas: PackPlantAtlas | null,
  choppable = false) => {
  const plain = createSeasonalPropMaterials(uniforms, choppable);
  const packUniforms = atlas ? createPackPlantUniforms(uniforms, atlas) : null;
  const pack = packUniforms ? createSeasonalPropMaterials(packUniforms, choppable) : null;
  const forKind = (kind: number) => (pack && isPackPlantKind(kind) ? pack : plain).forKind(kind);
  return { forKind, packUniforms };
};
