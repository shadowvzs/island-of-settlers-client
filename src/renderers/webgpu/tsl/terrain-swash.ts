import {
  abs, cameraPosition, clamp, dot, float, Fn, fwidth, If, length, max, mix, normalize, pow, reflect, sin,
  smoothstep, sqrt, texture, vec2, vec3, vec4
} from "three/tsl";
import type { Material, Texture } from "three/webgpu";

import { WET_SHEEN } from "../../../render-common/shaders/ground-wetness-glsl";
import { SEASON_ICE_RAMP } from "../../../render-common/shaders/season-ground-glsl";
import { SHORE_WETNESS_TUNING, SWASH_SHEET_TUNING } from "../../../render-common/shaders/shore-wetness-glsl";
import { SURF_TIMING, SWASH_RUN_UP } from "../../../render-common/shaders/water-glsl";
import { getShoreBreakup } from "./terrain-nodes";
import { dissolveFoam, swashReach, swashRunUp } from "./water-math";

type TslNode = any; // TSL's generated types do not model the proxied node methods.
type NoiseNode = (point: TslNode) => TslNode;

/**
 * TSL twin of the swash sheet (shore-wetness-glsl.ts SWASH_SHEET_GLSL and wetShoreGround): a thin water
 * sheet runs up the sand with each surf front and drains back; it tints, glosses and (full ground)
 * ripples the sand, carries the leading-edge foam, leaves foam at the highest run-up and (full ground)
 * seaward backwash streaks. `fine` is the full ground (GLSL SHORE_FOAM_FINE and GROUND_WET_SHEEN).
 */

const { edgeSoft, edgeWobble, fullDepth, laceScale, linger: lingerShare, residueLife } = SWASH_SHEET_TUNING;
const { backwash, uprush } = SURF_TIMING;
const RUN_UP_TOP = SWASH_RUN_UP.base + SWASH_RUN_UP.rise;

/** The sheet at a point: cover, relative thickness, carried foam and the drained film (GLSL SwashSheet). */
export interface SwashSheet {
  cover: TslNode;
  depth: TslNode;
  foam: TslNode;
  linger: TslNode;
  slope: TslNode;
}

/** GLSL `getShoreLace`: bubble lace from two turned noise octaves (full) or one (lite). */
const createShoreLace = (fine: boolean, valueNoise: NoiseNode) => (xz: TslNode): TslNode => {
  const turned = vec2(xz.x.mul(0.8).add(xz.y.mul(0.6)), xz.x.mul(-0.6).add(xz.y.mul(0.8))) as TslNode;
  if (!fine) return valueNoise(turned.mul(laceScale * 1.8)) as TslNode;
  const coarse = vec2(xz.x.mul(0.96).sub(xz.y.mul(0.28)), xz.x.mul(0.28).add(xz.y.mul(0.96))) as TslNode;
  return valueNoise(coarse.mul(laceScale)).mul(0.6)
    .add(valueNoise(turned.mul(laceScale * 2.3).add(19.3)).mul(0.4)) as TslNode;
};

/** GLSL `getSwashLobes`: broad edge offsets and a scallop of rounded tongues between seaward cusps. */
const getSwashLobes = (xz: TslNode): TslNode => {
  const broad = sin(dot(xz, vec2(1.9, 0.7)).add(sin(dot(xz, vec2(-0.8, 1.6))).mul(1.4))) as TslNode;
  const scallop = float(1).sub(abs(sin(dot(xz, vec2(-3.0, 2.3)).add(broad.mul(1.3)).add(0.7))).mul(2)) as TslNode;
  return broad.mul(0.55).add(scallop.mul(0.45)) as TslNode;
};

/** GLSL `getSwashSince`: surf cycle share since the backwash uncovered a point at this reach share. */
const getSwashSince = (reachShare: TslNode, age: TslNode): TslNode => {
  const uncovered = float(uprush).add(sqrt(float(1).sub(max(reachShare, 0))).mul(backwash)) as TslNode;
  const since = age.greaterThanEqual(uncovered).select(age.sub(uncovered), age.add(1).sub(uncovered)) as TslNode;
  return reachShare.greaterThanEqual(1).select(float(1), since) as TslNode;
};

