import { createFacets } from "./sdf-facets";
import { smoothstep, valueNoise2 } from "./sdf-math";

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
/** Recess depth (world units) under an overhanging ledge, at its strongest. */
const LEDGE_RECESS = 0.32;
/** Share of the wall's rise where ledges may run, and their half thickness (the overhang's crease). */
const LEDGE_HEIGHT: readonly [number, number] = [0.3, 0.68];
const LEDGE_CREASE = 0.035;
/** Minimal's softer ledge crease (fewer triangles along the overhang, the same ledge). */
const LITE_LEDGE_CREASE = 0.12;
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
   * rise over its foot (0 foot .. 1 lip); `lite` softens the ledge crease for Minimal's slab.
   */
  formAt: (x: number, y: number, z: number, rise: number, lite: boolean) => number;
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
  /** Ribs along the wall: their width and depth follow the style; they lean a little with height. */
  const buttressAt = (x: number, y: number, z: number, style: WallStyle) => {
    const frequency = BUTTRESS_FREQUENCY[1] - (BUTTRESS_FREQUENCY[1] - BUTTRESS_FREQUENCY[0]) * style.buttress;
    const depth = BUTTRESS_DEPTH[0] + (BUTTRESS_DEPTH[1] - BUTTRESS_DEPTH[0]) * style.buttress;
    const lean = y * 0.06;
    return (shapeRib(valueNoise2((x + lean) * frequency, (z - lean) * frequency, seed + 24)) - 0.5) * depth;
  };
  /** An overhanging ledge on some stretches: the rock under its seeded height line stands back. */
  const ledgeAt = (x: number, z: number, rise: number, crease: number) => {
    const strength = smoothstep(0.55, 0.8, valueNoise2(x * 0.16, z * 0.16, seed + 25));
    if (strength <= 0) return 0;
    const line = LEDGE_HEIGHT[0] + (LEDGE_HEIGHT[1] - LEDGE_HEIGHT[0]) * valueNoise2(x * 0.21, z * 0.21, seed + 26);
    return -LEDGE_RECESS * strength * (1 - smoothstep(line - crease, line + crease, rise));
  };
  return {
    formAt: (x, y, z, rise, lite) => {
      const style = styleAt(x, z);
      const ledge = ledgeAt(x, z, rise, lite ? LITE_LEDGE_CREASE : LEDGE_CREASE);
      return buttressAt(x, y, z, style) + ledge + FRACTURE_DEPTH * style.fracture * fractures(x, y, z);
    },
    styleAt
  };
};
