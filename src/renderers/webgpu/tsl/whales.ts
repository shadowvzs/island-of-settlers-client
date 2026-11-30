import type { IUniform } from "three";
import { atan, attribute, cameraPosition, cos, dot, faceDirection, float, floor, Fn, max, mix, modelWorldMatrix,
  normalize, pow, reflect, sin, sqrt, varying, vec2, vec3, vec4 } from "three/tsl";
import { type Material, MeshBasicNodeMaterial, type Texture } from "three/webgpu";

import { ARCH_CENTRE, STROKE_START, STROKE_WAVE } from "../../../render-common/whales/whale-pose";
import { evaluateSkySh } from "./lighting";
import { createNoiseNodes } from "./noise";
import { perturbDerivativeNormal } from "./prop-bark";
import { createSceneLight } from "./scene-light";
import { sunShadowAt } from "./sun-shadow";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import {
  bindScalar, bindVector, bindVector3Array, createUniformBindings, syncUniformBindings
} from "./uniform-bindings";
import { createWhaleSkin } from "./whale-skin";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

interface WhaleSource {
  defines?: Record<string, unknown>;
  uniforms?: Record<string, IUniform>;
}

/** WHALES: the body material is a RawShaderMaterial tagged for the presenter (main or depth). */
export const whalePassOf = (material: Material): "main" | "depth" | undefined =>
  (material as { userData?: { wgWhale?: "main" | "depth" } }).userData?.wgWhale;

/** WHALE_BEND_GLSL `turnPectoral`: a pectoral fin turned about its root (side 1 left, -1 right). */
const turnPectoral = (point: TslNode, normal: TslNode, side: TslNode, bend: TslNode, root: TslNode) => {
  const turn = bend.w.mul(side) as TslNode;
  const c = cos(turn);
  const s = sin(turn);
  const pivot = vec2(root.x, root.y.mul(side)) as TslNode;
  const local = point.yz.sub(pivot) as TslNode;
  const yz = pivot.add(vec2(local.x.mul(c).add(local.y.mul(s)), local.x.negate().mul(s).add(local.y.mul(c))));
  return {
    normal: vec3(normal.x, normal.y.mul(c).add(normal.z.mul(s)), normal.y.negate().mul(s).add(normal.z.mul(c))),
    point: vec3(point.x, yz.x, yz.y)
  };
};

/** WHALE_BEND_GLSL `bendWhale`: the spine lifted by the fluke stroke and arch, rings turned with its slope. */
const bendWhale = (along: TslNode, point: TslNode, normal: TslNode, bend: TslNode) => {
  const share = max(along.sub(STROKE_START).div(1 - STROKE_START), 0) as TslNode;
  const envelope = share.mul(sqrt(share)) as TslNode;
  const envelopeSlope = share.greaterThan(0).select(sqrt(share).mul(1.5).div(1 - STROKE_START), 0) as TslNode;
  const wave = bend.x.sub(along.mul(STROKE_WAVE)) as TslNode;
  const offset = along.sub(ARCH_CENTRE) as TslNode;
  const lift = bend.y.mul(envelope).mul(sin(wave)).add(bend.z.mul(offset).mul(offset)) as TslNode;
  const liftPerAlong = bend.y.mul(envelopeSlope.mul(sin(wave)).sub(envelope.mul(STROKE_WAVE).mul(cos(wave))))
    .add(bend.z.mul(offset).mul(2)) as TslNode;
  const angle = atan(liftPerAlong.negate()) as TslNode;
  const c = cos(angle);
  const s = sin(angle);
  return {
    normal: vec3(normal.x.mul(c).sub(normal.y.mul(s)), normal.x.mul(s).add(normal.y.mul(c)), normal.z) as TslNode,
    point: vec3(point.x.sub(point.y.mul(s)), lift.add(point.y.mul(c)), point.z) as TslNode
  };
};

/**
 * TSL twin of the decorative whale (three-whales.ts): pectoral turn and spine bend in the vertex
 * stage, the procedural humpback/orca skin with its bump, sun glint and sky sheen, the sun shadow
 * and colour tail. `depth` is the sun-shadow caster with the same bend.
 */
