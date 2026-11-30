import { attribute, cos, Discard, faceDirection, float, Fn, int, ivec2, mix, normalize, sin, texture, textureLoad,
  varying, vec3, vertexIndex } from "three/tsl";
import { type Material, MeshBasicNodeMaterial, type Texture } from "three/webgpu";

import { createFaunaScene } from "./flyer-common";
import { sunShadowAt } from "./sun-shadow";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** GLSL HEADING_TURN_GLSL `turn`. */
const turn = (value: TslNode, heading: TslNode): TslNode => {
  const c = cos(heading);
  const s = sin(heading);
  return vec3(value.x.mul(c).sub(value.z.mul(s)), value.y, value.x.mul(s).add(value.z.mul(c))) as TslNode;
};

/**
 * TSL twin of the critters (three-critters.ts): the pose frames morphed from the frame texture by
 * vertex index, turned and placed; lit with the sun shadow, fog of war and colour tail. `depth`
 * is the sun-shadow caster with the same vertices and fog discard.
 */
export const createTslCritterMaterial = (sourceMaterial: Material, depth: boolean): Material | null => {
  const fauna = createFaunaScene(depth ? "critter-depth" : "critter", sourceMaterial);
  const frames = fauna?.uniforms.uFrames?.value as Texture | undefined;
  if (!fauna || !frames) return null;
  const framesNode = texture(frames) as TslNode;
  const placement = attribute("iPosition", "vec4") as TslNode;
  const pose = attribute("iPose", "vec4") as TslNode;
  const look = attribute("iLook", "vec4") as TslNode;
  const fetch = (frame: TslNode, row: number): TslNode =>
    textureLoad(framesNode, ivec2(int(vertexIndex), int(frame).mul(2).add(row))).xyz as TslNode;
  const local = mix(fetch(pose.y, 0), fetch(pose.z, 0), pose.w) as TslNode;
  const position = placement.xyz.add(turn(local, pose.x).mul(placement.w)) as TslNode;
  const world = varying(position, "vCritterWorld") as TslNode;
  const fogValue = varying(look.y, "vCritterFog") as TslNode;
  const hidden = fauna.scene.hidden(fogValue, world.xz) as TslNode;
  const material = new MeshBasicNodeMaterial({ side: sourceMaterial.side });
  material.positionNode = position;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(fauna.bindings);
  if (depth) {
    material.name = "wg6:critter-depth";
    material.colorWrite = false;
    material.colorNode = Fn(() => {
      Discard(hidden);
      return vec3(0);
    })();
    return material;
  }
  const morphedNormal = mix(fetch(pose.y, 1), fetch(pose.z, 1), pose.w) as TslNode;
  const normal = normalize(varying(turn(morphedNormal, pose.x), "vCritterNormal")).mul(faceDirection) as TslNode;
  const color = varying(attribute("color", "vec3").mul(look.x), "vCritterColor") as TslNode;
  const lit = fauna.scene.lighting.lightSurface(color, normal, sunShadowAt(fauna.uniforms, world), float(1), world.xz);
  const fogged = fauna.applyFogOfWar(lit, fogValue, world.xz);
  const finish = createSurfaceColorTail(fauna.bindings);
  const air = createSurfaceAir(fauna.bindings);
  material.name = "wg6:critter";
  material.colorNode = Fn(() => {
    Discard(hidden);
    return finish(fogged, air.toward(world));
  })();
  return material;
};
