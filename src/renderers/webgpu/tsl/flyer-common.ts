import type { IUniform } from "three";
import {
  cameraProjectionMatrix, cameraViewMatrix, dot, float, floor, max, mix, mod, screenCoordinate, smoothstep, texture,
  vec4
} from "three/tsl";
import type { Material, Texture } from "three/webgpu";

import { createFogNodes } from "./fog";
import { createLiveFogSampler } from "./live-fog";
import { createSceneLight } from "./scene-light";
import { bindScalar, bindVector, createUniformBindings, type UniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** Which instanced fauna draw a RawShaderMaterial belongs to (tagged by its WebGL module). */
export type FaunaKind = "bird" | "bird-depth" | "butterfly" | "butterfly-depth" | "critter" | "critter-depth";

export const faunaKindOf = (material: Material): FaunaKind | undefined =>
  (material as { userData?: { wgFauna?: FaunaKind } }).userData?.wgFauna;

export const isFaunaDepthKind = (kind: FaunaKind | undefined) => kind !== undefined && kind.endsWith("-depth");

/** DITHER_GLSL `isDitheredOut`: the 4x4 screen-door fade (no blending or sorting). */
export const isDitheredOut = (fade: TslNode): TslNode => {
  const cell = mod(floor(screenCoordinate.xy), 4) as TslNode;
  return fade.lessThan(cell.x.mul(4).add(cell.y).add(0.5).div(16)) as TslNode;
};

/** FLYER_ATLAS_GLSL `sampleFlyerAtlas`: untextured vertices (uv < 0) are white. */
export const sampleFlyerAtlas = (atlas: Texture, uv: TslNode): TslNode =>
  uv.x.lessThan(0).select(vec4(1), texture(atlas, uv)) as TslNode;

/** The clip position of a world point; `hidden` folds the vertex away (GLSL `vec4(2, 2, 2, 1)`). */
export const clipOrHidden = (world: TslNode, hidden: TslNode): TslNode =>
  hidden.select(vec4(2, 2, 2, 1), cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(world, 1))) as TslNode;

/** The scene light, fog and prop shading the fauna share (PROP_SHADING_GLSL). */
export const createFaunaScene = (label: string, sourceMaterial: Material) => {
  const uniforms = (sourceMaterial as { uniforms?: Record<string, IUniform> }).uniforms;
  const noiseTexture = uniforms?.uNoiseTexture?.value as Texture | undefined;
  if (!uniforms || !noiseTexture) return null;
  const bindings: UniformBindings = createUniformBindings(label, uniforms);
  const scene = createSceneLight(bindings, sourceMaterial, noiseTexture);
  const liveFog = createLiveFogSampler(bindings);
  const fog = createFogNodes({ fbm3: scene.fbm3, liveFog, noiseTexture });
  const worldSize = bindVector(bindings, "uWorldSize", 2) as TslNode;
  const viewDirection = bindVector(bindings, "uViewDirection", 3) as TslNode;
  const explorationFog = bindScalar(bindings, "uExplorationFog") as TslNode;
  const fogOfWarLit = bindScalar(bindings, "uFogOfWarLit") as TslNode;
  const fogColor = bindVector(bindings, "uFogColor", 3) as TslNode;
  /** GLSL `getBackLightWeight`: the leaf back-light fades to 30 % near the horizon. */
  const backLightWeight = mix(0.3, 1, smoothstep(0.15, 0.5, scene.sun.y)) as TslNode;
  /** GLSL `lightProp`: ground light plus a little translucency on faces turned from the sun. */
  const lightProp = (albedo: TslNode, normal: TslNode, sunVisibility: TslNode, xz: TslNode): TslNode => {
    const back = max(dot(normal.negate(), scene.sun), 0).mul(sunVisibility).mul(0.18).mul(backLightWeight);
    return scene.lighting.lightSurface(albedo, normal, sunVisibility, float(1), xz)
      .add(albedo.mul(scene.sunColor).mul(back)) as TslNode;
  };
  const applyFogOfWar = (color: TslNode, visibility: TslNode, xz: TslNode): TslNode =>
    fog.applyFogOfWar(color, visibility, xz, worldSize, scene.time, explorationFog, fogOfWarLit, fogColor,
      scene.rain, viewDirection, scene.sun, scene.sunColor) as TslNode;
  return {
    applyFogOfWar,
    backLightWeight,
    bindings,
    fogVisibilityFade: (visibility: TslNode) => fog.fogVisibilityFade(visibility) as TslNode,
    lightProp,
    liveFog,
    mapInterior: (xz: TslNode) => fog.getMapInterior(xz, worldSize) as TslNode,
    scene,
    uniforms
  };
};

export type FaunaScene = NonNullable<ReturnType<typeof createFaunaScene>>;
