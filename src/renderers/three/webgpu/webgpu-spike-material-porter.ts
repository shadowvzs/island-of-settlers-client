import type { BufferGeometry, Material, Object3D, Scene, Texture } from "three/webgpu";
import { createTslAnimalContactMaterial, isAnimalContactMaterial } from "../../webgpu/tsl/animal-contact";
import { animalPassOf, createTslAnimalMaterial } from "../../webgpu/tsl/animals";
import { burnTagOf, createTslBurnMaterial } from "../../webgpu/tsl/building-burn";
import {
  buildingBarKindOf, createTslBuildingBarMaterial, createTslHoverHullMaterial, hoverHullInflationOf
} from "../../webgpu/tsl/building-overlays";
import { createTslContactShadowMaterial, isContactShadowMaterial } from "../../webgpu/tsl/contact-shadow";
import { createTslFaunaMaterial } from "../../webgpu/tsl/fauna";
import {
  createTslFishMaterial, createTslSeabedShadowMaterial, isFishMaterial, isSeabedShadowMaterial
} from "../../webgpu/tsl/fish-schools";
import { createTslGrassRingMaterial, isGrassRingMaterial } from "../../webgpu/tsl/grass-ring";
import { createTslIceFloeMaterial, iceFloePassOf } from "../../webgpu/tsl/ice-floes";
import { createTslImpostorMaterial, isImpostorMaterial } from "../../webgpu/tsl/impostor";
import { createTslLeafParticleMaterial, isLeafParticleMaterial } from "../../webgpu/tsl/leaf-particles";
import { rememberObjectSource } from "../../webgpu/tsl/object-source";
import {
  excludeFromSceneAmbientOcclusion, keepSceneDepthCopy, storeSceneDisplay
} from "../../webgpu/tsl/post/scene-target";
import { packPropGeometry, readsPackedProps } from "../../webgpu/tsl/prop-instance";
import { createTslPropMaterial, isPropMaterial } from "../../webgpu/tsl/props";
import { createTslRainMaterial, isRainMaterial } from "../../webgpu/tsl/rain";
import { createTslRegionGlintMaterial, isRegionGlintMaterial } from "../../webgpu/tsl/region-glint";
import { createTslRippleMaterial, isRippleMaterial } from "../../webgpu/tsl/ripples";
import { createTslRoadMaterial, isRoadMaterial } from "../../webgpu/tsl/road";
import { createTslRockMaterial, isRockMaterial } from "../../webgpu/tsl/rock";
import { createTslSettlementExtraMaterial, settlementExtraOf } from "../../webgpu/tsl/settlement-extras";
import { createTslShipWakeMaterial, isShipWakeMaterial } from "../../webgpu/tsl/ship-wake";
import { createTslExplorationSkyMaterial, isExplorationSkyMaterial } from "../../webgpu/tsl/sky/exploration-sky";
import { createTslIsoSkyMaterial, isIsoSkyMaterial } from "../../webgpu/tsl/sky/iso-sky";
import { createTslTerrainMaterial } from "../../webgpu/tsl/terrain";
import { createTslTerritoryMarkerMaterial, isTerritoryMarkerMaterial } from "../../webgpu/tsl/territory-marker";
import { createTslTreeViewMaterial, isTreeViewMaterial } from "../../webgpu/tsl/tree-views";
import { createTslWaterMaterial, type WaterPassInputs } from "../../webgpu/tsl/water";
import { createTslWaterWeedMaterial, isWaterWeedMaterial } from "../../webgpu/tsl/water-weeds";
import { createTslWaterfallSheetMaterial, isWaterfallSheetMaterial } from "../../webgpu/tsl/waterfalls";
import { createTslWhaleWaterMaterial, whaleWaterLayerOf } from "../../webgpu/tsl/whale-water";
import { createTslWhaleMaterial, whalePassOf } from "../../webgpu/tsl/whales";
import { isAoExcluded } from "../ambient-occlusion-exclusion";
import { spikeCategoryOf } from "./spike-categories";
import {
  copySourceTexture, type CopyTexture, retainedPixelsOf, STAND_IN_MAP_KEYS, syncStandInMaps, textureOf
} from "./stand-in-map";

type TslNode = any; // TSL's generated types do not model the proxied node methods.
type CreateStandIn = (
  source: Material, object: Object3D, usedTextures: boolean, copyTexture: CopyTexture, sunVisibility: TslNode | null
) => Material;
type PostUniforms = Record<string, import("three").IUniform>;

interface MaterialPortingDeps {
  createStandIn: CreateStandIn;
  hasPostUniforms: () => boolean;
  setPostUniforms: (uniforms: PostUniforms) => void;
  sunVisibility: () => TslNode | null;
  waterInputs: WaterPassInputs;
}

const isNodeMaterial = (material: Material) => (material as { isNodeMaterial?: boolean }).isNodeMaterial === true;

