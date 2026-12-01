import type { IUniform } from "three";
import { abs, attribute, clamp, float, floor, fract, length, max, mix, screenCoordinate, sin, smoothstep, step,
  texture, vec2, vec3, vec4 } from "three/tsl";
import {
  CustomBlending, type Material, MeshBasicNodeMaterial, OneFactor, OneMinusSrcAlphaFactor, type Texture
} from "three/webgpu";

import { createSurfaceColorTail, premultiplyDisplay } from "./surface-output";
import { bindScalar, bindVector, createUniformBindings, syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** RAIN: the precipitation overlay is a RawShaderMaterial tagged for the presenter. */
export const isRainMaterial = (material: Material) =>
  (material as { userData?: { wgRain?: boolean } }).userData?.wgRain === true;

/**
 * TSL twin of the full-screen precipitation overlay (rain-glsl.ts RAIN_OVERLAY_GLSL with
 * three-rain.ts): slanted rain streaks or swaying snowflakes in two layers, the storm's screen
 * flash, premultiplied over the scene. GLSL counts gl_FragCoord from the bottom, TSL's screen
 * coordinate from the top, so y is flipped (the rain falls down on both).
 */
export const createTslRainMaterial = (sourceMaterial: Material): Material | null => {
  const uniforms = (sourceMaterial as { uniforms?: Record<string, IUniform> }).uniforms;
  const noise = uniforms?.uNoiseTexture?.value as Texture | undefined;
  if (!uniforms || !noise || !uniforms.uPrecipitation) return null;
  const bindings = createUniformBindings("rain", uniforms);
  const viewport = bindVector(bindings, "uViewportSize", 2) as TslNode;
  const precipitation = bindScalar(bindings, "uPrecipitation") as TslNode;
  const snowfall = bindScalar(bindings, "uSnowfall") as TslNode;
  const lightning = bindScalar(bindings, "uLightning") as TslNode;
  const time = bindScalar(bindings, "uTime") as TslNode;
  const wind = bindVector(bindings, "uWind", 2) as TslNode;
  const ambientSky = bindVector(bindings, "uAmbientSky", 3) as TslNode;
  const sunColor = bindVector(bindings, "uSunColor", 3) as TslNode;
  const noiseAt = (cell: TslNode): TslNode => texture(noise, cell.add(0.5).div(197)) as TslNode;

  const rainLayer = (uv: TslNode, columns: number, speed: number, slant: TslNode): TslNode => {
    const column = floor(vec2(uv.x.mul(columns), uv.y.mul(columns * 0.09))) as TslNode;
    const angleSeed = noiseAt(column).r as TslNode;
    const localSlant = slant.add(angleSeed.sub(0.5).mul(0.24)) as TslNode;
    const localSpeed = angleSeed.mul(0.56).add(0.72).mul(speed) as TslNode;
    const p = vec2(uv.x.mul(columns).add(uv.y.mul(localSlant).mul(columns)),
      uv.y.mul(columns * 0.09).add(time.mul(localSpeed))) as TslNode;
    const f = fract(p) as TslNode;
    const seed = noiseAt(floor(p)).r as TslNode;
    const present = step(0.48, fract(seed.mul(17.31))) as TslNode;
    const streak = float(1).sub(smoothstep(0, 0.08, abs(f.x.sub(fract(seed.mul(3.7)))))) as TslNode;
    const drop = smoothstep(0, 0.3, f.y).mul(float(1).sub(smoothstep(0.45, 0.85, f.y))) as TslNode;
    return streak.mul(drop).mul(present) as TslNode;
  };

  const snowLayer = (uv: TslNode, cells: number, speed: number, offset: number): TslNode => {
    const sway = sin(time.mul(0.8).add(uv.y.mul(7)).add(offset)).mul(0.25).add(wind.x.mul(time).mul(0.04));
    const p = vec2(uv.x.mul(cells).add(sway), uv.y.mul(cells).add(time.mul(speed))) as TslNode;
    const f = fract(p) as TslNode;
    const seed = noiseAt(floor(p).add(offset)).g as TslNode;
    const present = step(0.5, fract(seed.mul(13.7))) as TslNode;
    const centre = vec2(fract(seed.mul(7.13)), fract(seed.mul(3.31))).mul(0.6).add(0.2) as TslNode;
    const radius = fract(seed.mul(5.7)).mul(0.06).add(0.06) as TslNode;
    return present.mul(float(1).sub(smoothstep(radius.mul(0.3), radius, length(f.sub(centre))))) as TslNode;
  };

  const fragment = vec2(screenCoordinate.x, viewport.y.sub(screenCoordinate.y)) as TslNode;
  const raw = fragment.div(viewport) as TslNode;
  const uv = vec2(raw.x.mul(viewport.x.div(viewport.y)), raw.y) as TslNode;
  const slant = clamp(wind.x.mul(0.12), -0.4, 0.4) as TslNode;
  const rain = rainLayer(uv, 70, 6, slant).mul(0.32)
    .add(rainLayer(uv.add(vec2(0.37, 0.11)), 130, 4.2, slant).mul(0.6 * 0.22))
    .mul(float(1).sub(snowfall)).mul(snowfall.lessThan(1).select(1, 0)) as TslNode;
  const snow = snowLayer(uv, 24, 0.55, 0).mul(0.85)
    .add(snowLayer(uv.add(vec2(0.21, 0.53)), 46, 0.35, 41).mul(0.6 * 0.6))
    .mul(snowfall).mul(snowfall.greaterThan(0).select(1, 0)) as TslNode;
  const flash = clamp(lightning, 0, 1) as TslNode;
  const alpha = max(rain.add(snow).mul(precipitation).add(precipitation.mul(0.07)), flash.mul(0.3)) as TslNode;
  let color = mix(vec3(0.82, 0.86, 0.92), ambientSky.add(sunColor.mul(0.2)), 0.4) as TslNode;
  color = mix(color, vec3(0.95, 0.97, 1), snow.div(max(rain.add(snow), 0.001)));
  color = mix(color, vec3(0.9, 0.95, 1), flash.mul(0.55));
  // GLSL colorOutputPremultiplied: the colour transform on the straight colour, its coverage floored.
  const premultiplied = color.mul(alpha) as TslNode;
  const coverage = max(max(alpha, max(premultiplied.r, max(premultiplied.g, premultiplied.b))), 1 / 255) as TslNode;
  const finish = createSurfaceColorTail(bindings);
  const position = attribute("position", "vec3") as TslNode;
  const material = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, transparent: true });
  material.name = "wg6:rain";
  material.vertexNode = vec4(position.xy, 0, 1);
  material.colorNode = premultiplyDisplay(finish(premultiplied.div(coverage)), coverage);
  material.opacityNode = alpha;
  material.blending = CustomBlending;
  material.blendSrc = OneFactor;
  material.blendDst = OneMinusSrcAlphaFactor;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  return material;
};
