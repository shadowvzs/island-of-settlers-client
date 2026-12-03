import type { Random } from "../../../shared/world/rng";
import { MeshBuilder, normalize, type PropMesh, type Vec3, type VertexStyle } from "../mesh-builder";
import { add, addLeafCard, scale, subtract } from "../tree-parts";
import { createWoodyShrub, getWoodyShrubShape } from "./forest-plants";
import { getLeafCell } from "./leaf-library";
import { BARK, shaded } from "./plant-colors";
import { shapePlantMesh } from "./plant-mesh-art";
import { addStemTube, type Stem } from "./plant-parts";
import { addFoliageCards, type FoliagePoint, growShrubGraph, type ShrubGraph } from "./shrub-graph";

/**
 * Leaf library shrubs (pilot: the woody shrub). The previous procedural shrub's skeleton, wood and
 * card placement stay exactly as they were; its painted sprays become leafy twigs of large glossy
 * library leaves, a second, darker layer of twigs fills the crown in depth and every leaf is
 * shaded by its depth in the crown (dark inside, light outside and on top).
 *
 * Levels over one vertex buffer: `indices` (High), `lodMinimalIndices` (Minimal and the zoomed-out
 * view: the primaries as light stems, four large flat twig cards per branch cluster, about 60-130
 * triangles) and `untexturedIndices` (the previous procedural shrub with its painted sprays, drawn
 * where the plant atlas is missing; also the rollback recipe).
 */

const LEAF_CELL = getLeafCell("glossyCluster");
/**
 * Leaf tint per variant (times the leaf texture): lit outer leaves at least as fresh as the
 * texture itself, the later variants a little deeper green; depth shading darkens the inside.
 */
const VARIANT_TINTS: readonly Vec3[] = [
  [1.12, 1.42, 1.08],
  [1.04, 1.36, 0.98],
  [1, 1.34, 1.02]
];
/** Inner layer: twigs pulled this share towards the crown centre, a little smaller. */
const INNER = { pull: 0.42, size: [0.17, 0.23] } as const;
/** Outer twig cards keep the previous sprays' size range (their leaves are larger than before). */
const OUTER_SIZE = [0.2, 0.28] as const;
/** Leaf light by depth in the crown: this dark at the centre, 1 at the outside, lifted on top. */
const DEPTH_LIGHT = { inner: 0.5, top: 0.12 } as const;
/** Minimal / zoomed-out cards: size per cluster radius, four flat cards per cluster facing the sky. */
const LOD_CARD_SCALE = 3;
const LOD_CARDS = 4;
/** The light level lacks the card tint's own light spread: its constant tint sits a little lower. */
const LOD_VALUE = 0.85;
const LOD_STEM_RADIUS = 0.018;

/**
 * Records the shrub's random sequence so the skeleton can be grown again identically (the stand-in,
 * the High level and the light level share one graph); past the record it draws fresh values.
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

const isLeafVertex = (mesh: PropMesh, vertex: number) => mesh.uvs[vertex * 2]! > -0.5;

/** Leaf vertices darkened by their depth in the crown (wood keeps its colour). */
const shadeByDepth = (mesh: PropMesh) => {
  const leaves: number[] = [];
  for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += 1) {
    if (isLeafVertex(mesh, vertex)) leaves.push(vertex);
  }
  const sum = [0, 0, 0];
  for (const vertex of leaves) {
    for (let axis = 0; axis < 3; axis += 1) sum[axis] = sum[axis]! + mesh.positions[vertex * 3 + axis]!;
  }
  const centre: Vec3 = [sum[0]! / leaves.length, sum[1]! / leaves.length, sum[2]! / leaves.length];
  const reachOf = (vertex: number) => Math.hypot(...subtract(
    [mesh.positions[vertex * 3]!, mesh.positions[vertex * 3 + 1]!, mesh.positions[vertex * 3 + 2]!], centre));
  const radius = Math.max(0.05, ...leaves.map(reachOf));
  for (const vertex of leaves) {
    const outside = Math.min(1, reachOf(vertex) / radius);
    const above = Math.max(0, mesh.positions[vertex * 3 + 1]! - centre[1]) / radius;
    const light = DEPTH_LIGHT.inner + (1 - DEPTH_LIGHT.inner) * outside + DEPTH_LIGHT.top * above;
    for (let at = vertex * 3; at < vertex * 3 + 3; at += 1) mesh.colors[at] = mesh.colors[at]! * light;
  }
  return mesh;
};

const centreOf = (points: FoliagePoint[]) =>
  scale(points.reduce<Vec3>((sum, point) => add(sum, point.position), [0, 0, 0]), 1 / points.length);

