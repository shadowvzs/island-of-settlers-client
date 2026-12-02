import { GROUND_VARIANT_TILE_IDS } from "../../shared/world/ground-variants";
import { glslLiteral } from "./glsl-literal";
import { MATERIAL_TILE_UNITS } from "./ground-common-glsl";

/**
 * Photo rock materials (terrain tiers plan v2, Q19 and 6.5): rock formations and cliff skirts shaded with the
 * selectable CC0 material tiles (`assets/textures/rocks/rock-materials.json`). Renderer-neutral GLSL; the TSL
 * twin (`renderers/webgpu/tsl/rock-photo.ts`) mirrors every function with the same name and inputs, and
 * `docs/reference/rock-material-shading.md` specifies them for a WGSL port.
 *
 * Maps: uPhotoAlbedo (display colour, A height), uPhotoSurface (RG normal xy OpenGL, B occlusion, A roughness).
 * Needs ROCK_SURFACE_GLSL (zones, shelf growth, wet rock, snow, noise) and NOISE_GLSL. With ROCK_LITE (Minimal)
 * every plane takes one lookup and no detail normal.
 */
/** World units per repeat of each crown tile layer: the ground's own tile sizes (variants repeat every 8 units). */
export const CROWN_TILE_UNITS: readonly number[] = [...MATERIAL_TILE_UNITS, ...GROUND_VARIANT_TILE_IDS.map(() => 8)];

/** Least roughness of dry photo rock (shared by the GLSL and TSL twins). */
export const PHOTO_DRY_ROUGHNESS = 0.92;

