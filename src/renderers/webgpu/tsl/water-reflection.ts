import {
  Break, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, dot, float, Fn, If, int, ivec2, length,
  Loop, max, min, mix, normalize, reflect, screenCoordinate, smoothstep, textureLoad, vec2, vec3, vec4
} from "three/tsl";
import { type Material, MeshBasicNodeMaterial, NoBlending } from "three/webgpu";

import { REFLECTION_GLARE_FLOOR } from "../../../render-common/highlights";
import type { WaterKit } from "./water-kit";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** Mirror steps over the on-screen part of the ray, then the binary refine (SSR_TRACE_GLSL). */
const SSR_STEPS = 20;
const SSR_REFINE_STEPS = 5;
/** Sky (depth 1) is never a hit. */
const SSR_SKY_DEPTH = 1.0e6;
/** World units above the water surface the mirror ray starts (above the swell crests). */
const SSR_START_LIFT = 0.15;
/** Calm water with ice floes: the ray starts just above the surface (ICE_FLOE_CONTACT_GLSL). */
const SSR_CALM_LIFT = 0.02;
/** Share of the mirror dense white foam keeps. */
const FOAM_MIRROR_FLOOR = 0.2;

/** The frame inputs of the reflection trace (post/water-reflection.ts keeps them current). */
export interface WaterReflectionInputs {
  /** NDC z from a depth value (2d - 1 on the WebGL2 backend, d on WebGPU). */
  depthToNdc: TslNode;
  /** The inverse projection's view-depth terms (createViewDepthGlsl). */
  depthToView: TslNode;
  fullSize: TslNode;
  /** The scene's window depth at a full-resolution pixel (top-left origin). */
  sceneDepth: (pixel: TslNode) => TslNode;
  /** The resolved scene colour texture (scene-target pixels). */
  sceneTexture: TslNode;
  /** x reflectance floor, y max weight, z ripple share of the mirror normal. */
  shape: TslNode;
  /** x max distance (world), y thickness (world), z edge fade share. */
  trace: TslNode;
}

const ivec = (pixel: TslNode) => ivec2(int(pixel.x), int(pixel.y));

/** The screen-space march (SSR_TRACE_GLSL): rgb the reflected scene colour, a its confidence. */
const createTrace = (inputs: WaterReflectionInputs) => {
  const { depthToNdc, depthToView, fullSize, sceneDepth, sceneTexture, trace } = inputs;
  const viewDepthOf = (depth: TslNode): TslNode => {
    const ndcZ = depth.mul(depthToNdc.x).add(depthToNdc.y);
    return depthToView.x.mul(ndcZ).add(depthToView.y).negate().div(depthToView.z.mul(ndcZ).add(depthToView.w));
  };
  /** A GL (bottom-up) screen uv as a top-left pixel position. */
  const pixelOf = (uv: TslNode): TslNode => vec2(uv.x, float(1).sub(uv.y)).mul(fullSize);
  const sceneViewDepth = (uv: TslNode): TslNode => {
    const depth = sceneDepth(pixelOf(uv));
    return depth.greaterThanEqual(1).select(float(SSR_SKY_DEPTH), viewDepthOf(depth));
  };
  const sceneColor = (uv: TslNode): TslNode => {
    const last = fullSize.sub(1);
    const pixel = clamp(pixelOf(uv).sub(0.5), vec2(0), last.sub(1)) as TslNode;
    const at = (offset: TslNode): TslNode => textureLoad(sceneTexture, ivec(pixel.add(offset))).rgb;
    return at(vec2(0)).add(at(vec2(1, 0))).add(at(vec2(0, 1))).add(at(vec2(1, 1))).mul(0.25);
  };
  /** Largest t keeping one NDC coordinate start + t * delta inside [-1, 1]. */
  const axisExit = (start: TslNode, delta: TslNode): TslNode =>
    delta.greaterThan(0).select(float(1).sub(start).div(delta),
      delta.lessThan(0).select(float(-1).sub(start).div(delta), float(1)));
  const hitConfidence = (gap: TslNode, thickness: TslNode): TslNode =>
    gap.greaterThan(0).and(gap.lessThan(thickness)).select(float(1).sub(gap.div(thickness)), float(0));
  const hitFade = (uv: TslNode, travelled: TslNode): TslNode => {
    const border = min(uv, float(1).sub(uv)) as TslNode;
    return smoothstep(0, trace.z, min(border.x, border.y)).mul(float(1).sub(smoothstep(0.65, 1, travelled)));
  };

  return (origin: TslNode, direction: TslNode): TslNode => {
    const result = vec4(0).toVar();
    const near = viewDepthOf(float(0));
    const rayLength = trace.x.toVar();
    // Perspective: stop the ray before it crosses the near plane (towards the camera).
    If(direction.z.greaterThan(0), () => {
      rayLength.assign(min(rayLength, near.mul(-1.05).sub(origin.z).div(direction.z)));
    });
    If(rayLength.greaterThan(0), () => {
      const clipStart = cameraProjectionMatrix.mul(vec4(origin, 1)).toVar();
      const clipEnd = cameraProjectionMatrix.mul(vec4(origin.add(direction.mul(rayLength)), 1)).toVar();
      const inverseW = vec2(float(1).div(clipStart.w), float(1).div(clipEnd.w)).toVar();
      const startNdc = clipStart.xy.mul(inverseW.x).toVar();
      const deltaNdc = clipEnd.xy.mul(inverseW.y).sub(startNdc).toVar();
      const zOverW = vec2(origin.z, origin.z.add(direction.z.mul(rayLength))).mul(inverseW).toVar();
      const rayDepth = (t: TslNode) => mix(zOverW.x, zOverW.y, t).negate().div(mix(inverseW.x, inverseW.y, t));
      const uvAt = (t: TslNode) => startNdc.add(deltaNdc.mul(t)).mul(0.5).add(0.5);
      const exit = clamp(min(axisExit(startNdc.x, deltaNdc.x), axisExit(startNdc.y, deltaNdc.y)), 0, 1).toVar();
      const pixels = length(deltaNdc.mul(exit).mul(fullSize).mul(0.5));
      If(pixels.greaterThanEqual(2), () => {
        // Interleaved gradient noise: a fixed per-texel step offset.
        const jitter = dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)).fract().mul(52.9829189).fract().toVar();
        const previousT = float(0).toVar();
        const previousDepth = rayDepth(float(0)).toVar();
        Loop({ end: SSR_STEPS + 1, start: 1 }, ({ i }: { i: TslNode }) => {
          // Steps grow along the ray: contact with the mirrored object's base is found first and finest.
          const share = float(i).sub(jitter).div(SSR_STEPS);
          const t = exit.mul(share).mul(share).toVar();
          const depth = rayDepth(t).toVar();
          const thickness = trace.y.add(depth.sub(previousDepth).abs()).toVar();
          If(hitConfidence(depth.sub(sceneViewDepth(uvAt(t))), thickness).greaterThan(0), () => {
            const front = previousT.toVar();
            const behind = t.toVar();
            Loop(SSR_REFINE_STEPS, () => {
              const middle = front.add(behind).mul(0.5).toVar();
              const isBehind = rayDepth(middle).greaterThan(sceneViewDepth(uvAt(middle)));
              front.assign(isBehind.select(front, middle));
              behind.assign(isBehind.select(middle, behind));
            });
            const hitUv = uvAt(behind).toVar();
            const confidence = max(hitConfidence(rayDepth(behind).sub(sceneViewDepth(hitUv)), thickness), 0.35);
            result.assign(vec4(sceneColor(hitUv), confidence.mul(hitFade(hitUv, behind))));
            Break();
          });
          previousT.assign(t);
          previousDepth.assign(depth);
        });
      });
    });
    return result;
  };
};

