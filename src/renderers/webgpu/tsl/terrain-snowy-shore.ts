import { dot, float, int, min, mix, smoothstep, texture, vec2, vec3, vec4 } from "three/tsl";
import type { Node, Texture } from "three/webgpu";

import { SNOWY_SHORE_TUNING } from "../../../render-common/shaders/snowy-shore-glsl";

type Float = Node<"float">;
type Vec2 = Node<"vec2">;
type Vec3 = Node<"vec3">;
type Vec4 = Node<"vec4">;
type NoiseNode = (point: Vec2) => Float;

const { frozenTint, shoreSnowCoast, wetShoreCoast } = SNOWY_SHORE_TUNING;

/** SNOW_MAP_GLSL `getSnowMap`: the snow map's red channel at a world position (texel centres). */
export const createSnowMapSampler = (snowMap: Texture) => {
  const map = texture(snowMap);
  // @types/three 0.187 leaves `size()` untyped (Node): its result is the texture's ivec2.
  const texels = vec2(map.size(int(0)) as Node<"ivec2">);
  return (xz: Vec2): Float => map.sample(xz.add(0.5).div(texels)).r;
};

/** True where the world has theme snow areas: the WebGL terrain then compiles SNOWY_SHORE_GLSL. */
export const hasSnowyShore = (snowMap: Texture | null | undefined) =>
  (snowMap as { userData?: { hasSnow?: boolean } } | null | undefined)?.userData?.hasSnow === true;

/**
 * TSL twin of SNOWY_SHORE_GLSL (winter coasts of islands with theme snow): the dry beach sand under the
 * snow moves to the snow layer, that snow reads as dry ground for the waterline shading, and the wet band
 * left at the waterline turns cold grey. Null on worlds without snow areas (nothing compiled, as on WebGL).
 */
export const createSnowyShore = (snowMap: Texture | null | undefined, valueNoise: NoiseNode) => {
  if (!snowMap || !hasSnowyShore(snowMap)) return null;
  const snowAt = createSnowMapSampler(snowMap);
  /** `getShoreSnow`: the share of the beach sand under snow (ragged, never a ruled line). */
  const shoreSnowAt = (xz: Vec2, coast: Float): Float => {
    const ragged = coast.add(valueNoise(xz.mul(1.3).add(4.1)).sub(0.5).mul(0.4));
    return snowAt(xz).mul(smoothstep(shoreSnowCoast[0], shoreSnowCoast[1], ragged));
  };
  return {
    /** `coverSnowyShore`: splat B with the moved sand in the snow layer, and the moved share. */
    cover: (splatB: Vec4, xz: Vec2, coast: Float) => {
      const moved = splatB.x.mul(shoreSnowAt(xz, coast));
      return { moved, splatB: vec4(splatB.x.sub(moved), splatB.y, splatB.z.add(moved), splatB.w) };
    },
    /** `getSnowyShoreDepth`: the snow laid over the low beach is dry for the waterline shading. */
    depth: (signedDepth: Float, moved: Float): Float => mix(signedDepth, min(signedDepth, -1), moved),
    /** `freezeWetShore`: the wet band at the waterline reads as cold, grey wet sand. */
    freeze: (color: Vec3, xz: Vec2, signedDepth: Float, coast: Float): Vec3 => {
      const band = float(1).sub(smoothstep(-0.02, 0.1, signedDepth))
        .mul(float(1).sub(smoothstep(wetShoreCoast[0], wetShoreCoast[1], coast)));
      const frozen = band.mul(snowAt(xz)).mul(0.55);
      const luma = dot(color, vec3(0.3, 0.59, 0.11));
      return mix(color, luma.mul(vec3(...frozenTint)).mul(0.8), frozen);
    },
    snowAt
  };
};
