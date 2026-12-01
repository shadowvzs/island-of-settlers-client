import { abs, attribute, cameraPosition, cameraProjectionMatrix, clamp, Discard, dot, float, Fn, max, mix,
  modelViewMatrix, normalize, pow, reflect, sin, smoothstep, varying, vec2, vec3, vec4 } from "three/tsl";
import { type Material, MeshBasicNodeMaterial, NoBlending, type Texture } from "three/webgpu";

import { ICE_COLORS } from "../../../render-common/shaders/ice-floe-glsl";
import { SEASON_ICE_RAMP } from "../../../render-common/shaders/season-ground-glsl";
import { createFaunaScene, type FaunaScene } from "./flyer-common";
import { evaluateSkySh } from "./lighting";
import { createNoiseNodes } from "./noise";
import { createWinterNodes } from "./prop-winter";
import { sunShadowAt } from "./sun-shadow";
import { createSurfaceAir, createSurfaceColorTail, surfaceLinearCapture } from "./surface-output";
import { bindScalar, bindVector, bindVector3Array, syncUniformBindings } from "./uniform-bindings";
import { createWaterMathNodes } from "./water-math";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

const ICE_SNOW = vec3(...ICE_COLORS.snow);
const ICE_TOP = vec3(...ICE_COLORS.top);
const ICE_WALL = vec3(...ICE_COLORS.wall);
const ICE_DEEP = vec3(...ICE_COLORS.deep);
const ICE_GLOW = vec3(...ICE_COLORS.glow);
const ICE_UNDERWATER = vec3(...ICE_COLORS.underwater);

/** GLSL getIceUnderwaterFade: deeper and grazing views of the foot fade into the water. */
const getUnderwaterFade = (height: TslNode, view: TslNode): TslNode =>
  max(clamp(height.negate().div(0.2), 0, 1), float(1).sub(smoothstep(0.2, 0.75, abs(view.y)))) as TslNode;

/** ICE-FLOES: the floe materials are RawShaderMaterials tagged for the presenter (main or depth). */
export const iceFloePassOf = (material: Material): "main" | "depth" | undefined =>
  (material as { userData?: { wgIceFloe?: "main" | "depth" } }).userData?.wgIceFloe;

/** ICE_FLOE_VERTEX_GLSL: the floe on the calmed swell, bobbing, grown by the season's ice ramp. */
const createFloeVertex = (fauna: FaunaScene, seasonIce: boolean) => {
  const centre = attribute("iceCenter", "vec4") as TslNode;
  const data = attribute("iceData", "vec4") as TslNode;
  const position = attribute("position", "vec3") as TslNode;
  const normal = attribute("normal", "vec3") as TslNode;
  const time = fauna.scene.time;
  const math = createWaterMathNodes({ highlight: bindScalar(fauna.bindings, "uHighlight"), time });
  const swell = math.swell(centre.xz).mul(math.swellCalm(centre.w, vec2(0))) as TslNode;
  const bob = sin(time.mul(0.7).add(data.z.mul(40))).mul(0.008) as TslNode;
  let growth: TslNode = float(1);
  const snowMap = fauna.uniforms.uSnowMap?.value as Texture | null | undefined;
  if (seasonIce && snowMap) {
    // GLSL getFloeGrowth: the theme winter at the centre, or the season's ice ramp where it is more.
    const cover = bindVector(fauna.bindings, "uSeasonCover", 4) as TslNode;
    const themeWinter = createWinterNodes(snowMap, fauna.scene.valueNoise).snowAt(centre.xz) as TslNode;
    growth = max(smoothstep(0.35, 0.8, themeWinter), smoothstep(SEASON_ICE_RAMP[0], SEASON_ICE_RAMP[1], cover.w));
  }
  const world = centre.xyz.add(position.mul(growth)) as TslNode;
  const lifted = world.add(vec3(0, swell.x.add(bob).add(dot(position.xz, swell.yz)), 0)) as TslNode;
  return {
    clip: cameraProjectionMatrix.mul(modelViewMatrix).mul(vec4(lifted, 1)) as TslNode,
    ice: varying(data, "vIceData") as TslNode,
    normal: varying(normalize(normal.sub(vec3(swell.y, 0, swell.z).mul(normal.y))), "vIceNormal") as TslNode,
    world: varying(lifted, "vIceWorld") as TslNode
  };
};

