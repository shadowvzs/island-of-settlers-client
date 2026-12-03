import { type IUniform, NoColorSpace, type Texture } from "three";
import type { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

import { isPackPlantKind } from "../../../render-common/props/pack-plant-kinds";
import { usesPlantAtlas } from "../../../render-common/props/prop-mesh-layout";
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

/** CPU copy of the plant atlas albedo (512², asset-tools build-leaf-library) for the sprite bake. */
export interface PlantBakePixels {
  pixels: Uint8Array;
  size: number;
}

const BAKE_COPY_URL = new URL("../../../../assets/textures/plants/plant-atlas-bake.png", import.meta.url).href;

/** Decodes the bake copy unpremultiplied (the bake reads raw colour under the leaf alpha). */
export const loadPlantBakePixels = async (): Promise<PlantBakePixels> => {
  const response = await fetch(BAKE_COPY_URL);
  if (!response.ok) throw new Error(`plant atlas bake copy: HTTP ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob(),
    { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const size = bitmap.width;
  const context = new OffscreenCanvas(size, size).getContext("2d")!;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data } = context.getImageData(0, 0, size, size);
  return { pixels: new Uint8Array(data.buffer), size };
};

/**
 * Back light through the pack plant kinds' leaves (shrubs, ferns, herbs, also the kept procedural
 * shrubs on the painted atlas): their dense, low crowns glowed lime against the sun at the trees'
 * full strength (1).
 */
const PLANT_LEAF_TRANSLUCENCY = 0.4;

/** Vegetation uniforms with the plant leaves' back light (shared otherwise). */
export const withPlantTranslucency = (uniforms: Record<string, IUniform>) => ({
  ...uniforms,
  uLeafTranslucency: { value: PLANT_LEAF_TRANSLUCENCY }
});

/** Vegetation uniforms with the pack atlas in place of the painted foliage atlas (shared otherwise). */
export const createPackPlantUniforms = (uniforms: Record<string, IUniform>, atlas: PackPlantAtlas) => ({
  ...withPlantTranslucency(uniforms),
  uLeafAtlas: { value: atlas.albedo },
  uLeafNormals: { value: atlas.normal }
});

/**
 * Vegetation prop materials per kind (and per mesh): the pack plant kinds' meshes sampling the plant
 * atlas get their own (same programs, the pack atlas bound) where the atlas is loaded; their other
 * meshes (the kept procedural shrubs, the stand-ins without the atlas) the painted atlas with the
 * plant back light; every other kind the plain ones. `leafShape` (High): the plant atlas leaves
 * shrink and regrow at their pivots through the seasons.
 */
export const createPackAwarePropMaterials = (uniforms: Record<string, IUniform>, atlas: PackPlantAtlas | null,
  choppable = false, leafShape = false) => {
  const plain = createSeasonalPropMaterials(uniforms, choppable);
  const plantPlain = createSeasonalPropMaterials(withPlantTranslucency(uniforms), choppable);
  const packUniforms = atlas ? createPackPlantUniforms(uniforms, atlas) : null;
  const pack = packUniforms ? createSeasonalPropMaterials(packUniforms, choppable, leafShape) : null;
  const forKind = (kind: number) => {
    if (!isPackPlantKind(kind)) return plain.forKind(kind);
    return (pack ?? plantPlain).forKind(kind);
  };
  const forMesh = (kind: number, meshId: number) => {
    if (!isPackPlantKind(kind)) return plain.forKind(kind);
    return (pack && usesPlantAtlas(meshId) ? pack : plantPlain).forKind(kind);
  };
  return { forKind, forMesh, packUniforms };
};
