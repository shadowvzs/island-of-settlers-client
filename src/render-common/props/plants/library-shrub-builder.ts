import type { Random } from "../../../shared/world/rng";
import type { MeshBuilder, PropMesh, Vec3 } from "../mesh-builder";
import { getLeafCell } from "./leaf-library";
import type { ShrubGraph } from "./shrub-graph";
import { addShrubLeaves, createLeafAttribute, type ShrubLeafing } from "./shrub-leaves";
import {
  buildLeafLightLevel,
  buildLeanLeafLevel,
  buildShrubLightLevel,
  LEAN_CARDS,
  type LightLevelBody,
  type LightLevelLeaves,
  shadeByDepth
} from "./shrub-light-level";

/**
 * Leaf library shrubs: a previous procedural shrub's skeleton and wood with individually placed
 * glossy library leaves (shrub-leaves.ts), shaded by their depth in the crown.
 *
 * Levels over one vertex buffer: `indices` (the detailed shrub, High close up), `lodMinimalIndices`
 * (the light level, shrub-light-level.ts: Minimal, the zoomed-out view and the far-zoom sprites)
 * and `untexturedIndices` (the previous procedural shrub, drawn where the plant atlas is missing;
 * also the rollback recipe).
 */

/** Adds a shrub's leaves (or other parts) on its branch graph. */
export type ShrubFoliageRecipe = (builder: MeshBuilder, graph: ShrubGraph, random: Random) => void;

/** A leaf library shrub kind (see the module comment). */
export interface LibraryShrubRecipe {
  /** Wind and contact of the light level (the detailed level's own). */
  body: LightLevelBody;
  /** The previous procedural shrub; `addFoliage` replaces its painted foliage, the wood stays. */
  build: (random: Random, shape: number, addFoliage?: ShrubFoliageRecipe) => PropMesh;
  /** Its branch graph, grown from the same random sequence as `build` starts with. */
  grow: (shape: number, random: Random) => ShrubGraph;
  /** Species colour of the detailed leaves over the shape tint (default: the deep green glossy leaf's). */
  leafGain?: Vec3;
  leafing: ShrubLeafing;
  /** Open shrubs' lean Minimal level: its leaf count and size per the detailed leaf length. */
  leanLight?: { count: number; scale: number };
  /**
   * Open shrubs: a light level of fewer, larger flat leaves of the same species on light stems
   * (keeps their open form) instead of crossed twig cards.
   */
  sparseLight?: { count: number; scale: number };
  /** Triangle budget of the detailed level: fewer leaves where the wood leaves less room. */
  triangles: number;
}

/**
 * Leaf gain per shape (times the leaf texture), applied with the depth shading after the plant
 * dressing (which caps vertex colours at 1): a natural mid green, lit outer leaves clearly readable
 * without a lime glow, the later shapes a little deeper green.
 */
export const SHAPE_TINTS: readonly Vec3[] = [
  [1.26, 1.46, 1.42],
  [1.2, 1.4, 1.3],
  [1.17, 1.38, 1.36]
];
/** Extra gain of the detailed level's single deep green leaves (darker than the light level's twig). */
const SINGLE_LEAF_GAIN: Vec3 = [1.1, 1.13, 1.35];
/** Light level leaf vertex colour before the gain (neutral grey: the dressing's cap keeps it). */
const LEAF_BASE: Vec3 = [0.8, 0.8, 0.8];
const LIGHT_CELL = getLeafCell("glossyCluster");
/** Triangles per detailed leaf: folded, or flat (the small-leaved shrubs, twice the leaves). */
const LEAF_TRIANGLES = { flat: 2, folded: 4 } as const;
/** Keeps a fitted level just inside the envelope (float rounding). */
const ENVELOPE_MARGIN = 0.9999;

/**
 * Records the shrub's random sequence so the skeleton can be grown again identically (the stand-in,
 * the detailed and the light level share one graph); past the record it draws fresh values.
 */
