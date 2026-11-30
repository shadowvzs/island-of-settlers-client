import { abs, atan, clamp, exp, float, floor, fract, length, max, mix, pow, sign, sin, smoothstep, step, vec2,
  vec3 } from "three/tsl";

import { WHALE_SKIN_FRACTION } from "../../../render-common/whales/whale-model";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** The surface a whale texel shades with (WHALE_SKIN_GLSL `WhaleSkin`). */
export interface WhaleSkinValue {
  albedo: TslNode;
  gloss: TslNode;
  height: TslNode;
}

/** The noise the skin reads (noise.ts createNoiseNodes). */
export interface WhaleNoise {
  fbm3: (point: TslNode) => TslNode;
  valueNoise: (point: TslNode) => TslNode;
  valueNoise4: (point: TslNode) => TslNode;
}

const PI = Math.PI;
const HUMPBACK_DARK = vec3(0.11, 0.135, 0.175);
const HUMPBACK_SLATE = vec3(0.19, 0.225, 0.28);
const HUMPBACK_FLANK = vec3(0.3, 0.33, 0.37);
const SCAR = vec3(0.55, 0.57, 0.58);
const ORCA_BLACK = vec3(0.022, 0.026, 0.036);
const ORCA_SHEEN = vec3(0.045, 0.052, 0.07);
const CRUST = vec3(0.58, 0.57, 0.52);

const band = (value: TslNode, centre: number | TslNode, width: number): TslNode =>
  float(1).sub(smoothstep(0, width, abs(value.sub(centre)))) as TslNode;

const patchMask = (at: TslNode, centre: readonly [number, number], radii: readonly [number, number], tilt: number,
  softness: number): TslNode => {
  const local = at.sub(vec2(...centre)) as TslNode;
  const tilted = vec2(local.x, local.y.sub(local.x.mul(tilt))) as TslNode;
  return float(1).sub(smoothstep(1 - softness, 1, length(tilted.div(vec2(...radii))))) as TslNode;
};

/**
 * The skin functions of one detail level (WHALE_SKIN_GLSL): `lite` is WHALE_LITE (no barnacles,
 * tubercles or bump). One mesh serves both species (uSpecies changes at runtime), so both are
 * shaded and the species picks one.
 */