/** The second, inner layer of leafy twigs: the foliage points drawn in towards the crown centre. */
const buildInnerLayer = (graph: ShrubGraph, tint: Vec3, random: Random, variant: number) => {
  const centre = centreOf(graph.foliage);
  const points = graph.foliage.map((point) => ({
    ...point,
    position: add(point.position, scale(subtract(centre, point.position), INNER.pull))
  }));
  const builder = new MeshBuilder();
  addFoliageCards(builder, points, { cell: LEAF_CELL, size: INNER.size, tint }, random);
  return shapePlantMesh(builder.finish({ contactRadius: 0.36, flex: 0.35 }), "shrub", variant);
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
    levels: meshes.map((mesh, index) => offsetIndices(mesh.indices, offsets[index]!)),
    normals: concat(meshes, "normals"),
    positions: concat(meshes, "positions"),
    radius: Math.max(...meshes.map((mesh) => mesh.radius)),
    uvs: concat(meshes, "uvs"),
    wind: concat(meshes, "wind")
  };
};

/** The outer twigs (the previous shrub, its sprays swapped) and the inner layer, as one mesh. */
const buildHigh = (tape: ReturnType<typeof recordRandom>, graph: ShrubGraph, variant: number) => {
  const tint = VARIANT_TINTS[variant % VARIANT_TINTS.length]!;
  const outer = createWoodyShrub(tape.replay(), variant, { cell: LEAF_CELL, size: OUTER_SIZE, tint });
  const inner = buildInnerLayer(graph, tint, tape.replay(), variant);
  const { levels, ...merged } = mergeMeshes([outer, inner]);
  const indices = new Uint16Array(levels[0]!.length + levels[1]!.length);
  indices.set(levels[0]!);
  indices.set(levels[1]!, levels[0]!.length);
  return shadeByDepth({ ...merged, indices });
};

/** Foliage points grouped by their nearest primary tip: one card cluster per primary. */
const groupByPrimary = (graph: ShrubGraph) => {
  const tips = graph.primaries.map((primary) => primary.points[primary.points.length - 1]!);
  const groups = tips.map(() => [] as FoliagePoint[]);
  for (const point of graph.foliage) {
    const distances = tips.map((tip) => Math.hypot(...subtract(tip, point.position)));
    groups[distances.indexOf(Math.min(...distances))]!.push(point);
  }
  return groups.filter((points) => points.length > 0);
};

/**
 * Large twig cards per cluster, spread out nearly level from the cluster's centre and facing up
 * (the strategy camera looks down on them), flat: two triangles each.
 */
const addClusterCards = (builder: MeshBuilder, points: FoliagePoint[], crown: Vec3, style: VertexStyle,
  random: Random) => {
  const centre = centreOf(points);
  const radius = Math.max(0.08, ...points.map((point) => Math.hypot(...subtract(point.position, centre))));
  const away = subtract(centre, crown);
  const size = radius * LOD_CARD_SCALE;
  for (let card = 0; card < LOD_CARDS; card += 1) {
    const turn = Math.atan2(away[2], away[0]) + (card - (LOD_CARDS - 1) / 2) * 1.4 + (random() - 0.5) * 0.4;
    const growth = normalize([Math.cos(turn), 0.3, Math.sin(turn)]);
    const outward = normalize(add(growth, [0, 1, 0]));
    const base = add(centre, scale(growth, -size * 0.3));
    addLeafCard(builder, base, { anchor: 0.05, cell: LEAF_CELL, facing: [0, 1, 0], growth, outward, size },
      random, style, points[0]!.path);
  }
};

/** Minimal / zoomed-out level: the primaries as light stems, large twig cards per cluster. */
const buildLod = (graph: ShrubGraph, variant: number, random: Random) => {
  const builder = new MeshBuilder();
  const bark = shaded(BARK.woody, random);
  for (const stem of graph.primaries) {
    const light: Stem = { paths: [stem.paths[0]!, stem.paths[stem.paths.length - 1]!],
      points: [stem.points[0]!, stem.points[stem.points.length - 1]!] };
    addStemTube(builder, light, [LOD_STEM_RADIUS, LOD_STEM_RADIUS * 0.4], 3, bark);
  }
  const crown = centreOf(graph.foliage);
  const tint = VARIANT_TINTS[variant % VARIANT_TINTS.length]!;
  const style: VertexStyle = { color: () => scale(tint, LOD_VALUE), flutter: 1 };
  for (const points of groupByPrimary(graph)) addClusterCards(builder, points, crown, style, random);
  return shadeByDepth(shapePlantMesh(builder.finish({ contactRadius: 0.36, flex: 0.35 }), "shrub", variant));
};

/** Woody shrub: the previous shrub's skeleton with leaf library twigs (see the module comment). */
export const createLibraryWoodyShrub = (random: Random, variant: number) => {
  const tape = recordRandom(random);
  const standIn = createWoodyShrub(tape.record, variant);
  const graph = growShrubGraph(getWoodyShrubShape(variant), tape.replay());
  const high = buildHigh(tape, graph, variant);
  const lod = buildLod(graph, variant, tape.replay());
  const standInCore = standIn.indices.subarray(0, standIn.coreIndexCount ?? standIn.indices.length);
  const { levels, ...merged } = mergeMeshes([high, lod, { ...standIn, indices: standInCore }]);
  return { ...merged, indices: levels[0]!, lodMinimalIndices: levels[1]!, untexturedIndices: levels[2]! };
};
