import { MAX_FORMATION_HEIGHT } from "./editing/cliffs/constants";
import { GROUND_VARIANT_TILE_IDS } from "./ground-variants";
import { MATERIAL, MATERIAL_COUNT } from "./world-data";

/**
 * Rock formations of a map (terrain tiers plan v2, Goal B): authored parameters only; meshes are always
 * derived. Saved in the map file and game save content header (`rockFormations`).
 *
 * Authored parameters of one rock formation (plan v2, section 4.2): every value is customisable per formation
 * and stored with it (own snapshot + seed). Kind defaults come from the owner-approved prototype shapes.
 */

export type FormationKind = "arch" | "butte" | "crag" | "hoodoo" | "pillar";
export type Summit = "irregular" | "plateau" | "pointed";
/**
 * Photo rock material ids of `assets/textures/rocks/rock-materials.json` (owner Q19: selectable per formation and
 * as the map default; the palette rock of the island's boulders, loose stones and unauthored cliff walls).
 */
export type RockType = "basalt" | "beddedRock" | "granite" | "greyBoulder" | "limestone" | "mossyStone" |
  "redSandstone" | "sandstone";

export interface TerraceParams {
  /** Facing direction around the formation (radians). */
  angle: number;
  /** Terrace height as a share of the formation height. */
  heightShare: number;
  /** How far the shelf reaches out and its half width (world units). */
  reach: number;
  width: number;
}

/** One carve cut (map editor carve brush): a sphere of rock removed, relative to the formation centre and foot. */
export interface FormationCut {
  dx: number;
  dy: number;
  dz: number;
  radius: number;
}

export interface FormationParams {
  /** Share of polygonal faces against round sides (0..1). */
  angular: number;
  baseRadius: number;
  /** Arch: passage direction (radians), half width and spring height; hoodoo: cap radius. */
  capRadius: number;
  crownRadius: number;
  /**
   * Ground tile laid on the summit and terraces (owner 2026-12-02: the map's own tiles, chosen before placing);
   * "none" keeps a bare rocky top in the formation's material.
   */
  crownTile: CrownTile;
  /** Decorative grass and plants on the crown and terraces, 0 (none) .. 1 (dense); never harvestable. */
  crownPlants: number;
  /** Decorative trees on the crown and terraces (render only, never felled). */
  crownTrees: number;
  /** Carve brush cuts (niches, overhang bites, caves), applied after every other shaping. */
  cuts: readonly FormationCut[];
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
  capRadius: 0, crownPlants: 0.6, crownTile: "grass", crownTrees: 0, leanX: 0, leanZ: 0, passageAngle: 0,
  cuts: [], passageHalfWidth: 1.75, passageSpring: 1.6, satellites: 0, terraces: []
} as const;

export const FORMATION_DEFAULTS: Readonly<Record<FormationKind, KindDefaults>> = {
  arch: {
    ...COMMON, angular: 0.85, baseRadius: 2.2, crownRadius: 2, faceCount: 6, facetAmplitude: 0.3, height: 7.4,
    jointCount: 5, kind: "arch", middleRadius: 1.85, rockType: "granite", summit: "plateau"
  },
  butte: {
    ...COMMON, angular: 0.7, baseRadius: 4.5, crownRadius: 3.2, crownTrees: 3, faceCount: 7, facetAmplitude: 0.18,
    height: 6.6, jointCount: 6, kind: "butte", middleRadius: 3.9, rockType: "sandstone", summit: "plateau"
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
    ...COMMON, angular: 0.85, baseRadius: 2.7, crownRadius: 2.35, crownTrees: 2, faceCount: 6, facetAmplitude: 0.33,
    height: 9.5, jointCount: 5, kind: "pillar", leanX: 0.05, leanZ: -0.03, middleRadius: 2.05, rockType: "granite",
    satellites: 3, summit: "plateau", terraces: [{ angle: 1.75, heightShare: 0.52, reach: 1.55, width: 1.7 }]
  }
};

export const createFormationParams = (kind: FormationKind, x: number, z: number, seed: number): FormationParams =>
  ({ ...FORMATION_DEFAULTS[kind], seed, x, z });

/**
 * Arch passage half width (units): a 3 to 12 unit passage (2026-12-02 review: wide spans keep a curved, thickened
 * span on grown pillars, formation-arch.ts; narrower passages lose their 2.5 clear height and close to walkers at
 * some angles, so the narrowest stays walkable at every angle and grid offset).
 */
export const ARCH_PASSAGE_HALF_WIDTH = Object.freeze({ max: 6, min: 1.5 } as const);

/** Upper bound of formations per map (meshing cost and the on-screen rock budget). */
export const MAX_ROCK_FORMATIONS = 256;

