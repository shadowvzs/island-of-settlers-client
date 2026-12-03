import type { Random } from "../../../shared/world/rng";
import type { AtlasRect } from "../../trees/foliage-atlas";
import { cross, MeshBuilder, NO_UV, normalize, type PropMesh, type Vec3, type VertexStyle } from "../mesh-builder";
import { add, scale } from "../tree-parts";
import { addStemTube, createStem, horizontal, type Stem } from "./plant-parts";
import { createLeafAttribute, type LeafRecord } from "./shrub-leaves";

/**
 * Leaf builder rosettes: herbaceous plants grown from one crown (fern, taro, broadleaf herb). Each
 * leaf rises on its own stalk (petiole or rachis) from the crown and carries one library leaf cell
 * as a curved card grid (arched along its length, cupped across), so a level's detail is its grid
 * size. Leaves are graded by age: the outer, oldest leaves are the largest and lie lowest, the
 * inner, young ones are smaller and more upright. Every leaf records its season data
 * (PropMesh.leaves), pivoted at the blade's base on its stalk top; the outer leaves turn first.
 */

/** A rosette's leaf cell: its atlas rectangle and how the leaf lies in it. */
export interface RosetteCell {
  /** Leaf axis along the cell's u (fern fronds) or v (taro, herb). */
  axis: "u" | "v";
  /** The leaf base lies at the axis' high end (v1 / u1) instead of its low end. */
  baseAtEnd: boolean;
  /** Share of the blade behind the stalk's attach point (peltate taro leaves; 0: at the base). */
  behind: number;
  rect: AtlasRect;
}

/** One rosette level: how finely each leaf and stalk is built. */
export interface RosetteDetail {
  /** Card grid: rows along the leaf, odd columns across (a midrib column). */
  columns: number;
  rows: number;
  /** Stalk tube: sides and rings (0 sides: no stalk drawn). */
  stalkRings: number;
  stalkSides: number;
  /** Untextured stand-in: leaf-shaped vertex coloured cards (the recipe's outline and bare tint). */
  untextured?: boolean;
}

/** A rosette species: its leaves' count, sizes and pose (lengths in plant units). */
export interface RosetteRecipe {
  /** Tip droop of the blade along its normal, per blade length. */
  arch: number;
  /** Leaf colour of the untextured stand-in (display colour, no atlas). */
  bareTint: Vec3;
  cells: readonly RosetteCell[];
  count: [number, number];
  /** Cup across the blade (edges lift along its normal), per half width. */
  cup: number;
  leafLength: [number, number];
  leafTint: Vec3;
  /** Half width share of the untextured leaf along its card (0 base .. 1 tip). */
  outline: (along: number) => number;
  /** Blade pitch below the horizontal at its attach point (radians, negative: tip up). */
  pitch: [number, number];
  /** Stalk lean from vertical (radians) and length. */
  stalkLean: [number, number];
  stalkLength: [number, number];
  stalkRadius: number;
  stalkTint: Vec3;
  /** Card width per its length (the cell's leaf aspect). */
  width: number;
  /** Extra upward pitch of the youngest leaf (radians). */
  youngLift: number;
  /** Size of the youngest leaf per the oldest one's (leaf and stalk length). */
  youngSize: number;
}

export interface LeafPlan {
  /** 1: the outermost, oldest leaf .. 0: the youngest, innermost one. */
  age: number;
  azimuth: number;
  cell: RosetteCell;
  id: number;
  leafLength: number;
  lean: number;
  pitch: number;
  stalkLength: number;
  value: number;
}

const between = ([low, high]: [number, number], random: Random) => low + (high - low) * random();

/** The leaves of one plant, drawn once so every level shares them (same seed, same plant). */
export const planRosette = (recipe: RosetteRecipe, random: Random): LeafPlan[] => {
  const count = Math.round(between(recipe.count, random));
  const start = random() * Math.PI * 2;
  return Array.from({ length: count }, (_, index) => {
    const age = count > 1 ? 1 - index / (count - 1) : 1;
    const size = recipe.youngSize + (1 - recipe.youngSize) * age;
    return {
      age,
      azimuth: start + index * 2.39996 + (random() - 0.5) * 0.5,
      cell: recipe.cells[Math.floor(random() * recipe.cells.length)]!,
      id: Math.floor(random() * 256),
      leafLength: between(recipe.leafLength, random) * size,
      lean: between(recipe.stalkLean, random),
      pitch: between(recipe.pitch, random) - recipe.youngLift * (1 - age),
      stalkLength: between(recipe.stalkLength, random) * size,
      value: 0.86 + random() * 0.22
    };
  });
};

/** The largest `count` leaves of a plan (a light level keeps the silhouette's leaves). */
export const largestLeaves = (plans: LeafPlan[], count: number) =>
  [...plans].sort((a, b) => b.leafLength - a.leafLength).slice(0, count);

