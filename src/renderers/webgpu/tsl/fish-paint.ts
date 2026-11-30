import { abs, clamp, dot, float, fwidth, length, max, mix, sin, smoothstep, step, vec2, vec3 } from "three/tsl";

import { FISH_MARKING_IDS } from "../../three/three-fish-paint-glsl";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** The species colours (vec3 nodes) and its fixed marking id (FISH_MARKING_IDS). */
export interface FishPaint {
  accent: TslNode;
  back: TslNode;
  belly: TslNode;
  fin: TslNode;
  marking: number;
  side: TslNode;
}

const FISH_PI = 3.14159265;

/** 1 within halfWidth of centre, an anti-aliased edge one pixel wide (GLSL `band`). */
const band = (value: TslNode, centre: number, halfWidth: number): TslNode => {
  const edge = fwidth(value).mul(0.75).add(1e-4) as TslNode;
  return float(1).sub(smoothstep(float(halfWidth).sub(edge), float(halfWidth).add(edge),
    abs(value.sub(centre)))) as TslNode;
};

/**
 * The species marking (GLSL `getMarking`): the marking is fixed per species material, so the
 * branch is chosen when the material is built instead of per pixel.
 */
const getMarking = (marking: number, t: TslNode, up: TslNode): TslNode => {
  if (marking === FISH_MARKING_IDS.none) return float(0);
  if (marking === FISH_MARKING_IDS.stripe) return band(up, 0, 0.17).mul(band(t, 0.48, 0.42));
  if (marking === FISH_MARKING_IDS.bars) {
    const bars = sin(t.mul(FISH_PI * 10).add(1.2)).mul(0.5).add(0.5) as TslNode;
    return smoothstep(0.45, 0.65, bars).mul(smoothstep(-0.55, -0.35, up)).mul(band(t, 0.47, 0.4));
  }
  if (marking === FISH_MARKING_IDS.eyeband)
    return max(band(t, 0.8, 0.045), band(t, 0.24, 0.05).mul(smoothstep(-0.1, 0.1, up)));
  if (marking === FISH_MARKING_IDS.bands)
    return max(max(band(t, 0.8, 0.04), band(t, 0.5, 0.05)), band(t, 0.14, 0.03));
  return float(1).sub(smoothstep(0.62, 0.7, t));
};

/** Thin dark rims around the white bands (the clownfish-like outline). */
const getBandRims = (marking: number, t: TslNode): TslNode => {
  if (marking !== FISH_MARKING_IDS.bands) return float(0);
  const rim = (centre: number, inner: number, outer: number) =>
    band(t, centre, outer).sub(band(t, centre, inner)) as TslNode;
  return clamp(rim(0.8, 0.04, 0.055).add(rim(0.5, 0.05, 0.065)).add(rim(0.14, 0.03, 0.045)), 0, 1) as TslNode;
};

/** Body share 0 (tail root) .. 1 (snout) and the ring direction (x up share, y side share). */
const bodyFrame = (body: TslNode) => ({
  ring: body.yz.div(max(length(body.yz), 1e-4)) as TslNode,
  t: body.x.add(0.4).div(0.86) as TslNode
});

/** Diamond scale rows: 0 between the rows .. 1 on a scale (GLSL `getScaleRows`). */
export const getFishScaleRows = (body: TslNode): TslNode => {
  const { ring, t } = bodyFrame(body);
  return sin(t.mul(90).add(ring.x.mul(9))).mul(sin(t.mul(90).sub(ring.x.mul(9)))).mul(0.5).add(0.5) as TslNode;
};

const paintBody = (paint: FishPaint, body: TslNode, scales: TslNode): TslNode => {
  const { ring, t } = bodyFrame(body);
  let color = mix(paint.side, paint.back, smoothstep(0.35, 0.8, ring.x)) as TslNode;
  color = mix(color, paint.belly, float(1).sub(smoothstep(-0.7, -0.25, ring.x)));
  color = mix(color, paint.accent, getMarking(paint.marking, t, ring.x));
  color = color.mul(float(1).sub(getBandRims(paint.marking, t).mul(0.75))).mul(scales.mul(0.12).add(0.9));
  // Larger than nature: the eye must read at the half-resolution capture.
  const eye = vec2(t.sub(0.87).div(0.065), ring.x.sub(0.42).div(0.32)) as TslNode;
  const onFlank = smoothstep(0.3, 0.5, abs(ring.y)) as TslNode;
  const iris = band(length(eye), 0, 1).mul(onFlank) as TslNode;
  const pupil = band(length(eye), 0, 0.55).mul(onFlank) as TslNode;
  // The head darkens towards the snout on the back (reads as a head from above).
  color = color.mul(float(1).sub(smoothstep(0.8, 0.98, t).mul(smoothstep(0, 0.6, ring.x)).mul(0.3)));
  color = mix(color, vec3(0.92, 0.88, 0.7), iris);
  return mix(color, vec3(0.015, 0.015, 0.02), pupil) as TslNode;
};

/** Fins a little more saturated than the body, so they read through the water. */
const saturateFin = (color: TslNode): TslNode =>
  clamp(mix(vec3(dot(color, vec3(0.299, 0.587, 0.114))), color, 1.35), 0, 1) as TslNode;

const paintFin = (paint: FishPaint, body: TslNode): TslNode => {
  const rays = sin(body.y.mul(1.4).sub(body.x).mul(160)).mul(0.5).add(0.5) as TslNode;
  const fin = saturateFin(paint.fin) as TslNode;
  const rim = smoothstep(0.62, 0.66, abs(body.x)).add(smoothstep(0.24, 0.3, abs(body.y))) as TslNode;
  return mix(fin.mul(rays.mul(0.22).add(0.78)), fin.mul(1.25).add(0.08), clamp(rim, 0, 1).mul(0.5)) as TslNode;
};

/**
 * TSL twin of FISH_PAINT_GLSL (three-fish-paint-glsl.ts): countershading, the species marking,
 * scale rows, the eye on both flanks and the rayed fins, from the rest-pose body coordinates.
 */
export const paintFish = (paint: FishPaint, body: TslNode, finShare: TslNode, scales: TslNode): TslNode =>
  mix(paintBody(paint, body, scales), paintFin(paint, body), step(0.5, finShare)) as TslNode;
