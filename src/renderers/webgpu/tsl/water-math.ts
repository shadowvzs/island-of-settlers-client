import { clamp, cos, dot, float, length, max, min, mix, sin, smoothstep, vec2, vec3 } from "three/tsl";

import { FOAM_GLARE_FLOOR } from "../../../render-common/highlights";
import {
  SHORE_SWELL, SURF_TIMING, SWASH_RUN_UP, WATER_WAVE_TRAINS
} from "../../../render-common/shaders/water-glsl";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

const TWO_PI = 6.2831853;

/** GLSL `dissolveFoam`: fresh foam (age 0) is a dense sheet, older foam dissolves into lace. */
export const dissolveFoam = (lace: TslNode, age: TslNode): TslNode => smoothstep(age, age.add(0.16), lace) as TslNode;

/**
 * GLSL `swashReach`: 0..1 reach of the swash at a surf age; it runs up decelerating, drains back
 * accelerating, then rests at the lowest run-up until the next front.
 */
export const swashReach = (age: TslNode): TslNode => {
  const rising = float(1).sub(age.div(SURF_TIMING.uprush)) as TslNode;
  const draining = min(age.sub(SURF_TIMING.uprush).div(SURF_TIMING.backwash), 1) as TslNode;
  const reach = age.lessThan(SURF_TIMING.uprush).select(rising.mul(rising), draining.mul(draining)) as TslNode;
  return float(1).sub(reach) as TslNode;
};

/** GLSL `swashRunUp`: the height the swash sheet reaches up the beach at a surf age. */
export const swashRunUp = (age: TslNode): TslNode =>
  float(SWASH_RUN_UP.base).add(swashReach(age).mul(SWASH_RUN_UP.rise)) as TslNode;

export interface WaterMathOptions {
  highlight: TslNode;
  /** The coastal swell layer; off with the lite foam (Low, Minimal), like the GLSL WATER_FOAM_LITE. */
  shoreSwell?: boolean;
  time: TslNode;
}

/**
 * Pure wave, surf and colour math shared by the water material and the GPU parity bench. The GLSL
 * twin lives in `water-glsl.ts` (WATER_SWELL_GLSL, the surf helpers and waterFresnel); every
 * function here is a direct port, so the parity cases in `tools/bench` can compare them.
 */