export const recordRandom = (random: Random) => {
  const values: number[] = [];
  const record: Random = () => {
    const value = random();
    values.push(value);
    return value;
  };
  const replay = (): Random => {
    let next = 0;
    return () => (next < values.length ? values[next++]! : random());
  };
  return { record, replay };
};

const concat = (meshes: PropMesh[], field: "colors" | "normals" | "positions" | "uvs" | "wind") => {
  const joined = new Float32Array(meshes.reduce((sum, mesh) => sum + mesh[field].length, 0));
  let offset = 0;
  for (const mesh of meshes) {
    joined.set(mesh[field], offset);
    offset += mesh[field].length;
  }
  return joined;
};

/** Per-leaf data of the merged meshes (non-leaf vertices: 0, 0, 0, -1). */
const concatLeaves = (meshes: PropMesh[]) => {
  const joined = new Float32Array(meshes.reduce((sum, mesh) => sum + mesh.positions.length / 3, 0) * 4);
  let offset = 0;
  for (const mesh of meshes) {
    const vertices = mesh.positions.length / 3;
    if (mesh.leaves) joined.set(mesh.leaves, offset);
    else for (let vertex = 0; vertex < vertices; vertex += 1) joined[offset + vertex * 4 + 3] = -1;
    offset += vertices * 4;
  }
  return joined;
};

const offsetIndices = (indices: Uint16Array, offset: number) => Uint16Array.from(indices, (index) => index + offset);

/** The meshes over one vertex buffer; `levels` are each mesh's index list, offset into it. */
export const mergeMeshes = (meshes: PropMesh[]) => {
  const offsets: number[] = [];
  let vertices = 0;
  for (const mesh of meshes) {
    offsets.push(vertices);
    vertices += mesh.positions.length / 3;
  }
  return {
    colors: concat(meshes, "colors"),
    contactRadius: meshes[0]!.contactRadius,
    height: Math.max(...meshes.map((mesh) => mesh.height)),
    leaves: meshes.some((mesh) => mesh.leaves) ? concatLeaves(meshes) : undefined,
    levels: meshes.map((mesh, index) => offsetIndices(mesh.indices, offsets[index]!)),
    normals: concat(meshes, "normals"),
    positions: concat(meshes, "positions"),
    radius: Math.max(...meshes.map((mesh) => mesh.radius)),
    uvs: concat(meshes, "uvs"),
    wind: concat(meshes, "wind")
  };
};

const lowestY = (mesh: PropMesh) => mesh.positions.reduce((low, value, index) =>
  (index % 3 === 1 ? Math.min(low, value) : low), Infinity);

/**
 * Fits the lean Minimal level into the other levels' envelope (narrowed about the stem axis,
 * lowered, its lowest point lifted), so it never changes the shrub's clearance bounds.
 */
export const fitIntoEnvelope = (lean: PropMesh, levels: PropMesh[]): PropMesh => {
  const radius = Math.max(...levels.map((level) => level.radius));
  const height = Math.max(...levels.map((level) => level.height));
  const low = Math.min(...levels.map(lowestY));
  const across = lean.radius > radius ? (radius / lean.radius) * ENVELOPE_MARGIN : 1;
  const up = lean.height > height ? (height / lean.height) * ENVELOPE_MARGIN : 1;
  const positions = lean.positions.map((value, index) =>
    (index % 3 === 1 ? Math.max(low, value * up) : value * across));
  return { ...lean, height: Math.min(lean.height, height), positions, radius: Math.min(lean.radius, radius) };
};