/** GLSL `getSwashEdgeFoam`: the single, continuous foam line of the leading edge and its bubble band. */
const getSwashEdgeFoam = (below: TslNode, lace: TslNode, thickness: TslNode, draining: TslNode): TslNode => {
  const width = mix(0.05, 0.018, draining).mul(thickness) as TslNode;
  const band = below.div(max(width, 0.001)) as TslNode;
  const line = smoothstep(-0.002, 0.005, below).mul(float(1).sub(smoothstep(0.3, 1, band))) as TslNode;
  const front = float(1).sub(smoothstep(0.15, 0.5, band)).mul(lace.mul(0.2).add(0.8))
    .mul(mix(1, 0.8, draining)) as TslNode;
  const bubbles = dissolveFoam(lace, mix(0.32, 0.6, draining).add(band.mul(0.25)));
  const body = mix(1, bubbles, mix(0.6, 1, draining)) as TslNode;
  return line.mul(mix(1, 0.4, draining)).mul(max(front, body)) as TslNode;
};

/** GLSL `getSwashResidue`: x the foam left at the highest run-up, y the wet sand under it. */
const getSwashResidue = (peakBelow: TslNode, lace: TslNode, thickness: TslNode, since: TslNode): TslNode => {
  const life = since.div(residueLife) as TslNode;
  const band = peakBelow.div(max(thickness.mul(0.05), 0.001)) as TslNode;
  const line = smoothstep(-0.002, 0.005, peakBelow).mul(float(1).sub(smoothstep(0.6, 1.4, band))) as TslNode;
  const core = float(1).sub(smoothstep(0.3, 0.9, band)).mul(float(1).sub(smoothstep(0.2, 0.9, life))) as TslNode;
  const threshold = life.mul(0.6).add(band.mul(0.2)).add(0.25) as TslNode;
  const bubbles = smoothstep(threshold, threshold.add(0.35), lace).mul(0.75) as TslNode;
  const foam = line.mul(max(core, bubbles)).mul(float(1).sub(smoothstep(0.75, 1, life))) as TslNode;
  const wet = smoothstep(-0.004, 0.01, peakBelow).mul(float(1).sub(smoothstep(0.5, 1, life))) as TslNode;
  const alive = since.greaterThanEqual(0).and(since.lessThan(residueLife)) as TslNode;
  return alive.select(vec2(foam, wet), vec2(0)) as TslNode;
};

/** GLSL `getSwashRipples`: two analytic trains running up with the uprush and down with the backwash. */
const getSwashRipples = (xz: TslNode, seaward: TslNode, draining: TslNode, time: TslNode): TslNode => {
  const across = vec2(seaward.y.negate(), seaward.x) as TslNode;
  const flow = draining.mul(2).sub(1) as TslNode;
  const along = dot(xz, seaward) as TslNode;
  const sideways = dot(xz, across) as TslNode;
  const bend = sin(sideways.mul(1.3)).mul(1.5)
    .add(sin(dot(xz, vec2(2.3, -1.7)).add(along.mul(3.1))).mul(1.2)) as TslNode;
  const a = along.mul(11).add(sideways.mul(4)).add(time.mul(5).mul(flow)).add(bend) as TslNode;
  const b = along.mul(7).sub(sideways.mul(6.5)).add(time.mul(3.7).mul(flow)).add(1.7).sub(bend.mul(0.7)) as TslNode;
  return seaward.mul(a.cos().mul(0.6).add(b.cos().mul(0.4)))
    .add(across.mul(a.cos().mul(0.2).sub(b.cos().mul(0.3)))).mul(0.1) as TslNode;
};

const seawardOf = (normal: TslNode): TslNode => normalize(normal.xz.add(vec2(1e-4, 0))) as TslNode;

export interface SwashInputs {
  coast: TslNode;
  flow: TslNode;
  /** The ground may take a sheet (0 on snow and frozen shores) times the sand gate. */
  open: TslNode;
  normal: TslNode;
  signedDepth: TslNode;
  still: TslNode;
  time: TslNode;
  /** The vertex water depth (GLSL vWater.x) of the ripple test. */
  vertexDepth: TslNode;
  /** The surf age at the waterline (water-math surfAge at coast 0): the uprush starts when a front arrives. */
  waterlineAge: (xz: TslNode) => TslNode;
  xz: TslNode;
}

