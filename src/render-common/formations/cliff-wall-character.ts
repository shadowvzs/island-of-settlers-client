import { createFacets } from "./sdf-facets";
import { smoothstep, valueNoise2, valueNoise3 } from "./sdf-math";

/**
 * The large-scale character of a cliff wall's face (owner 2026-12-02: spontaneous walls in the geometry, not only the
 * texture): buttresses and recesses of varying width and depth, overhanging ledges, occasional slanted fracture
 * planes and the joint spacing, all set by a slow seeded style field over the map. Every wall stands in its own part
 * of that field, so each wall reads differently, while a point's value depends on its world position alone (seed
 * stable, bit-exact across chunk joins). Shared by the detailed face and Minimal's calmer slab (one silhouette).
 */

/** Frequency (per cell) of the style field: about one style per 10-cell stretch of wall. */
const STYLE_FREQUENCY = 0.1;
/** Buttress frequency range (per cell): narrow ribs .. broad bastions, picked by the style. */
const BUTTRESS_FREQUENCY: readonly [number, number] = [0.32, 0.75];
/** Buttress depth range (world units): calm walls .. deeply ribbed ones. */
const BUTTRESS_DEPTH: readonly [number, number] = [0.06, 0.42];
/**
 * Ribs swell and fade along the wall and up it (owner 2026-12-02: no organ-pipe rows of equal ribs): the share of
 * their depth kept at the calmest .. strongest, and the noise's frequency (per cell along, per unit up).
 */
const RIB_DEPTH_SHARE: readonly [number, number] = [0.25, 1];
const RIB_VARIATION = Object.freeze({ along: 0.22, up: 0.32 } as const);
/** Spread of the rib spacing between beds (each bed's ribs up to this share wider: never finer than the lattice). */
const RIB_SPACING_SPREAD = 0.35;
/** Recess depth (world units) under an overhanging ledge, at its strongest. */
const LEDGE_RECESS = 0.32;
/** Style noise over which a stretch of wall gets an overhanging ledge (an occasional horizontal break). */
const LEDGE_STRENGTH: readonly [number, number] = [0.45, 0.72];
/** Share of the wall's rise where ledges may run, and their half thickness (the overhang's crease). */
const LEDGE_HEIGHT: readonly [number, number] = [0.3, 0.68];
const LEDGE_CREASE = 0.035;
/** Minimal's softer ledge crease (fewer triangles along the overhang, the same ledge). */
const LITE_LEDGE_CREASE = 0.12;
/**
 * Strata of a tall wall (owner 2026-12-02: a 30-unit face must not read as a short wall stretched): every few units
 * (seeded height per stretch of wall) a bedding plane with an overhanging ledge over a recess on some stretches, and
 * the buttress ribs set off a little per bed. Short walls (their one ledge band) keep their look.
 */
const STRATUM_HEIGHT: readonly [number, number] = [3.2, 5];
/** Height over the foot (world units) over which the strata fade in: walls up to about two levels keep one ledge. */
const STRATA_FADE: readonly [number, number] = [2.2, 3.4];
/** Recess (world units) under a stratum's ledge at its strongest, and the share of the bed it reaches down. */
const STRATUM_RECESS = 0.3;
const STRATUM_RECESS_SPAN: readonly [number, number] = [0.3, 0.92];
/** Minimal's stratum ledge crease (world units): its coarse lattice draws a sharp one as notched glyphs. */
const LITE_STRATUM_CREASE = 0.5;
/** Height (world units) over which one bed's buttress pattern blends into the next one's under its ledge. */
const STRATUM_BLEND = 0.35;
/** Fracture plane amplitude (world units) and lattice scale (cells): a few broad slanted planes per wall. */
const FRACTURE_DEPTH = 0.34;
const FRACTURE_SCALE = 3.4;

export interface WallStyle {
  /** 0..1: how ribbed the wall is (buttress depth and width). */
  buttress: number;
  /** 0..1: how strongly slanted fracture planes cut it. */
  fracture: number;
  /** 0..1: joint and block spacing (0 tight, 1 wide). */
  spacing: number;
}

export interface WallCharacter {
  /**
   * Outward offset (world units, around 0) of the wall's macro form at a point; `rise` is the share of the wall's
   * rise over its foot (0 foot .. 1 lip, the short-wall shape), `above` its height over the foot (world units: the
   * strata of tall walls); `lite` softens the ledge creases for Minimal's slab.
   */
  formAt: (x: number, y: number, z: number, heights: { above: number; rise: number }, lite: boolean) => number;
  styleAt: (x: number, z: number) => WallStyle;
}

/** A buttress rib profile 0..1: flat fronts, rounded recesses between (never a sine). */
const shapeRib = (value: number) => smoothstep(0.32, 0.68, value);

