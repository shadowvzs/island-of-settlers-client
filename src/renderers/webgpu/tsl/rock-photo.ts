import {
  abs,
  array,
  cos,
  dFdx,
  dFdy,
  dot,
  float,
  floor,
  fract,
  int,
  max,
  mix,
  mod,
  normalize,
  sin,
  smoothstep,
  sqrt,
  texture,
  vec2,
  vec3,
  vec4
} from "three/tsl";

import { CROWN_TILE_UNITS, PHOTO_DRY_ROUGHNESS } from "../../../render-common/shaders/rock-photo-glsl";
import { getRockNoise } from "./rock-detail";
import { getRockSnowLine, getSnowColor, getSnowCover, getSnowNormal } from "./rock-form";
import { applyWetRock, type RockSurface } from "./rock-surface";

/**
 * TSL twin of `rock-photo-glsl.ts` (ROCK_PHOTO_GLSL): every function keeps the GLSL name, inputs
 * and constants; `docs/reference/rock-material-shading.md` specifies them for a WGSL port.
 * Maps: albedo (display colour, A height), surface (RG normal xy OpenGL, B occlusion, A roughness).
 */
type TslNode = any; // TSL's generated types do not model the proxied node methods.
type NoiseNode = (point: TslNode) => TslNode;
type LookupCache = Map<TslNode, Map<TslNode, TslNode>>;

export interface PhotoUv {
  weights: TslNode;
  x: TslNode;
  y: TslNode;
  z: TslNode;
}

export interface RockPhotoInputs {
  /** `uPhotoAlbedo` texture node. */
  albedoMap: TslNode;
  /** ROCK_LITE off: the anti-tiling second lookup and the detail normal. */
  detailed: boolean;
  fbm3: NoiseNode;
  /** `uGroundAlbedo` array texture node: the ground tiles a crown carries. */
  groundAlbedo: TslNode;
  /** `uPhotoScale`: world units per texture repeat. */
  scale: TslNode;
  /** `getSnowMap`: the theme snow 0..1 at a world xz. */
  snowAt(xz: TslNode): TslNode;
  /** `uPhotoSurface` texture node. */
  surfaceMap: TslNode;
  valueNoise: NoiseNode;
  valueNoise4: NoiseNode;
}

/** `mat2(cos, sin, -sin, cos) * v` of the GLSL (column-major rotation). */
const rotate = (cosine: TslNode, sine: TslNode, vector: TslNode): TslNode =>
  vec2(cosine.mul(vector.x).sub(sine.mul(vector.y)), sine.mul(vector.x).add(cosine.mul(vector.y)));

/** One node per (map, uv) pair. */
const memoize = (cache: LookupCache, map: TslNode, uv: TslNode, build: () => TslNode): TslNode => {
  const byUv = cache.get(map) ?? new Map<TslNode, TslNode>();
  cache.set(map, byUv);
  if (!byUv.has(uv)) byUv.set(uv, build());
  return byUv.get(uv);
};

/** Whiteout lift of one tangent normal onto the (signed) world axis of its plane. */
const liftTangent = (tangent: TslNode, swizzled: TslNode, axis: TslNode): TslNode => {
  const depthSquared: TslNode = float(1).sub(dot(tangent, tangent));
  const lift: TslNode = sqrt(max(depthSquared, 0)).mul(axis);
  return vec3(tangent.add(swizzled), lift);
};

