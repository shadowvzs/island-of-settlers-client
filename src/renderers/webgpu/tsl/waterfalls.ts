import { abs, attribute, Discard, exp, float, Fn, max, min, mix, smoothstep, varying, vec2, vec3,
  vec4 } from "three/tsl";
import { type Material, MeshBasicNodeMaterial } from "three/webgpu";

import { FOAM_GLARE_FLOOR } from "../../../render-common/highlights";
import { WATERFALL_DISPLAY_PEAK } from "../../../render-common/shaders/waterfall-glsl";
import { SHEET_LIFT, SHEET_SINK } from "../../../render-common/water/waterfall-mesh";
import { colorSrgbDecode, colorSrgbEncode } from "./color-output";
import { createFaunaScene } from "./flyer-common";
import { createSurfaceAir, createSurfaceColorTail, surfaceLinearCapture } from "./surface-output";
import { bindScalar, syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

const FALL_WATER = vec3(0.5, 0.68, 0.74);
const FALL_FOAM = vec3(0.92, 0.95, 0.96);

/** WATERFALLS: the sheet/foam material is a RawShaderMaterial tagged for the presenter. */
export const isWaterfallSheetMaterial = (material: Material) =>
  (material as { userData?: { wgWaterfallSheet?: boolean } }).userData?.wgWaterfallSheet === true;

/** WATERFALL_GLARE_GLSL `capFallGlare` on the tail's linear output: the display peak stays at 0.86. */
const capFallGlare = (linear: TslNode): TslNode => {
  const display = colorSrgbEncode(linear) as TslNode;
  const peak = max(display.r, max(display.g, display.b)) as TslNode;
  const capped = colorSrgbDecode(display.mul(min(1, float(WATERFALL_DISPLAY_PEAK).div(max(peak, 1e-4)))));
  return surfaceLinearCapture.greaterThan(0.5).select(linear, capped) as TslNode;
};

/** Height of a sheet point above the pool surface (waterfall-mesh.ts writeSheet). */
const fallAbovePool = (along: TslNode, height: TslNode): TslNode =>
  height.add(SHEET_LIFT).mul(float(1).sub(along)).sub(along.mul(SHEET_SINK)) as TslNode;

/**
 * TSL twin of the waterfall sheet and impact foam (waterfall-glsl.ts WATERFALL_GLSL): scrolling
 * streaks, white water towards the foot, the ragged dissolving foot, the churning foam disc,
 * prop light, fog of war and the display glare cap.
 */
export const createTslWaterfallSheetMaterial = (sourceMaterial: Material): Material | null => {
  const fauna = createFaunaScene("waterfall", sourceMaterial);
  if (!fauna) return null;
  const { scene } = fauna;
  const time = scene.time;
  const highlight = bindScalar(fauna.bindings, "uHighlight") as TslNode;
  const position = attribute("position", "vec3") as TslNode;
  const world = varying(position, "vFallWorld") as TslNode;
  const uv = varying(attribute("uv", "vec2"), "vFallUv") as TslNode;
  const extra = varying(attribute("extra", "vec4"), "vFallExtra") as TslNode;
  const foamColor = FALL_FOAM.mul(mix(FOAM_GLARE_FLOOR, 1, highlight)) as TslNode;
  // Sheet (extra.x 0): two streak layers scrolling down, the curved, streak-broken foot.
  const height = extra.z as TslNode;
  const along = uv.y.mul(height.mul(1.2).add(1.5)) as TslNode;
  const streak = scene.valueNoise(vec2(uv.x.mul(7).add(extra.w.mul(13)), along.mul(0.7).sub(time.mul(1.9))));
  const fine = scene.valueNoise(vec2(uv.x.mul(19).sub(extra.w.mul(7)), along.mul(1.9).sub(time.mul(3.4))));
  const water = streak.mul(0.6).add(fine.mul(0.4)) as TslNode;
  const above = fallAbovePool(uv.y, height) as TslNode;
  const impact = float(1).sub(smoothstep(0, 0.45, above)) as TslNode;
  const foam = smoothstep(0.42, 0.8, water.add(uv.y.mul(0.35)).add(impact.mul(0.3))) as TslNode;
  const ragged = streak.sub(0.5).mul(0.12) as TslNode;
  const edges = smoothstep(0, ragged.add(0.16), uv.x)
    .mul(float(1).sub(smoothstep(ragged.negate().add(0.84), 1, uv.x))) as TslNode;
  const breakup = smoothstep(0.12, 0.42, water.add(0.3).sub(abs(uv.x.sub(0.5)).mul(0.7))) as TslNode;
  const side = uv.x.sub(0.5).mul(2) as TslNode;
  const line = float(-0.03).add(side.mul(side).mul(0.35)).add(streak.sub(0.5).mul(0.12))
    .add(fine.sub(0.5).mul(0.06)) as TslNode;
  const foot = smoothstep(line, line.add(0.2), above) as TslNode;
  const sheetAlpha = edges.mul(breakup).mul(mix(0.72, 0.94, foam)).mul(smoothstep(0, 0.1, uv.y))
    .mul(foot) as TslNode;
  const sheet = vec4(mix(FALL_WATER, foamColor, foam), sheetAlpha) as TslNode;
  // Foam disc (extra.x 1): churn and bubbles in a soft ring, a noise-broken rim.
  const radius = uv.x as TslNode;
  const churn = scene.valueNoise(world.xz.mul(2.6).add(vec2(time.mul(0.7), time.mul(-0.45)))) as TslNode;
  const bubbles = scene.valueNoise(world.xz.mul(6.3).sub(vec2(time.mul(0.3), time.mul(0.9)))) as TslNode;
  const ringOffset = radius.sub(0.3).div(0.2) as TslNode;
  const disc = smoothstep(0.3, 0.75, churn.mul(0.55).add(bubbles.mul(0.45)).add(float(1).sub(radius).mul(0.35))
    .add(exp(ringOffset.mul(ringOffset).negate()).mul(0.3))) as TslNode;
  const rim = float(1).sub(smoothstep(0.35, 0.95, radius.add(churn.sub(0.5).mul(0.35)))) as TslNode;
  const surface = extra.x.lessThan(0.5).select(sheet, vec4(foamColor, disc.mul(rim).mul(0.8))) as TslNode;
  const lit = scene.lighting.lightSurface(surface.rgb, vec3(0, 1, 0), float(1), float(1), world.xz) as TslNode;
  const fogged = fauna.applyFogOfWar(lit, extra.y, world.xz);
  const finish = createSurfaceColorTail(fauna.bindings);
  const air = createSurfaceAir(fauna.bindings);
  const material = new MeshBasicNodeMaterial({ depthWrite: false, side: sourceMaterial.side, transparent: true });
  material.name = "wg6:waterfall";
  material.positionNode = position;
  material.colorNode = Fn(() => {
    Discard(scene.hidden(extra.y, world.xz).or(surface.a.lessThan(0.02)));
    return capFallGlare(finish(fogged, air.toward(world)));
  })();
  material.opacityNode = surface.a;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(fauna.bindings);
  return material;
};