/** GLSL `getSwashSand`: the run-up and its foam stay off grass, dirt and rock. */
const getSwashSand = (sand: TslNode): TslNode => smoothstep(0.05, 0.35, sand) as TslNode;

interface ShoreStateInputs {
  /** uSeasonCover where the ground compiles the season snow (GLSL SEASON_SNOW), else null. */
  seasonCover: TslNode | null;
  snowShare: TslNode;
  splats: TslNode[];
  xz: TslNode;
}

/**
 * The shore flags of the WebGL ground: `fine` the full ground (SHORE_FOAM_FINE and GROUND_WET_SHEEN), `prepared`
 * the cosmetic winter's frozen shore (FROZEN_SHORE); `open` GLSL getShoreOpen (0 on snow and frozen shores, with
 * getShoreFrozen: the snowy shore's map and the season's ice ramp) and `sand` the swash sand gate.
 */
export const createShoreState = (sourceMaterial: Material, inputs: ShoreStateInputs) => {
  const source = sourceMaterial as {
    defines?: Record<string, unknown>; fragmentShader?: string; uniforms?: Record<string, { value: unknown }>;
  };
  const fine = source.fragmentShader?.includes("#define SHORE_FOAM_FINE") === true;
  const prepared = source.defines?.FROZEN_SHORE !== undefined;
  const snowMap = source.uniforms?.uSnowMap?.value as Texture & { userData?: { hasSnow?: boolean } } | undefined;
  let frozen: TslNode = float(prepared ? 1 : 0);
  if (!prepared && snowMap?.userData?.hasSnow === true) {
    const map = texture(snowMap) as TslNode;
    frozen = map.sample(inputs.xz.add(0.5).div(vec2(map.size(0)))).r;
  }
  if (!prepared && inputs.seasonCover)
    frozen = max(frozen, smoothstep(SEASON_ICE_RAMP[0], SEASON_ICE_RAMP[1], inputs.seasonCover.w));
  return {
    fine,
    open: float(1).sub(max(inputs.snowShare, frozen)) as TslNode,
    prepared,
    sand: getSwashSand(inputs.splats[1]!.x)
  };
};

/**
 * GLSL `getSwashRipple` (full ground, not the prepared frozen shore): the sheet's ripple slope by its
 * thickness, from vertex water data only. `sandOpen` is (1 - snow share) x the sand gate.
 */
const getSwashRipple = (inputs: SwashInputs, sandOpen: TslNode): TslNode => {
  const { flow, normal, still, time, vertexDepth, waterlineAge, xz } = inputs;
  const age = waterlineAge(xz);
  const below = swashRunUp(age).add(vertexDepth) as TslNode;
  const draining = smoothstep(uprush, uprush + backwash, age) as TslNode;
  const thickness = clamp(below.div(fullDepth), 0, 1).mul(sandOpen) as TslNode;
  const active = below.greaterThan(0).and(vertexDepth.lessThanEqual(0.1)).and(length(flow).lessThanEqual(0.2))
    .and(still.lessThanEqual(0.05)) as TslNode;
  return active.select(getSwashRipples(xz, seawardOf(normal), draining, time).mul(thickness), vec2(0)) as TslNode;
};

/**
 * GLSL `getSwashSheet` plus the backwash streaks: the fetches run only inside the swash zone (an If, like
 * the GLSL early return). Returns cover, depth, foam and linger; the slope is the ripple.
 */
