import type { IUniform } from "three";
import { attribute, cos, Discard, exp, float, Fn, length, mix, sin, smoothstep, varying, vec2, vec3 } from "three/tsl";
import {
  AddEquation, CustomBlending, DstColorFactor, type Material, MeshBasicNodeMaterial, type Texture, ZeroFactor
} from "three/webgpu";

import { colorSrgbDecode } from "./color-output";
import { createSceneLight } from "./scene-light";
import { createAtmosphereNodes } from "./sky/atmosphere";
import { createUniformBindings, syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** The shade's darkest tint (GLSL `vec3(0.4, 0.42, 0.47)`). */
const CONTACT_TINT = vec3(0.4, 0.42, 0.47);

/** ANIMAL-CONTACT: the shade material is a RawShaderMaterial tagged for the presenter. */
export const isAnimalContactMaterial = (material: Material) =>
  (material as { userData?: { wgAnimalContact?: boolean } }).userData?.wgAnimalContact === true;

/**
 * TSL twin of the soft contact shade under the animals (three-animal-contact.ts): an ellipse along
 * the heading multiplied onto the ground, thinned by the camera air. WebGL multiplies display
 * colours; the WebGPU scene target holds linear light, so the factor is decoded first.
 */
export const createTslAnimalContactMaterial = (sourceMaterial: Material): Material | null => {
  const uniforms = (sourceMaterial as { uniforms?: Record<string, IUniform> }).uniforms;
  const noiseTexture = uniforms?.uNoiseTexture?.value as Texture | undefined;
  if (!uniforms || !noiseTexture) return null;
  const bindings = createUniformBindings("animal-contact", uniforms);
  const scene = createSceneLight(bindings, sourceMaterial, noiseTexture);
  const atmosphere = createAtmosphereNodes(bindings);
  const corner = attribute("corner", "vec2") as TslNode;
  const place = attribute("contactPlace", "vec4") as TslNode;
  const shape = attribute("contactShape", "vec4") as TslNode;
  const axis = vec2(cos(place.w), sin(place.w)) as TslNode;
  const across = vec2(axis.y.negate(), axis.x) as TslNode;
  const offset = axis.mul(corner.x).mul(shape.x).add(across.mul(corner.y).mul(shape.y)) as TslNode;
  const position = place.xyz.add(vec3(offset.x, 0.03, offset.y)) as TslNode;
  const local = varying(corner, "vContactLocal") as TslNode;
  const world = varying(position, "vContactWorld") as TslNode;
  const strength = varying(shape.z, "vContactStrength") as TslNode;
  const fogValue = varying(shape.w, "vContactFog") as TslNode;
  const shade = float(1).sub(smoothstep(0.3, 1, length(local))).mul(strength) as TslNode;
  const material = new MeshBasicNodeMaterial({
    depthTest: sourceMaterial.depthTest,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: sourceMaterial.polygonOffsetFactor,
    polygonOffsetUnits: sourceMaterial.polygonOffsetUnits,
    transparent: true
  });
  material.name = "wg6:animal-contact";
  material.positionNode = position;
  material.colorNode = Fn(() => {
    Discard(shade.lessThan(0.01).or(scene.hidden(fogValue, world.xz)));
    const thinned = shade.mul(exp(atmosphere.surfaceTau(world).negate())) as TslNode;
    return colorSrgbDecode(mix(vec3(1), CONTACT_TINT, thinned));
  })();
  material.blending = CustomBlending;
  material.blendEquation = AddEquation;
  material.blendSrc = DstColorFactor;
  material.blendDst = ZeroFactor;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  return material;
};
