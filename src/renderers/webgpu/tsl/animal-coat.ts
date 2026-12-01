import { clamp, dot, float, floor, fract, int, length, max, mix, pow, sin, smoothstep, vec3, vec4 } from "three/tsl";

import {
  COAT_PALETTES, PATCH_BLOB_LIMIT, PATCH_BLOBS, RABBIT_COAT
} from "../../../render-common/wildlife/model/rabbit-coat";
import { AGOUTI_LUMINANCE, PATCH_WARP } from "../../../render-common/wildlife/model/rabbit-coat-shading";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

const spotHash = (cell: TslNode, salt: number): TslNode =>
  fract(sin(cell.x.mul(127.1).add(cell.y.mul(311.7)).add(cell.z.mul(74.7)).add(salt * 19.19))
    .mul(43758.5453)) as TslNode;

/**
 * TSL twin of COAT_SPOTS_GLSL `getSpotMask` (coat-spots.ts): jittered, stretched, wobbly spots in
 * rest space; the 27 neighbour cells are unrolled when the material is built.
 */
export const getSpotMask = (position: TslNode, cellSize: number): TslNode => {
  const base = floor(position.div(cellSize)).toVar() as TslNode;
  let mask: TslNode = float(0);
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const cell = base.add(vec3(dx, dy, dz)).toVar() as TslNode;
    const jitter = vec3(spotHash(cell, 2), spotHash(cell, 3), spotHash(cell, 4)) as TslNode;
    const f = cell.add(jitter).mul(cellSize).sub(position) as TslNode;
    const stretch = spotHash(cell, 5).mul(0.6).add(1.2) as TslNode;
    const radius = spotHash(cell, 6).mul(0.16).add(0.2).mul(cellSize).toVar() as TslNode;
    const wobble = sin(f.x.mul(300).add(f.z.mul(260))).mul(radius).mul(0.15) as TslNode;
    const distance = length(vec3(f.x.div(stretch), f.y, f.z)) as TslNode;
    const spot = float(1).sub(clamp(distance.add(wobble).sub(radius.mul(0.7)).div(radius.mul(0.3)), 0, 1)) as TslNode;
    mask = max(mask, spotHash(cell, 1).greaterThan(0.88).select(0, spot)).toVar() as TslNode;
  }
  return mask;
};

const COAT_LUMINANCE = vec3(0.3, 0.59, 0.11);

/** One palette entry by the instance's archetype index (a select chain over the few archetypes). */
const paletteOf = (archetype: TslNode, key: "base" | "belly" | "ear" | "patch"): TslNode =>
  COAT_PALETTES.reduce((chosen: TslNode, palette, index) =>
    archetype.equal(index).select(vec3(...palette[key]), chosen), vec3(...COAT_PALETTES[0]![key])) as TslNode;

/** GLSL `getPatchMask`: one sided, warped blobs of the instance's pattern (-1 none). */
const getPatchMask = (rest: TslNode, pattern: TslNode, seed: TslNode): TslNode => {
  const side = seed.lessThan(0.5).select(1, -1) as TslNode;
  const shift = fract(seed.mul(7.13)).sub(0.5).mul(0.02) as TslNode;
  const warp = sin(rest.x.mul(91).add(seed.mul(13))).mul(sin(rest.y.mul(77).add(rest.z.mul(63))))
    .mul(PATCH_WARP) as TslNode;
  let mask: TslNode = float(0);
  for (let index = 0; index < PATCH_BLOB_LIMIT; index++) {
    const blob = (PATCH_BLOBS.reduce((chosen: TslNode, blobs, patternIndex) => {
      const values = blobs[index] ?? [0, -10, 0, 0];
      return pattern.equal(patternIndex).select(vec4(...values), chosen);
    }, vec4(0, -10, 0, 0)) as TslNode).toVar() as TslNode;
    const distance = length(rest.sub(vec3(blob.x.add(shift), blob.y, blob.z.mul(side)))).add(warp) as TslNode;
    mask = max(mask, float(1).sub(smoothstep(blob.w.mul(0.7), blob.w, distance))).toVar() as TslNode;
  }
  return pattern.lessThan(0).select(0, mask) as TslNode;
};

/**
 * TSL twin of RABBIT_COAT_GLSL `shadeRabbitCoat`: the agouti texel's fur detail recoloured to the
 * archetype's palette, its belly, the mixed-coat patches and the dark ear rims.
 * coat = (archetype, pattern, seed, ear darkness).
 */
export const shadeRabbitCoat = (texel: TslNode, accent: TslNode, rest: TslNode, coat: TslNode,
  juvenile: TslNode): TslNode => {
  const archetype = int(coat.x.add(0.5)) as TslNode;
  const base = paletteOf(archetype, "base");
  const detail = dot(texel, COAT_LUMINANCE).div(AGOUTI_LUMINANCE) as TslNode;
  const contrast = float(1).sub(smoothstep(0.45, 0.9, dot(base, COAT_LUMINANCE)).mul(0.6)) as TslNode;
  const recoloured = base.mul(pow(max(detail, 0.01), contrast)) as TslNode;
  let color = mix(recoloured, paletteOf(archetype, "belly"), smoothstep(1.35, 1.9, detail)) as TslNode;
  color = archetype.equal(RABBIT_COAT.agouti).select(texel, color);
  color = mix(color, paletteOf(archetype, "patch"), getPatchMask(rest, int(floor(coat.y.add(0.5))), coat.z));
  color = mix(color, paletteOf(archetype, "ear"), accent.mul(coat.w));
  return mix(color, base, juvenile.mul(0.2)) as TslNode;
};
