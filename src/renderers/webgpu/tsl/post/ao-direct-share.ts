import type { IUniform } from "three";
import { clamp, dot, float, Fn, max, mix, normalize, uniform, vec3, vec4 } from "three/tsl";
import { type Camera, Matrix4 } from "three/webgpu";

import { LUMA_REC709 } from "../../../../render-common/luma";
import { SUN_SHADOW_TUNING } from "../../../three/sun-shadow-glsl";
import { evaluateSkySh } from "../lighting";
import { sunShadowRawOf } from "../sun-shadow";
import {
  bindComputed, bindVector, bindVector3Array, createUniformBindings, syncUniformBindings
} from "../uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

const LUMA = vec3(...LUMA_REC709);

export interface AoDirectShare {
  /** The direct sun share 0..1 of a texel's light from its AO-pass view position and normal. */
  share: (viewPosition: TslNode, viewNormal: TslNode) => TslNode;
  /** Refreshes the shared light and the camera's world matrix for this frame. */
  update: (camera: Camera) => void;
}

/**
 * TSL twin of AO_DIRECT_SHARE_GLSL (AO-AMBIENT): the share of a texel's light that comes straight from
 * the sun (wrapped Lambert sun x the raw shadow map against 0.8 x SH9 sky, the shadow floor counting as
 * ambient), so the occlusion spares directly sunlit ground (`sunlit` tuning) as on WebGL. Null without
 * the shared sun and sky uniforms or a sun shadow map: the share then stays 0 (the plain GTAO pass).
 */
export const createAoDirectShare = (uniforms: Record<string, IUniform>): AoDirectShare | null => {
  const shadow = sunShadowRawOf();
  if (shadow === null || !uniforms.uSkyIrradiance || !uniforms.uSunColor || !uniforms.uSunDirection) return null;
  const bindings = createUniformBindings("ao-direct-share", uniforms);
  const sunColor = bindVector(bindings, "uSunColor", 3);
  const sunDirection = bindVector(bindings, "uSunDirection", 3);
  const sky = bindVector3Array(bindings, "uSkyIrradiance", 9);
  const shadowsOn = bindComputed(bindings, () => Number(shadow.source.uSunShadows?.value ?? 0));
  const viewToWorld = uniform(new Matrix4());

  const share = (viewPosition: TslNode, viewNormal: TslNode): TslNode => Fn(() => {
    // The AO pass counts pixels from the top, so its view space is mirrored in y: undo that first.
    const position = vec3(viewPosition.x, viewPosition.y.negate(), viewPosition.z);
    const normal = normalize(viewToWorld.mul(vec4(viewNormal.x, viewNormal.y.negate(), viewNormal.z, 0)).xyz);
    const world = viewToWorld.mul(vec4(position, 1)).xyz;
    const sun = dot(sunColor, LUMA).mul(clamp(dot(normal, sunDirection).add(0.2).div(1.2), 0, 1));
    const lit = mix(1, shadow.sample(world, normal), shadow.weight);
    const direct = sun.mul(lit);
    const ambient = dot(evaluateSkySh(sky, normal), LUMA).mul(0.8)
      .add(sun.mul(float(1).sub(lit)).mul(SUN_SHADOW_TUNING.shadowFloor));
    return shadowsOn.greaterThan(0.5).select(direct.div(max(direct.add(ambient), 1e-4)), float(0));
  })();

  return {
    share,
    update: camera => {
      syncUniformBindings(bindings);
      viewToWorld.value.copy(camera.matrixWorld);
    }
  };
};
