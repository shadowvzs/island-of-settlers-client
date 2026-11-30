import { cos, float, sin, vec3 } from "three/tsl";
import type { Material, Texture } from "three/webgpu";

import { createLiveFogSampler } from "./live-fog";
import { createNoiseNodes } from "./noise";
import { createTerrainLighting } from "./terrain-nodes";
import { bindScalar, bindVector, type UniformBindings } from "./uniform-bindings";
import { createWaterGroundNodes } from "./water-ground";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** GLSL HEADING_TURN_GLSL `turn`: a turn about the vertical axis. */
export const turn = (value: TslNode, heading: TslNode): TslNode => {
  const c = cos(heading) as TslNode;
  const s = sin(heading) as TslNode;
  return vec3(value.x.mul(c).sub(value.z.mul(s)), value.y, value.x.mul(s).add(value.z.mul(c))) as TslNode;
};

/**
 * The shared scene light, prop fog check and caustics of the ported prop-like materials (fish and
 * their seabed shadows, water weeds, animals).
 */
export const createSceneLight = (bindings: UniformBindings, sourceMaterial: Material, noiseTexture: Texture) => {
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
