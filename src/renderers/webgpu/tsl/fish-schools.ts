import type { IUniform } from "three";
import {
  attribute, cameraPosition, clamp, cos, Discard, dot, exp, faceDirection, float, Fn, max, normalize, pow,
  reflect, sin, smoothstep, uniform, varying, vec3
} from "three/tsl";
import { type Material, MeshBasicNodeMaterial, NoBlending, type Texture } from "three/webgpu";

import { FISH_CAPTURE } from "../../../render-common/fish-schools/fish-capture";
import { getFishScaleRows, paintFish } from "./fish-paint";
import { createFogNodes } from "./fog";
import { createLiveFogSampler } from "./live-fog";
import { createNoiseNodes } from "./noise";
import { sunShadowAt } from "./sun-shadow";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { createTerrainLighting } from "./terrain-nodes";
import {
  bindColor, bindScalar, bindVector, createUniformBindings, syncUniformBindings, type UniformBindings
} from "./uniform-bindings";
import { createWaterGroundNodes } from "./water-ground";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

interface FishSource {
  uniforms?: Record<string, IUniform>;
}

/** FISH-SCHOOLS: the swimmer and seabed shadow materials are RawShaderMaterials tagged for the presenter. */
export const isFishMaterial = (material: Material) =>
  (material as { userData?: { wgFish?: boolean } }).userData?.wgFish === true;

export const isSeabedShadowMaterial = (material: Material) =>
  (material as { userData?: { wgSeabedShadow?: boolean } }).userData?.wgSeabedShadow === true;

/** GLSL HEADING_TURN_GLSL `turn`: a turn about the vertical axis. */
const turn = (value: TslNode, heading: TslNode): TslNode => {
  const c = cos(heading) as TslNode;
  const s = sin(heading) as TslNode;
  return vec3(value.x.mul(c).sub(value.z.mul(s)), value.y, value.x.mul(s).add(value.z.mul(c))) as TslNode;
};

const pitchUp = (value: TslNode, angle: TslNode): TslNode => {
  const c = cos(angle) as TslNode;
  const s = sin(angle) as TslNode;
  return vec3(value.x.mul(c).sub(value.y.mul(s)), value.x.mul(s).add(value.y.mul(c)), value.z) as TslNode;
};

/** The shared scene light, fog, caustics and colour tail of both fish materials. */
const createFishScene = (bindings: UniformBindings, sourceMaterial: Material, noiseTexture: Texture) => {
  const { fbm3, valueNoise } = createNoiseNodes(noiseTexture);
  const sun = bindVector(bindings, "uSunDirection", 3) as TslNode;
  const sunColor = bindVector(bindings, "uSunColor", 3) as TslNode;
  const rain = bindScalar(bindings, "uRain") as TslNode;
  const time = bindScalar(bindings, "uTime") as TslNode;
  const lighting = createTerrainLighting(bindings, sourceMaterial, fbm3, { rain, sun, sunColor });
  const water = createWaterGroundNodes({ cloudShadow: lighting.cloudShadow, sunColor, sunDirection: sun,
    sunVisibility: float(1), time, valueNoise });
  const liveFog = createLiveFogSampler(bindings);
  /** GLSL isHiddenByFog: the fog-of-war hides the prop (with a noisy edge). */
  const hidden = (fogValue: TslNode, xz: TslNode): TslNode =>
    liveFog(fogValue, xz).lessThan(float(0.24).add(valueNoise(xz.mul(0.7)).mul(0.16))) as TslNode;
  return { fbm3, hidden, lighting, rain, sun, sunColor, time, valueNoise, water };
};

const readNumber = (uniforms: Record<string, IUniform>, key: string) => Number(uniforms[key]?.value ?? 0);