/**
 * C-3 material porting: one TSL port per source material, one texture copy and stand-in per object/material,
 * and the scene traversal that swaps them. The caller keeps its renderer and draw loop.
 */
export const createMaterialPorting = (deps: MaterialPortingDeps) => {
  const standIns = new Map<string, Material>();
  const overrideStandIns = new Map<Material, Material>();
  const standInSources = new Map<Material, Material>();
  const copiedTextures = new Set<Texture>();
  const textureCopies = new Map<Texture, Texture>();
  const portedMaterials = new Map<Material, Material | null>();
  const portedSync = new Set<() => void>();
  const materialTypes = new Map<string, number>();

  /** C-3/G-W7: one copy per source texture; the owner town shares far fewer atlases than materials. */
  const copyTextureOnce: CopyTexture = texture => {
    if (texture == null) return undefined;
    const cached = textureCopies.get(texture);
    if (cached !== undefined) return cached;
    const copy = copySourceTexture(texture);
    if (copy !== undefined) {
      textureCopies.set(texture, copy);
      copiedTextures.add(copy);
    }
    return copy;
  };

  /** One TSL port per source material; a port that cannot start falls back to the stand-in. */
  const portMaterial = (source: Material, kind: string, create: (material: Material) => Material | null) => {
    if (portedMaterials.has(source)) return portedMaterials.get(source) ?? undefined;
    try {
      const material = create(source);
      portedMaterials.set(source, material);
      if (material === null) return undefined;
      const uniforms = (source as { uniforms?: PostUniforms }).uniforms;
      if (!deps.hasPostUniforms() && uniforms?.uColorToneMapper !== undefined &&
        uniforms.uDaylight !== undefined && uniforms.uSunDirection !== undefined)
        deps.setPostUniforms(uniforms);
      const sync = material.userData.syncUniforms;
      if (typeof sync === "function") portedSync.add(sync as () => void);
      materialTypes.set(kind, (materialTypes.get(kind) ?? 0) + 1);
      return material;
    } catch (error) {
      console.warn(`[${kind}] TSL material could not start; using the stand-in`, error);
      portedMaterials.set(source, null);
      return undefined;
    }
  };

  const portOf = (source: Material, category: string) => {
    if (isContactShadowMaterial(source))
      return portMaterial(source, "wg4:contact-shadow", createTslContactShadowMaterial);
    if (isGrassRingMaterial(source))
      return portMaterial(source, "wg:grass-ring", createTslGrassRingMaterial);
    if (isExplorationSkyMaterial(source))
      return portMaterial(source, "wg:sky", createTslExplorationSkyMaterial);
    if (isIsoSkyMaterial(source))
      return portMaterial(source, "wg:iso-sky", createTslIsoSkyMaterial);
    if (isTerritoryMarkerMaterial(source))
      return portMaterial(source, "wg4:territory-marker", createTslTerritoryMarkerMaterial);
    if (isRoadMaterial(source))
      return portMaterial(source, "wg4:road", material =>
        createTslRoadMaterial(material, copyTextureOnce, deps.sunVisibility()));
    if (isPropMaterial(source)) return portMaterial(source, "wg:prop", createTslPropMaterial);
    if (isImpostorMaterial(source)) return portMaterial(source, "wg:impostor", createTslImpostorMaterial);
    if (isRockMaterial(source)) return portMaterial(source, "wg:rock", createTslRockMaterial);
    if (isShipWakeMaterial(source)) return portMaterial(source, "wg5:ship-wake", createTslShipWakeMaterial);
    if (isFishMaterial(source)) return portMaterial(source, "wg6:fish", createTslFishMaterial);
    if (isSeabedShadowMaterial(source)) return portMaterial(source, "wg6:seabed-shadow", createTslSeabedShadowMaterial);
    if (isWaterWeedMaterial(source)) return portMaterial(source, "wg6:water-weeds", createTslWaterWeedMaterial);
    if (animalPassOf(source) !== undefined) return portMaterial(source, "wg6:animal", createTslAnimalMaterial);
    if (isAnimalContactMaterial(source))
      return portMaterial(source, "wg6:animal-contact", createTslAnimalContactMaterial);
    if (whalePassOf(source) === "main") return portMaterial(source, "wg6:whale", createTslWhaleMaterial);
    if (whaleWaterLayerOf(source) !== undefined)
      return portMaterial(source, "wg6:whale-water", createTslWhaleWaterMaterial);
    if (isRippleMaterial(source)) return portMaterial(source, "wg6:ripples", createTslRippleMaterial);
    if (isRainMaterial(source)) return portMaterial(source, "wg6:rain", createTslRainMaterial);
    if (isTreeViewMaterial(source)) return portMaterial(source, "wg6:tree-views", createTslTreeViewMaterial);
    if (iceFloePassOf(source) === "main") return portMaterial(source, "wg6:ice-floe", createTslIceFloeMaterial);
    if (burnTagOf(source) !== undefined) return portMaterial(source, "wg6:burn", createTslBurnMaterial);
    if (settlementExtraOf(source) !== undefined)
      return portMaterial(source, "wg6:settlement-extra", createTslSettlementExtraMaterial);
    if (isRegionGlintMaterial(source)) return portMaterial(source, "wg6:region-glint", createTslRegionGlintMaterial);
    if (isLeafParticleMaterial(source))
      return portMaterial(source, "wg6:leaf-particles", createTslLeafParticleMaterial);
    if (isWaterfallSheetMaterial(source)) return portMaterial(source, "wg6:waterfall", createTslWaterfallSheetMaterial);
    if (buildingBarKindOf(source) !== undefined)
      return portMaterial(source, "wg6:building-bar", createTslBuildingBarMaterial);
    if (hoverHullInflationOf(source) !== undefined)
      return portMaterial(source, "wg6:building-hover", createTslHoverHullMaterial);
    const fauna = createTslFaunaMaterial(source);
    if (fauna !== undefined) return portMaterial(source, "wg6:fauna", () => fauna);
    if (category === "terrain") return portMaterial(source, "wg2:terrain", createTslTerrainMaterial);
    if (category === "water")
      return portMaterial(source, "wg3:water", material => createTslWaterMaterial(material, deps.waterInputs));
    return undefined;
  };

  /** Swaps an object's non-node materials for their TSL port or stand-in (kept for later frames). */
  const replaceObjectMaterials = (object: Object3D) => {
    const material = (object as { material?: Material | Material[] }).material;
    if (material === undefined) return;
    const replace = (source: Material) => {
      if (isNodeMaterial(source)) return source;
      const category = spikeCategoryOf(object);
      const ported = portOf(source, category);
      if (ported !== undefined) return ported;
      const key = `${source.uuid}:${category}:${object.type}`;
      const cached = standIns.get(key);
      if (cached !== undefined) {
        syncStandInMaps(cached, source, copyTextureOnce);
        return cached;
      }
      const standIn = deps.createStandIn(source, object, false, copyTextureOnce, deps.sunVisibility());
      standInSources.set(standIn, source);
      const sync = standIn.userData.syncUniforms;
      if (typeof sync === "function") portedSync.add(sync as () => void);
      standIns.set(key, standIn);
      for (const key of STAND_IN_MAP_KEYS) {
        const copied = textureOf(standIn, key);
        if (copied?.userData.wg0Copied === true) copiedTextures.add(copied);
      }
      materialTypes.set(source.type, (materialTypes.get(source.type) ?? 0) + 1);
      const surface = (object.userData as { buildingSurface?: unknown }).buildingSurface;
      if (typeof surface === "string" && retainedPixelsOf(textureOf(source, "map")) !== undefined)
        materialTypes.set("wg0:building-texture", (materialTypes.get("wg0:building-texture") ?? 0) + 1);
      return standIn;
    };
    const keep = (source: Material) => {
      const replaced = replace(source);
      keepSceneDepthCopy(replaced);
      storeSceneDisplay(replaced);
      if (replaced !== source && isAoExcluded(source)) excludeFromSceneAmbientOcclusion(replaced);
      if (replaced !== source && !Array.isArray(material)) rememberObjectSource(object, source);
      // A shared prop build reads packed attributes by name: pack here too, so compiles and prewarms that skip
      // the draw hook build the same vertex layout (native WebGPU rejected the missing slots).
      const geometry = (object as { geometry?: BufferGeometry }).geometry;
      if (geometry !== undefined && readsPackedProps(replaced)) packPropGeometry(geometry);
      return replaced;
    };
    (object as unknown as { material: Material | Material[] }).material = Array.isArray(material)
      ? material.map(keep)
      : keep(material);
  };

  /** The node twin of a scene override (the placement preview's depth prepass material). */
  const overrideStandInFor = (override: Material, scene: Scene) => {
    const cached = overrideStandIns.get(override);
    if (cached !== undefined) return cached;
    const standIn = deps.createStandIn(override, scene, false, copyTextureOnce, null);
    overrideStandIns.set(override, standIn);
    standInSources.set(standIn, override);
    standIns.set(`override:${override.uuid}`, standIn);
    return standIn;
  };

  /** Material swaps for every object plus a scene-level override (shadow/placement passes). */
  const replaceSceneMaterials = (scene: Scene) => {
    scene.traverse(replaceObjectMaterials);
    const override = (scene as { overrideMaterial?: Material | null }).overrideMaterial;
    if (override != null && !isNodeMaterial(override))
      (scene as { overrideMaterial?: Material | null }).overrideMaterial = overrideStandInFor(override, scene);
  };

  return {
    copiedTextures, copyTextureOnce, materialTypes, overrideStandInFor, overrideStandIns, portedMaterials, portedSync,
    replaceObjectMaterials, replaceSceneMaterials, standInSources, standIns, textureCopies
  };
};

export type MaterialPorting = ReturnType<typeof createMaterialPorting>;
