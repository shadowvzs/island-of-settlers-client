import type { IUniform } from "three";
import {
  abs, attribute, clamp, dot, float, floor, length, max, min, mix, normalize, positionWorld, sin, smoothstep,
  step, texture, uniform, varying, vec2, vec3
} from "three/tsl";
import type { Material, Texture } from "three/webgpu";

import { MAP_EDGE_CELLS } from "../../../render-common/shaders/common-glsl";
import { MONSOON_RIPPLE, WATER_WAVE_TRAINS } from "../../../render-common/shaders/water-glsl";
import { createNoiseNodes } from "./noise";
import { bindScalar, bindTexture, bindVector, createUniformBindings } from "./uniform-bindings";
import { decodeTslWaterDepth } from "./water-depth";
import { createWaterMathNodes, dissolveFoam } from "./water-math";
import { createWaterSurfaceNodes } from "./water-surface";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

const WAVES = WATER_WAVE_TRAINS;

interface WaterSource {
  defines?: Record<string, unknown>;
  uniforms?: Record<string, IUniform>;
}

/**
 * The water surface nodes shared by the TSL water material and its screen-space reflection pass
 * (water-glsl.ts and three-materials.ts WATER_VERTEX_GLSL): the uniform bindings, the swell lift of
 * the vertex stage, the water field at the lifted point, wind ripples (rain rings, monsoon) and the
 * surf and river foam. One kit per water source: the twin's uniform sync keeps it current for both.
 * Null without the water field, noise or normal textures.
 */