/**
 * TSL twin of the ice floes (three-ice-floes.ts, ice-floe-glsl.ts): the slab on the swell, relief,
 * snow drifts, wall/top albedo, translucency, glint and sky sheen, the cold hue kept at dusk. In the
 * seabed capture (surfaceLinearCapture) only the submerged foot draws, its alpha the share of the
 * water column above it like a fish (NoBlending keeps that alpha). `depth` is the sun-shadow caster.
 */
export const createTslIceFloeMaterial = (sourceMaterial: Material): Material | null => {
  const pass = iceFloePassOf(sourceMaterial);
  const fauna = createFaunaScene(`ice-floe-${pass}`, sourceMaterial);
  if (!pass || !fauna) return null;
  const defines = (sourceMaterial as { defines?: Record<string, unknown> }).defines ?? {};
  const vertex = createFloeVertex(fauna, defines.SEASON_ICE !== undefined);
  const { scene } = fauna;
  const hidden = scene.hidden(float(1), vertex.world.xz) as TslNode;
  const material = new MeshBasicNodeMaterial({ side: sourceMaterial.side });
  material.vertexNode = vertex.clip;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(fauna.bindings);
  if (pass === "depth") {
    material.name = "wg6:ice-floe-depth";
    material.colorWrite = false;
    material.colorNode = Fn(() => {
      Discard(hidden);
      return vec3(0);
    })();
    return material;
  }
  const noise = createNoiseNodes(fauna.uniforms.uNoiseTexture!.value as Texture);
  const skyReflection = bindVector3Array(fauna.bindings, "uSkyReflection", 9);
  const highlight = bindScalar(fauna.bindings, "uHighlight") as TslNode;
  const finish = createSurfaceColorTail(fauna.bindings);
  const air = createSurfaceAir(fauna.bindings);
  material.name = "wg6:ice-floe";
  material.colorNode = Fn(() => {
    const world = vertex.world;
    const xz = world.xz as TslNode;
    const ice = vertex.ice;
    const view = normalize(cameraPosition.sub(world)) as TslNode;
    const sunVisibility = sunShadowAt(fauna.uniforms, world.add(vec3(0, 0.04, 0))) as TslNode;
    const base = normalize(vertex.normal) as TslNode;
    const tilt = noise.valueNoise4(xz.mul(1.4)).zw.sub(0.5).mul(0.35)
      .add(noise.valueNoise4(xz.mul(4.6)).xy.sub(0.5).mul(0.12)) as TslNode;
    const normal = normalize(base.add(vec3(tilt.x, 0, tilt.y).mul(smoothstep(0.6, 0.95, base.y)))).toVar() as TslNode;
    const drift = noise.fbm3(xz.mul(1.1).add(ice.z.mul(17))).add(noise.valueNoise(xz.mul(5.3)).sub(0.5).mul(0.12));
    const snow = ice.x.mul(smoothstep(0.3, 0.5, drift.add(ice.x.mul(0.08)))).toVar() as TslNode;
    const below = clamp(float(1).sub(ice.y.div(max(ice.w, 0.05))), 0, 1.4) as TslNode;
    const wall = mix(ICE_WALL, ICE_DEEP, smoothstep(0.1, 1.1, below))
      .mul(noise.valueNoise(xz.mul(2.7)).mul(0.12).add(0.94)) as TslNode;
    const bare = ICE_TOP.mul(noise.valueNoise(xz.mul(4.1).add(ice.z.mul(5))).mul(0.12).add(0.93)) as TslNode;
    const wet = float(1).sub(smoothstep(-0.01, 0.045, ice.y)) as TslNode;
    const topness = smoothstep(0.5, 0.88, normal.y).toVar() as TslNode;
    const albedo = mix(wall, mix(bare, ICE_SNOW, snow), topness).mul(mix(1, 0.85, wet)) as TslNode;
    const wrap = clamp(dot(normal, scene.sun).add(0.6).div(1.6), 0, 1) as TslNode;
    const back = pow(clamp(dot(view.negate(), scene.sun), 0, 1), 4) as TslNode;
    const rim = pow(float(1).sub(clamp(dot(normal, view), 0, 1)), 3) as TslNode;
    const walls = float(1).sub(topness) as TslNode;
    const sunLight = scene.sunColor.mul(scene.lighting.cloudShadow(xz)) as TslNode;
    const transmission = ICE_GLOW.mul(sunLight.mul(wrap.mul(0.08).add(back.mul(0.25))).mul(walls)
      .add(scene.lighting.skyIrradiance(normal).mul(rim).mul(0.12))
      .add(scene.lighting.skyIrradiance(vec3(0, 1, 0)).mul(0.14).mul(walls))) as TslNode;
    const ripple = noise.valueNoise4(xz.mul(3.3)).xy.sub(0.5).mul(0.12) as TslNode;
    const bumped = normalize(normal.add(vec3(ripple.x, 0, ripple.y).mul(normal.y))) as TslNode;
    const facing = max(dot(bumped, normalize(scene.sun.add(view))), 0) as TslNode;
    const gloss = float(1).sub(snow) as TslNode;
    const glint = pow(facing, 400).mul(gloss).mul(0.6).add(pow(facing, 16).mul(snow).mul(0.03)) as TslNode;
    const fresnel = pow(float(1).sub(clamp(dot(bumped, view), 0, 1)), 5).mul(0.96).add(0.04) as TslNode;
    const specular = evaluateSkySh(skyReflection, reflect(view.negate(), bumped)).mul(fresnel).mul(gloss).mul(0.12)
      .add(scene.sunColor.mul(glint).mul(sunVisibility).mul(scene.lighting.cloudShadow(xz)).mul(highlight)) as TslNode;
    const lit = scene.lighting.lightSurface(albedo, normal, sunVisibility, float(1), xz).add(transmission.mul(albedo))
      .add(specular).toVar() as TslNode;
    const brightness = dot(lit, vec3(0.299, 0.587, 0.114)) as TslNode;
    const warmth = clamp(lit.r.sub(lit.b.mul(0.85)).div(max(brightness, 1e-3)).mul(3), 0, 1) as TslNode;
    const cold = mix(lit, brightness.mul(vec3(0.66, 0.9, 1.1)), mix(0.55, 0.3, topness).mul(warmth)) as TslNode;
    const capture = surfaceLinearCapture.greaterThan(0.5) as TslNode;
    Discard(hidden.or(capture.and(ice.y.greaterThan(0))));
    const foot = ICE_UNDERWATER.mul(scene.lighting.lightSurface(vec3(1), vec3(0, 1, 0), float(1), float(1), xz))
      .mul(mix(1, 0.3, getUnderwaterFade(ice.y, view))) as TslNode;
    return capture.select(foot, finish(fauna.applyFogOfWar(cold, float(1), xz), air.toward(world)));
  })();
  const view = normalize(cameraPosition.sub(vertex.world)) as TslNode;
  // GLSL getIceUnderwaterColumn in the capture; the floe itself stays opaque.
  material.opacityNode = surfaceLinearCapture.greaterThan(0.5)
    .select(getUnderwaterFade(vertex.ice.y, view).mul(0.13).add(0.52), float(1)) as TslNode;
  material.blending = NoBlending;
  return material;
};