const createSheetNode = (fine: boolean, valueNoise: NoiseNode, waterlineAge: (xz: TslNode) => TslNode) => {
  const shoreLace = createShoreLace(fine, valueNoise);
  return Fn(([signedDepth, coast, xz, flow, normal, open, still, time]: TslNode[]) => {
    const sheet = vec4(0).toVar() as TslNode;
    const height = signedDepth.negate() as TslNode;
    const sea = float(1).sub(smoothstep(0.02, 0.2, length(flow))).mul(open)
      .mul(float(1).sub(clamp(still, 0, 1))).toVar() as TslNode;
    const inZone = sea.greaterThan(0).and(coast.lessThanEqual(3)).and(height.greaterThanEqual(-0.1))
      .and(height.lessThanEqual(RUN_UP_TOP + edgeWobble + 0.02)) as TslNode;
    If(inZone, () => {
      const age = waterlineAge(xz).toVar() as TslNode;
      const reach = swashReach(age) as TslNode;
      const draining = smoothstep(uprush, uprush + backwash, age).toVar() as TslNode;
      const seaward = seawardOf(normal) as TslNode;
      const lace = shoreLace(xz.add(seaward.mul(mix(reach, 1, draining).mul(0.8)))).toVar() as TslNode;
      const lobes = getSwashLobes(xz).toVar() as TslNode;
      const wobble = getShoreBreakup(xz).wobble.mul(edgeWobble * 0.5).add(lobes.mul(0.032))
        .add(lace.sub(0.5).mul(0.004)).toVar() as TslNode;
      const thickness = sin(dot(xz, vec2(4.4, -2.4)).add(lobes.mul(2.5))).mul(0.5).add(0.5)
        .mul(0.95).add(0.35) as TslNode;
      const below = swashRunUp(age).sub(height.add(wobble)).toVar() as TslNode;
      const gentle = smoothstep(...SHORE_WETNESS_TUNING.swashGentle, normal.y) as TslNode;
      const exposed = smoothstep(-0.1, -0.04, height).mul(sea).mul(gentle).toVar() as TslNode;
      const cover = smoothstep(-0.004, edgeSoft, below).mul(exposed).toVar() as TslNode;
      const depth = clamp(below.div(fullDepth), 0, 1).mul(float(1).sub(draining.mul(0.6))).toVar() as TslNode;
      const carried = dissolveFoam(lace, draining.mul(0.2).add(0.66)).mul(float(1).sub(depth.mul(0.6)))
        .mul(0.2) as TslNode;
      const foam = max(getSwashEdgeFoam(below, lace, thickness, draining), carried.mul(cover)).mul(exposed)
        .toVar() as TslNode;
      const peakBelow = float(RUN_UP_TOP).sub(height.add(wobble)) as TslNode;
      const residue = getSwashResidue(peakBelow, lace, thickness, age.sub(uprush)) as TslNode;
      foam.assign(max(foam, residue.x.mul(exposed)));
      const reachShare = height.add(wobble).sub(SWASH_RUN_UP.base).div(SWASH_RUN_UP.rise) as TslNode;
      const since = getSwashSince(reachShare, age).toVar() as TslNode;
      const drained = max(float(1).sub(smoothstep(0, lingerShare, since)), residue.y) as TslNode;
      const linger = drained.mul(float(1).sub(cover)).mul(exposed).toVar() as TslNode;
      foam.assign(max(foam, dissolveFoam(lace, since.mul(3).add(0.66)).mul(linger).mul(0.5)));
      if (fine) {
        // GLSL addBackwashStreaks: thinner water in seaward lines and faint foam while the sheet drains.
        If(draining.greaterThan(0).and(cover.greaterThan(0)), () => {
          const across = vec2(seaward.y.negate(), seaward.x) as TslNode;
          const along = dot(xz, seaward) as TslNode;
          const bend = sin(along.mul(2.3).add(dot(xz, across).mul(0.7))).mul(0.35) as TslNode;
          const streaks = valueNoise(vec2(dot(xz, across).add(bend).mul(11), along.mul(1.4).sub(time.mul(1.1)))
            .add(7.1)).toVar() as TslNode;
          depth.mulAssign(mix(1, streaks.mul(0.55).add(0.45), draining));
          foam.assign(max(foam, smoothstep(0.76, 0.92, streaks).mul(draining).mul(cover).mul(0.18)));
        });
      }
      sheet.assign(vec4(cover, depth, foam, linger));
    });
    return sheet;
  });
};

/**
 * The swash sheet at a terrain fragment. `frozen` is the GLSL FROZEN_SHORE define (no ripples there);
 * `sandOpen` is the ripple's (1 - snow share) x the sand gate.
 */
export const createSwashSheet = (inputs: SwashInputs, options: { fine: boolean; frozen: boolean;
  sandOpen: TslNode; valueNoise: NoiseNode }): SwashSheet => {
  const { coast, flow, normal, open, signedDepth, still, time, waterlineAge, xz } = inputs;
  const packed = createSheetNode(options.fine, options.valueNoise, waterlineAge)(signedDepth, coast, xz, flow,
    normal, open, still, time) as TslNode;
  const slope = options.fine && !options.frozen ? getSwashRipple(inputs, options.sandOpen) : vec2(0);
  return { cover: packed.x, depth: packed.y, foam: packed.z, linger: packed.w, slope };
};