/** The stalk from the crown: leaning out and arching a little further towards its top. */
const getStalk = (plan: LeafPlan, rings: number): Stem => {
  const out = horizontal(plan.azimuth);
  const points: Vec3[] = [[0, 0, 0]];
  for (let ring = 1; ring <= Math.max(1, rings); ring += 1) {
    const share = ring / Math.max(1, rings);
    const lean = plan.lean * (0.6 + 0.8 * share);
    const step = add(scale(out, Math.sin(lean)), [0, Math.cos(lean), 0]);
    points.push(add(points[ring - 1]!, scale(step, plan.stalkLength / Math.max(1, rings))));
  }
  return createStem(points);
};

/** Clump shade: leaves near the crown sit in the clump's shadow (a unit rosette, about one tall). */
const GROUND_SHADE = { floor: 0.6, reach: 0.5 };

const groundShade = (position: Vec3) =>
  GROUND_SHADE.floor + (1 - GROUND_SHADE.floor) * Math.min(1, Math.max(0, position[1]) / GROUND_SHADE.reach);

/** Cell uv of a card point: `along` 0 base .. 1 tip, `across` 0 .. 1. */
const toCellUv = (cell: RosetteCell, along: number, across: number): [number, number] => {
  const length = cell.baseAtEnd ? 1 - along : along;
  const { u0, u1, v0, v1 } = cell.rect;
  if (cell.axis === "u") return [u0 + (u1 - u0) * length, v0 + (v1 - v0) * across];
  return [u0 + (u1 - u0) * across, v0 + (v1 - v0) * length];
};

/** One leaf card grid at the stalk top, its blade leaving outwards and pitched down by `pitch`. */
const addLeafCard = (builder: MeshBuilder, recipe: RosetteRecipe, plan: LeafPlan, top: Vec3,
  detail: RosetteDetail, path: number) => {
  const out = horizontal(plan.azimuth);
  const direction = normalize(add(scale(out, Math.cos(plan.pitch)), [0, -Math.sin(plan.pitch), 0]));
  const across = normalize(cross([0, 1, 0], out));
  const face = normalize(cross(direction, across));
  const half = (plan.leafLength * recipe.width) / 2;
  const tint = detail.untextured ? recipe.bareTint : recipe.leafTint;
  const style: VertexStyle = { color: (position) => scale(tint, plan.value * groundShade(position)), flutter: 1 };
  const first = builder.vertexCount;
  for (let row = 0; row <= detail.rows; row += 1) {
    const along = row / detail.rows;
    const reach = (along - plan.cell.behind) * plan.leafLength;
    const droop = -recipe.arch * plan.leafLength * Math.max(0, along - plan.cell.behind) ** 2;
    for (let column = 0; column < detail.columns; column += 1) {
      const side = (column / (detail.columns - 1)) * 2 - 1;
      const width = detail.untextured ? half * recipe.outline(along) : half;
      const lift = recipe.cup * half * side * side + droop;
      const position = add(add(add(top, scale(direction, reach)), scale(across, side * width)), scale(face, lift));
      const normal = normalize(add(face, scale(across, -side * recipe.cup)));
      const uv = detail.untextured ? NO_UV : toCellUv(plan.cell, along, column / (detail.columns - 1));
      builder.addVertex(position, normal, style, uv, { flutter: Math.abs(along - plan.cell.behind),
        path: path + Math.abs(reach) });
    }
  }
  for (let row = 0; row < detail.rows; row += 1) {
    for (let column = 0; column < detail.columns - 1; column += 1) {
      const low = first + row * detail.columns + column;
      builder.addTriangle(low, low + 1, low + detail.columns + 1);
      builder.addTriangle(low, low + detail.columns + 1, low + detail.columns);
    }
  }
  return first;
};

/** Low, drooping leaf tips rest on the soil instead of sinking into it. */
const keepAboveGround = (positions: Float32Array) => {
  for (let index = 1; index < positions.length; index += 3) positions[index] = Math.max(0, positions[index]!);
};

/**
 * One rosette level: every planned leaf on its stalk. Returns the finished mesh with its per-leaf
 * season data (pivot: the blade base on its stalk top, depth: the younger, inner leaves deeper).
 */
export const buildRosetteLevel = (recipe: RosetteRecipe, plans: LeafPlan[], detail: RosetteDetail,
  options: { flex: number }): PropMesh => {
  const builder = new MeshBuilder();
  const stalkStyle: VertexStyle = { color: (position) => scale(recipe.stalkTint, groundShade(position)), flutter: 0 };
  const records: LeafRecord[] = [];
  for (const plan of plans) {
    const stalk = getStalk(plan, detail.stalkRings);
    if (detail.stalkSides > 0) {
      addStemTube(builder, stalk, [recipe.stalkRadius, recipe.stalkRadius * 0.6], detail.stalkSides, stalkStyle);
    }
    const top = stalk.points[stalk.points.length - 1]!;
    const first = addLeafCard(builder, recipe, plan, top, detail, stalk.paths[stalk.paths.length - 1]!);
    const pivot = first + Math.floor(detail.columns / 2);
    records.push({ depth: 1 - plan.age, first, id: plan.id, last: builder.vertexCount, pivot, twig: 1 });
  }
  const mesh = builder.finish(options);
  keepAboveGround(mesh.positions);
  return { ...mesh, leaves: createLeafAttribute(mesh, records) };
};