/** Ground tiles a crown can carry: the splat materials (not bare rock or mine gravel) and the photo variants. */
const CROWN_MATERIALS = ["grass", "lushGrass", "forestFloor", "dirt", "sand", "snow", "gravel"] as const;
export type CrownTile = "none" | (typeof CROWN_MATERIALS)[number] | (typeof GROUND_VARIANT_TILE_IDS)[number];
export const CROWN_TILES: readonly CrownTile[] = ["none", ...CROWN_MATERIALS, ...GROUND_VARIANT_TILE_IDS];

/** Ground texture array layer of a crown tile (the ground's own layer order), or -1 for a rocky crown. */
export const crownTileLayer = (tile: CrownTile): number => {
  if (tile === "none") return -1;
  const material = (MATERIAL as Record<string, number>)[tile];
  if (material !== undefined) return material;
  return MATERIAL_COUNT + GROUND_VARIANT_TILE_IDS.indexOf(tile as (typeof GROUND_VARIANT_TILE_IDS)[number]);
};

export const FORMATION_KINDS: readonly FormationKind[] = ["arch", "butte", "crag", "hoodoo", "pillar"];
export const ROCK_TYPES: readonly RockType[] = ["basalt", "beddedRock", "granite", "greyBoulder", "limestone",
  "mossyStone", "redSandstone", "sandstone"];
export const SUMMITS: readonly Summit[] = ["irregular", "plateau", "pointed"];

/** A known rock material id (map default and formation material checks). */
export const isRockType = (value: unknown): value is RockType => ROCK_TYPES.includes(value as RockType);

const finiteIn = (value: unknown, low: number, high: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;

/** Terrace shelves per formation. */
export const MAX_FORMATION_TERRACES = 4;

/** Carve cuts per formation (each one costs an SDF term per sample). */
export const MAX_FORMATION_CUTS = 64;

const validCut = (cut: FormationCut) => finiteIn(cut.dx, -20, 20) && finiteIn(cut.dy, -2, 45) &&
  finiteIn(cut.dz, -20, 20) && finiteIn(cut.radius, 0.2, 6);

const validTerrace = (terrace: TerraceParams) => finiteIn(terrace.angle, -10, 10) &&
  finiteIn(terrace.heightShare, 0, 1) && finiteIn(terrace.reach, 0, 8) && finiteIn(terrace.width, 0, 8);

const validFormation = (formation: FormationParams, width: number, height: number) =>
  FORMATION_KINDS.includes(formation.kind) && isRockType(formation.rockType) && SUMMITS.includes(formation.summit) &&
  CROWN_TILES.includes(formation.crownTile) &&
  finiteIn(formation.crownPlants, 0, 1) && Number.isInteger(formation.crownTrees) &&
  finiteIn(formation.crownTrees, 0, 12) &&
  finiteIn(formation.x, 0, width) && finiteIn(formation.z, 0, height) && Number.isInteger(formation.seed) &&
  finiteIn(formation.height, 1, MAX_FORMATION_HEIGHT) && [formation.baseRadius, formation.middleRadius, formation.crownRadius,
    formation.capRadius].every((radius) => finiteIn(radius, 0, 12)) &&
  finiteIn(formation.angular, 0, 1) && finiteIn(formation.facetAmplitude, 0, 1) &&
  Number.isInteger(formation.faceCount) && finiteIn(formation.faceCount, 3, 12) &&
  Number.isInteger(formation.jointCount) && finiteIn(formation.jointCount, 0, 12) &&
  Number.isInteger(formation.satellites) && finiteIn(formation.satellites, 0, 6) &&
  finiteIn(formation.leanX, -0.5, 0.5) && finiteIn(formation.leanZ, -0.5, 0.5) &&
  finiteIn(formation.passageAngle, -10, 10) &&
  finiteIn(formation.passageHalfWidth, ARCH_PASSAGE_HALF_WIDTH.min, ARCH_PASSAGE_HALF_WIDTH.max) &&
  finiteIn(formation.passageSpring, 0, 6) && Array.isArray(formation.terraces) &&
  formation.terraces.length <= MAX_FORMATION_TERRACES &&
  formation.terraces.every(validTerrace) && Array.isArray(formation.cuts) &&
  formation.cuts.length <= MAX_FORMATION_CUTS && formation.cuts.every(validCut);

/** Load-time check of the map content list (bounds, enums, counts). */
export const validRockFormations = (value: unknown, width: number, height: number): value is FormationParams[] =>
  Array.isArray(value) && value.length <= MAX_ROCK_FORMATIONS &&
  value.every((formation) => typeof formation === "object" && formation !== null &&
    validFormation(formation as FormationParams, width, height));

export const rockFormations = (world: { rockFormations?: FormationParams[] }): readonly FormationParams[] =>
  world.rockFormations ?? [];