/** The swimmer's world position, bent normal and rest-pose body coordinates (FISH_VERTEX_GLSL). */
const createFishVertex = (uniforms: Record<string, IUniform>) => {
  const fishLength = readNumber(uniforms, "uLength");
  const thickness = readNumber(uniforms, "uThickness");
  const position = attribute("position", "vec3") as TslNode;
  const normal = attribute("normal", "vec3") as TslNode;
  const placement = attribute("iPosition", "vec4") as TslNode;
  const motion = attribute("iMotion", "vec4") as TslNode;
  const along = position.x.div(fishLength) as TslNode;
  const behind = max(float(0.15).sub(along), 0) as TslNode;
  const wave = motion.z.sub(along.mul(5)) as TslNode;
  const bend = motion.w.mul(fishLength).mul(sin(wave)).mul(behind).mul(behind).mul(2.2) as TslNode;
  const slope = motion.w.mul(-2.2).mul(cos(wave).mul(5).mul(behind).mul(behind)
    .add(sin(wave).mul(2).mul(behind))) as TslNode;
  const local = vec3(position.x, position.y, position.z.add(bend)) as TslNode;
  const bent = normalize(vec3(normal.x.sub(slope.mul(normal.z)), normal.y, normal.z)) as TslNode;
  const world = placement.xyz.add(turn(pitchUp(local, motion.y), motion.x).mul(placement.w)) as TslNode;
  return {
    body: varying(position.div(vec3(fishLength, fishLength, fishLength * thickness)), "vFishBody") as TslNode,
    fin: varying(attribute("fin", "float"), "vFishFin") as TslNode,
    look: varying(attribute("iLook", "vec4"), "vFishLook") as TslNode,
    normal: varying(turn(pitchUp(bent, motion.y), motion.x), "vFishNormal") as TslNode,
    world,
    worldVarying: varying(world, "vFishWorld") as TslNode
  };
};

/**
 * TSL twin of the swimming fish (three-fish-schools-glsl.ts FISH_VERTEX/FRAGMENT_GLSL): the tail
 * wave, the painted species, the seabed light with caustics on the back and the flank sheen. It is
 * drawn only into the seabed capture, so the colour tail keeps linear radiance and the alpha marks
 * the fish's depth share for the water (FISH_CAPTURE).
 */
export const createTslFishMaterial = (sourceMaterial: Material): Material | null => {
  const uniforms = (sourceMaterial as FishSource).uniforms;
  const noiseTexture = uniforms?.uNoiseTexture?.value as Texture | undefined;
  if (!uniforms || !noiseTexture || uniforms.uLength === undefined) return null;
  const bindings = createUniformBindings("fish", uniforms);
  const scene = createFishScene(bindings, sourceMaterial, noiseTexture);
  const fog = createFogNodes({ fbm3: scene.fbm3, liveFog: createLiveFogSampler(bindings), noiseTexture });
  const viewDirection = bindVector(bindings, "uViewDirection", 3) as TslNode;
  const vertex = createFishVertex(uniforms);
  const world = vertex.worldVarying;
  const [shade, fogValue, depth, column] = [vertex.look.x, vertex.look.y, vertex.look.z, vertex.look.w];
  const orthographic = uniform(0).onRenderUpdate(({ camera }) =>
    (camera as { isOrthographicCamera?: boolean }).isOrthographicCamera === true ? 1 : 0) as TslNode;
  const normal = normalize(vertex.normal).mul(faceDirection) as TslNode;
  const sunVisibility = sunShadowAt(uniforms, world) as TslNode;
  const scales = getFishScaleRows(vertex.body) as TslNode;
  const paint = {
    accent: bindColor(bindings, "uAccent"), back: bindColor(bindings, "uBack"), belly: bindColor(bindings, "uBelly"),
    fin: bindColor(bindings, "uFinColor"), marking: readNumber(uniforms, "uMarking"), side: bindColor(bindings, "uSide")
  };
  // A darker outline where the body turns away from the eye: the shape separates from the water.
  const toEye = orthographic.greaterThan(0.5).select(viewDirection, normalize(cameraPosition.sub(world))) as TslNode;
  const outline = smoothstep(0.55, 0.95, float(1).sub(dot(normal, toEye).abs()))
    .mul(float(1).sub(vertex.fin)) as TslNode;
  const albedo = paintFish(paint, vertex.body, vertex.fin, scales).mul(shade)
    .mul(float(1).sub(outline.mul(0.5))) as TslNode;
  const entry = world.xz.add(scene.water.refractedSunOffset().mul(depth)) as TslNode;
  const causticSun = sunVisibility.mul(scene.lighting.cloudShadow(entry))
    .mul(smoothstep(0.04, 0.3, scene.sun.y)) as TslNode;
  const caustic = scene.water.caustics(entry).mul(scene.sunColor).mul(0.4).mul(exp(depth.mul(-0.9)))
    .mul(causticSun).mul(max(normal.y, 0)) as TslNode;
  const flash = pow(max(dot(normal, normalize(scene.sun.add(viewDirection))), 0), 10) as TslNode;
  const sky = scene.lighting.skyIrradiance(reflect(viewDirection.negate(), normal)).mul(0.1) as TslNode;
  const sheen = scene.sunColor.mul(flash).mul(sunVisibility).mul(0.3).add(sky)
    .mul(readNumber(uniforms, "uSheen")).mul(float(1).sub(vertex.fin)).mul(scales.mul(0.8).add(0.6)) as TslNode;
  const color = scene.lighting.lightSurface(albedo, normal, sunVisibility, float(1), world.xz)
    .add(albedo.mul(caustic)).add(sheen) as TslNode;
  const fogged = fog.applyFogOfWar(color, fogValue, world.xz, bindVector(bindings, "uWorldSize", 2), scene.time,
    bindScalar(bindings, "uExplorationFog"), bindScalar(bindings, "uFogOfWarLit"),
    bindVector(bindings, "uFogColor", 3), scene.rain, viewDirection, scene.sun, scene.sunColor) as TslNode;
  const finish = createSurfaceColorTail(bindings);
  const air = createSurfaceAir(bindings);
  const share = clamp(depth.div(max(column, 1e-3)), 0, 1) as TslNode;
  const material = new MeshBasicNodeMaterial({ side: sourceMaterial.side, transparent: false });
  material.name = "wg6:fish";
  material.positionNode = vertex.world;
  // GLSL `if (isHiddenByFog(...)) discard;`: the statement must stay in the fragment stack.
  material.colorNode = Fn(() => {
    Discard(scene.hidden(fogValue, world.xz));
    return finish(fogged, air.toward(world));
  })();
  // NoBlending keeps the alpha the water reads (an opaque NormalBlending material writes 1).
  material.opacityNode = share.mul(FISH_CAPTURE.depthAlpha[1]).add(FISH_CAPTURE.depthAlpha[0]) as TslNode;
  material.blending = NoBlending;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  return material;
};

