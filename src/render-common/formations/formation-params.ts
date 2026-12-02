import type { Summit } from "./column-recipe";

/**
 * Authored parameters of one rock formation (plan v2, section 4.2): every value is customisable per formation
 * and stored with it (own snapshot + seed). Kind defaults come from the owner-approved prototype shapes.
 */

export type FormationKind = "arch" | "butte" | "crag" | "hoodoo" | "pillar";
/** Rock material ids of `assets/textures/rocks/rock-materials.json` (owner Q19: selectable, map default). */
export type RockType = "beddedRock" | "granite" | "limestone" | "mossyStone" | "redSandstone" | "sandstone";

export interface TerraceParams {
  /** Facing direction around the formation (radians). */
  angle: number;
  /** Terrace height as a share of the formation height. */
  heightShare: number;
  /** How far the shelf reaches out and its half width (world units). */
  reach: number;
  width: number;
}

export interface FormationParams {
  /** Share of polygonal faces against round sides (0..1). */
  angular: number;
  baseRadius: number;
  /** Arch: passage direction (radians), half width and spring height; hoodoo: cap radius. */
  capRadius: number;
  crownRadius: number;
  faceCount: number;
  facetAmplitude: number;
  height: number;
  jointCount: number;
  kind: FormationKind;
  leanX: number;
  leanZ: number;
  middleRadius: number;
  passageAngle: number;
  passageHalfWidth: number;
  passageSpring: number;
  rockType: RockType;
  /** Smaller satellite pillars around the main body (clusters, owner reference video 1). */
  satellites: number;
  seed: number;
  summit: Summit;
  terraces: readonly TerraceParams[];
  x: number;
  z: number;
}

type KindDefaults = Omit<FormationParams, "seed" | "x" | "z">;

const COMMON = {
  capRadius: 0, leanX: 0, leanZ: 0, passageAngle: 0, passageHalfWidth: 1.75, passageSpring: 1.6, satellites: 0,
  terraces: []
} as const;

export const FORMATION_DEFAULTS: Readonly<Record<FormationKind, KindDefaults>> = {
  arch: {
    ...COMMON, angular: 0.85, baseRadius: 2.2, crownRadius: 2, faceCount: 6, facetAmplitude: 0.3, height: 7.4,
    jointCount: 5, kind: "arch", middleRadius: 1.85, rockType: "granite", summit: "plateau"
  },
  butte: {
    ...COMMON, angular: 0.7, baseRadius: 4.5, crownRadius: 3.2, faceCount: 7, facetAmplitude: 0.18, height: 6.6,
    jointCount: 6, kind: "butte", middleRadius: 3.9, rockType: "sandstone", summit: "plateau"
  },
  crag: {
    ...COMMON, angular: 0.92, baseRadius: 3, crownRadius: 2, faceCount: 5, facetAmplitude: 0.3, height: 8.4,
    jointCount: 6, kind: "crag", middleRadius: 2.55, rockType: "limestone", summit: "irregular"
  },
  hoodoo: {
    ...COMMON, angular: 0.45, baseRadius: 2, capRadius: 1.62, crownRadius: 0.8, faceCount: 7, facetAmplitude: 0.12,
    height: 8.2, jointCount: 2, kind: "hoodoo", middleRadius: 1.3, rockType: "sandstone", summit: "irregular"
  },
  pillar: {
    ...COMMON, angular: 0.85, baseRadius: 2.7, crownRadius: 2.35, faceCount: 6, facetAmplitude: 0.33, height: 9.5,
    jointCount: 5, kind: "pillar", leanX: 0.05, leanZ: -0.03, middleRadius: 2.05, rockType: "granite",
    satellites: 3, summit: "plateau", terraces: [{ angle: 1.75, heightShare: 0.52, reach: 1.55, width: 1.7 }]
  }
};

export const createFormationParams = (kind: FormationKind, x: number, z: number, seed: number): FormationParams =>
  ({ ...FORMATION_DEFAULTS[kind], seed, x, z });
