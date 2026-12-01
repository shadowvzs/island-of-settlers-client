import type { IUniform } from "three";
import {
  abs, clamp, exp, float, floor, Fn, int, ivec2, max, min, mix, screenCoordinate, sqrt, texture, textureLoad,
  uniform, vec2, vec4
} from "three/tsl";
import {
  type Camera, HalfFloatType, Matrix4, NearestFilter, type Texture, Vector2, Vector3, Vector4,
  WebGPUCoordinateSystem
} from "three/webgpu";

import { ambientOcclusionSize } from "../../../../render-common/post-sizes";
import {
  createVolumetricLightTuning,
  VOLUMETRIC_LIGHT_STEPS,
  volumetricLightStrength
} from "../../../../render-common/volumetric-light";
import { sunShadowRayOf, sunShadowUniformsOf } from "../sun-shadow";
import { createPassMaterial, type QuadPass } from "./quad-pass";
import { decodeSceneDepth } from "./scene-target";
import { createPostTarget, resizePostTarget } from "./targets";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** Sky (depth 1) in the view-depth channel: beyond every tolerance of a surface (frame-god-rays-glsl.ts). */
const SKY_VIEW_DEPTH = 65000;
/** The 4 x 4 Bayer start offsets of the march (fixed per texel: no temporal shimmer). */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** The darkening of shadowed air never takes more than this share of a pixel's light. */
const GOD_RAY_FLOOR = 0.6;
/** The shading values the strength and colour read besides the shadow map. */
const SCENE_UNIFORM_NAMES = ["uAtmosphereSunTint", "uCloudCover", "uDaylight", "uExplorationFog", "uRain",
  "uSunDirection"] as const;

const texel = (pixel: TslNode) => ivec2(int(pixel.x), int(pixel.y));
const numberOf = (source: IUniform | undefined) => Number(source?.value ?? 0);

export interface TslGodRaysOptions {
  depthCopy: Texture;
  quad: QuadPass;
  /** The Sun rays slider (1 = the R06c intensity). */
  strength: number;
  uniforms: Record<string, IUniform>;
}

export interface TslGodRays {
  /** The pixel's linear radiance with the shafts (FRAME_GOD_RAYS_APPLY_GLSL `frameGodRays`). */
  apply: (radiance: TslNode, pixel: TslNode) => TslNode;
  dispose: () => void;
  /** The frame's strength; true when the march runs (false zeroes the apply). */
  prepare: () => boolean;
  render: (camera: Camera) => void;
  resize: (width: number, height: number) => void;
}

/**
 * TSL twin of the R06c volumetric sun shafts of the possessed view (frame-god-rays.ts and
 * frame-god-rays-glsl.ts): a half-resolution march from the eye to the resolved depth through the sun
 * shadow cascades with the 4 x 4 Bayer start offset, the depth-aware tent blur along x then y, and the
 * output pass's depth-aware 2 x 2 upsample that adds lit air and takes back shadowed air before the
 * bloom. Pixels are read top-left first like the rest of the chain, so the NDC y is flipped. Null
 * without the sun shadow map or the shading uniforms.
 */