/** The wet ground sample the sheet changes (GLSL GroundSample albedo, normal, roughness). */
export interface WetGround {
  albedo: TslNode;
  normal: TslNode;
  roughness: TslNode;
}

/** GLSL `coverWithSwash`: the sheet's clear tint, its ripple tilt and the foam it carries. */
export const coverWithSwash = (ground: WetGround, sheet: SwashSheet): WetGround => {
  const tinted = ground.albedo.mul(mix(vec3(1), vec3(...SWASH_SHEET_TUNING.waterTint),
    sheet.cover.mul(sheet.depth.mul(0.8).add(0.2)))) as TslNode;
  const normal = normalize(ground.normal.add(vec3(sheet.slope.x, 0, sheet.slope.y).mul(sheet.cover))) as TslNode;
  return {
    albedo: mix(tinted, vec3(...SWASH_SHEET_TUNING.foamAlbedo), sheet.foam) as TslNode,
    normal,
    roughness: mix(ground.roughness, 0.6, sheet.foam) as TslNode
  };
};

/** GLSL `rollOffSwashFoam`: lit foam above a knee rolls off toward a ceiling (no bloom glow line). */
export const rollOffSwashFoam = (color: TslNode, foam: TslNode): TslNode => {
  const [knee, ceiling] = SHORE_WETNESS_TUNING.foamRollOff;
  const luma = dot(color, vec3(0.2126, 0.7152, 0.0722)) as TslNode;
  const excess = max(luma.sub(knee), 0) as TslNode;
  const rolled = excess.div(excess.div(ceiling - knee).add(1)).add(knee) as TslNode;
  const scale = luma.greaterThan(knee).select(rolled.div(max(luma, 1e-4)), float(1)) as TslNode;
  return color.mul(mix(1, scale, clamp(foam.mul(1.5), 0, 1))) as TslNode;
};

export interface WetSheenInputs {
  cloudShadow: (xz: TslNode) => TslNode;
  highlight: TslNode;
  /** The baked and ground occlusion (GLSL occlusion * ground.occlusion). */
  occlusion: TslNode;
  skyReflection: (direction: TslNode) => TslNode;
  sun: TslNode;
  sunColor: TslNode;
  sunVisibility: TslNode;
}

/**
 * GLSL `getWetGroundSheen` (full ground): the film's mirror reflection of the SH9 sky and a soft sun lobe
 * by the Schlick Fresnel; `wet` x the film share, y the sheet share of it.
 */
export const getWetGroundSheen = (normal: TslNode, wet: TslNode, world: TslNode, inputs: WetSheenInputs) => {
  const view = normalize(cameraPosition.sub(world)) as TslNode;
  const facing = clamp(dot(normal, view), 0, 1) as TslNode;
  const f0 = mix(WET_SHEEN.filmF0, 0.02, wet.y) as TslNode;
  const grazing = mix(WET_SHEEN.filmGrazing, WET_SHEEN.sheetGrazing, wet.y) as TslNode;
  const fresnel = f0.add(grazing.sub(f0).mul(pow(float(1).sub(facing), 5))) as TslNode;
  const mirrored = reflect(view.negate(), normal) as TslNode;
  const sky = inputs.skyReflection(mirrored).mul(inputs.occlusion) as TslNode;
  const variance = fwidth(normal) as TslNode;
  const spread = variance.x.add(variance.y).add(variance.z).mul(30).add(1) as TslNode;
  const alignment = max(dot(mirrored, inputs.sun), 0) as TslNode;
  const sharpness = mix(WET_SHEEN.filmSharpness, WET_SHEEN.sheetSharpness, wet.y) as TslNode;
  const lobe = pow(alignment, sharpness.div(spread)).mul(2).div(spread) as TslNode;
  const sunUp = smoothstep(0, 0.08, inputs.sun.y) as TslNode;
  const sunLight = inputs.sunColor.mul(lobe.div(lobe.add(0.6))).mul(inputs.sunVisibility)
    .mul(inputs.cloudShadow(world.xz)).mul(sunUp).mul(inputs.highlight) as TslNode;
  return sky.add(sunLight).mul(fresnel).mul(wet.x) as TslNode;
};