export const createTslWhaleMaterial = (sourceMaterial: Material): Material | null => {
  const source = sourceMaterial as WhaleSource;
  const pass = whalePassOf(sourceMaterial);
  const uniforms = source.uniforms;
  const noiseTexture = uniforms?.uNoiseTexture?.value as Texture | undefined;
  if (!pass || !uniforms || !noiseTexture || !uniforms.uWhaleBend) return null;
  const bindings = createUniformBindings(`whale-${pass}`, uniforms);
  const bend = bindVector(bindings, "uWhaleBend", 4) as TslNode;
  const root = bindVector(bindings, "uPectoralRoot", 2) as TslNode;
  const position = attribute("position", "vec3") as TslNode;
  const skin = attribute("skin", "vec3") as TslNode;
  const part = floor(skin.x) as TslNode;
  const finSide = part.lessThan(1.5).select(1, -1) as TslNode;
  const finned = turnPectoral(position, attribute("normal", "vec3"), finSide, bend, root);
  const isPectoral = part.greaterThan(0.5).and(part.lessThan(2.5)) as TslNode;
  const startPoint = isPectoral.select(finned.point, position) as TslNode;
  const startNormal = isPectoral.select(finned.normal, attribute("normal", "vec3")) as TslNode;
  const bent = bendWhale(attribute("spine", "float"), startPoint, startNormal, bend);
  const material = new MeshBasicNodeMaterial({ side: sourceMaterial.side });
  material.positionNode = bent.point;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  if (pass === "depth") {
    material.name = "wg6:whale-depth";
    material.colorWrite = false;
    return material;
  }
  const scene = createSceneLight(bindings, sourceMaterial, noiseTexture);
  const lite = source.defines?.WHALE_LITE !== undefined;
  const whaleSkin = createWhaleSkin(createNoiseNodes(noiseTexture), lite);
  const world = varying(modelWorldMatrix.mul(vec4(bent.point, 1)).xyz, "vWhaleWorld") as TslNode;
  const worldNormal = varying(modelWorldMatrix.mul(vec4(bent.normal, 0)).xyz, "vWhaleNormal") as TslNode;
  const vSkin = varying(skin, "vWhaleSkin") as TslNode;
  const rest = varying(position, "vWhaleRest") as TslNode;
  const species = bindScalar(bindings, "uSpecies", 0) as TslNode;
  const whaleLength = bindScalar(bindings, "uWhaleLength", 1) as TslNode;
  const highlight = bindScalar(bindings, "uHighlight") as TslNode;
  const skyReflection = bindVector3Array(bindings, "uSkyReflection", 9);
  const finish = createSurfaceColorTail(bindings);
  const air = createSurfaceAir(bindings);
  material.name = "wg6:whale";
  material.colorNode = Fn(() => {
    const surface = whaleSkin(vSkin, rest, species.lessThan(0.5));
    const facingNormal = normalize(worldNormal).mul(faceDirection) as TslNode;
    const normal = (lite ? facingNormal
      : perturbDerivativeNormal(world, facingNormal, surface.height.mul(whaleLength))) as TslNode;
    const toEye = normalize(cameraPosition.sub(world)) as TslNode;
    const sun = sunShadowAt(uniforms, world) as TslNode;
    const facing = max(dot(normal, toEye), 0) as TslNode;
    const fresnel = pow(float(1).sub(max(facing, 0.25)), 5).mul(0.96).add(0.04) as TslNode;
    const glint = pow(max(dot(normal, normalize(scene.sun.add(toEye))), 0), mix(24, 110, surface.gloss)) as TslNode;
    const color = scene.lighting.lightSurface(surface.albedo, normal, sun, float(1), world.xz)
      .add(scene.sunColor.mul(glint).mul(surface.gloss).mul(sun).mul(mix(0.5, 1, highlight)).mul(0.3))
      .add(evaluateSkySh(skyReflection, reflect(toEye.negate(), normal)).mul(fresnel).mul(surface.gloss).mul(0.25));
    return finish(color, air.toward(world));
  })();
  return material;
};
