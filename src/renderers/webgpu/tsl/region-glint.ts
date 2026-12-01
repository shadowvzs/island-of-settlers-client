import { abs, attribute, cameraProjectionMatrix, Discard, exp, float, Fn, length, max, modelViewMatrix, normalize,
  pow, sin, varying, vec3, vec4 } from "three/tsl";
import { AdditiveBlending, type Material, MeshBasicNodeMaterial } from "three/webgpu";

import { colorSrgbDecode } from "./color-output";
import { bindScalar, createUniformBindings, syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** REGION-GLINT: the cinematic highlight material is a ShaderMaterial tagged for the presenter. */
export const isRegionGlintMaterial = (material: Material) =>
  (material as { userData?: { wgRegionGlint?: boolean } }).userData?.wgRegionGlint === true;

/**
 * TSL twin of the cinematic area highlight (three-region-glint.ts): twinkling camera-facing stars
 * and a soft glow running along the outline, pulled toward the eye, added over the scene. The GLSL
 * adds a display colour; here it is decoded for the linear scene target.
 */
export const createTslRegionGlintMaterial = (sourceMaterial: Material): Material | null => {
  const uniforms = (sourceMaterial as { uniforms?: Record<string, import("three").IUniform> }).uniforms;
  if (!uniforms?.uPull) return null;
  const bindings = createUniformBindings("region-glint", uniforms);
  const time = bindScalar(bindings, "uTime") as TslNode;
  const pull = bindScalar(bindings, "uPull") as TslNode;
  const corner = (attribute("position", "vec3") as TslNode).xy as TslNode;
  const offset = attribute("aOffset", "vec3") as TslNode;
  const params = attribute("aParams", "vec3") as TslNode;
  const [phase, size, kind] = [params.x, params.y, params.z];
  const isSparkle = kind.lessThan(0.5) as TslNode;
  const wave = sin(time.mul(phase.mul(1.3).add(0.9)).add(phase.mul(37))).mul(0.5).add(0.5) as TslNode;
  const sparkleLight = pow(wave, 4) as TslNode;
  const edgeLight = sin(time.mul(1.4).sub(phase.mul(18.849556))).mul(0.45).add(0.55) as TslNode;
  const sparkleView = modelViewMatrix.mul(vec4(offset, 1)).add(vec4(corner.mul(size)
    .mul(sparkleLight.mul(0.45).add(0.55)), 0, 0)) as TslNode;
  const edgeView = modelViewMatrix.mul(vec4(offset.add(vec3(corner.x, 0, corner.y).mul(size)), 1)) as TslNode;
  const view = isSparkle.select(sparkleView, edgeView) as TslNode;
  const orthographic = (cameraProjectionMatrix as TslNode).element(3).w.greaterThan(0.5) as TslNode;
  const toward = orthographic.select(vec3(0, 0, 1), normalize(view.xyz).negate()) as TslNode;
  const pulled = vec4(view.xyz.add(toward.mul(pull)), view.w) as TslNode;
  const local = varying(corner, "vGlintCorner") as TslNode;
  const glintKind = varying(kind, "vGlintKind") as TslNode;
  const light = varying(isSparkle.select(sparkleLight, edgeLight), "vGlintLight") as TslNode;
  const radius = length(local) as TslNode;
  const rays = exp(abs(local.x).mul(-26)).add(exp(abs(local.y).mul(-26))).mul(max(float(1).sub(radius), 0)) as TslNode;
  const star = exp(radius.mul(radius).mul(-18)).add(rays.mul(0.55)).mul(light).mul(1.5) as TslNode;
  const glow = exp(radius.mul(radius).mul(-6)).mul(max(float(1).sub(radius), 0)).mul(light).mul(0.6) as TslNode;
  const brightness = glintKind.lessThan(0.5).select(star, glow) as TslNode;
  const material = new MeshBasicNodeMaterial({ depthWrite: false, side: sourceMaterial.side, transparent: true });
  material.name = "wg6:region-glint";
  material.vertexNode = cameraProjectionMatrix.mul(pulled) as TslNode;
  material.colorNode = Fn(() => {
    Discard(brightness.lessThan(0.004));
    return colorSrgbDecode(vec3(1, 0.86, 0.48).mul(brightness));
  })();
  material.blending = AdditiveBlending;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  return material;
};