export const createTslGodRays = (options: TslGodRaysOptions): TslGodRays | null => {
  const { depthCopy, quad, uniforms } = options;
  const shadow = sunShadowRayOf(uniforms);
  const shadowUniforms = sunShadowUniformsOf(uniforms);
  if (shadow === null || !shadowUniforms || SCENE_UNIFORM_NAMES.some(name => !uniforms[name])) return null;
  const tuning = createVolumetricLightTuning(options.strength);
  const marched = createPostTarget(1, 1, { filter: NearestFilter, type: HalfFloatType });
  const blurred = createPostTarget(1, 1, { filter: NearestFilter, type: HalfFloatType });
  const clipToWorld = uniform(new Matrix4());
  const eye = uniform(new Vector3());
  const sun = uniform(new Vector3(0, 1, 0));
  const medium = uniform(new Vector4());
  const pivot = uniform(tuning.pivot);
  const fullSize = uniform(new Vector2(1, 1));
  const halfSize = uniform(new Vector2(1, 1));
  const depthToView = uniform(new Vector4(0, -1, 0, 1));
  /** NDC z from the depth buffer: 2d - 1 on the WebGL2 backend, d on WebGPU. */
  const depthToNdc = uniform(new Vector2(2, -1));
  const tolerance = uniform(new Vector2(tuning.tolerance.absolute, tuning.tolerance.relative));
  const axis = uniform(new Vector2(1, 0));
  const color = uniform(new Vector3()) as TslNode;
  const depthNode = texture(depthCopy) as TslNode;
  const blurSource = texture(marched.texture) as TslNode;
  const marchedNode = texture(marched.texture) as TslNode;

  const sampleDepth = (pixel: TslNode) => decodeSceneDepth(textureLoad(depthNode, texel(pixel))) as TslNode;
  const viewDepthOf = (depth: TslNode) => {
    const ndcZ = depth.mul(depthToNdc.x).add(depthToNdc.y);
    return depthToView.x.mul(ndcZ).add(depthToView.y).negate().div(depthToView.z.mul(ndcZ).add(depthToView.w));
  };
  /** GLSL godRayLobe: Henyey-Greenstein x 4 pi with the R06a airlight's g. */
  const lobeOf = (cosTheta: TslNode) => {
    const g = medium.z;
    const g2 = g.mul(g);
    const denominator = max(g2.add(1).sub(g.mul(2).mul(cosTheta)), 1e-4);
    return float(1).sub(g2).div(denominator.mul(sqrt(denominator)));
  };

  const marchPass = createPassMaterial("tsl:god-rays-march", Fn(() => {
    const half = floor(screenCoordinate.xy).toVar();
    const pixel = min(half.mul(2), fullSize.sub(1)).toVar();
    const depth = sampleDepth(pixel).toVar();
    const sky = depth.greaterThanEqual(1);
    const ndc = vec2(pixel.x.add(0.5).div(fullSize.x).mul(2).sub(1),
      float(1).sub(pixel.y.add(0.5).div(fullSize.y).mul(2)));
    const ndcZ = sky.select(float(1), depth.mul(depthToNdc.x).add(depthToNdc.y));
    const clipPoint = clipToWorld.mul(vec4(ndc, ndcZ, 1)).toVar();
    const ray = clipPoint.xyz.div(clipPoint.w).sub(eye).toVar();
    const rayLength = max(ray.length(), 1e-4);
    const direction = ray.div(rayLength).toVar();
    const distance = sky.select(medium.x, min(rayLength, medium.x)).toVar();
    const viewDepth = sky.select(float(SKY_VIEW_DEPTH), viewDepthOf(depth)) as TslNode;
    const visibleAt = shadow(eye, direction.mul(distance));
    const tile = half.x.mod(4).add(half.y.mod(4).mul(4));
    let jitterIndex: TslNode = float(BAYER[15]!);
    for (let index = 14; index >= 0; index--) jitterIndex = tile.equal(index).select(float(BAYER[index]!), jitterIndex);
    const jitter = jitterIndex.add(0.5).div(16).toVar();
    const lit = float(0).toVar();
    const full = float(0).toVar();
    for (let step = 0; step < VOLUMETRIC_LIGHT_STEPS; step++) {
      // Quadratic spacing: dense near the eye, where shafts are resolved.
      const spacing = jitter.add(step).div(VOLUMETRIC_LIGHT_STEPS);
      const share = spacing.mul(spacing);
      const weight = exp(medium.y.negate().mul(share).mul(distance)).mul(2).mul(spacing).toVar();
      lit.addAssign(visibleAt(share).mul(weight));
      full.addAssign(weight);
    }
    const lobe = lobeOf(direction.dot(sun));
    const phase = mix(1, lobe, medium.w);
    const shadowPhase = min(phase, lobe);
    const inscatter = float(1).sub(pivot).mul(full).mul(phase).sub(full.sub(lit).mul(shadowPhase))
      .mul(distance).div(VOLUMETRIC_LIGHT_STEPS) as TslNode;
    return vec4(inscatter, viewDepth, 0, 1);
  })());

  const blurPass = createPassMaterial("tsl:god-rays-blur", (() => {
    const pixel = floor(screenCoordinate.xy);
    const centre = textureLoad(blurSource, texel(pixel)).rg as TslNode;
    const depthTolerance = tolerance.x.add(centre.y.mul(tolerance.y));
    const last = halfSize.sub(1);
    let sum: TslNode = float(0);
    let weight: TslNode = float(0);
    for (let offset = -2; offset <= 2; offset++) {
      const position = clamp(pixel.add(axis.mul(offset)), vec2(0), last);
      const tap = textureLoad(blurSource, texel(position)).rg as TslNode;
      const tent = Math.abs(offset) === 2 ? 0.5 : 1;
      const similar = max(0, float(1).sub(abs(tap.y.sub(centre.y)).div(depthTolerance)));
      sum = sum.add(tap.x.mul(tent).mul(similar));
      weight = weight.add(similar.mul(tent));
    }
    return vec4(sum.div(max(weight, 1e-4)), centre.y, 0, 1);
  })());

  const apply = (radiance: TslNode, pixel: TslNode): TslNode => {
    const depth = sampleDepth(pixel);
    const viewDepth = depth.greaterThanEqual(1).select(float(SKY_VIEW_DEPTH), viewDepthOf(depth));
    const depthTolerance = tolerance.x.add(viewDepth.mul(tolerance.y));
    const position = pixel.mul(0.5);
    const base = floor(position);
    const fraction = position.sub(base);
    const last = halfSize.sub(1);
    let sum: TslNode = float(0);
    let weight: TslNode = float(0);
    let closest: TslNode = float(0);
    let closestGap: TslNode = float(1e30);
    for (let index = 0; index < 4; index++) {
      const offset = vec2(index & 1, index >> 1);
      const tap = textureLoad(marchedNode, texel(min(base.add(offset), last))).rg as TslNode;
      const share = mix(float(1).sub(fraction), fraction, offset);
      const gap = abs(tap.y.sub(viewDepth));
      const tapWeight = share.x.mul(share.y).mul(max(0, float(1).sub(gap.div(depthTolerance))));
      sum = sum.add(tap.x.mul(tapWeight));
      weight = weight.add(tapWeight);
      const nearer = gap.lessThan(closestGap);
      closest = nearer.select(tap.x, closest);
      closestGap = nearer.select(gap, closestGap);
    }
    const light = weight.greaterThan(1e-3).select(sum.div(weight), closest);
    const shafted = max(radiance.add(color.mul(light)), radiance.mul(GOD_RAY_FLOOR));
    return max(color.x, max(color.y, color.z)).greaterThan(0).select(shafted, radiance);
  };

  let running = false;
  let active = true;
  // DEV A/B like the WebGL pass (frame-god-rays.ts): `__godRays(false)` skips the shafts from the next frame.
  const devHost = import.meta.env.DEV ? globalThis as { __godRays?: (next?: boolean) => boolean } : null;
  const setActive = (next?: boolean) => {
    if (next !== undefined) active = next;
    return active;
  };
  if (devHost) devHost.__godRays = setActive;

  const readStrength = () => volumetricLightStrength({
    cloudCover: numberOf(uniforms.uCloudCover),
    daylight: numberOf(uniforms.uDaylight),
    possession: numberOf(uniforms.uExplorationFog),
    rain: numberOf(uniforms.uRain),
    shadowWeight: numberOf(shadowUniforms.uSunShadows) > 0.5 ? numberOf(shadowUniforms.uSunShadowWeight) : 0,
    sunHeight: (uniforms.uSunDirection!.value as ArrayLike<number>)[1] ?? 0
  }, tuning.noonShare);

  return {
    apply,
    dispose: () => {
      if (devHost?.__godRays === setActive) delete devHost.__godRays;
      marched.dispose();
      blurred.dispose();
      marchPass.dispose();
      blurPass.dispose();
    },
    prepare: () => {
      const strength = active ? readStrength() : 0;
      running = strength > 0;
      const tint = uniforms.uAtmosphereSunTint!.value as ArrayLike<number>;
      const scale = strength * tuning.intensity;
      color.value.set(tint[0]! * scale, tint[1]! * scale, tint[2]! * scale);
      return running;
    },
    render: camera => {
      if (!running) return;
      clipToWorld.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      eye.value.setFromMatrixPosition(camera.matrixWorld);
      const inverse = camera.projectionMatrixInverse.elements;
      depthToView.value.set(inverse[10]!, inverse[14]!, inverse[11]!, inverse[15]!);
      const webgpuDepth = camera.coordinateSystem === WebGPUCoordinateSystem;
      depthToNdc.value.set(webgpuDepth ? 1 : 2, webgpuDepth ? 0 : -1);
      const direction = uniforms.uSunDirection!.value as ArrayLike<number>;
      sun.value.set(direction[0]!, direction[1]!, direction[2]!).normalize();
      const lobeG = (uniforms.uAtmosphereSunTint!.value as ArrayLike<number>)[3] ?? 0;
      medium.value.set(tuning.maxDistance, tuning.extinction, lobeG, tuning.lobeShare);
      quad.draw(marchPass, marched);
      blurSource.value = marched.texture;
      axis.value.set(1, 0);
      quad.draw(blurPass, blurred);
      blurSource.value = blurred.texture;
      axis.value.set(0, 1);
      quad.draw(blurPass, marched);
    },
    resize: (width, height) => {
      const [halfWidth, halfHeight] = ambientOcclusionSize(width, height);
      resizePostTarget(marched, halfWidth, halfHeight);
      resizePostTarget(blurred, halfWidth, halfHeight);
      halfSize.value.set(halfWidth, halfHeight);
      fullSize.value.set(width, height);
    }
  };
};
