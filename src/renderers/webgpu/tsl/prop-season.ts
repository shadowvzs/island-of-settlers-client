import { clamp, dot, float, floor, fract, max, mix, mod, smoothstep, step, vec2, vec3, vec4 } from "three/tsl";

import {
  AUTUMN_LEAF_LUMA,
  AUTUMN_LUMA_RANGE,
  AUTUMN_PALETTES,
  AUTUMN_SHARES,
  BARE_CROWN_TONE,
  DORMANT_DRY,
  DORMANT_KEEP,
  DORMANT_SPRITE_HAZE,
  DORMANT_TONES,
  getSpriteDormantKeep,
  keepsDormantLeaves,
  MONSOON_DEEPEN,
  MONSOON_SATURATION,
  SEASON_CLASS,
  SEASON_CLASS_COUNT,
  type SeasonClass,
  SPRING_PALETTES
} from "../../../render-common/seasonal-appearance/season-palettes";
import { LEAF_DATA_BASE, SEASONAL_LEAF_U_RANGE } from "../../../render-common/props/mesh-builder";
import { FERN_LIE_DOWN } from "../../../render-common/shaders/season-glsl";
import { EVERGREEN_REGIONS, SEASON_SPECIES_REGIONS } from "../../../render-common/trees/foliage-atlas";
import { propVertexAttribute } from "./prop-instance";
import { bindVector, type UniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.
type NoiseNode = (point: TslNode) => TslNode;
type Rgb = readonly [number, number, number];

const toVec3 = ([red, green, blue]: Rgb): TslNode => vec3(red, green, blue);

/**
 * SEASON_PICK_VERTEX_GLSL: x the tree (instance phase), y the leaf cluster (prop-space noise), zw the
 * leaf-scale prop-space spot of the spring bud noise.
 */
export const createSeasonPick = (position: TslNode, phase: TslNode, valueNoise: NoiseNode): TslNode => {
  const tree = fract(phase.mul(0.6180339).add(0.37));
  const cluster = valueNoise(position.xz.mul(2.3).add(position.y.mul(1.7)).add(tree.mul(41)));
  const spot = position.xz.mul(9).add(position.y.mul(6.3)).add(tree.mul(17));
  return vec4(tree, cluster, spot.x, spot.y);
};

/**
 * The library leaf flag (1 where leafData marks a leaf, PropMesh.leaves) and the season pick: a library
 * leaf's own (SEASON_PICK_VERTEX_GLSL getLeafSeasonPick: one per leaf, outer leaves first), else the
 * plain cluster pick.
 */
export const createLeafSeasonPick = (leafData: TslNode, position: TslNode, phase: TslNode,
  valueNoise: NoiseNode): { library: TslNode; pick: TslNode } => {
  const plain = createSeasonPick(position, phase, valueNoise);
  const library = step(LEAF_DATA_BASE - 0.5, leafData.w);
  const data = leafData.w.sub(LEAF_DATA_BASE);
  const order = mod(data, 256).div(255).mul(0.6)
    .add(fract(floor(data.div(65536)).mul(0.6180339).add(plain.x.mul(7))).mul(0.4));
  const spot = leafData.xz.mul(9).add(leafData.y.mul(6.3)).add(plain.x.mul(17));
  const leafPick = vec4(plain.x, order, spot.x, spot.y);
  return { library, pick: library.greaterThan(0.5).select(leafPick, plain) };
};

/**
 * getFoliageKind == broadleaf (the hardwood-leaf sentinel or an atlas leaf outside needles and palms), or a
 * plain seasonal shrub leaf (SEASONAL_LEAF_UV).
 */
const isBroadleaf = (uv: TslNode): TslNode => {
  const { needles, palms } = EVERGREEN_REGIONS;
  const plainLeaf = uv.x.greaterThan(SEASONAL_LEAF_U_RANGE[0]).and(uv.x.lessThan(SEASONAL_LEAF_U_RANGE[1]));
  const sentinel = uv.x.greaterThan(-1.4).and(uv.x.lessThan(-1.1)).or(plainLeaf);
  const inNeedles = uv.x.lessThan(needles.u1).and(uv.y.greaterThanEqual(needles.v0))
    .and(uv.y.lessThan(needles.v1));
  const inPalms = uv.y.greaterThanEqual(palms.v0).and(uv.y.lessThan(palms.v1));
  return sentinel.or(uv.x.greaterThan(-0.5).and(inNeedles.or(inPalms).not()));
};

/** GLSL getAutumnTone: rgb the tone by the variety pick, a 1 where the leaf stays green. */
const autumnToneOf = (seasonClass: SeasonClass, pick: TslNode, variety: TslNode): TslNode => {
  const [base, hot, pale, brown] = AUTUMN_PALETTES[seasonClass].map(toVec3);
  const share = AUTUMN_SHARES[seasonClass];
  const lean = pick.x.sub(0.5).mul(0.35);
  const warm = mix(base, hot, step(lean.add(1 - share.hot - share.pale), variety));
  const turned = mix(warm, pale, step(lean.mul(0.5).add(1 - share.pale), variety));
  const withered: TslNode = step(share.brown + share.green, variety).oneMinus();
  const green: TslNode = step(share.green, variety).oneMinus();
  return vec4(mix(turned, brown, withered), green);
};

/** GLSL autumn of turnAutumn: the leaf turns towards its tone unless it stays green. */
const turnAutumnOf = (albedo: TslNode, tone: TslNode, light: TslNode, pick: TslNode, season: TslNode) => {
  const start = pick.y.mul(0.55).add(pick.x.mul(0.15));
  const turned = smoothstep(start, start.add(0.3), season.x).mul(tone.w.oneMinus());
  return mix(albedo, tone.xyz.mul(light), turned);
};

/** GLSL getAutumnVariety: a library leaf near its plant's tone with a per-leaf spread, else the cluster pick. */
const autumnVarietyOf = (pick: TslNode, library: TslNode): TslNode => {
  const spread = fract(pick.y.mul(31.7).add(pick.x.mul(7.3))).sub(0.5);
  const leaf = clamp(pick.x.mul(0.75).add(0.12).add(spread.mul(0.35)), 0, 1);
  return library.greaterThan(0.5).select(leaf, pick.y);
};

const springToneOf = (seasonClass: SeasonClass, pick: TslNode): TslNode => {
  const [base, flush] = SPRING_PALETTES[seasonClass].map(toVec3);
  return mix(base, flush, step(pick.x.sub(0.5).mul(0.3).add(0.7), pick.y));
};

/** GLSL getLeafLight: the leaf luminance relative to an ordinary summer leaf. */
const leafLightOf = (albedo: TslNode): TslNode =>
  clamp(dot(albedo, vec3(0.3, 0.59, 0.11)).div(AUTUMN_LEAF_LUMA), ...AUTUMN_LUMA_RANGE);

/**
 * The per-uv species: the birch strip and cherry sprays name their own class, else (and for library
 * leaves, whose plant atlas uvs say nothing about them) the material's.
 */
const createSpeciesPicker = (uv: TslNode, seasonClass: SeasonClass, library: TslNode) => {
  const { birch, cherry } = SEASON_SPECIES_REGIONS;
  const painted = library.lessThan(0.5);
  const inBirch = painted.and(uv.x.greaterThanEqual(0)).and(uv.y.greaterThanEqual(birch.v0));
  const inCherry = painted.and(uv.x.greaterThanEqual(cherry.u0)).and(uv.x.lessThan(cherry.u1))
    .and(uv.y.greaterThanEqual(cherry.v0)).and(uv.y.lessThan(cherry.v1));
  const select = (of: (species: SeasonClass) => TslNode): TslNode =>
    inBirch.select(of(SEASON_CLASS.birch), inCherry.select(of(SEASON_CLASS.cherry), of(seasonClass)));
  const isCherry = seasonClass === SEASON_CLASS.cherry ? float(1) : inCherry.select(1, 0);
  return { isCherry, select };
};

/** GLSL turnMonsoon: more saturation, then a deep wet green (the caller skips cherry blossom). */
const monsoonToneOf = (albedo: TslNode): TslNode => {
  const grey = vec3(dot(albedo, vec3(0.3, 0.59, 0.11)));
  return max(mix(grey, albedo, 1 + MONSOON_SATURATION), 0).mul(toVec3(MONSOON_DEEPEN));
};

/** GLSL getDormantKeep: leaf fall drops whole clusters, the bud-out regrows the crown leaf by leaf. */
const createDormantKeep = (season: TslNode, budMode: TslNode) =>
  (kept: TslNode, cluster: TslNode, bud: TslNode): TslNode => {
    const drop = season.y.mul(kept.oneMinus());
    const fall = smoothstep(drop.sub(0.03), drop.add(0.03), cluster);
    const grow = smoothstep(season.y.sub(0.08), season.y.add(0.02), bud.mul(0.7).add(cluster.mul(0.3)));
    return season.y.greaterThan(0).select(mix(fall, grow, budMode), float(1));
  };

/**
 * TSL twin of SEASON_FOLIAGE_GLSL `applySeasonFoliage` for one material class (its uSeasonClass is
 * fixed per material, so the palettes are constants here): the season albedo and the dormant leaf keep.
 * With `leafShape` (SEASON_LEAF_SHAPE) a library leaf stays whole: its vertex stage shrinks it.
 */
export const createSeasonFoliage = (bindings: UniformBindings, seasonClass: SeasonClass,
  valueNoise: NoiseNode, leafShape = false) => {
  const season = bindVector(bindings, "uSeason", 4);
  const budMode = smoothstep(0, 0.3, season.z);
  const dormantKeep = createDormantKeep(season, budMode);
  const [dry, tan] = DORMANT_TONES.map(toVec3);
  return (albedo: TslNode, uv: TslNode, pick: TslNode, library: TslNode): { albedo: TslNode; keep: TslNode } => {
    const species = createSpeciesPicker(uv, seasonClass, library);
    const light = leafLightOf(albedo);
    const variety = autumnVarietyOf(pick, library);
    const autumn = turnAutumnOf(albedo, species.select(of => autumnToneOf(of, pick, variety)), light, pick, season);
    const dryTone = mix(dry, tan, step(0.6, fract(pick.y.mul(7).add(pick.x.mul(3))))).mul(light);
    const dryness = species.select(of => float(DORMANT_DRY[of]));
    const dormant = mix(autumn, dryTone, season.y.mul(budMode.oneMinus()).mul(dryness));
    const young = species.select(of => springToneOf(of, pick)).mul(light.min(1));
    const spring = mix(dormant, young, season.z.mul(species.isCherry.oneMinus()));
    const monsoon = mix(spring, monsoonToneOf(spring), season.w.mul(species.isCherry.oneMinus()));
    const kept = species.select(of => float(DORMANT_KEEP[of]));
    const dropped = dormantKeep(kept, pick.y, valueNoise(pick.zw));
    const keep = leafShape ? library.greaterThan(0.5).select(float(1), dropped) : dropped;
    const broadleaf = isBroadleaf(uv).or(library.greaterThan(0.5));
    return {
      albedo: broadleaf.select(monsoon, albedo),
      keep: broadleaf.select(keep, float(1))
    };
  };
};

const SEASON_CLASSES = Array.from({ length: SEASON_CLASS_COUNT }, (_, index) => index as SeasonClass);

/** A per-class value for a class read at run time (sprite instances carry their own class). */
const selectByClass = (seasonClass: TslNode, of: (species: SeasonClass) => TslNode): TslNode =>
  SEASON_CLASSES.slice(1).reduce((chosen: TslNode, species) =>
    seasonClass.equal(species).select(of(species), chosen), of(SEASON_CLASSES[0]!));

/** SEASON_SPRITE_GLSL getSpriteTonePick: texel clusters, or the plant's own tone for leaf-keeping plants. */
const spriteTonePickOf = (seasonClass: TslNode, pick: TslNode): TslNode => {
  const plant = clamp(pick.x.mul(0.75).add(0.12).add(pick.y.sub(0.5).mul(0.1)), 0, 1);
  const plantTone = selectByClass(seasonClass, of => float(keepsDormantLeaves(of) ? 1 : 0));
  return vec2(pick.x, mix(pick.y, plant, plantTone));
};

/** SEASON_TONES_GLSL `turnSeason` for a run-time class: autumn, dormant, spring, monsoon. */
const createSeasonTurn = (season: TslNode, budMode: TslNode, [dry, tan]: TslNode[]) =>
  (albedo: TslNode, seasonClass: TslNode, clusterPick: TslNode): TslNode => {
    const light = leafLightOf(albedo);
    const pick = spriteTonePickOf(seasonClass, clusterPick);
    const tone = selectByClass(seasonClass, of => autumnToneOf(of, pick, pick.y));
    const autumn = turnAutumnOf(albedo, tone, light, pick, season);
    const dryTone = mix(dry, tan, step(0.6, fract(pick.y.mul(7).add(pick.x.mul(3))))).mul(light);
    const dryness = selectByClass(seasonClass, of => float(DORMANT_DRY[of]));
    const dormant = mix(autumn, dryTone, season.y.mul(budMode.oneMinus()).mul(dryness));
    const notCherry = seasonClass.equal(SEASON_CLASS.cherry).select(0, 1);
    const young = selectByClass(seasonClass, of => springToneOf(of, pick)).mul(light.min(1));
    const spring = mix(dormant, young, season.z.mul(notCherry));
    return mix(spring, monsoonToneOf(spring), season.w.mul(notCherry));
  };

/**
 * TSL twin of SEASON_SPRITE_GLSL `applySeasonSprite`: the season look of a baked impostor texel
 * (rgb) and its keep (a; a dormant crown opens into a twig haze). Without its early returns: in
 * summer, for class none or for wood every term leaves the albedo and a keep of 1.
 */
export const createSeasonSprite = (bindings: UniformBindings, valueNoise: NoiseNode) => {
  const season = bindVector(bindings, "uSeason", 4);
  const budMode = smoothstep(0, 0.3, season.z);
  const dormantKeep = createDormantKeep(season, budMode);
  const turn = createSeasonTurn(season, budMode, DORMANT_TONES.map(toVec3));
  return (albedo: TslNode, seasonClass: TslNode, leafClass: TslNode, phase: TslNode, texel: TslNode):
  TslNode => {
    const green = smoothstep(0.01, 0.06, albedo.g.sub(max(albedo.r, albedo.b)));
    const leaf = max(step(0.75, leafClass), green).mul(seasonClass.greaterThan(0.5).select(1, 0));
    const pick = vec2(fract(phase.mul(0.6180339).add(0.37)), valueNoise(texel.mul(0.09)));
    const turned = turn(albedo, seasonClass, pick);
    const spriteKeep = selectByClass(seasonClass, of => float(getSpriteDormantKeep(of)));
    const clinging = dormantKeep(spriteKeep, pick.y, valueNoise(texel.mul(0.6)));
    const haze = toVec3(BARE_CROWN_TONE).mul(clamp(leafLightOf(albedo), 0.6, 1));
    const open = step(valueNoise(texel.mul(0.35)), season.y.mul(DORMANT_SPRITE_HAZE)).mul(clinging.oneMinus());
    const crown = mix(haze, turned, clinging);
    const keep: TslNode = float(1).sub(open.mul(step(0.5, leaf)));
    return vec4(mix(albedo, crown, leaf), keep);
  };
};

/**
 * TSL twin of SEASON_LEAF_SHAPE_GLSL `shapeSeasonLeaf` for one material class: a library leaf shrinks
 * to its pivot as it drops and grows back from it in the bud-out; fern fronds lie down as they dry.
 * Other vertices keep their position.
 */
export const createSeasonLeafShape = (bindings: UniformBindings, seasonClass: SeasonClass,
  valueNoise: NoiseNode) => {
  const season = bindVector(bindings, "uSeason", 4);
  const budMode = smoothstep(0, 0.3, season.z);
  const dormantKeep = createDormantKeep(season, budMode);
  return (position: TslNode, phase: TslNode): TslNode => {
    const leafData = propVertexAttribute("leafData");
    const { library, pick } = createLeafSeasonPick(leafData, position, phase, valueNoise);
    const size = dormantKeep(float(DORMANT_KEEP[seasonClass]), pick.y, valueNoise(pick.zw));
    const shrunk = mix(leafData.xyz, position, size);
    const lying = season.y.mul(budMode.oneMinus()).mul(FERN_LIE_DOWN).oneMinus();
    const shaped = seasonClass === SEASON_CLASS.fern ? shrunk.mul(vec3(1, lying, 1)) : shrunk;
    return library.greaterThan(0.5).select(shaped, position);
  };
};
