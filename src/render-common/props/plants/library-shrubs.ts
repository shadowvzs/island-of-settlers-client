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
 * view: the primaries as light stems, four large upright twig cards crossed around each branch
 * cluster, so the light level keeps the High crown's height, width and tint; about 80-130
 * triangles) and `untexturedIndices` (the previous procedural shrub with its painted sprays, drawn
 * where the plant atlas is missing; also the rollback recipe).
 */

const LEAF_CELL = getLeafCell("glossyCluster");
/**
 * Leaf gain per variant (times the leaf texture), applied with the depth shading after the plant
 * dressing (which caps vertex colours at 1): lit outer leaves read as bright and fresh as the
 * previous shrub's sprays, the later variants a little deeper green.
 */
const VARIANT_TINTS: readonly Vec3[] = [
  [1.65, 1.78, 1.69],
  [1.58, 1.7, 1.55],
  [1.53, 1.68, 1.6]
];
/** Leaf vertex colour before the gain: neutral grey, low enough that the cap keeps the card tones. */
const LEAF_BASE: Vec3 = [0.8, 0.8, 0.8];
/** Inner layer: twigs pulled this share towards the crown centre, a little smaller. */
const INNER = { pull: 0.42, size: [0.17, 0.23] } as const;
/** Outer twig cards keep the previous sprays' size range (their leaves are larger than before). */
const OUTER_SIZE = [0.2, 0.28] as const;
/** Leaf light by depth in the crown: this dark at the centre, 1 at the outside, lifted on top. */
const DEPTH_LIGHT = { inner: 0.65, top: 0.12 } as const;
/**
 * Minimal / zoomed-out cards: size per cluster radius; four cards per cluster, alternately an
 * inner card (based this share towards the crown centre, steep) and an outer one (at the cluster,
 * leaning out), rising at these angles above level, their planes a quarter of a half turn apart.
 */
const LOD_CARD_SCALE = 2.95;
const LOD_CARDS = 4;
const LOD_INNER_PULL = 0.45;
const LOD_TILT = { inner: 1.1, outer: 0.6 } as const;
/** Cards fan this far apart (radians) about the cluster's heading. */
const LOD_FAN = 0.7;
const LOD_STEM_RADIUS = 0.018;
/** Light stems end this share along each primary, inside the cards. */
const LOD_STEM_REACH = 0.8;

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

const tintOf = (variant: number) => VARIANT_TINTS[variant % VARIANT_TINTS.length]!;

const isLeafVertex = (mesh: PropMesh, vertex: number) => mesh.uvs[vertex * 2]! > -0.5;

/** Leaf vertices tinted and darkened by their depth in the crown (wood keeps its colour). */
const shadeByDepth = (mesh: PropMesh, tint: Vec3) => {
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
    for (let axis = 0; axis < 3; axis += 1) {
      mesh.colors[vertex * 3 + axis] = mesh.colors[vertex * 3 + axis]! * tint[axis]! * light;
    }
  }
  return mesh;
};

const centreOf = (points: FoliagePoint[]) =>
  scale(points.reduce<Vec3>((sum, point) => add(sum, point.position), [0, 0, 0]), 1 / points.length);

/** The second, inner layer of leafy twigs: the foliage points drawn in towards the crown centre. */
const buildInnerLayer = (graph: ShrubGraph, random: Random, variant: number) => {
  const centre = centreOf(graph.foliage);
  const points = graph.foliage.map((point) => ({
    ...point,
    position: add(point.position, scale(subtract(centre, point.position), INNER.pull))
  }));
  const builder = new MeshBuilder();
  addFoliageCards(builder, points, { cell: LEAF_CELL, size: INNER.size, tint: LEAF_BASE }, random);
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
  const outer = createWoodyShrub(tape.replay(), variant, { cell: LEAF_CELL, size: OUTER_SIZE, tint: LEAF_BASE });
  const inner = buildInnerLayer(graph, tape.replay(), variant);
  const { levels, ...merged } = mergeMeshes([outer, inner]);
  const indices = new Uint16Array(levels[0]!.length + levels[1]!.length);
  indices.set(levels[0]!);
  indices.set(levels[1]!, levels[0]!.length);
  return shadeByDepth({ ...merged, indices }, tintOf(variant));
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
 * Upright twig cards per cluster, crossed about the cluster's outward direction like a star, inner
 * ones filling the crown centre: the crown keeps a volume and an upright silhouette from any side.
 */
const addClusterCards = (builder: MeshBuilder, points: FoliagePoint[], crown: Vec3, style: VertexStyle,
  random: Random) => {
  const centre = centreOf(points);
  const radius = Math.max(0.08, ...points.map((point) => Math.hypot(...subtract(point.position, centre))));
  const away = subtract(centre, crown);
  const heading = Math.atan2(away[2], away[0]);
  const innerBase = add(centre, scale(away, -LOD_INNER_PULL));
  const size = radius * LOD_CARD_SCALE;
  for (let card = 0; card < LOD_CARDS; card += 1) {
    const turn = heading + (card - (LOD_CARDS - 1) / 2) * LOD_FAN + (random() - 0.5) * 0.3;
    const inner = card % 2 === 0;
    const tilt = inner ? LOD_TILT.inner : LOD_TILT.outer;
    const growth = normalize([Math.cos(turn) * Math.cos(tilt), Math.sin(tilt), Math.sin(turn) * Math.cos(tilt)]);
    const plane = heading + (card * Math.PI) / LOD_CARDS;
    const facing: Vec3 = [Math.cos(plane), 0, Math.sin(plane)];
    const outward = normalize(add(normalize(away), [0, 0.6, 0]));
    addLeafCard(builder, inner ? innerBase : centre, { anchor: 0.25, cell: LEAF_CELL, facing, growth, outward, size },
      random, style, points[0]!.path);
  }
};

/** Minimal / zoomed-out level: the primaries as light stems, large twig cards per cluster. */
const buildLod = (graph: ShrubGraph, variant: number, random: Random) => {
  const builder = new MeshBuilder();
  const bark = shaded(BARK.woody, random);
  for (const stem of graph.primaries) {
    const end = Math.max(1, Math.round((stem.points.length - 1) * LOD_STEM_REACH));
    const light: Stem = { paths: [stem.paths[0]!, stem.paths[end]!], points: [stem.points[0]!, stem.points[end]!] };
    addStemTube(builder, light, [LOD_STEM_RADIUS, LOD_STEM_RADIUS * 0.4], 3, bark);
  }
  const crown = centreOf(graph.foliage);
  const style: VertexStyle = { color: () => LEAF_BASE, flutter: 1 };
  for (const points of groupByPrimary(graph)) addClusterCards(builder, points, crown, style, random);
  const mesh = shapePlantMesh(builder.finish({ contactRadius: 0.36, flex: 0.35 }), "shrub", variant);
  return shadeByDepth(mesh, tintOf(variant));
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