/**
 * TSL twin of the R18b reflection pass's water surface (frame-water-reflection-glsl.ts
 * createWaterReflectionFragmentGlsl): the water drawn again with the same swell lift, its mirror normal
 * (swell, coastal swell and the wind ripples, roughened by elevation), the mirror share (Fresnel over a
 * floor, foam, rain, glare) and the traced reflection; dry edges write alpha -1 so the blur skips them.
 * NoBlending keeps that alpha. `iceFloes` starts calm-water rays just above the surface.
 */
export const createTslWaterReflectionMaterial = (kit: WaterKit, inputs: WaterReflectionInputs,
  iceFloes: boolean): Material => {
  const { highlight, math, orthographic, rain, surface, viewDirection, waterFoamCover, waterNormal } = kit;
  const traceReflection = createTrace(inputs);
  const { shape } = inputs;
  const material = new MeshBasicNodeMaterial({ depthTest: true, depthWrite: true });
  material.name = "wg3:water-reflection";
  material.vertexNode = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(surface.lifted, 1)) as TslNode;
  const output = Fn(() => {
    const world = surface.vWaterWorld;
    const flow = surface.vWater.zw;
    const depth = surface.surfaceDepth;
    const view = orthographic.greaterThan(0.5).select(viewDirection, normalize(cameraPosition.sub(world))).toVar();
    const ripple = waterNormal(world.xz, flow);
    // A tilt doubles in the mirror ray; ripples roughen fully from the strategic view, little at eye level,
    // and at eye level the swell keeps less than half its tilt (the mirror stays at the waterline).
    const elevation = clamp(view.y.mul(2), 0, 1).toVar();
    const rippleShare = shape.z.mul(max(elevation, 0.15));
    const tilt = surface.swellSlope.add(surface.shoreSwellSlope).mul(mix(0.4, 1, elevation));
    const normal = normalize(vec3(ripple.x.mul(rippleShare).sub(tilt.x), ripple.y,
      ripple.z.mul(rippleShare).sub(tilt.y))).toVar();
    const foamCover = waterFoamCover(world.xz, depth, surface.coast, flow, surface.still);
    const fresnel = math.waterFresnel(dot(normal, view));
    const foamMirror = mix(FOAM_MIRROR_FLOOR, 1, float(1).sub(foamCover.div(0.8)));
    const weight = min(mix(shape.x, 1, fresnel), shape.y).mul(foamMirror).mul(float(1).sub(rain.mul(0.6)))
      .mul(smoothstep(0, 0.04, depth)).mul(mix(REFLECTION_GLARE_FLOOR, 1, highlight)).toVar();
    const out = vec4(0, 0, 0, -1).toVar();
    If(weight.greaterThan(0.004), () => {
      const mirrored = reflect(view.negate(), normal);
      const mirror = normalize(vec3(mirrored.x, max(mirrored.y, 0.03), mirrored.z));
      const lift = iceFloes ? mix(SSR_CALM_LIFT, SSR_START_LIFT, math.swellCalm(depth, flow)) : float(SSR_START_LIFT);
      const origin = cameraViewMatrix.mul(vec4(world.add(vec3(0, lift, 0)), 1)).xyz;
      const hit = traceReflection(origin, cameraViewMatrix.mul(vec4(mirror, 0)).xyz);
      out.assign(vec4(hit.rgb, weight.mul(hit.a)));
    });
    return out;
  })() as TslNode;
  material.colorNode = output.rgb;
  material.opacityNode = output.a;
  material.blending = NoBlending;
  material.toneMapped = false;
  return material;
};