export const ROCK_PHOTO_GLSL = `
precision mediump sampler2DArray;
/** The ground's albedo array: crowns and terraces carry the map's own tiles. */
uniform sampler2DArray uGroundAlbedo;
const float CROWN_TILE_UNITS[${CROWN_TILE_UNITS.length}] = float[](${CROWN_TILE_UNITS.map(glslLiteral).join(", ")});
uniform sampler2D uPhotoAlbedo;
uniform sampler2D uPhotoSurface;
/** World units per texture repeat. */
uniform float uPhotoScale;
/** Least roughness of dry photo rock (matte: no glossy glints on walls, shoulders and formations). */
const float PHOTO_DRY_ROUGHNESS = ${glslLiteral(PHOTO_DRY_ROUGHNESS)};

struct PhotoUv {
  vec2 x;
  vec2 y;
  vec2 z;
  vec3 weights;
};

/** Triplanar projections at the material scale (sharper blend than the cliff skin: fewer smeared diagonals). */
PhotoUv getPhotoUv(vec3 world, vec3 normal) {
  vec3 weights = pow(abs(normal), vec3(4.0));
  weights /= weights.x + weights.y + weights.z;
  vec3 scaled = world / uPhotoScale;
  return PhotoUv(scaled.zy, scaled.xz, scaled.xy, weights);
}

/**
 * One anti-tiling variant of the texture: a rotation and offset that are constant per whole variant index (a
 * continuous offset would slide the texture along the noise and smear it into streaks).
 */
vec4 samplePhotoVariant(sampler2D map, vec2 uv, float index) {
  float turn = mod(index, 8.0) * 0.785398;
  mat2 rotation = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
  vec2 offset = fract(vec2(index * 0.618034, index * 0.414214)) * 31.0;
  return textureGrad(map, rotation * uv + offset, rotation * dFdx(uv), rotation * dFdy(uv));
}

/**
 * Two-sample anti-tiling (Quilez, variation by index): a low-frequency noise picks a variant index per region and
 * blends the two neighbouring variants, so a long wall never shows the repeat. Minimal: one lookup.
 */
vec4 samplePhotoPlane(sampler2D map, vec2 uv) {
#ifdef ROCK_LITE
  return texture(map, uv);
#else
  float index = valueNoise(uv * 0.21) * 8.0;
  float base = floor(index);
  return mix(samplePhotoVariant(map, uv, base), samplePhotoVariant(map, uv, base + 1.0),
    smoothstep(0.2, 0.8, index - base));
#endif
}

/** Height-aware triplanar: where projections overlap the higher texel (albedo A) wins a little. */
vec4 samplePhotoTriplanar(sampler2D map, PhotoUv uv, vec3 heights) {
  vec3 weights = uv.weights * (heights * 0.8 + 0.6);
  weights /= weights.x + weights.y + weights.z;
  return samplePhotoPlane(map, uv.x) * weights.x + samplePhotoPlane(map, uv.y) * weights.y
    + samplePhotoPlane(map, uv.z) * weights.z;
}

/** Per-plane heights of the albedo maps (A), used as blend weights. */
vec3 samplePhotoHeights(PhotoUv uv) {
  return vec3(texture(uPhotoAlbedo, uv.x).a, texture(uPhotoAlbedo, uv.y).a, texture(uPhotoAlbedo, uv.z).a);
}

/**
 * Triplanar normal mapping, swizzle method with the sign of each axis and a whiteout blend (Golus): the tangent
 * normal of each plane is lifted onto the surface normal of its axis, so the relief never flips on back faces.
 */
vec3 getPhotoNormal(vec3 normal, PhotoUv uv, vec3 weights, float strength) {
  vec2 tx = (samplePhotoPlane(uPhotoSurface, uv.x).rg * 2.0 - 1.0) * strength;
  vec2 ty = (samplePhotoPlane(uPhotoSurface, uv.y).rg * 2.0 - 1.0) * strength;
  vec2 tz = (samplePhotoPlane(uPhotoSurface, uv.z).rg * 2.0 - 1.0) * strength;
  // whiteout: tangent xy plus the swizzled world normal, tangent z times the (signed) world axis
  vec3 nx = vec3(tx + normal.zy, sqrt(max(1.0 - dot(tx, tx), 0.0)) * normal.x);
  vec3 ny = vec3(ty + normal.xz, sqrt(max(1.0 - dot(ty, ty), 0.0)) * normal.y);
  vec3 nz = vec3(tz + normal.xy, sqrt(max(1.0 - dot(tz, tz), 0.0)) * normal.z);
  return normalize(nx.zyx * weights.x + ny.xzy * weights.y + nz.xyz * weights.z);
}

/** A ground tile layer at its world scale, anti-tiled like the rock (one lookup on Minimal). */
vec3 sampleCrownTile(int layer, vec2 xz) {
  vec2 uv = xz / CROWN_TILE_UNITS[layer];
  vec3 first = textureGrad(uGroundAlbedo, vec3(fract(uv), float(layer)), dFdx(uv), dFdy(uv)).rgb;
#ifdef ROCK_LITE
  return first;
#else
  float cell = floor(valueNoise(uv * 0.5) * 4.0);
  float turn = cell * 1.570796;
  mat2 rotation = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
  vec2 shifted = rotation * uv + fract(vec2(cell * 0.618034, cell * 0.414214)) * 13.0;
  vec3 second = textureGrad(uGroundAlbedo, vec3(fract(shifted), float(layer)), rotation * dFdx(uv),
    rotation * dFdy(uv)).rgb;
  return mix(first, second, smoothstep(0.35, 0.65, valueNoise(uv * 0.9 + 5.0)));
#endif
}

/**
 * Crown tile on summits and terraces (owner 2026-12-02): the formation's chosen ground tile (vertex extra.r =
 * ground array layer + 1, 0 = rocky crown) where the cover mask (mask.g) is set on top-facing faces, feathered
 * by noise so the edge never reads as a decal. Returns the cover share in w.
 */
vec4 applyCrownTile(vec3 world, vec3 albedo, vec3 normal, vec4 mask, float crown, float breakup) {
  int layer = int(crown * 255.0 + 0.5) - 1;
  if (layer < 0) return vec4(albedo, 0.0);
  float cover = smoothstep(0.3, 0.7, mask.y + breakup * 0.35) * smoothstep(0.45, 0.8, normal.y);
  return vec4(mix(albedo, sampleCrownTile(layer, world.xz), cover), cover);
}

/**
 * The photo rock surface in the RockSurface contract of ROCK_SURFACE_GLSL: photo colour and relief, then the
 * same vertex zones as the sculpted rock (foot soil, summit/terrace moss and grass, cavity, wet rock, snow).
 */
RockSurface getRockPhotoSurface(vec3 world, vec3 normal, vec4 mask, vec4 extra) {
  PhotoUv uv = getPhotoUv(world, normal);
  vec3 heights = samplePhotoHeights(uv);
  vec4 albedoHeight = samplePhotoTriplanar(uPhotoAlbedo, uv, heights);
  vec4 surfaceMaps = samplePhotoTriplanar(uPhotoSurface, uv, heights);
  RockNoise noise = getRockNoise(world);
  float breakup = noise.meso.x - 0.5;
  float loose = smoothstep(0.25, 0.8, mask.z + (albedoHeight.a - 0.5) * 0.4 + breakup * 0.3);
  vec3 soil = vec3(0.33, 0.28, 0.21) * (0.85 + albedoHeight.a * 0.3);
  vec3 albedo = mix(albedoHeight.rgb, soil, loose * 0.85);
  vec4 covered = applyCrownTile(world, albedo, normal, mask, extra.x, breakup);
  albedo = covered.rgb;
  float wetness = extra.w;
  albedo = applyWetRock(albedo, normal, wetness, breakup);
  vec4 heightZones = vec4(albedoHeight.a, 0.5, loose, mask.w);
  vec2 snowPatches = vec2(noise.regional.w, noise.meso.z);
  // formations stand on lowland: snow only where the island's winter snow map lies, never by altitude alone
  float snow = getSnowCover(world, normal, mask, heightZones, snowPatches) * (1.0 - wetness)
    * getSnowMap(world.xz);
  albedo = mix(albedo, getSnowColor(world, normal, snowPatches), snow);
  float crevice = smoothstep(0.25, 0.9, mask.w);
  RockSurface surface;
  surface.albedo = albedo * (1.0 - crevice * 0.22 * (1.0 - snow));
#ifdef ROCK_LITE
  surface.normal = normal;
#else
  float nearFade = 1.0 - smoothstep(0.05, 0.4, length(fwidth(world)));
  vec3 detailNormal = getPhotoNormal(normal, uv, uv.weights, mix(0.55, 1.0, nearFade) * (1.0 - loose * 0.5));
  surface.normal = normalize(mix(detailNormal, getSnowNormal(normal), snow));
#endif
  surface.occlusion = mix(mix(1.0, surfaceMaps.b, 0.8) * (1.0 - crevice * 0.5), 1.0, snow * 0.7);
  // dry rock is matte (owner 2026-12-02: no glossy walls or tops); only rain-wet rock may glint
  float matte = max(surfaceMaps.a, PHOTO_DRY_ROUGHNESS);
  surface.roughness = mix(mix(mix(matte, 0.95, loose), 0.97, covered.w), 0.45, wetness * 0.6);
  surface.roughness = mix(surface.roughness, 0.6, snow);
  surface.snow = snow;
  surface.detailed = 1.0;
  surface.zones = RockZones(1.0 - loose, 0.0, loose);
  return surface;
}
`;
