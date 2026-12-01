import type { IUniform } from "three";
import {
  abs, cross, dFdx, dFdy, Discard, dot, float, floor, Fn, fract, fwidth, inverseSqrt, length, mat3, max, mix, normalize,
  pow, sin, smoothstep, step, texture, vec2, vec3
} from "three/tsl";
import { GreaterDepth, type Material, MeshBasicNodeMaterial, type Texture } from "three/webgpu";

import { SILHOUETTE_ALPHA, SILHOUETTE_COLOR } from "../../../render-common/wildlife/animal-silhouette";
import { getSpotMask, shadeRabbitCoat } from "./animal-coat";
import { type AnimalLayerValues, createAnimalLayerValues } from "./animal-layer";
import { type AnimalVertex, createAnimalVertex } from "./animal-rig";
import { colorSrgbDecode } from "./color-output";
import { createFogNodes } from "./fog";
import { createLiveFogSampler } from "./live-fog";
import { perturbDerivativeNormal } from "./prop-bark";
import { createSceneLight } from "./scene-light";
import { sunShadowAt } from "./sun-shadow";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { bindScalar, bindVector, createUniformBindings, syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** The pass of an animal material (createAnimalMaterial tags it for the presenter). */
export type AnimalMaterialPass = "main" | "shadow" | "silhouette";

interface AnimalSource {
  defines?: Record<string, unknown>;
  uniforms?: Record<string, IUniform>;
  userData?: { wgAnimal?: AnimalMaterialPass };
}

export const animalPassOf = (material: Material): AnimalMaterialPass | undefined =>
  (material as AnimalSource).userData?.wgAnimal;

/** Hair relief depth in world units per fur scale unit (FUR_GLSL FUR_DEPTH). */
const FUR_DEPTH = 0.003;

const valueOf = <T>(uniforms: Record<string, IUniform>, key: string) => uniforms[key]?.value as T;

/** GLSL `alongFlow`: one projection plane's coordinates with the strokes along the fur flow. */
const alongFlow = (point: TslNode, flow: TslNode, strokeLength: TslNode): TslNode => {
  const direction = dot(flow, flow).greaterThan(0.01).select(normalize(flow), vec2(1, 0)) as TslNode;
  return vec2(dot(point, direction).negate().div(strokeLength),
    dot(point, vec2(direction.y.negate(), direction.x))) as TslNode;
};

/** FUR_GLSL `sampleFur` and `getFurDetail`: the triplanar stroke texture in rest space. */
const sampleFur = (furTexture: Texture, scale: number, vertex: AnimalVertex) => {
  const raised = pow(abs(vertex.restNormal), vec3(4)) as TslNode;
  const weights = raised.div(max(raised.x.add(raised.y).add(raised.z), 0.0001)) as TslNode;
  const p = vertex.rest.mul(scale) as TslNode;
  const flow = vertex.fur.xyz as TslNode;
  const strokeLength = max(vertex.fur.w, 0.2) as TslNode;
  const plane = (point: TslNode, planeFlow: TslNode) => texture(furTexture, alongFlow(point, planeFlow, strokeLength));
  const sample = plane(p.xy, flow.xy).mul(weights.z)
    .add(plane(p.xz, flow.xz).mul(weights.y))
    .add(plane(vec2(p.z, p.y), vec2(flow.z, flow.y)).mul(weights.x)) as TslNode;
  const texels = length(fwidth(vertex.rest.mul(scale))).mul(128) as TslNode;
  return { detail: float(1).sub(smoothstep(1.2, 3.5, texels)) as TslNode, sample };
};

/** GLSL `applyNormalMap`: tangent-space normal map with the frame from screen derivatives. */
const applyNormalMap = (normalMap: Texture, normal: TslNode, vertex: AnimalVertex): TslNode => {
  const mapped = texture(normalMap, vertex.uv).xyz.mul(2).sub(1) as TslNode;
  const flipped = vec3(mapped.x, mapped.y.negate(), mapped.z) as TslNode;
  const world = vertex.worldVarying;
  const dp1 = dFdx(world) as TslNode;
  const dp2 = dFdy(world) as TslNode;
  const duv1 = dFdx(vertex.uv) as TslNode;
  const duv2 = dFdy(vertex.uv) as TslNode;
  const dp2perp = cross(dp2, normal) as TslNode;
  const dp1perp = cross(normal, dp1) as TslNode;
  const tangent = dp2perp.mul(duv1.x).add(dp1perp.mul(duv2.x)) as TslNode;
  const bitangent = dp2perp.mul(duv1.y).add(dp1perp.mul(duv2.y)) as TslNode;
  const scale = inverseSqrt(max(max(dot(tangent, tangent), dot(bitangent, bitangent)), 1e-12)) as TslNode;
  const frame = mat3(tangent.mul(scale), bitangent.mul(scale), normal) as TslNode;
  const bent = normalize(frame.mul(flipped) as TslNode) as TslNode;
  return vertex.uv.x.lessThan(0).select(normal, bent) as TslNode;
};

const RUMP_STRAW = vec3(0.74, 0.66, 0.5);
const RUMP_EDGE = vec3(0.14, 0.09, 0.07);

/** GLSL `applyRumpPatch` (wapiti): the pale rump ellipse and its dark border, crisp at every LOD. */
const applyRumpPatch = (albedo: TslNode, texel: TslNode, patch: TslNode, vertex: AnimalVertex): TslNode => {
  const rest = vertex.rest;
  const across = vec2(rest.y.sub(patch.y).div(patch.z), rest.z.div(patch.w)) as TslNode;
  const reach = length(across) as TslNode;
  const behind = float(1).sub(smoothstep(patch.x.sub(0.01), patch.x.add(0.04), rest.x)) as TslNode;
  const soft = fwidth(reach).mul(1.5).add(0.03) as TslNode;
  const inside = float(1).sub(smoothstep(float(1).sub(soft), 1, reach)).mul(behind) as TslNode;
  const edge = smoothstep(0.92, 1, reach).mul(float(1).sub(smoothstep(1.12, 1.4, reach))).mul(behind) as TslNode;
  const hair = dot(texel, vec3(0.299, 0.587, 0.114)).mul(0.5).add(0.75) as TslNode;
  const bordered = mix(albedo, RUMP_EDGE.mul(vertex.tone).mul(hair), edge.mul(0.9)) as TslNode;
  return mix(bordered, RUMP_STRAW.mul(vertex.tone).mul(hair), inside) as TslNode;
};

/** GLSL `getCoatColor`: the season coat (rabbit recolour or texel x tint with spots), winter grade. */
const getCoatColor = (source: AnimalSource, texel: TslNode, vertex: AnimalVertex, layer: AnimalLayerValues) => {
  const uniforms = source.uniforms!;
  let color: TslNode;
  if (source.defines?.RABBIT_COAT !== undefined) {
    color = shadeRabbitCoat(texel, vertex.masks.y, vertex.rest, vertex.coat, layer.juvenile).mul(vertex.tone);
  } else {
    color = texel.mul(vertex.color).mul(layer.warmTint);
    // Spotted variants compile the spot field (the signature keeps them apart from the plain coats).
    if (Number(uniforms.uSpots?.value ?? 0) > 0) {
      const spot = getSpotMask(vertex.rest, Number(uniforms.uSpotCell!.value)).mul(max(vertex.spotRegion, 0))
        .mul(layer.spots) as TslNode;
      color = mix(color, layer.spotColor.mul(vertex.tone), spot);
    }
  }
  if (source.defines?.WINTER_COAT === undefined) return color as TslNode;
  const grade = layer.winterGrade;
  const luma = dot(color, vec3(0.299, 0.587, 0.114)) as TslNode;
  return mix(vec3(luma), color, grade.x).mul(vec3(grade.y, grade.z, grade.w)) as TslNode;
};

/** The shared discards: hidden by the fog of war, and the rest-space dissolve while appearing. */
const createDropped = (hidden: (fog: TslNode, xz: TslNode) => TslNode, vertex: AnimalVertex): TslNode => {
  const cell = floor(vertex.rest.mul(320)) as TslNode;
  const threshold = fract(sin(dot(cell, vec3(12.9898, 78.233, 39.425))).mul(43758.5453)) as TslNode;
  const dissolved = vertex.appear.lessThan(1).and(vertex.appear.lessThanEqual(threshold)) as TslNode;
  return hidden(vertex.visibility, vertex.worldVarying.xz).or(dissolved) as TslNode;
};

/** The lit fur body (FRAGMENT_GLSL main pass): coat, fur relief and sheen, sun shadow, fog, tail. */
const createLitColor = (source: AnimalSource, sourceMaterial: Material, vertex: AnimalVertex,
  layer: AnimalLayerValues) => {
  const uniforms = source.uniforms!;
  const bindings = createUniformBindings("animal", uniforms);
  const scene = createSceneLight(bindings, sourceMaterial, uniforms.uNoiseTexture!.value as Texture);
  const viewDirection = bindVector(bindings, "uViewDirection", 3) as TslNode;
  const highlight = bindScalar(bindings, "uHighlight") as TslNode;
  const ambientSky = bindVector(bindings, "uAmbientSky", 3) as TslNode;
  const world = vertex.worldVarying;
  const albedoMap = valueOf<Texture>(uniforms, "uAlbedo");
  const texel = vertex.uv.x.lessThan(0).select(vec3(1), texture(albedoMap, vertex.uv).rgb) as TslNode;
  const normalMap = source.defines?.NORMAL_MAP !== undefined ? valueOf<Texture | null>(uniforms, "uNormalMap") : null;
  const surfaceNormal = normalMap ? applyNormalMap(normalMap, normalize(vertex.normal), vertex)
    : normalize(vertex.normal) as TslNode;
  const hair = step(0.01, vertex.fur.w) as TslNode;
  const furScale = Number(uniforms.uFurScale!.value);
  const fur = sampleFur(valueOf<Texture>(uniforms, "uFurTexture"), furScale, vertex);
  const detail = fur.detail.mul(hair) as TslNode;
  const normal = perturbDerivativeNormal(world, surfaceNormal, fur.sample.r.mul(detail).mul(FUR_DEPTH / furScale));
  let albedo = getCoatColor(source, texel, vertex, layer).mul(mix(1, fur.sample.g.mul(0.24).add(0.88), detail.mul(0.5)));
  if (source.defines?.ELK_RUMP !== undefined)
    albedo = applyRumpPatch(albedo, texel, layer.rumpPatch, vertex);
  if (source.defines?.FUR_CLUMPS !== undefined)
    albedo = albedo.mul(float(1).add(scene.valueNoise(vertex.rest.xy.mul(38).add(vertex.rest.z.mul(23))).sub(0.5)
      .mul(0.18).mul(hair)));
  const occlusion = mix(0.6, 1, smoothstep(0, 0.25, vertex.height)).mul(mix(0.8, 1, normal.y.mul(0.5).add(0.5)));
  const sun = sunShadowAt(uniforms, world) as TslNode;
  const halfway = normalize(scene.sun.add(viewDirection)) as TslNode;
  const roughness = vertex.roughness;
  const gloss = pow(max(dot(normal, halfway), 0), mix(90, 6, roughness)) as TslNode;
  const specular = scene.sunColor.mul(gloss).mul(float(1).sub(roughness)).mul(0.7).mul(sun).mul(highlight) as TslNode;
  const facing = max(dot(normal, viewDirection), 0) as TslNode;
  const rim = pow(float(1).sub(facing), 3).mul(max(dot(normal, scene.sun).add(0.35), 0)) as TslNode;
  const sheen = specular.add(albedo.mul(scene.sunColor.mul(0.16).add(ambientSky.mul(0.1))).mul(rim).mul(hair));
  const color = scene.lighting.lightSurface(albedo, normal, sun, occlusion, world.xz).add(sheen) as TslNode;
  const fog = createFogNodes({ fbm3: scene.fbm3, liveFog: createLiveFogSampler(bindings),
    noiseTexture: uniforms.uNoiseTexture!.value as Texture });
  const fogged = fog.applyFogOfWar(color, vertex.visibility, world.xz, bindVector(bindings, "uWorldSize", 2),
    scene.time, bindScalar(bindings, "uExplorationFog"), bindScalar(bindings, "uFogOfWarLit"),
    bindVector(bindings, "uFogColor", 3), scene.rain, viewDirection, scene.sun, scene.sunColor) as TslNode;
  const finish = createSurfaceColorTail(bindings);
  const air = createSurfaceAir(bindings);
  const dropped = createDropped(scene.hidden, vertex);
  return {
    bindings,
    color: Fn(() => {
      Discard(dropped);
      return finish(fogged, air.toward(world));
    })()
  };
};

/** What a build bakes in: pass, side, defines, textures, fur scale, spot cell and whether spots compile. */
const signatureOf = (source: AnimalSource, sourceMaterial: Material, pass: AnimalMaterialPass) => {
  const uniforms = source.uniforms!;
  const id = (key: string) => (uniforms[key]?.value as Texture | null | undefined)?.uuid ?? "-";
  return [pass, sourceMaterial.side, Object.keys(source.defines ?? {}).sort().join("+"), id("uFurTexture"),
    id("uNormalMap"), uniforms.uFurScale?.value, uniforms.uSpotCell?.value, Number(uniforms.uSpots?.value ?? 0) > 0]
    .join("|");
};

/** Shared twins per species textures (released with them when a world is replaced), by build signature. */
const twinsByAlbedo = new WeakMap<Texture, Map<string, Material>>();

const buildAnimalMaterial = (source: AnimalSource, sourceMaterial: Material, pass: AnimalMaterialPass) => {
  const uniforms = source.uniforms!;
  const layer = createAnimalLayerValues(uniforms);
  const vertex = createAnimalVertex({ antlerPivot: layer.antlerPivot, joints: layer.joints });
  const material = new MeshBasicNodeMaterial({ side: sourceMaterial.side });
  material.positionNode = vertex.world;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  if (pass === "main") {
    const lit = createLitColor(source, sourceMaterial, vertex, layer);
    material.name = "wg6:animal";
    material.colorNode = lit.color;
    material.userData.syncUniforms = () => syncUniformBindings(lit.bindings);
    return material;
  }
  const bindings = createUniformBindings(`animal-${pass}`, uniforms);
  const scene = createSceneLight(bindings, sourceMaterial, uniforms.uNoiseTexture!.value as Texture);
  const dropped = createDropped(scene.hidden, vertex);
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  if (pass === "shadow") {
    material.name = "wg6:animal-depth";
    material.colorWrite = false;
    material.colorNode = Fn(() => {
      Discard(dropped);
      return vec3(0);
    })();
    return material;
  }
  material.name = "wg6:animal-silhouette";
  material.depthFunc = GreaterDepth;
  material.depthWrite = false;
  material.transparent = true;
  material.colorNode = Fn(() => {
    Discard(dropped);
    return colorSrgbDecode(vec3(...SILHOUETTE_COLOR));
  })();
  material.opacityNode = smoothstep(0.03, 0.12, vertex.height).mul(SILHOUETTE_ALPHA) as TslNode;
  return material;
};

/**
 * TSL twin of the skinned, fur-shaded animal (three-animal-material.ts): the rig pose, fur, coat
 * and its passes. `main` is the lit body; `silhouette` the faint shape drawn where the scene is
 * in front of the animal; `shadow` the sun-shadow caster (depth only, same pose and discards).
 * Every life stage and level of detail of a species shares one twin per pass (animal-layer.ts).
 */
export const createTslAnimalMaterial = (sourceMaterial: Material): Material | null => {
  const source = sourceMaterial as AnimalSource;
  const pass = animalPassOf(sourceMaterial);
  const uniforms = source.uniforms;
  const albedo = uniforms?.uAlbedo?.value as Texture | undefined;
  if (!pass || !uniforms?.uNoiseTexture?.value || !uniforms.uJoints || !albedo) return null;
  const twins = twinsByAlbedo.get(albedo) ?? new Map<string, Material>();
  twinsByAlbedo.set(albedo, twins);
  const signature = signatureOf(source, sourceMaterial, pass);
  const known = twins.get(signature);
  if (known !== undefined) return known;
  const material = buildAnimalMaterial(source, sourceMaterial, pass);
  twins.set(signature, material);
  return material;
};
