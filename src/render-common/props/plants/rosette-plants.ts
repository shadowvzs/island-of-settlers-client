import type { Random } from "../../../shared/world/rng";
import type { PropMesh } from "../mesh-builder";
import { HERB_VARIANT_COUNT, TARO_VARIANT_COUNT } from "../pack-plant-kinds";
import { getLeafCell } from "./leaf-library";
import {
  buildRosetteLevel,
  largestLeaves,
  type LeafPlan,
  planRosette,
  type RosetteDetail,
  type RosetteRecipe
} from "./leaf-rosette";
import { mergeMeshes } from "./library-shrub-builder";

/**
 * Taro / elephant ear and broadleaf herb from the leaf builder (owner 2026-12-03): rosettes of
 * library leaf cells (leaf-rosette.ts) with per-leaf season data. Levels over one vertex buffer:
 * the detailed rosette (`indices`), a light rosette of its largest leaves (`lodMinimalIndices`,
 * Minimal and the zoomed-out view) and an untextured stand-in of leaf-shaped cards
 * (`untexturedIndices`, drawn where the plant atlas is missing).
 */

type RosetteName = "herb" | "taro";

/**
 * Taro heights (cells) by variant: a tall clump of heart leaves on long petioles, a medium clump
 * and a low, dense clump (variant 2), roughly 0.9, 0.7 and 0.45 m at the settlers' scale.
 */
const TARO_HEIGHTS = [0.6, 0.48, 0.3] as const;
/** Broadleaf herb heights (cells) by variant: a tall and a low clump, about 0.55 and 0.4 m. */
const HERB_HEIGHTS = [0.36, 0.27] as const;
/** The jungle cover's herb copies: grass-height clumps, about a third of a metre. */
const COVER_HERB_HEIGHTS = [0.22, 0.18] as const;

/** Heart leaf: lobes behind the petiole, widest a third along, tapering to the tip. */
const heartOutline = (along: number) => (1 - along) ** 0.6 * Math.min(1, 0.55 + along * 3);

/** Lanceolate leaf: narrow base, widest near the middle, pointed tip. */
const lanceOutline = (along: number) => Math.sin(Math.PI * (0.08 + 0.92 * along)) ** 0.8;

/**
 * Taro: heart leaves hanging from tall petioles, the petiole attached inside the blade (peltate).
 * Recipes are drawn about one unit tall; the plant is fitted to its height afterwards.
 */
const getTaroRecipe = (clump: boolean): RosetteRecipe => ({
  arch: 0.12,
  bareTint: [0.22, 0.41, 0.13],
  cells: [{ axis: "v", baseAtEnd: true, behind: 0.1, rect: getLeafCell("taroLeaf") }],
  count: clump ? [13, 15] : [11, 13],
  cup: 0.12,
  leafLength: clump ? [0.55, 0.75] : [0.48, 0.66],
  leafTint: [0.68, 0.72, 0.66],
  outline: heartOutline,
  pitch: [0.3, 1],
  stalkLean: clump ? [0.15, 0.6] : [0.1, 0.6],
  stalkLength: clump ? [0.5, 0.9] : [0.35, 0.9],
  stalkRadius: 0.012,
  stalkTint: [0.3, 0.46, 0.2],
  width: 0.95,
  youngLift: 0.3,
  youngSize: 0.45
});

/** Broadleaf herb: lanceolate leaves arching up and out from short stalks, the outer ones low. */
const getHerbRecipe = (count: [number, number]): RosetteRecipe => ({
  arch: 0.24,
  bareTint: [0.25, 0.41, 0.08],
  cells: [{ axis: "v", baseAtEnd: true, behind: 0, rect: getLeafCell("herbLeaf") }],
  count,
  cup: 0.18,
  leafLength: [0.62, 0.78],
  leafTint: [0.95, 0.98, 0.88],
  outline: lanceOutline,
  pitch: [-1.25, -0.6],
  stalkLean: [0.2, 0.6],
  stalkLength: [0.06, 0.18],
  stalkRadius: 0.02,
  stalkTint: [0.36, 0.44, 0.18],
  width: 0.4,
  youngLift: 0.3,
  youngSize: 0.55
});

