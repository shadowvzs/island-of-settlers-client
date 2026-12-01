import { abs, clamp, float, floor, Fn, If, int, ivec2, max, mix, screenCoordinate, texture, textureLoad, uniform,
  vec2, vec3, vec4 } from "three/tsl";
import {
  type Camera, Color, HalfFloatType, LinearFilter, type Material, NearestFilter, RenderTarget, type Texture,
  Vector2, Vector3, Vector4, type WebGPURenderer, WebGPUCoordinateSystem
} from "three/webgpu";

import {
  WATER_REFLECTION_TUNING, type WaterReflectionTuning
} from "../../../../render-common/shaders/frame-water-reflection-glsl";
import type { WaterKit } from "../water-kit";
import { createTslWaterReflectionMaterial } from "../water-reflection";
import { createPassMaterial, type QuadPass } from "./quad-pass";
import { DEPTH_COPY, decodeSceneDepth, SCENE_MRT } from "./scene-target";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** The water surface the pass draws again (the presenter's water meshes, with a swapped material). */
export interface ReflectiveWaterSource {
  /** Draws the water meshes with `material` into the bound target; false when none was drawn. */
  draw: (material: Material, camera: Camera) => boolean;
  /** Ice floes in the scene: calm water starts its rays just above the surface. */
  iceFloes: boolean;
  /** The water twin's kit (water-kit.ts), or null before the water is ported. */
  kit: () => WaterKit | null;
}

export interface TslWaterReflectionOptions {
  depthCopy: Texture;
  quad: QuadPass;
  renderer: WebGPURenderer;
  sceneTexture: Texture;
}

export interface TslWaterReflection {
  /** The scene-target pixel with the reflection blended in (FRAME_WATER_REFLECTION_APPLY_GLSL). */
  apply: (scene: TslNode, pixel: TslNode) => TslNode;
  dispose: () => void;
  render: (camera: Camera) => void;
  resize: (width: number, height: number) => void;
  setWater: (water: ReflectiveWaterSource | null) => void;
}

const halfSize = (size: number) => Math.max(1, Math.ceil(size / 2));
const texel = (pixel: TslNode) => ivec2(int(pixel.x), int(pixel.y));
const TRANSPARENT_BLACK = new Color(0, 0, 0);

/** RGBA16F reflection (rgb colour, a mirror weight); the trace target adds the water's depth copy. */
const createReflectionTarget = (withDepth: boolean) => {
  const target = new RenderTarget(1, 1, {
    count: withDepth ? 2 : 1,
    depthBuffer: withDepth,
    generateMipmaps: false,
    magFilter: LinearFilter,
    minFilter: LinearFilter,
    type: HalfFloatType
  });
  target.textures[0]!.name = "output";
  if (withDepth) {
    target.textures[1]!.name = DEPTH_COPY;
    target.textures[1]!.magFilter = target.textures[1]!.minFilter = NearestFilter;
  }
  return target;
};

/**
 * TSL twin of the R18b screen-space water reflections (frame-water-reflection.ts): the water surface
 * drawn again at half resolution with its mirror rays traced through the frame's resolved colour and
 * depth, a separable 7-tap blur over texels of the same water surface, and the depth-matched 2x2
 * upsample that blends it over visible water in the output pass. Where nothing is hit the water keeps
 * its own sky reflection.
 */
export const createTslWaterReflection = (options: TslWaterReflectionOptions): TslWaterReflection => {
  const { depthCopy, quad, renderer, sceneTexture } = options;
  const tuning: WaterReflectionTuning = {
    ...WATER_REFLECTION_TUNING,
    blurTolerance: { ...WATER_REFLECTION_TUNING.blurTolerance },
    depthTolerance: { ...WATER_REFLECTION_TUNING.depthTolerance }
  };
  // DEV: the WebGL pass's live tuning hook (`__ssrTuning({ strength: 0 })` turns the reflection off).
  const devHost = import.meta.env.DEV ? globalThis as { __ssrTuning?: unknown } : null;
  const tune = (patch?: Partial<WaterReflectionTuning>) => Object.assign(tuning, patch ?? {});
  if (devHost) devHost.__ssrTuning = tune;
  const traced = createReflectionTarget(true);
  const blurredAlongX = createReflectionTarget(false);
  const blurred = createReflectionTarget(false);
  const fullSize = uniform(new Vector2(1, 1));
  const half = uniform(new Vector2(1, 1));
  const depthToView = uniform(new Vector4(0, -1, 0, 1));
  const depthToNdc = uniform(new Vector2(2, -1));
  const trace = uniform(new Vector3(tuning.maxDistance, tuning.thickness, tuning.edgeFade));
  const shape = uniform(new Vector3(tuning.floor, tuning.maxWeight, tuning.roughness));
  const axis = uniform(new Vector2(1, 0));
  const blurTolerance = uniform(new Vector2());
  /** x strength (0 skips), y absolute, z relative depth tolerance. */
  const applyValues = uniform(new Vector4());
  const depthNode = texture(depthCopy) as TslNode;
  const waterDepthNode = texture(traced.textures[1]!) as TslNode;
  const blurSource = texture(traced.texture) as TslNode;
  const resultNode = texture(blurred.texture) as TslNode;
  const sceneNode = texture(sceneTexture) as TslNode;

  const sceneDepth = (pixel: TslNode) => decodeSceneDepth(textureLoad(depthNode, texel(pixel))) as TslNode;
  const waterDepth = (pixel: TslNode) => decodeSceneDepth(textureLoad(waterDepthNode, texel(pixel))) as TslNode;
  const viewDepthOf = (depth: TslNode): TslNode => {
    const ndcZ = depth.mul(depthToNdc.x).add(depthToNdc.y);
    return depthToView.x.mul(ndcZ).add(depthToView.y).negate().div(depthToView.z.mul(ndcZ).add(depthToView.w));
  };
  const inputs = { depthToNdc, depthToView, fullSize, sceneDepth, sceneTexture: sceneNode, shape, trace };
  const materials = new WeakMap<WaterKit, Material>();
  let water: ReflectiveWaterSource | null = null;
  let running = false;

  /** WATER_REFLECTION_BLUR_FRAGMENT_GLSL along `axis`: non-reflective texels (a < 0) neither give nor take. */
  const blurPass = createPassMaterial("tsl:ssr-blur", Fn(() => {
    const pixel = floor(screenCoordinate.xy).toVar();
    const last = half.sub(1);
    const centreDepth = waterDepth(pixel).toVar();
    const out = vec4(0, 0, 0, axis.y.greaterThan(0.5).select(float(0), float(-1))).toVar();
    If(centreDepth.lessThan(1).and(textureLoad(blurSource, texel(pixel)).a.greaterThanEqual(0)), () => {
      const viewDepth = viewDepthOf(centreDepth).toVar();
      const tolerance = blurTolerance.x.add(viewDepth.mul(blurTolerance.y));
      const colour = vec3(0).toVar();
      const mirror = float(0).toVar();
      const support = float(0).toVar();
      const strongest = float(0).toVar();
      for (let offset = -3; offset <= 3; offset++) {
        const tapPixel = clamp(pixel.add(axis.mul(offset)), vec2(0), last);
        const tapDepth = waterDepth(tapPixel);
        const tap = textureLoad(blurSource, texel(tapPixel)).toVar();
        const counts = tapDepth.lessThan(1).and(abs(viewDepthOf(tapDepth).sub(viewDepth)).lessThanEqual(tolerance))
          .and(tap.a.greaterThanEqual(0)).select(float(4 - Math.abs(offset)), float(0)).toVar();
        colour.addAssign(tap.rgb.mul(tap.a).mul(counts));
        mirror.addAssign(tap.a.mul(counts));
        support.addAssign(counts);
        strongest.assign(max(strongest, counts.greaterThan(0).select(tap.a, float(0))));
      }
      // Thin objects hit only a few rays: a boost up to the strongest neighbour keeps them visible.
      const share = mirror.div(max(support, 1e-4)).mul(1.8).min(strongest);
      out.assign(mirror.greaterThan(0).select(vec4(colour.div(max(mirror, 1e-4)), share), vec4(0)));
    });
    return out;
  })());

  const apply = (scene: TslNode, pixel: TslNode): TslNode => Fn(() => {
    const out = scene.toVar();
    const position = pixel.add(0.5).mul(half).div(fullSize).toVar();
    // One filtered tap first: most pixels have no reflecting water texel around them.
    If(applyValues.x.greaterThan(0).and(resultNode.sample(position.div(half)).a.greaterThan(0)), () => {
      const viewDepth = viewDepthOf(sceneDepth(pixel)).toVar();
      const tolerance = applyValues.y.add(viewDepth.mul(applyValues.z));
      const centred = position.sub(0.5);
      const base = floor(centred).toVar();
      const fraction = centred.sub(base).toVar();
      const last = half.sub(1);
      const colour = vec3(0).toVar();
      const mirror = float(0).toVar();
      const support = float(0).toVar();
      for (let index = 0; index < 4; index++) {
        const offset = vec2(index & 1, index >> 1);
        const tapPixel = clamp(base.add(offset), vec2(0), last);
        const depth = waterDepth(tapPixel);
        const share = mix(float(1).sub(fraction), fraction, offset);
        const matches = depth.lessThan(1).and(abs(viewDepthOf(depth).sub(viewDepth)).lessThan(tolerance));
        const tapWeight = matches.select(share.x.mul(share.y), float(0)).toVar();
        const tap = textureLoad(resultNode, texel(tapPixel)).toVar();
        const tapMirror = max(tap.a, 0);
        colour.addAssign(tap.rgb.mul(tapMirror).mul(tapWeight));
        mirror.addAssign(tapMirror.mul(tapWeight));
        support.addAssign(tapWeight);
      }
      If(mirror.greaterThan(0), () => {
        out.assign(mix(scene, colour.div(mirror), applyValues.x.mul(mirror).div(max(support, 1e-4))));
      });
    });
    return out;
  })();

  const materialFor = (kit: WaterKit, iceFloes: boolean) => {
    const known = materials.get(kit);
    if (known !== undefined) return known;
    const material = createTslWaterReflectionMaterial(kit, inputs, iceFloes);
    materials.set(kit, material);
    return material;
  };

  const updateUniforms = (camera: Camera) => {
    const inverse = camera.projectionMatrixInverse.elements;
    depthToView.value.set(inverse[10]!, inverse[14]!, inverse[11]!, inverse[15]!);
    const webgpuDepth = camera.coordinateSystem === WebGPUCoordinateSystem;
    depthToNdc.value.set(webgpuDepth ? 1 : 2, webgpuDepth ? 0 : -1);
    // The relative share serves perspective views only (the iso view depth is hundreds of units).
    const perspective = camera.projectionMatrix.elements[11] === 0 ? 0 : 1;
    trace.value.set(tuning.maxDistance, tuning.thickness, tuning.edgeFade);
    shape.value.set(tuning.floor, tuning.maxWeight, tuning.roughness);
    applyValues.value.set(tuning.strength, tuning.depthTolerance.absolute,
      tuning.depthTolerance.relative * perspective, 0);
    blurTolerance.value.set(tuning.blurTolerance.absolute, tuning.blurTolerance.relative * perspective);
  };

  /** Clears to "no water" (colour 0, depth copy 0 = far) and draws the water's mirror rays. */
  const traceWater = (camera: Camera, kit: WaterKit, source: ReflectiveWaterSource) => {
    const previousClear = new Color();
    renderer.getClearColor(previousClear);
    const previousAlpha = renderer.getClearAlpha();
    renderer.setRenderTarget(traced);
    renderer.setMRT(SCENE_MRT);
    renderer.setClearColor(TRANSPARENT_BLACK, 0);
    renderer.clear(true, true, false);
    renderer.setClearColor(previousClear, previousAlpha);
    try {
      return source.draw(materialFor(kit, source.iceFloes), camera);
    } finally {
      renderer.setMRT(null);
    }
  };

  return {
    apply,
    dispose: () => {
      if (devHost?.__ssrTuning === tune) delete devHost.__ssrTuning;
      for (const target of [traced, blurredAlongX, blurred]) target.dispose();
      blurPass.dispose();
    },
    render: camera => {
      const kit = water?.kit() ?? null;
      updateUniforms(camera);
      running = water !== null && kit !== null && tuning.strength > 0 && traceWater(camera, kit, water);
      if (!running) {
        applyValues.value.x = 0;
        return;
      }
      blurSource.value = traced.texture;
      axis.value.set(1, 0);
      quad.draw(blurPass, blurredAlongX);
      blurSource.value = blurredAlongX.texture;
      axis.value.set(0, 1);
      quad.draw(blurPass, blurred);
    },
    resize: (width, height) => {
      for (const target of [traced, blurredAlongX, blurred]) target.setSize(halfSize(width), halfSize(height));
      fullSize.value.set(width, height);
      half.value.set(halfSize(width), halfSize(height));
    },
    setWater: next => { water = next; }
  };
};