/**
 * TSL twin of the soft seabed shadow (FISH_SHADOW_VERTEX/FRAGMENT_GLSL): an ellipse per swimmer or
 * floating hull, shifted along the refracted sun ray and wider and fainter the higher it floats.
 */
export const createTslSeabedShadowMaterial = (sourceMaterial: Material): Material | null => {
  const uniforms = (sourceMaterial as FishSource).uniforms;
  const noiseTexture = uniforms?.uNoiseTexture?.value as Texture | undefined;
  if (!uniforms || !noiseTexture) return null;
  const bindings = createUniformBindings("seabed-shadow", uniforms);
  const scene = createFishScene(bindings, sourceMaterial, noiseTexture);
  const position = attribute("position", "vec3") as TslNode;
  const place = attribute("iShadow", "vec4") as TslNode;
  const shape = attribute("iShadowShape", "vec4") as TslNode;
  const height = shape.y as TslNode;
  const spread = place.w.mul(height.mul(0.9).add(1)) as TslNode;
  const local = vec3(position.x.mul(0.55).mul(spread), 0, position.z.mul(0.22).mul(spread)) as TslNode;
  const centre = place.xz.sub(scene.water.refractedSunOffset().mul(height)) as TslNode;
  const worldPosition = vec3(centre.x, place.y.add(0.03), centre.y).add(turn(local, shape.x)) as TslNode;
  const world = varying(worldPosition, "vShadowWorld") as TslNode;
  const footprint = varying(position.xz, "vShadowLocal") as TslNode;
  const fogValue = varying(shape.z, "vShadowFog") as TslNode;
  const strength = varying(shape.w.mul(exp(height.mul(-0.8))).mul(smoothstep(0.08, 0.35, scene.sun.y)),
    "vShadowStrength") as TslNode;
  const falloff = float(1).sub(dot(footprint, footprint)) as TslNode;
  const light = sunShadowAt(uniforms, world).mul(scene.lighting.cloudShadow(world.xz)) as TslNode;
  const material = new MeshBasicNodeMaterial({
    depthTest: sourceMaterial.depthTest,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: sourceMaterial.polygonOffsetFactor,
    polygonOffsetUnits: sourceMaterial.polygonOffsetUnits,
    side: sourceMaterial.side,
    transparent: true
  });
  material.name = "wg6:seabed-shadow";
  material.positionNode = worldPosition;
  material.colorNode = Fn(() => {
    Discard(falloff.lessThanEqual(0).or(scene.hidden(fogValue, world.xz)));
    return vec3(0);
  })();
  material.opacityNode = strength.mul(0.42).mul(falloff).mul(falloff).mul(light) as TslNode;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  return material;
};
