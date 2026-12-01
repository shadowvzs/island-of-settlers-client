import {
  abs, dot, float, floor, Fn, fract, fwidth, If, length, max, min, mix, mod, normalize, sin, smoothstep, vec2, vec3
} from "three/tsl";

import { ORE_CODE_STEP } from "../../../render-common/mine-field";
import { ORE_CODES } from "../../../render-common/shaders/rock-tuning";

type TslNode = any; // TSL's generated types do not model the proxied node methods.
type Triple = readonly [number, number, number];

const GLINT_CELLS = 2.5;
const GLINT_SHARE = 0.3;
const GLINT_FLASH = 0.6;
const GLINT_STRENGTH = 1.6;
/** Crystal size of the summit snow glints (noise cells per world unit), facet spread and strength. */
const SNOW_GLITTER_SCALE = 14;
const SNOW_GLITTER_SPREAD = 0.55;
const SNOW_GLITTER = 0.35;

/** A per-ore value (coal, iron, gold, granite) with a fallback for unsurveyed ground, as a select chain. */
const byOre = <T>(ore: TslNode, values: { coal: T; fallback: T; gold: T; granite: T; iron: T },
  node: (value: T) => TslNode): TslNode =>
  ore.equal(ORE_CODES.coal).select(node(values.coal), ore.equal(ORE_CODES.iron).select(node(values.iron),
    ore.equal(ORE_CODES.gold).select(node(values.gold), ore.equal(ORE_CODES.granite).select(node(values.granite),
      node(values.fallback)))));

const vec3Of = (value: Triple) => vec3(...value);

/** GLSL `ore`: the splat C ore code (0 unsurveyed). */
export const oreCodeOf = (splatC: TslNode): TslNode => floor(splatC.y.mul(255 / ORE_CODE_STEP).add(0.5));

/** GLSL getOreStain: the faint patchy ore tint of the mine gravel, fading in with the ore amount. */
export const getOreStain = (ore: TslNode, mineShare: TslNode, oreAmount: TslNode, patchNoise: TslNode): TslNode => {
  const tint = byOre(ore, {
    coal: [0.5, 0.49, 0.48], fallback: [1, 1, 1], gold: [1.1, 1.02, 0.82], granite: [1.08, 1.07, 1.04],
    iron: [1.16, 0.8, 0.6]
  } as const, vec3Of);
  const amount = mineShare.mul(smoothstep(0.05, 0.6, oreAmount))
    .mul(smoothstep(0.58, 0.82, patchNoise).mul(0.22).add(0.02));
  return ore.lessThan(0.5).select(vec3(1), mix(vec3(1), tint, max(amount, 0)));
};

export interface GroundSparkleInputs {
  highlight: TslNode;
  rain: TslNode;
  sunColor: TslNode;
  sunDirection: TslNode;
  time: TslNode;
  valueNoise: (point: TslNode) => TslNode;
  valueNoise4: (point: TslNode) => TslNode;
  viewDirection: TslNode;
}

export interface GroundSparkleSample {
  /** Mine share x the mine glint flag (splat C w). */
  mine: TslNode;
  normal: TslNode;
  ore: TslNode;
  oreAmount: TslNode;
  /** Snow share and summit share of the pixel (the summit snow glitter). */
  snow: TslNode;
  summit: TslNode;
  visibility: TslNode;
  xz: TslNode;
}

/**
 * TSL twin of GROUND_GLSL `getGroundSparkle` (mine-glsl.ts getMineGlint + getSnowGlitter): sparse, twinkling
 * mineral glints on mine ground (ore coloured once surveyed) and view-dependent crystal glints on summit snow,
 * both faded where a glint would shrink below a pixel. Added to the lit ground before the noon roll-off.
 */
