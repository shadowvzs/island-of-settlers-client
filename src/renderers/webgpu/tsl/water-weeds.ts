import type { IUniform } from "three";
import {
  attribute, cos, Discard, faceDirection, float, Fn, length, min, normalize, sin, varying, vec2, vec3
} from "three/tsl";
import { type Material, MeshBasicNodeMaterial, type Texture } from "three/webgpu";

import { PREVAILING_WIND_DIRECTION } from "../../../shared/world/prevailing-wind";
import { createFogNodes } from "./fog";
import { createLiveFogSampler } from "./live-fog";
import { createSeabedScene } from "./seabed-scene";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { bindScalar, bindVector, createUniformBindings, syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** WATER-WEEDS: the clump material is a RawShaderMaterial tagged for the presenter. */
export const isWaterWeedMaterial = (material: Material) =>
  (material as { userData?: { wgWaterWeeds?: boolean } }).userData?.wgWaterWeeds === true;

/** A turn of the clump about the vertical axis by its placement angle. */
const turnBy = (value: TslNode, c: TslNode, s: TslNode): TslNode =>
  vec3(value.x.mul(c).sub(value.z.mul(s)), value.y, value.x.mul(s).add(value.z.mul(c))) as TslNode;

/**
 * Strand sway in the current (three-water-weeds.ts VERTEX_GLSL): the strands stream downstream by
 * the flow speed, wave along their length and drift sideways; still pools only sway slowly.
 */
const createWeedVertex = (time: TslNode) => {
  const placement = attribute("placement", "vec4") as TslNode;
  const shape = attribute("shape", "vec4") as TslNode;
  const current = attribute("current", "vec2") as TslNode;
  const bend = attribute("bend", "float") as TslNode;
  const c = cos(placement.w) as TslNode;
  const s = sin(placement.w) as TslNode;
  const local = turnBy(attribute("position", "vec3"), c, s).mul(vec3(shape.y, shape.x, shape.y)) as TslNode;
  const speed = length(current) as TslNode;
  const along = speed.greaterThan(0.01).select(current.div(speed),
    vec2(PREVAILING_WIND_DIRECTION.x, PREVAILING_WIND_DIRECTION.z)) as TslNode;
  const across = vec2(along.y.negate(), along.x) as TslNode;
  const phase = shape.z.add(bend.mul(2.6)) as TslNode;
  const stream = float(0.12).add(min(speed, 1.2).mul(0.22)).add(sin(time.mul(1.5).add(phase)).mul(0.06))
    .mul(shape.x) as TslNode;
  const wave = sin(time.mul(1.1).add(phase.mul(1.3))).mul(0.05).mul(shape.x) as TslNode;
  const weight = bend.mul(bend) as TslNode;
  const drift = along.mul(stream).add(across.mul(wave)).mul(weight) as TslNode;
  const lowered = float(1).sub(weight.mul(0.25).mul(min(speed.add(0.3), 1))) as TslNode;
  const world = placement.xyz.add(vec3(local.x.add(drift.x), local.y.mul(lowered), local.z.add(drift.y))) as TslNode;
  return {
    color: varying(attribute("color", "vec3"), "vWeedColor") as TslNode,
    fog: varying(shape.w, "vWeedFog") as TslNode,
    normal: varying(turnBy(attribute("normal", "vec3"), c, s), "vWeedNormal") as TslNode,
    world,
    worldVarying: varying(world, "vWeedWorld") as TslNode
  };
};

/**
 * TSL twin of the underwater weed clumps (three-water-weeds.ts): the current-driven sway, the
 * upward-leaning prop light, fog-of-war and the colour tail. Drawn only into the seabed capture.
 */
export const createTslWaterWeedMaterial = (sourceMaterial: Material): Material | null => {
  const uniforms = (sourceMaterial as { uniforms?: Record<string, IUniform> }).uniforms;
  const noiseTexture = uniforms?.uNoiseTexture?.value as Texture | undefined;
  if (!uniforms || !noiseTexture) return null;
  const bindings = createUniformBindings("water-weeds", uniforms);
  const scene = createSeabedScene(bindings, sourceMaterial, noiseTexture);
  const fog = createFogNodes({ fbm3: scene.fbm3, liveFog: createLiveFogSampler(bindings), noiseTexture });
  const vertex = createWeedVertex(scene.time);
  const world = vertex.worldVarying;
  const normal = normalize(vertex.normal.mul(faceDirection)) as TslNode;
  const lit = scene.lighting.lightSurface(vertex.color, normalize(normal.add(vec3(0, 0.8, 0))), float(1), float(1),
    world.xz) as TslNode;
  const fogged = fog.applyFogOfWar(lit, vertex.fog, world.xz, bindVector(bindings, "uWorldSize", 2), scene.time,
    bindScalar(bindings, "uExplorationFog"), bindScalar(bindings, "uFogOfWarLit"),
    bindVector(bindings, "uFogColor", 3), scene.rain, bindVector(bindings, "uViewDirection", 3), scene.sun,
    scene.sunColor) as TslNode;
  const finish = createSurfaceColorTail(bindings);
  const air = createSurfaceAir(bindings);
  const material = new MeshBasicNodeMaterial({ side: sourceMaterial.side });
  material.name = "wg6:water-weeds";
  material.positionNode = vertex.world;
  material.colorNode = Fn(() => {
    Discard(scene.hidden(vertex.fog, world.xz));
    return finish(fogged, air.toward(world));
  })();
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  return material;
};