export const createWallCharacter = (seed: number): WallCharacter => {
  const fractures = createFacets(seed + 31, FRACTURE_SCALE, 0.9);
  const styleAt = (x: number, z: number): WallStyle => ({
    buttress: valueNoise2(x * STYLE_FREQUENCY, z * STYLE_FREQUENCY, seed + 21),
    fracture: smoothstep(0.45, 0.8, valueNoise2(x * STYLE_FREQUENCY + 17.3, z * STYLE_FREQUENCY, seed + 22)),
    spacing: valueNoise2(x * STYLE_FREQUENCY, z * STYLE_FREQUENCY + 9.1, seed + 23)
  });
  /**
   * Ribs along the wall: their width and depth follow the style; they lean a little with height, swell and fade along
   * the wall and up it; `bed` shifts them and sets their spacing.
   */
  const buttressAt = (x: number, y: number, z: number, style: WallStyle, bed: number) => {
    const spacing = 1 - RIB_SPACING_SPREAD * valueNoise2(bed * 3.7, 0.5, seed + 29);
    const frequency = (BUTTRESS_FREQUENCY[1] - (BUTTRESS_FREQUENCY[1] - BUTTRESS_FREQUENCY[0]) * style.buttress) *
      spacing;
    const swell = valueNoise3(x * RIB_VARIATION.along, y * RIB_VARIATION.up, z * RIB_VARIATION.along, seed + 30);
    const depth = (BUTTRESS_DEPTH[0] + (BUTTRESS_DEPTH[1] - BUTTRESS_DEPTH[0]) * style.buttress) *
      (RIB_DEPTH_SHARE[0] + (RIB_DEPTH_SHARE[1] - RIB_DEPTH_SHARE[0]) * swell);
    const lean = y * 0.06, shift = bed * 2.3;
    return (shapeRib(valueNoise2((x + lean + shift) * frequency, (z - lean) * frequency, seed + 24)) - 0.5) * depth;
  };
  /** The bed a height lies in and how far up it (0..1), with the seeded bed height of this stretch of wall. */
  const stratumAt = (x: number, z: number, above: number) => {
    const height = STRATUM_HEIGHT[0] + (STRATUM_HEIGHT[1] - STRATUM_HEIGHT[0]) * valueNoise2(x * 0.08, z * 0.08,
      seed + 27);
    const position = Math.max(0, above) / height, bed = Math.floor(position);
    return { bed, height, up: position - bed };
  };
  /**
   * The strata's share of the form: each bed's ribs (blending into the next bed's just under its ledge) and, on some
   * stretches, a recess under the bed's top that ends in an overhanging ledge.
   */
  const strataAt = (x: number, y: number, z: number, above: number, style: WallStyle, crease: number) => {
    const { bed, height, up } = stratumAt(x, z, above);
    const blend = smoothstep(1 - STRATUM_BLEND / height, 1, up);
    const ribs = buttressAt(x, y, z, style, bed) * (1 - blend) + buttressAt(x, y, z, style, bed + 1) * blend;
    const strength = smoothstep(0.45, 0.75, valueNoise2(x * 0.16 + bed * 7.3, z * 0.16, seed + 28));
    const recess = smoothstep(STRATUM_RECESS_SPAN[0], STRATUM_RECESS_SPAN[1], up) *
      (1 - smoothstep(1 - crease / height, 1, up));
    return ribs - STRATUM_RECESS * strength * recess;
  };
  /** An overhanging ledge on some stretches: the rock under its seeded height line stands back. */
  const ledgeAt = (x: number, z: number, rise: number, crease: number) => {
    const strength = smoothstep(LEDGE_STRENGTH[0], LEDGE_STRENGTH[1], valueNoise2(x * 0.16, z * 0.16, seed + 25));
    if (strength <= 0) return 0;
    const line = LEDGE_HEIGHT[0] + (LEDGE_HEIGHT[1] - LEDGE_HEIGHT[0]) * valueNoise2(x * 0.21, z * 0.21, seed + 26);
    return -LEDGE_RECESS * strength * (1 - smoothstep(line - crease, line + crease, rise));
  };
  return {
    formAt: (x, y, z, { above, rise }, lite) => {
      const style = styleAt(x, z);
      const crease = lite ? LITE_LEDGE_CREASE : LEDGE_CREASE;
      const short = buttressAt(x, y, z, style, 0) + ledgeAt(x, z, rise, crease);
      const tall = smoothstep(STRATA_FADE[0], STRATA_FADE[1], above);
      const strataCrease = lite ? LITE_STRATUM_CREASE : LEDGE_CREASE;
      const form = tall > 0 ? short * (1 - tall) + strataAt(x, y, z, above, style, strataCrease) * tall : short;
      return form + FRACTURE_DEPTH * style.fracture * fractures(x, y, z);
    },
    styleAt
  };
};