export const createRockPhotoNodes = (inputs: RockPhotoInputs) => {
  const { albedoMap, detailed, groundAlbedo, scale, surfaceMap, valueNoise } = inputs;
  // The GLSL repeats identical lookups (heights, normal planes); one node each keeps them shared.
  const plainLookups: LookupCache = new Map();
  const planeSamples: LookupCache = new Map();
  const lookup = (map: TslNode, uv: TslNode): TslNode =>
    memoize(plainLookups, map, uv, () => texture(map, uv));

  /** Triplanar projections at the material scale (sharper blend than the cliff skin). */
  const getPhotoUv = (world: TslNode, normal: TslNode): PhotoUv => {
    const weights = abs(normal).pow(vec3(4));
    const scaled = world.div(scale);
    return {
      weights: weights.div(weights.x.add(weights.y).add(weights.z)),
      x: scaled.zy,
      y: scaled.xz,
      z: scaled.xy
    };
  };

  /** Two-sample anti-tiling (Quilez, low-frequency variant); Minimal: one lookup. */
  /** GLSL `samplePhotoVariant`: rotation and offset constant per whole variant index (no smearing). */
  const samplePhotoVariant = (map: TslNode, uv: TslNode, index: TslNode): TslNode => {
    const turn = mod(index, 8).mul(0.785398);
    const cosine = cos(turn);
    const sine = sin(turn);
    const offset = fract(vec2(index.mul(0.618034), index.mul(0.414214))).mul(31);
    return texture(map, rotate(cosine, sine, uv).add(offset))
      .grad(rotate(cosine, sine, dFdx(uv)), rotate(cosine, sine, dFdy(uv)));
  };
  /** GLSL `samplePhotoPlane` (detailed): two neighbouring variants by a low-frequency index noise. */
  const samplePhotoPlaneDetailed = (map: TslNode, uv: TslNode): TslNode => {
    const index = valueNoise(uv.mul(0.21)).mul(8);
    const base = floor(index);
    return mix(samplePhotoVariant(map, uv, base), samplePhotoVariant(map, uv, base.add(1)),
      smoothstep(0.2, 0.8, index.sub(base)));
  };
  const samplePhotoPlane = (map: TslNode, uv: TslNode): TslNode => detailed
    ? memoize(planeSamples, map, uv, () => samplePhotoPlaneDetailed(map, uv))
    : lookup(map, uv);

  /** Height-aware triplanar: where projections overlap the higher texel (albedo A) wins a little. */
  const samplePhotoTriplanar = (map: TslNode, uv: PhotoUv, heights: TslNode): TslNode => {
    const raw = uv.weights.mul(heights.mul(0.8).add(0.6));
    const weights = raw.div(raw.x.add(raw.y).add(raw.z));
    return samplePhotoPlane(map, uv.x).mul(weights.x)
      .add(samplePhotoPlane(map, uv.y).mul(weights.y))
      .add(samplePhotoPlane(map, uv.z).mul(weights.z));
  };

  /** Per-plane heights of the albedo maps (A), used as blend weights. */
  const samplePhotoHeights = (uv: PhotoUv): TslNode =>
    vec3(lookup(albedoMap, uv.x).a, lookup(albedoMap, uv.y).a, lookup(albedoMap, uv.z).a);

  /** Triplanar normal mapping, signed swizzle with a whiteout blend (Golus). */
  const getPhotoNormal = (normal: TslNode, uv: PhotoUv, weights: TslNode,
    strength: TslNode): TslNode => {
    const tangentOf = (planeUv: TslNode): TslNode =>
      samplePhotoPlane(surfaceMap, planeUv).rg.mul(2).sub(1).mul(strength);
    const nx = liftTangent(tangentOf(uv.x), normal.zy, normal.x);
    const ny = liftTangent(tangentOf(uv.y), normal.xz, normal.y);
    const nz = liftTangent(tangentOf(uv.z), normal.xy, normal.z);
    return normalize(nx.zyx.mul(weights.x).add(ny.xzy.mul(weights.y)).add(nz.mul(weights.z)));
  };

  /** GLSL `sampleCrownTile`: a ground tile layer at its world scale, anti-tiled like the rock (Minimal: one lookup). */
  const sampleCrownTile = (layer: TslNode, xz: TslNode): TslNode => {
    const uv = xz.div(array(CROWN_TILE_UNITS.map((units) => float(units))).element(layer));
    const dx = dFdx(uv);
    const dy = dFdy(uv);
    const first = texture(groundAlbedo, fract(uv)).depth(layer).grad(dx, dy).rgb;
    if (!detailed) return first;
    const cell = floor(valueNoise(uv.mul(0.5)).mul(4));
    const turn = cell.mul(1.570796);
    const cosine = cos(turn);
    const sine = sin(turn);
    const shifted = rotate(cosine, sine, uv).add(fract(vec2(cell.mul(0.618034), cell.mul(0.414214))).mul(13));
    const second = texture(groundAlbedo, fract(shifted)).depth(layer)
      .grad(rotate(cosine, sine, dx), rotate(cosine, sine, dy)).rgb;
    return mix(first, second, smoothstep(0.35, 0.65, valueNoise(uv.mul(0.9).add(5))));
  };

  /**
   * GLSL `applyCrownTile`: the formation's crown tile (extra.x = ground array layer + 1, 0 = rocky crown) where
   * the cover mask (mask.y) is set on top-facing faces; cover share in w. The rocky case is a select (no branch),
   * so the gradients stay in uniform control flow; its fetch reads layer 0 and is discarded.
   */
  const applyCrownTile = (world: TslNode, albedo: TslNode, normal: TslNode, mask: TslNode, crown: TslNode,
    breakup: TslNode): TslNode => {
    const layer: TslNode = int(crown.mul(255).add(0.5)).sub(1);
    const rocky: TslNode = layer.lessThan(0);
    const facing: TslNode = smoothstep(0.45, 0.8, normal.y);
    const tileCover: TslNode = smoothstep(0.3, 0.7, mask.y.add(breakup.mul(0.35))).mul(facing);
    const cover: TslNode = rocky.select(float(0), tileCover);
    const tile = sampleCrownTile(max(layer, int(0) as TslNode), world.xz);
    return vec4(mix(albedo, tile, cover), cover);
  };

  /**
   * The photo rock surface in the RockSurface contract: photo colour and relief, then the same
   * vertex zones as the sculpted rock. `footprint` is `length(fwidth(world))`.
   */
  const getRockPhotoSurface = (world: TslNode, normal: TslNode, mask: TslNode, extra: TslNode,
    footprint: TslNode): RockSurface => {
    const uv = getPhotoUv(world, normal);
    const heights = samplePhotoHeights(uv);
    const albedoHeight = samplePhotoTriplanar(albedoMap, uv, heights);
    const surfaceMaps = samplePhotoTriplanar(surfaceMap, uv, heights);
    const noise = getRockNoise(world, inputs.valueNoise4, inputs.fbm3);
    const breakup = noise.meso.x.sub(0.5);
    const loose: TslNode = smoothstep(0.25, 0.8,
      mask.z.add(albedoHeight.a.sub(0.5).mul(0.4)).add(breakup.mul(0.3)));
    const soil = vec3(0.33, 0.28, 0.21).mul(float(0.85).add(albedoHeight.a.mul(0.3)));
    let albedo: TslNode = mix(albedoHeight.rgb, soil, loose.mul(0.85));
    const covered = applyCrownTile(world, albedo, normal, mask, extra.x, breakup);
    albedo = covered.rgb;
    const wetness = extra.w;
    albedo = applyWetRock(albedo, normal, wetness, breakup);
    const heightZones = vec4(albedoHeight.a, 0.5, loose, mask.w);
    const snowPatches = vec2(noise.regional.w, noise.meso.z);
    const snowLine = getRockSnowLine(world, inputs.snowAt);
    // formations stand on lowland: snow only where the island's winter snow map lies
    const snow = getSnowCover(world, normal, mask, heightZones, snowPatches, snowLine)
      .mul(float(1).sub(wetness)).mul(inputs.snowAt(world.xz));
    albedo = mix(albedo, getSnowColor(world, normal, snowPatches), snow);
    const crevice = smoothstep(0.25, 0.9, mask.w);
    let surfaceNormal: TslNode = normal;
    if (detailed) {
      const nearFade = float(1).sub(smoothstep(0.05, 0.4, footprint));
      const strength = mix(0.55, 1, nearFade).mul(float(1).sub(loose.mul(0.5)));
      const detailNormal = getPhotoNormal(normal, uv, uv.weights, strength);
      surfaceNormal = normalize(mix(detailNormal as TslNode, getSnowNormal(normal), snow) as TslNode);
    }
    // dry rock is matte (GLSL PHOTO_DRY_ROUGHNESS); only rain-wet rock may glint
    const matte = max(surfaceMaps.a, float(PHOTO_DRY_ROUGHNESS));
    const dryRoughness = mix(mix(mix(matte, 0.95, loose), 0.97, covered.w), 0.45, wetness.mul(0.6));
    return {
      albedo: albedo.mul(float(1).sub(crevice.mul(0.22).mul(float(1).sub(snow)))),
      detailed: float(1),
      normal: surfaceNormal,
      occlusion: mix(mix(1, surfaceMaps.b, 0.8).mul(float(1).sub(crevice.mul(0.5))), 1,
        snow.mul(0.7)),
      roughness: mix(dryRoughness, 0.6, snow),
      snow,
      zones: { clean: float(1).sub(loose), loose, weathered: float(0) }
    };
  };

  return {
    applyCrownTile,
    getPhotoNormal,
    getPhotoUv,
    getRockPhotoSurface,
    sampleCrownTile,
    samplePhotoHeights,
    samplePhotoPlane,
    samplePhotoTriplanar
  };
};