export const createGroundSparkle = (inputs: GroundSparkleInputs) => {
  const { highlight, rain, sunColor, sunDirection, time, valueNoise, valueNoise4, viewDirection } = inputs;

  const glintFlash = (seed: TslNode): TslNode => {
    const period = fract(seed.mul(7.31)).mul(2.6).add(2.2);
    const local = mod(time.add(fract(seed.mul(13.7)).mul(10)), period).div(GLINT_FLASH);
    const pulse = sin(local.mul(3.14159));
    return local.lessThan(1).select(pulse.mul(pulse), float(0));
  };

  /** The glint of a cell that holds one (GLSL getMineGlint past its early returns). */
  const mineGlint = (sample: GroundSparkleSample, cell: TslNode, scaled: TslNode, seed: TslNode): TslNode => {
    const { mine, ore, rainLight } = { ...sample, rainLight: sample.visibility.mul(float(1).sub(rain.mul(0.75))) };
    const point = cell.add(0.5).add(vec2(fract(seed.mul(91.7)), fract(seed.mul(57.3))).sub(0.5).mul(0.6));
    const offset = scaled.sub(point);
    const pixel = max(fwidth(scaled.x), fwidth(scaled.y));
    const radius = max(0.07, pixel.mul(1.3));
    const resolved = smoothstep(0.7, 0.2, pixel);
    const view = valueNoise(point.mul(0.37).add(viewDirection.xz.mul(7)));
    const flash = glintFlash(seed).mul(view.mul(0.9).add(0.55));
    const streak = abs(offset).div(radius) as TslNode;
    const star = smoothstep(0.3, 0, min(streak.x, streak.y)).mul(smoothstep(3.5, 1, max(streak.x, streak.y)));
    const spot = max(smoothstep(radius, 0, length(offset)).mul(resolved), star.mul(0.7).mul(resolved));
    const color = byOre(ore, {
      coal: [0.62, 0.72, 0.95], fallback: [0.92, 0.95, 1], gold: [1.15, 0.86, 0.36], granite: [1, 1, 0.96],
      iron: [0.6, 0.62, 0.66]
    } as const, vec3Of);
    return color.mul(sunColor).mul(spot.mul(flash).mul(mine).mul(rainLight).mul(GLINT_STRENGTH));
  };

  /** GLSL getSnowGlitter past its early return (summit snow in light). */
  const snowGlitter = (sample: GroundSparkleSample, amount: TslNode): TslNode => {
    const { normal, xz } = sample;
    const resolved = float(1).sub(smoothstep(0.04, 0.12, length(fwidth(xz)).mul(SNOW_GLITTER_SCALE)));
    const crystal = valueNoise4(xz.mul(SNOW_GLITTER_SCALE));
    const facet = normalize(normal.add(crystal.rgb.sub(0.5).mul(2 * SNOW_GLITTER_SPREAD)));
    const mirror = dot(facet, normalize(sunDirection.add(viewDirection)));
    const sparse = smoothstep(0.55, 0.7, crystal.a);
    return sunColor.mul(smoothstep(0.992, 0.999, mirror).mul(sparse).mul(amount).mul(max(resolved, 0))
      .mul(SNOW_GLITTER).mul(highlight));
  };

  /** The sparkle of one ground pixel; the noise fetches run only where a glint can show (GLSL early returns). */
  return (sample: GroundSparkleSample): TslNode => Fn(() => {
    const sparkle = vec3(0).toVar() as TslNode;
    const scaled = sample.xz.mul(GLINT_CELLS).toVar() as TslNode;
    const cell = floor(scaled).toVar() as TslNode;
    const seed = fract(sin(dot(cell, vec2(12.9898, 78.233))).mul(43758.5453)).toVar() as TslNode;
    const richness = sample.oreAmount.greaterThan(0).select(sample.oreAmount.mul(0.65).add(0.35), float(0));
    const density = byOre(sample.ore, { coal: 0.4, fallback: 1, gold: 1.2, granite: 1, iron: 0.8 },
      (value: number): TslNode => float(value));
    If(sample.mine.greaterThan(0.05).and(seed.lessThanEqual(richness.mul(density).mul(GLINT_SHARE))), () => {
      sparkle.assign(mineGlint(sample, cell, scaled, seed));
    });
    const amount = sample.snow.mul(sample.summit).mul(sample.visibility).toVar() as TslNode;
    If(amount.greaterThan(0), () => { sparkle.addAssign(snowGlitter(sample, amount)); });
    return sparkle;
  })();
};