export const createWaterKit = (sourceMaterial: Material) => {
  const source = sourceMaterial as WaterSource;
  const uniforms = source.uniforms;
  const waterField = uniforms?.uWaterField?.value as Texture | undefined;
  const noiseTexture = uniforms?.uNoiseTexture?.value as Texture | undefined;
  const waterNormals = uniforms?.uWaterNormals?.value as Texture | undefined;
  if (!uniforms || !waterField || !noiseTexture || !waterNormals) return null;
  const bindings = createUniformBindings("water", uniforms);
  const worldSize = bindVector(bindings, "uWorldSize", 2) as TslNode;
  const safeSize = max(worldSize, vec2(1)) as TslNode;
  const time = bindScalar(bindings, "uTime") as TslNode;
  const rain = bindScalar(bindings, "uRain") as TslNode;
  const highlight = bindScalar(bindings, "uHighlight") as TslNode;
  const liteFoam = source.defines?.WATER_FOAM_LITE !== undefined;
  const math = createWaterMathNodes({ highlight, shoreSwell: !liteFoam, time });
  const sun = bindVector(bindings, "uSunDirection", 3) as TslNode;
  const viewDirection = bindVector(bindings, "uViewDirection", 3) as TslNode;
  const cloudCover = bindScalar(bindings, "uCloudCover", 0) as TslNode;
  const season = bindVector(bindings, "uSeason", 4) as TslNode;
  const cloudDrift = bindVector(bindings, "uCloudDrift", 2) as TslNode;
  const normalsTexture = bindTexture(bindings, "uWaterNormals") as TslNode;
  const { fbm3, valueNoise } = createNoiseNodes(noiseTexture);
  const orthographic = uniform(0).onRenderUpdate(({ camera }) =>
    ((camera as { isOrthographicCamera?: boolean } | null)?.isOrthographicCamera ? 1 : 0)) as TslNode;
  const { cloudShadow, foamLace } = createWaterSurfaceNodes({ cloudCover, cloudDrift, fbm3, sun, time, valueNoise });

  const shoreFoam = (xz: TslNode, coast: TslNode, depth: TslNode, sea: TslNode): TslNode => {
    const age = math.surfAge(xz, coast) as TslNode;
    const lace = foamLace(xz) as TslNode;
    const sections = math.surfSections(xz) as TslNode;
    const surfZone = smoothstep(-6.0, -2.0, coast).mul(float(1).sub(smoothstep(-1.0, -0.15, coast)))
      .mul(sea) as TslNode;
    const surf = dissolveFoam(lace, float(0.3).add(age.mul(1.1))).mul(math.surfFreshness(age))
      .mul(surfZone).mul(sections) as TslNode;
    const swellLine = math.shoreSwellLine(xz, coast, depth, age, lace, sections).mul(sea) as TslNode;
    const waterline = math.shoreWaterlineFoam(depth, age, lace, sea) as TslNode;
    const swash = float(1).sub(smoothstep(0.02,
      float(0.07).add(math.surfFreshness(age).mul(math.surfFreshness(age)).mul(0.11)), depth)) as TslNode;
    const edge = swash.mul(dissolveFoam(lace, float(0.12).add(age.mul(0.45))))
      .mul(float(1).sub(sea)) as TslNode;
    return clamp(max(max(surf, swellLine), max(edge, waterline)).mul(0.9), 0, 1) as TslNode;
  };
  /** GLSL `waterFoamCover`: surf and swash foam on the sea, foam streaks on fast rivers (0..0.8). */
  const waterFoamCover = (xz: TslNode, depth: TslNode, coast: TslNode, flow: TslNode,
    still: TslNode): TslNode => {
    const speed = length(flow) as TslNode;
    const riverFoam = smoothstep(1.1, 2.2, speed)
      .mul(smoothstep(0.45, 0.8, valueNoise(xz.sub(flow.mul(time)).mul(2.2)))) as TslNode;
    const sea = float(1).sub(smoothstep(0.02, 0.2, speed)) as TslNode;
    const foam = max(shoreFoam(xz, coast, depth, sea), riverFoam)
      .mul(smoothstep(0, 0.03, depth)) as TslNode;
    return foam.mul(float(1).sub(clamp(still, 0, 1))).mul(0.8) as TslNode;
  };

  const rainRingNoise = (uv: TslNode): TslNode =>
    texture(noiseTexture, uv).g as TslNode;
  const rainRings = (p: TslNode): TslNode => {
    const scaled = p.mul(1.6) as TslNode;
    const cell = floor(scaled) as TslNode;
    const seed = rainRingNoise(cell.add(0.5).div(211)) as TslNode;
    const random = vec2(seed, seed.mul(7.3).fract()) as TslNode;
    const offset = scaled.fract().sub(0.5).sub(random.sub(0.5).mul(0.5)) as TslNode;
    const cycle = time.mul(0.8).add(seed.mul(9)) as TslNode;
    const age = cycle.fract() as TslNode;
    const live = step(0.33, seed.mul(13.7).add(floor(cycle).mul(0.618)).fract()) as TslNode;
    const reach = float(0.3).add(seed.mul(31.1).fract().mul(0.22)) as TslNode;
    const distance = length(offset) as TslNode;
    const direction = offset.div(max(distance, 0.001)) as TslNode;
    const wobble = float(1).add(float(0.13).mul(sin(dot(direction, vec2(3.1, 1.7)).mul(2)
      .add(seed.mul(40))))) as TslNode;
    const radius = age.mul(reach).mul(wobble) as TslNode;
    const ring = sin(distance.sub(radius).mul(55)).mul(smoothstep(0.06, 0,
      abs(distance.sub(radius)))) as TslNode;
    const fade = float(1).sub(age).mul(float(1).sub(age)) as TslNode;
    return direction.mul(ring).mul(fade).mul(live).mul(1.1) as TslNode;
  };

  const rippleSlope = (xz: TslNode): TslNode => {
    const a = texture(normalsTexture, xz.mul(0.11).add(vec2(WAVES[0].direction[0],
      WAVES[0].direction[1]).mul(time.mul(0.0117)))).rg.mul(2).sub(1) as TslNode;
    const b = texture(normalsTexture, xz.mul(0.23).add(vec2(WAVES[1].direction[0],
      WAVES[1].direction[1]).mul(time.mul(0.0167)))).ba.mul(2).sub(1) as TslNode;
    const rings = rain.greaterThan(0.01).select(rainRings(xz).mul(rain), vec2(0)) as TslNode;
    return a.add(b.mul(0.6)).mul(float(0.22).add(rain.mul(0.12))
      .add(season.w.mul(MONSOON_RIPPLE))).add(rings) as TslNode;
  };
  /** GLSL `waterNormal`: the wind ripples (unit normal), advected along a river's flow. */
  const waterNormal = (xz: TslNode, flow: TslNode): TslNode => {
    const phaseA = float(time.mul(0.4).fract()) as TslNode;
    const phaseB = float(time.mul(0.4).fract().add(0.5).fract()) as TslNode;
    const offsetA = flow.mul(phaseA).mul(2) as TslNode;
    const offsetB = flow.mul(phaseB).mul(2) as TslNode;
    const mixB = abs(phaseA.sub(0.5)).mul(2) as TslNode;
    const advected = mix(rippleSlope(xz.sub(offsetA)), rippleSlope(xz.sub(offsetB).add(13.7)),
      mixB) as TslNode;
    const ripples = length(flow).lessThanEqual(0.01)
      .select(rippleSlope(xz), advected) as TslNode;
    return normalize(vec3(ripples.x, 1, ripples.y)) as TslNode;
  };

  const mapInterior = (xz: TslNode): TslNode => {
    const inside = min(xz, worldSize.sub(xz)) as TslNode;
    const edge = smoothstep(0, MAP_EDGE_CELLS, min(inside.x, inside.y)) as TslNode;
    return worldSize.x.lessThanEqual(0).select(float(1), edge) as TslNode;
  };

  // The vertex stage (WATER_VERTEX_GLSL): chunk-sampling packs calm fresh water (map-editor lakes, slow
  // rivers) into normal.y; the surface's seaward direction stays in normal.xz.
  const worldPosition = positionWorld as TslNode;
  const water = attribute("water", "vec4") as TslNode;
  const surfaceNormal = attribute("normal", "vec3") as TslNode;
  const vertexStill = float(1).sub(clamp(surfaceNormal.y, 0, 1)) as TslNode;
  const lifted = worldPosition.add(vec3(0, math.swell(worldPosition.xz).x
    .mul(math.swellCalm(water.x, water.zw)).mul(float(1).sub(vertexStill))
    .mul(mapInterior(worldPosition.xz)), 0)) as TslNode;
  const vWaterWorld = varying(lifted, "vWaterWorld") as TslNode;
  const vWater = varying(water, "vWaterData") as TslNode;
  const vSeaward = varying(vec2(surfaceNormal.x, surfaceNormal.z), "vWaterSeaward") as TslNode;
  const field = texture(waterField, vWaterWorld.xz.div(safeSize)) as TslNode;
  const depth = decodeTslWaterDepth(field.x) as TslNode;
  const coast = field.y.sub(0.5).mul(16) as TslNode;
  const surfaceDepth = max(depth, 0) as TslNode;
  const still = clamp(field.w, 0, 1) as TslNode;
  const swellSlope = math.swell(vWaterWorld.xz).yz.mul(math.swellSlopeWeight(surfaceDepth, vWater.zw))
    .mul(float(1).sub(still)) as TslNode;
  const shoreSwellSlope = math.shoreSwellSlope(vWaterWorld.xz, coast, surfaceDepth, vWater.zw, vSeaward)
    .mul(float(1).sub(still)) as TslNode;

  return {
    bindings, cloudCover, cloudShadow, fbm3, highlight, liteFoam, mapInterior, math, noiseTexture, orthographic, rain,
    sun, time, uniforms, valueNoise, viewDirection, waterFoamCover, waterNormal, worldSize,
    /** The lifted surface point and the water field there (fragment stage). */
    surface: {
      coast, depth, field, lifted, shoreSwellSlope, still, surfaceDepth, swellSlope, visibility: field.z as TslNode,
      vWater, vWaterWorld
    }
  };
};

export type WaterKit = NonNullable<ReturnType<typeof createWaterKit>>;