interface RosetteLevels {
  high: RosetteDetail;
  light: RosetteDetail;
  /** Leaves the light level keeps (the largest). */
  lightLeaves: number;
  untextured: RosetteDetail;
}

const LEVELS: Record<RosetteName, RosetteLevels> = {
  herb: {
    high: { columns: 3, rows: 9, stalkRings: 2, stalkSides: 4 },
    light: { columns: 3, rows: 2, stalkRings: 0, stalkSides: 0 },
    lightLeaves: 9,
    untextured: { columns: 3, rows: 3, stalkRings: 0, stalkSides: 0, untextured: true }
  },
  taro: {
    high: { columns: 7, rows: 11, stalkRings: 6, stalkSides: 5 },
    light: { columns: 3, rows: 2, stalkRings: 1, stalkSides: 3 },
    lightLeaves: 7,
    untextured: { columns: 3, rows: 4, stalkRings: 1, stalkSides: 3, untextured: true }
  }
};

const FLEX: Record<RosetteName, number> = { herb: 0.35, taro: 0.3 };

const buildLevel = (name: RosetteName, recipe: RosetteRecipe, plans: LeafPlan[], detail: RosetteDetail) =>
  buildRosetteLevel(recipe, plans, detail, { flex: FLEX[name] });

/** Scales a unit rosette (and its leaf pivots) to its height in cells; contact from its spread. */
const fitHeight = (mesh: PropMesh, height: number): PropMesh => {
  const scale = height / mesh.height;
  const positions = mesh.positions.map((value) => value * scale);
  const leaves = mesh.leaves?.map((value, index) => (index % 4 === 3 ? value : value * scale));
  const radius = mesh.radius * scale;
  return { ...mesh, contactRadius: radius * 0.55, height, leaves, positions, radius };
};

const buildPlant = (name: RosetteName, recipe: RosetteRecipe, height: number, random: Random): PropMesh => {
  const plans = planRosette(recipe, random);
  const levels = LEVELS[name];
  const high = buildLevel(name, recipe, plans, levels.high);
  const light = buildLevel(name, recipe, largestLeaves(plans, levels.lightLeaves), levels.light);
  const untextured = buildLevel(name, recipe, plans, levels.untextured);
  const { levels: indices, ...merged } = mergeMeshes([high, light, untextured]);
  const plant = { ...merged, height: high.height, indices: indices[0]!, lodMinimalIndices: indices[1]!,
    untexturedIndices: indices[2]! };
  return fitHeight(plant, height);
};

/** Taro / elephant ear: two tall clumps and a low, dense one. */
export const createWorldTaro = (random: Random, variant: number) => {
  const index = variant % TARO_VARIANT_COUNT;
  return buildPlant("taro", getTaroRecipe(index === 2), TARO_HEIGHTS[index]!, random);
};

/** Broadleaf herb: a tall and a low clump. */
export const createWorldHerb = (random: Random, variant: number) =>
  buildPlant("herb", getHerbRecipe([17, 20]), HERB_HEIGHTS[variant % HERB_VARIANT_COUNT]!, random);

/**
 * The broadleaf herb as jungle field cover: a sparser untextured rosette only (the cover is drawn
 * at grass density with the field-cover material, which samples no plant atlas).
 */
export const createCoverHerb = (random: Random, variant: number) => {
  const recipe = getHerbRecipe([8, 10]);
  const mesh = buildLevel("herb", recipe, planRosette(recipe, random),
    { columns: 3, rows: 2, stalkRings: 0, stalkSides: 0, untextured: true });
  return fitHeight({ ...mesh, leaves: undefined }, COVER_HERB_HEIGHTS[variant % COVER_HERB_HEIGHTS.length]!);
};