export const createWaterMathNodes = ({ highlight, shoreSwell = true, time }: WaterMathOptions) => {
  const swellEnabled = SHORE_SWELL.enabled && shoreSwell;
  const swellWave = (settings: TslNode, amplitude: number, speed: number, point: TslNode): TslNode => {
    const phase = settings.z.mul(dot(settings.xy, point)).add(time.mul(speed)) as TslNode;
    return vec3(sin(phase), settings.xy.mul(settings.z).mul(cos(phase))).mul(amplitude) as TslNode;
  };

  const settingsOf = (train: (typeof WATER_WAVE_TRAINS)[number]): TslNode =>
    vec3(train.direction[0], train.direction[1], train.frequency) as TslNode;

  /** x: swell height, yz: its slope (WATER_SWELL_GLSL `getSwell`). */
  const swell = (point: TslNode): TslNode => swellWave(settingsOf(WATER_WAVE_TRAINS[0]),
    WATER_WAVE_TRAINS[0].amplitude, WATER_WAVE_TRAINS[0].speed, point)
    .add(swellWave(settingsOf(WATER_WAVE_TRAINS[1]), WATER_WAVE_TRAINS[1].amplitude,
      WATER_WAVE_TRAINS[1].speed, point))
    .add(swellWave(settingsOf(WATER_WAVE_TRAINS[2]), WATER_WAVE_TRAINS[2].amplitude,
      WATER_WAVE_TRAINS[2].speed, point)) as TslNode;

  const swellCalm = (depth: TslNode, flow: TslNode): TslNode =>
    smoothstep(0.4, 2.5, depth)
      .mul(float(1).sub(smoothstep(0.01, 0.2, length(flow)))) as TslNode;

  const swellSlopeWeight = (depth: TslNode, flow: TslNode): TslNode =>
    mix(0.35, 1, smoothstep(0.4, 2.5, depth))
      .mul(float(1).sub(smoothstep(0.01, 0.2, length(flow)))) as TslNode;

  const waterShadowFloor = (depth: TslNode): TslNode =>
    mix(0.55, 0.75, smoothstep(0.3, 2.5, depth)) as TslNode;

  const waterFresnel = (cosTheta: TslNode): TslNode => {
    const facing = float(1).sub(clamp(cosTheta, 0, 1)) as TslNode;
    const facing2 = facing.mul(facing) as TslNode;
    return float(0.0204).add(float(0.9796).mul(facing2).mul(facing2).mul(facing)) as TslNode;
  };

  const foamGlare = (): TslNode => mix(FOAM_GLARE_FLOOR, 1, highlight) as TslNode;

  const surfPhase = (xz: TslNode, coast: TslNode): TslNode => {
    const warp = sin(dot(xz, vec2(0.23, 0.11)))
      .add(sin(dot(xz, vec2(-0.09, 0.31)).add(1.7)).mul(0.6)) as TslNode;
    return coast.mul(SURF_TIMING.waveNumber).sub(time.mul(SURF_TIMING.speed))
      .add(warp.mul(1.4)) as TslNode;
  };
  const surfAge = (xz: TslNode, coast: TslNode): TslNode =>
    float(1).sub(float(surfPhase(xz, coast).div(TWO_PI)).fract()) as TslNode;
  const surfFreshness = (age: TslNode): TslNode =>
    float(1).sub(age).mul(smoothstep(0, 0.06, age)) as TslNode;
  const surfSections = (xz: TslNode): TslNode => {
    const along = sin(dot(xz, vec2(0.29, -0.21)).add(time.mul(0.23))) as TslNode;
    const across = sin(dot(xz, vec2(-0.17, -0.33)).mul(1.3).add(2.1).sub(time.mul(0.17))) as TslNode;
    return smoothstep(-0.25, 0.75, along.mul(0.6).add(across.mul(0.4))) as TslNode;
  };

  /** Coastal swell bands, V1 of water-glsl.ts (getShoreSwellMask/Profile/Slope/Line/WaterlineFoam). */
  const shoreSwellMask = (depth: TslNode, flow: TslNode, coast: TslNode): TslNode => {
    if (!swellEnabled) return float(0);
    const offshore = max(coast.negate(), 0) as TslNode;
    const reach = smoothstep(SHORE_SWELL.reach[0], SHORE_SWELL.reach[1], offshore) as TslNode;
    const shoal = smoothstep(SHORE_SWELL.depth[0], SHORE_SWELL.depthFull[0], depth)
      .mul(float(1).sub(smoothstep(SHORE_SWELL.depthFull[1], SHORE_SWELL.depth[1], depth))) as TslNode;
    const sea = float(1).sub(smoothstep(0.02, 0.2, length(flow))) as TslNode;
    return reach.mul(shoal).mul(sea) as TslNode;
  };
  const shoreSwellProfile = (xz: TslNode, coast: TslNode, depth: TslNode, flow: TslNode): TslNode =>
    swellEnabled ? cos(surfPhase(xz, coast)).mul(shoreSwellMask(depth, flow, coast)) as TslNode : float(0);
  const shoreSwellSlope = (xz: TslNode, coast: TslNode, depth: TslNode, flow: TslNode,
    shoreNormalXZ: TslNode): TslNode => {
    if (!swellEnabled) return vec2(0);
    const facing = length(shoreNormalXZ) as TslNode;
    const weight = shoreSwellMask(depth, flow, coast).mul(smoothstep(0.02, 0.12, facing)) as TslNode;
    const seaward = shoreNormalXZ.div(max(facing, 1e-4)) as TslNode;
    return seaward.mul(sin(surfPhase(xz, coast))).mul(weight)
      .mul(SHORE_SWELL.normal) as TslNode;
  };
  const shoreSwellLine = (xz: TslNode, coast: TslNode, depth: TslNode, age: TslNode, lace: TslNode,
    sections: TslNode): TslNode => {
    if (!swellEnabled) return float(0);
    const offshore = max(coast.negate(), 0) as TslNode;
    const [rampEnd, rampOut] = SHORE_SWELL.lineReachRamp;
    const reach = smoothstep(SHORE_SWELL.lineReach[0], rampEnd, offshore)
      .mul(float(1).sub(smoothstep(SHORE_SWELL.lineReach[1], SHORE_SWELL.lineReach[1] + rampOut, offshore))) as TslNode;
    const shoal = smoothstep(SHORE_SWELL.lineDepth[0], SHORE_SWELL.lineDepthFull[0], depth)
      .mul(float(1).sub(smoothstep(SHORE_SWELL.lineDepthFull[1], SHORE_SWELL.lineDepth[1], depth))) as TslNode;
    const front = float(1).sub(smoothstep(0, SHORE_SWELL.lineWidth, age)) as TslNode;
    const laced = smoothstep(SHORE_SWELL.lineLace[0], SHORE_SWELL.lineLace[1], lace) as TslNode;
    const broken = smoothstep(SHORE_SWELL.lineSections[0], SHORE_SWELL.lineSections[1], sections)
      .mul(mix(SHORE_SWELL.lineLaceFloor, 1, laced)) as TslNode;
    return reach.mul(shoal).mul(front).mul(broken).mul(SHORE_SWELL.lineStrength) as TslNode;
  };
  const shoreWaterlineFoam = (depth: TslNode, age: TslNode, lace: TslNode, sea: TslNode): TslNode => {
    if (!swellEnabled) return float(0);
    const [shallowEdge, deepEdge] = SHORE_SWELL.waterlineDepth;
    const [fullFrom, fullTo] = SHORE_SWELL.waterlineDepthFull;
    const band = smoothstep(shallowEdge, fullFrom, depth)
      .mul(float(1).sub(smoothstep(fullTo, deepEdge, depth))) as TslNode;
    const pulse = float(SHORE_SWELL.waterlinePulse[0])
      .add(float(SHORE_SWELL.waterlinePulse[1]).mul(surfFreshness(age))) as TslNode;
    const bubbles = mix(SHORE_SWELL.waterlineBubbles, 1,
      smoothstep(SHORE_SWELL.waterlineLace[0], SHORE_SWELL.waterlineLace[1], lace)) as TslNode;
    return band.mul(pulse).mul(bubbles).mul(SHORE_SWELL.waterlineStrength).mul(sea) as TslNode;
  };

  return {
    foamGlare,
    shoreSwellLine,
    shoreSwellProfile,
    shoreSwellSlope,
    shoreWaterlineFoam,
    surfAge,
    surfFreshness,
    surfSections,
    swell,
    swellCalm,
    swellSlopeWeight,
    swellWave,
    waterFresnel,
    waterShadowFloor
  };
};

export type WaterMathNodes = ReturnType<typeof createWaterMathNodes>;