export const createWhaleSkin = (noise: WhaleNoise, lite: boolean) => {
  const { fbm3, valueNoise, valueNoise4 } = noise;
  const cellBumps = (p: TslNode, radius: number) => {
    const cell = floor(p) as TslNode;
    const random = valueNoise4(cell.mul(7.31).add(0.5)) as TslNode;
    const centre = cell.add(0.2).add(random.xy.mul(0.6)) as TslNode;
    const bump = float(1).sub(smoothstep(radius * 0.4, radius, length(p.sub(centre)))) as TslNode;
    return { bump: bump.mul(bump) as TslNode, random: random.z as TslNode };
  };
  const barnacles = (p: TslNode, amount: TslNode) => {
    if (lite) return { clump: float(0) as TslNode, shell: float(0) as TslNode };
    const clump = smoothstep(0.55, 0.75, fbm3(p.mul(0.35)).mul(amount)) as TslNode;
    return { clump, shell: cellBumps(p, 0.45).bump.mul(clump) as TslNode };
  };

  const humpbackBody = (along: TslNode, around: TslNode, side: TslNode, rest: TslNode): WhaleSkinValue => {
    const at = vec2(along, around) as TslNode;
    const surface = vec2(rest.x, around.mul(0.32)).mul(60) as TslNode;
    const mottle = fbm3(surface.mul(0.25)) as TslNode;
    const flank = smoothstep(0.25, 0.6, around.add(mottle.sub(0.5).mul(0.12))) as TslNode;
    let dark = mix(mix(HUMPBACK_DARK, HUMPBACK_SLATE, smoothstep(0.2, 0.8, mottle)), HUMPBACK_FLANK,
      flank.mul(mix(0.25, 0.6, fbm3(surface.mul(0.09).add(5))))) as TslNode;
    const speckles = smoothstep(0.76, 0.82, valueNoise(surface.mul(2.2).add(11))).mul(smoothstep(0.15, 0.45, around));
    dark = mix(dark, HUMPBACK_FLANK.mul(1.2), speckles.mul(0.35));
    const ventral = smoothstep(0.6, 0.7, around.add(mottle.sub(0.5).mul(0.08))).mul(smoothstep(0.015, 0.05, along))
      .mul(float(1).sub(smoothstep(0.4, 0.52, along.add(mottle.mul(0.08))))) as TslNode;
    const marble = smoothstep(0.42, 0.6, fbm3(surface.mul(0.12).add(9))) as TslNode;
    let albedo = mix(dark, mix(vec3(0.78, 0.8, 0.79), vec3(0.2, 0.22, 0.26), marble.mul(0.7)), ventral) as TslNode;
    let height: TslNode = float(0);
    let gloss: TslNode = float(0.4);
    const pleated = smoothstep(0.5, 0.6, around).mul(smoothstep(0.01, 0.04, along))
      .mul(float(1).sub(smoothstep(0.42, 0.5, along))) as TslNode;
    const groove = pow(abs(sin(around.mul(PI * 34))), 8).mul(pleated) as TslNode;
    albedo = albedo.mul(float(1).sub(groove.mul(0.45)));
    height = height.sub(groove.mul(0.004));
    const mouthAround = float(0.56).sub(sin(clamp(along.div(0.22), 0, 1).mul(PI)).mul(0.12)) as TslNode;
    const mouth = band(around, mouthAround, 0.012).mul(float(1).sub(smoothstep(0.2, 0.225, along))) as TslNode;
    albedo = albedo.mul(float(1).sub(mouth.mul(0.7)));
    height = height.sub(mouth.mul(0.006));
    const eyeDistance = length(at.sub(vec2(0.215, 0.5)).mul(vec2(1, 0.32))) as TslNode;
    const eye = float(1).sub(smoothstep(0.004, 0.0055, eyeDistance)) as TslNode;
    height = height.add(float(1).sub(smoothstep(0.006, 0.014, eyeDistance)).mul(0.008));
    albedo = mix(albedo, vec3(0.03, 0.02, 0.02), eye);
    gloss = mix(gloss, 1, eye);
    const blowholes = band(along, 0.21, 0.012).mul(band(abs(around.mul(side)), 0.018, 0.008))
      .mul(band(around, 0, 0.05)) as TslNode;
    albedo = albedo.mul(float(1).sub(blowholes.mul(0.8)));
    height = height.add(band(along, 0.195, 0.012).mul(band(around, 0, 0.06)).mul(0.006)).sub(blowholes.mul(0.008));
    const ridge = band(around, 0, 0.08).mul(smoothstep(0.66, 0.7, along))
      .mul(float(1).sub(smoothstep(0.84, 0.88, along))) as TslNode;
    height = height.add(pow(sin(along.mul(PI * 40)).mul(0.5).add(0.5), 2).mul(ridge).mul(0.0025));
    if (!lite) {
      const head = float(1).sub(smoothstep(0.17, 0.2, along)).mul(band(around, 0, 0.32).add(band(around, 0.7, 0.12)));
      const knob = cellBumps(vec2(rest.x.mul(48), around.mul(9)), 0.32);
      height = height.add(knob.bump.mul(head).mul(step(0.5, knob.random)).mul(0.005));
    }
    const scarZone = smoothstep(0.55, 0.75, fbm3(surface.mul(0.05).add(21))).mul(smoothstep(0.15, 0.3, around))
      .mul(smoothstep(0.35, 0.5, along)) as TslNode;
    const rake = smoothstep(0.85, 0.97, sin(surface.x.mul(0.7).add(surface.y.mul(1.6)).mul(2.2))).mul(scarZone);
    albedo = mix(albedo, SCAR, rake.mul(0.75));
    const crust = barnacles(surface.mul(0.5), float(1).sub(smoothstep(0.03, 0.08, along)).mul(1.3)
      .add(ventral.mul(0.25)));
    albedo = mix(albedo, CRUST, crust.shell);
    return { albedo, gloss: gloss.mul(float(1).sub(crust.clump.mul(0.6))), height: height.add(crust.shell.mul(0.006)) };
  };

  const orcaBody = (along: TslNode, around: TslNode, rest: TslNode): WhaleSkinValue => {
    const at = vec2(along, around) as TslNode;
    const mottle = fbm3(vec2(rest.x, around.mul(0.32)).mul(18)) as TslNode;
    const black = mix(ORCA_BLACK, ORCA_SHEEN, mottle) as TslNode;
    const eyePatch = patchMask(at, [0.175, 0.37], [0.05, 0.075], -1.2, 0.18);
    const throat = smoothstep(0.6, 0.64, around.sub(smoothstep(0.3, 0.5, along).mul(0.12)))
      .mul(float(1).sub(smoothstep(0.34, 0.42, along))) as TslNode;
    const belly = smoothstep(0.86, 0.9, around).mul(float(1).sub(smoothstep(0.6, 0.66, along))) as TslNode;
    const lobeEdge = float(0.95).sub(exp(pow(along.sub(0.64).div(0.07), 2).negate()).mul(0.38)
      .mul(smoothstep(0.52, 0.6, along))) as TslNode;
    const lobe = smoothstep(lobeEdge.sub(0.02), lobeEdge.add(0.02), around)
      .mul(float(1).sub(smoothstep(0.76, 0.8, along))) as TslNode;
    const whiteShare = max(max(eyePatch, throat), max(belly, lobe)) as TslNode;
    const saddle = patchMask(at, [0.58, 0], [0.085, 0.24], 0, 0.5);
    let albedo = mix(mix(black, vec3(0.34, 0.36, 0.4), saddle.mul(0.85)), vec3(0.78, 0.8, 0.8), whiteShare) as TslNode;
    const mouth = band(around, float(0.6).sub(along.mul(0.04 / 0.12)), 0.01)
      .mul(float(1).sub(smoothstep(0.11, 0.125, along))) as TslNode;
    albedo = mix(albedo, vec3(0.02), mouth.mul(0.8));
    const eyeDistance = length(at.sub(vec2(0.135, 0.53)).mul(vec2(1, 0.32))) as TslNode;
    const eye = float(1).sub(smoothstep(0.004, 0.0055, eyeDistance)) as TslNode;
    albedo = mix(albedo, vec3(0.01), eye);
    const height = mouth.mul(-0.004).add(float(1).sub(smoothstep(0.005, 0.011, eyeDistance)).mul(0.005))
      .add(band(along, 0.15, 0.008).mul(band(around, 0, 0.03)).mul(-0.005)) as TslNode;
    return { albedo, gloss: float(0.85).sub(whiteShare.mul(0.45)) as TslNode, height };
  };

  const whaleFin = (part: TslNode, chord: TslNode, span: TslNode, upper: TslNode, rest: TslNode,
    humpback: boolean): WhaleSkinValue => {
    const surface = vec2(rest.x.mul(60), span.mul(14)) as TslNode;
    const mottle = fbm3(surface.mul(0.3)) as TslNode;
    const dark = humpback ? mix(HUMPBACK_DARK, HUMPBACK_SLATE, mottle) : mix(ORCA_BLACK, ORCA_SHEEN, mottle);
    const pale = humpback ? vec3(0.8, 0.82, 0.8) : vec3(0.84, 0.86, 0.86);
    const isPectoral = step(part, 2.5) as TslNode;
    const isFluke = step(3.5, part) as TslNode;
    const under = float(1).sub(smoothstep(-0.3, 0.3, upper)) as TslNode;
    let white: TslNode;
    let height: TslNode = float(0);
    if (humpback) {
      white = isPectoral.mul(max(under, smoothstep(0.2, 0.55, span.add(mottle.mul(0.15)))));
      const knobs = pow(max(sin(span.mul(PI * 9)), 0), 3).mul(float(1).sub(smoothstep(0.05, 0.25, chord)));
      height = isPectoral.mul(knobs).mul(0.01);
      const flukeWhite = under.mul(smoothstep(0.08, 0.2, chord)).mul(float(1).sub(smoothstep(0.7, 0.85, chord)))
        .mul(float(1).sub(smoothstep(0.75, 0.9, span)))
        .mul(smoothstep(0.35, 0.5, fbm3(surface.mul(0.2).add(4)).add(0.2))) as TslNode;
      white = max(white, isFluke.mul(flukeWhite));
    } else {
      white = isFluke.mul(under).mul(smoothstep(0.1, 0.22, chord)).mul(float(1).sub(smoothstep(0.7, 0.82, chord)))
        .mul(float(1).sub(smoothstep(0.7, 0.85, span))).mul(0.85);
    }
    const crustAmount = humpback
      ? isPectoral.mul(smoothstep(0.75, 1, span)).add(isFluke.mul(smoothstep(0.85, 1, chord))).mul(1.4)
      : float(0);
    const crust = barnacles(surface.mul(0.6), crustAmount);
    const albedo = mix(mix(dark, pale, white), CRUST, crust.shell) as TslNode;
    const edge = smoothstep(0.75, 0.95, chord) as TslNode;
    const gloss = float(humpback ? 0.4 : 0.85).mul(float(1).sub(crust.clump.mul(0.6)))
      .mul(float(1).sub(white.mul(0.5))).mul(float(1).sub(edge.mul(0.8))) as TslNode;
    return { albedo, gloss, height: height.add(crust.shell.mul(0.005)) as TslNode };
  };

  const pick = (choose: TslNode, a: WhaleSkinValue, b: WhaleSkinValue): WhaleSkinValue => ({
    albedo: choose.select(a.albedo, b.albedo) as TslNode,
    gloss: choose.select(a.gloss, b.gloss) as TslNode,
    height: choose.select(a.height, b.height) as TslNode
  });

  /** WHALE_SKIN_GLSL `whaleSkin`: fins by part, else the body by the ring angle, per species. */
  return (skin: TslNode, rest: TslNode, isHumpback: TslNode): WhaleSkinValue => {
    const part = floor(skin.x) as TslNode;
    const fraction = clamp(fract(skin.x).sub(WHALE_SKIN_FRACTION.offset).div(WHALE_SKIN_FRACTION.span), 0, 1)
      .toVar() as TslNode;
    const angle = atan(skin.z, skin.y).div(PI).toVar() as TslNode;
    const fin = pick(isHumpback, whaleFin(part, fraction, skin.y, skin.z, rest, true),
      whaleFin(part, fraction, skin.y, skin.z, rest, false));
    const body = pick(isHumpback, humpbackBody(fraction, abs(angle), sign(angle), rest),
      orcaBody(fraction, abs(angle), rest));
    return pick(part.greaterThan(0.5), fin, body);
  };
};