/** Detailed level: the previous shrub's wood with individual library leaves, shaded by depth. */
const buildDetailed = (recipe: LibraryShrubRecipe, random: Random, shape: number) => {
  let records: ReturnType<typeof addShrubLeaves> = [];
  const addLeaves: ShrubFoliageRecipe = (builder, graph, leafRandom) => {
    const perLeaf = recipe.leafing.flat ? LEAF_TRIANGLES.flat : LEAF_TRIANGLES.folded;
    const room = Math.floor((recipe.triangles - builder.triangleCount) / perLeaf);
    const leafing = { ...recipe.leafing, count: Math.min(recipe.leafing.count, room) };
    records = addShrubLeaves(builder, graph, leafing, leafRandom);
  };
  const mesh = shadeByDepth(recipe.build(random, shape, addLeaves), getLeafGain(recipe, shape));
  return { ...mesh, leaves: createLeafAttribute(mesh, records) };
};

/** The detailed leaves' gain: the shape tint times the species colour. */
const getLeafGain = (recipe: LibraryShrubRecipe, shape: number): Vec3 => {
  const tint = SHAPE_TINTS[shape % SHAPE_TINTS.length]!;
  const species = recipe.leafGain ?? SINGLE_LEAF_GAIN;
  return [tint[0] * species[0], tint[1] * species[1], tint[2] * species[2]];
};

/** Card light level tint: the shape tint, shifted as the species colour shifts the single leaf's. */
const getCardTint = (recipe: LibraryShrubRecipe, shape: number): Vec3 => {
  const tint = SHAPE_TINTS[shape % SHAPE_TINTS.length]!;
  const species = recipe.leafGain ?? SINGLE_LEAF_GAIN;
  const [red, green, blue] = SINGLE_LEAF_GAIN;
  return [tint[0] * species[0] / red, tint[1] * species[1] / green, tint[2] * species[2] / blue];
};

/** The light level: crossed twig cards, or sparse flat leaves for the open shrubs. */
const buildLight = (recipe: LibraryShrubRecipe, graph: ShrubGraph, random: Random, shape: number) => {
  const options = recipe.body;
  if (recipe.sparseLight) {
    const { count, scale } = recipe.sparseLight;
    const leafing = { ...recipe.leafing, count, flat: true, length: recipe.leafing.length * scale };
    return buildLeafLightLevel(graph, shape, leafing, getLeafGain(recipe, shape), random, options);
  }
  const leaves: LightLevelLeaves = { base: LEAF_BASE, cell: LIGHT_CELL, tint: getCardTint(recipe, shape) };
  return buildShrubLightLevel(graph, shape, leaves, random, options);
};

/** The lean Minimal level: a few large species leaves, or two larger cards per cluster. */
const buildLean = (recipe: LibraryShrubRecipe, graph: ShrubGraph, random: Random, shape: number) => {
  if (recipe.leanLight) {
    const { count, scale } = recipe.leanLight;
    const leafing = { ...recipe.leafing, count, flat: true, length: recipe.leafing.length * scale };
    return buildLeanLeafLevel(graph, shape, leafing, getLeafGain(recipe, shape), random, recipe.body);
  }
  const leaves: LightLevelLeaves = { base: LEAF_BASE, cell: LIGHT_CELL, tint: getCardTint(recipe, shape) };
  return buildShrubLightLevel(graph, shape, leaves, random, recipe.body, LEAN_CARDS);
};

/** Leaf library shrub of one shape (see the module comment). */
export const createLibraryShrub = (recipe: LibraryShrubRecipe, random: Random, shape: number): PropMesh => {
  const tape = recordRandom(random);
  const standIn = recipe.build(tape.record, shape);
  const graph = recipe.grow(shape, tape.replay());
  const detailed = buildDetailed(recipe, tape.replay(), shape);
  const light = buildLight(recipe, graph, tape.replay(), shape);
  const standInCore = standIn.indices.subarray(0, standIn.coreIndexCount ?? standIn.indices.length);
  const lean = fitIntoEnvelope(buildLean(recipe, graph, tape.replay(), shape), [detailed, light, standIn]);
  const { levels, ...merged } = mergeMeshes([detailed, light, lean, { ...standIn, indices: standInCore }]);
  return { ...merged, indices: levels[0]!, lodLeanIndices: levels[2]!, lodMinimalIndices: levels[1]!,
    untexturedIndices: levels[3]! };
};
