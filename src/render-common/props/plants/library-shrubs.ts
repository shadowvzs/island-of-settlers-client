import type { Random } from "../../../shared/world/rng";
import { LEAF_SPRAY_RECTS } from "../../trees/foliage-atlas";
import type { PropMesh, Vec3 } from "../mesh-builder";
import { LIBRARY_SHRUB_VARIANT_COUNT } from "../pack-plant-kinds";
import { createWoodyShrub, getWoodyShrubShape, type ShrubFoliageRecipe } from "./forest-plants";
import { getLeafCell } from "./leaf-library";
import { CARD_TINTS } from "./plant-colors";
import { growShrubGraph } from "./shrub-graph";
import { addShrubLeaves, createLeafAttribute } from "./shrub-leaves";
import { buildShrubLightLevel, type LightLevelLeaves, shadeByDepth } from "./shrub-light-level";

/**
 * Woody shrubs (PROP.bush). The first LIBRARY_SHRUB_VARIANT_COUNT variants are leaf library
 * shrubs: the previous procedural shrub's skeleton and wood with individually placed glossy
 * library leaves (shrub-leaves.ts), shaded by their depth in the crown. The others keep the
 * previous procedural shrub with its painted sprays.
 *
 * Levels over one vertex buffer: `indices` (the detailed shrub, High close up), `lodMinimalIndices`
 * (the light level, shrub-light-level.ts: Minimal, the zoomed-out view and the far-zoom sprites)
 * and, for the library shrubs, `untexturedIndices` (the previous procedural shrub, drawn where the
 * plant atlas is missing; also the rollback recipe).
 */

/** Shapes the variants share (the woody shrub recipe's three). */
const SHAPE_VARIANTS = 3;
/**
 * Leaf gain per shape (times the leaf texture), applied with the depth shading after the plant
 * dressing (which caps vertex colours at 1): a natural mid green, lit outer leaves clearly readable
 * without a lime glow, the later shapes a little deeper green.
 */
const VARIANT_TINTS: readonly Vec3[] = [
  [1.26, 1.46, 1.42],
  [1.2, 1.4, 1.3],
  [1.17, 1.38, 1.36]
];
/** Extra gain of the detailed level's single deep green leaves (darker than the light level's twig). */
const SINGLE_LEAF_GAIN: Vec3 = [1.1, 1.13, 1.35];
/** Light level leaf vertex colour before the gain (neutral grey: the dressing's cap keeps it). */
const LEAF_BASE: Vec3 = [0.8, 0.8, 0.8];
const LIBRARY_LIGHT_CELL = getLeafCell("glossyCluster");
/** The kept procedural shrub's light level: its painted spray and card tint, no extra gain. */
const PROCEDURAL_LIGHT_LEAVES: LightLevelLeaves = { base: CARD_TINTS.forest, cell: LEAF_SPRAY_RECTS[2]!,
  tint: [1, 1, 1] };
/**
 * Individual leaves per library shrub (4 triangles each, besides 650-850 of the kept wood), fewer
 * where its wood leaves less of the detailed level's triangle budget (owner, about 3k close up).
 */
const LEAF_COUNT = 500;
const DETAILED_TRIANGLES = 3000;
const LEAF_TRIANGLES = 4;

/**
 * Records the shrub's random sequence so the skeleton can be grown again identically (the stand-in,
 * the detailed and the light level share one graph); past the record it draws fresh values.
 */
const recordRandom = (random: Random) => {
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
const mergeMeshes = (meshes: PropMesh[]) => {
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

/** Detailed level: the previous shrub's wood with individual library leaves, shaded by depth. */
const buildDetailed = (random: Random, shape: number) => {
  let records: ReturnType<typeof addShrubLeaves> = [];
  const addLeaves: ShrubFoliageRecipe = (builder, graph, leafRandom) => {
    const room = Math.floor((DETAILED_TRIANGLES - builder.triangleCount) / LEAF_TRIANGLES);
    records = addShrubLeaves(builder, graph, Math.min(LEAF_COUNT, room), leafRandom);
  };
  const tint = VARIANT_TINTS[shape]!;
  const gain: Vec3 = [tint[0] * SINGLE_LEAF_GAIN[0], tint[1] * SINGLE_LEAF_GAIN[1], tint[2] * SINGLE_LEAF_GAIN[2]];
  const mesh = shadeByDepth(createWoodyShrub(random, shape, addLeaves), gain);
  return { ...mesh, leaves: createLeafAttribute(mesh, records) };
};

/** Leaf library shrub of one shape (see the module comment). */
const createLibraryWoodyShrub = (random: Random, shape: number) => {
  const tape = recordRandom(random);
  const standIn = createWoodyShrub(tape.record, shape);
  const graph = growShrubGraph(getWoodyShrubShape(shape), tape.replay());
  const detailed = buildDetailed(tape.replay(), shape);
  const leaves = { base: LEAF_BASE, cell: LIBRARY_LIGHT_CELL, tint: VARIANT_TINTS[shape]! };
  const light = buildShrubLightLevel(graph, shape, leaves, tape.replay());
  const standInCore = standIn.indices.subarray(0, standIn.coreIndexCount ?? standIn.indices.length);
  const { levels, ...merged } = mergeMeshes([detailed, light, { ...standIn, indices: standInCore }]);
  return { ...merged, indices: levels[0]!, lodMinimalIndices: levels[1]!, untexturedIndices: levels[2]! };
};

/** The kept procedural shrub, unchanged close up, with a light level for the zoomed-out view. */
const createProceduralWoodyShrub = (random: Random, shape: number) => {
  const tape = recordRandom(random);
  const detailed = createWoodyShrub(tape.record, shape);
  const graph = growShrubGraph(getWoodyShrubShape(shape), tape.replay());
  const light = buildShrubLightLevel(graph, shape, PROCEDURAL_LIGHT_LEAVES, tape.replay());
  const { levels, ...merged } = mergeMeshes([{ ...detailed, leaves: undefined }, light]);
  return { ...merged, indices: levels[0]!, lodMinimalIndices: levels[1]! };
};

/** Woody shrub variant: library shrubs first, then the kept procedural shrubs. */
export const createWoodyShrubVariant = (random: Random, variant: number): PropMesh =>
  variant < LIBRARY_SHRUB_VARIANT_COUNT
    ? createLibraryWoodyShrub(random, variant % SHAPE_VARIANTS)
    : createProceduralWoodyShrub(random, (variant - LIBRARY_SHRUB_VARIANT_COUNT) % SHAPE_VARIANTS);
