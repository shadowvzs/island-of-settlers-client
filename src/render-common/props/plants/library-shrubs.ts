import { smoothstep } from "../../../shared/world/noise";
import type { Random } from "../../../shared/world/rng";
import { MeshBuilder, normalize, type PropMesh, type Vec3, type VertexStyle } from "../mesh-builder";
import { add, addLeafCard, randomPerpendicular, scale, subtract } from "../tree-parts";
import { createWoodyShrub } from "./forest-plants";
import { getLeafCell } from "./leaf-library";
import { BARK, shaded } from "./plant-colors";
import { shapePlantMesh } from "./plant-mesh-art";
import { addStemTube, attachAlong, type Stem } from "./plant-parts";
import {
  addShrubWood,
  foliageAt,
  type FoliagePoint,
  growShrubGraph,
  type ShrubGraph
} from "./shrub-graph";

/**
 * Leaf library shrubs (pilot: the woody shrub). A tapered, forking skeleton from the shrub graph
 * (flared root crown, base darkened by soil and litter) whose primaries end in separate leaf
 * clusters of photographic twig-spray cards, with gaps between them where the branches show.
 * Each cluster is shaded as its own volume: normals bent away from its centre, leaves dark inside
 * and towards the trunk, lighter outside and on top, each cluster with its own hue.
 *
 * Levels over one vertex buffer: `indices` (High: full skeleton, every spray), `lodMinimalIndices`
 * (Minimal, the zoomed-out view and the impostor bake: light skeleton without twigs, three large
 * spray cards per cluster) and `untexturedIndices` (the previous procedural woody shrub, drawn
 * where the plant atlas is missing; also the rollback recipe).
 */

const BASE_SHADE = { floor: 0.36, reach: 0.18 };
/** Base darkening: soil and litter shade the lowest wood (height in cells). */
const BASE_DARK = { floor: 0.5, height: 0.16 } as const;
/** Root flare: share of a primary it covers and its root radius (times the primary's). */
const FLARE = { length: 0.14, radius: 1.9 } as const;
const WOOD_RADIUS = 0.018;
/**
 * Cluster greens (multiplied into the pale library spray): natural, muted, from olive to a cool
 * green, so neighbouring clusters and variants differ in hue and value.
 */
const CLUSTER_TONES: readonly Vec3[] = [
  [0.5, 0.6, 0.36],
  [0.56, 0.6, 0.32],
  [0.44, 0.58, 0.38],
  [0.6, 0.62, 0.3],
  [0.46, 0.55, 0.34]
];
/** Leaf light by depth: inside a cluster and near the trunk this dark, outside up to 1. */
const LEAF_LIGHT = { inner: 0.42, outer: 0.62, top: 0.18 } as const;
/** Share of a cluster's outward direction mixed into its card normals (one shaded volume). */
const BENT_NORMAL = 0.6;
const SPRAY_SIZE = [0.2, 0.29] as const;
/** Extra sprays along the outer part of each primary, so the crown reads full (not only the tips). */
const PRIMARY_SPRAYS = [0.62, 0.8] as const;
/** Minimal cluster cards: size per cluster radius, a few large cards per cluster. */
const LOD_CARD_SCALE = 3.3;
const LOD_CARDS = 3;

interface Cluster {
  centre: Vec3;
  points: FoliagePoint[];
  radius: number;
  tone: Vec3;
}

const withBaseShade = (style: VertexStyle): VertexStyle => ({
  ...style,
  color: (position, normal) => {
    const light = BASE_DARK.floor + (1 - BASE_DARK.floor) * smoothstep(0, BASE_DARK.height, position[1]);
    const [red, green, blue] = style.color(position, normal);
    return [red * light, green * light, blue * light];
  }
});

/** A short, wide cone over the foot of each primary: the stems swell into the root crown. */
const addRootFlare = (builder: MeshBuilder, graph: ShrubGraph, style: VertexStyle) => {
  for (const primary of graph.primaries) {
    const top = attachAlong(primary, FLARE.length);
    const root: Vec3 = [primary.points[0]![0], primary.points[0]![1] - 0.015, primary.points[0]![2]];
    const flare: Stem = { paths: [0, top.path], points: [root, top.position] };
    addStemTube(builder, flare, [WOOD_RADIUS * FLARE.radius, WOOD_RADIUS * 0.85], 5, style);
  }
};

const distance = (a: Vec3, b: Vec3) => Math.hypot(...subtract(a, b));

const centreOf = (points: FoliagePoint[]) =>
  scale(points.reduce<Vec3>((sum, point) => add(sum, point.position), [0, 0, 0]), 1 / points.length);

/** Foliage points grouped by their nearest primary tip: one leaf cluster per primary. */
const groupClusters = (graph: ShrubGraph, variant: number): Cluster[] => {
  const tips = graph.primaries.map((primary) => primary.points[primary.points.length - 1]!);
  const groups = tips.map(() => [] as FoliagePoint[]);
  for (const point of graph.foliage) {
    let nearest = 0;
    tips.forEach((tip, index) => {
      if (distance(tip, point.position) < distance(tips[nearest]!, point.position)) nearest = index;
    });
    groups[nearest]!.push(point);
  }
  return groups.filter((points) => points.length > 0).map((points, index) => {
    const centre = centreOf(points);
    const radius = Math.max(0.06, ...points.map((point) => distance(point.position, centre)));
    return { centre, points, radius, tone: CLUSTER_TONES[(index + variant * 2) % CLUSTER_TONES.length]! };
  });
};

/** Leaf colour by depth: dark inside the cluster and towards the trunk, light outside and on top. */
const createLeafStyle = (cluster: Cluster, crownHeight: number, value: number): VertexStyle => ({
  color: (position) => {
    const outer = Math.min(1, distance(position, cluster.centre) / cluster.radius);
    const fromTrunk = Math.min(1, Math.hypot(position[0], position[2]) / (crownHeight * 0.6));
    const top = Math.max(0, Math.min(1, position[1] / crownHeight));
    const light = (LEAF_LIGHT.inner + LEAF_LIGHT.outer * outer * (0.55 + 0.45 * fromTrunk) +
      LEAF_LIGHT.top * top) * value;
    return [cluster.tone[0] * light, cluster.tone[1] * light, cluster.tone[2] * light];
  },
  flutter: 1
});

/** Card normals bent away from the cluster centre: every cluster shades as one rounded volume. */
const bendNormals = (mesh: PropMesh, ranges: { centre: Vec3; first: number; last: number }[]) => {
  for (const { centre, first, last } of ranges) {
    for (let vertex = first; vertex < last; vertex += 1) {
      const at = vertex * 3;
      const position: Vec3 = [mesh.positions[at]!, mesh.positions[at + 1]!, mesh.positions[at + 2]!];
      const normal: Vec3 = [mesh.normals[at]!, mesh.normals[at + 1]!, mesh.normals[at + 2]!];
      const bent = normalize(add(scale(normal, 1 - BENT_NORMAL),
        scale(normalize(subtract(position, centre)), BENT_NORMAL)));
      mesh.normals.set(bent, at);
    }
  }
};

/** One spray card at a foliage point, growing out of its cluster. */
const addSpray = (builder: MeshBuilder, point: FoliagePoint, cluster: Cluster, size: number,
  style: VertexStyle, random: Random) => {
  const outward = normalize(add(subtract(point.position, cluster.centre), [0, 0.25, 0]));
  const growth = normalize(add(add(point.heading, scale(outward, 0.6)), [0, 0.1, 0]));
  const facing = normalize(add(add(outward, [0, 0.6, 0]), scale(randomPerpendicular(growth, random), 0.6)));
  addLeafCard(builder, point.position, { anchor: 0.05, cell: getLeafCell("twigSpray"), facing, fold: 0.35,
    growth, outward, size }, random, style, point.path);
};

type CardRanges = { centre: Vec3; first: number; last: number }[];

const addClusterSprays = (builder: MeshBuilder, clusters: Cluster[], crownHeight: number, random: Random) => {
  const ranges: CardRanges = [];
  for (const cluster of clusters) {
    const first = builder.vertexCount;
    for (const point of cluster.points) {
      const style = createLeafStyle(cluster, crownHeight, 0.9 + random() * 0.2);
      addSpray(builder, point, cluster, SPRAY_SIZE[0] + random() * (SPRAY_SIZE[1] - SPRAY_SIZE[0]), style, random);
    }
    ranges.push({ centre: cluster.centre, first, last: builder.vertexCount });
  }
  return ranges;
};

const SHRUB_SHAPE = {
  branchStart: 0.5,
  elevation: [0.5, 1.25],
  foliagePerBranch: [2, 3],
  primaryLength: [0.34, 0.48],
  rootSpread: 0.1,
  secondaryBend: 0.05,
  secondaries: [2, 3],
  secondaryLength: [0.12, 0.18],
  stretch: 1.2,
  twigLength: [0.06, 0.09],
  twigs: [2, 2]
} as const;

const buildHigh = (graph: ShrubGraph, clusters: Cluster[], bark: VertexStyle, crownHeight: number,
  random: Random, variant: number) => {
  const builder = new MeshBuilder();
  addRootFlare(builder, graph, bark);
  addShrubWood(builder, graph, { radius: WOOD_RADIUS, style: bark });
  const ranges = addClusterSprays(builder, clusters, crownHeight, random);
  const mesh = builder.finish({ contactRadius: 0.36, flex: 0.35 });
  bendNormals(mesh, ranges);
  return shapePlantMesh(mesh, "shrub", variant);
};

/** A stem through its first, middle and last point (the light skeleton). */
const thinStem = (stem: Stem, count: number): Stem => {
  const picks = Array.from({ length: count }, (_, index) =>
    Math.round((index / (count - 1)) * (stem.points.length - 1)));
  return { paths: picks.map((index) => stem.paths[index]!), points: picks.map((index) => stem.points[index]!) };
};

/** A cluster card's base: one of the cluster's twig points, drawn in towards the cluster centre. */
const getLodCardBase = (cluster: Cluster, card: number): FoliagePoint => {
  const point = cluster.points[Math.floor((card * cluster.points.length) / LOD_CARDS)]!;
  const inward = subtract(cluster.centre, point.position);
  return { ...point, position: add(point.position, scale(inward, 0.5)) };
};

/** Minimal / zoomed-out level: primaries as light tubes, a few large cards per cluster. */
const buildLod = (graph: ShrubGraph, clusters: Cluster[], bark: VertexStyle, crownHeight: number,
  random: Random, variant: number) => {
  const builder = new MeshBuilder();
  for (const stem of graph.primaries) {
    addStemTube(builder, thinStem(stem, 3), [WOOD_RADIUS * 1.2, WOOD_RADIUS * 0.4], 3, bark);
  }
  const ranges: CardRanges = [];
  for (const cluster of clusters) {
    const first = builder.vertexCount;
    const style = createLeafStyle(cluster, crownHeight, 1);
    const size = cluster.radius * LOD_CARD_SCALE;
    for (let card = 0; card < LOD_CARDS; card += 1) {
      addSpray(builder, getLodCardBase(cluster, card), cluster, size, style, random);
    }
    ranges.push({ centre: cluster.centre, first, last: builder.vertexCount });
  }
  const mesh = builder.finish({ contactRadius: 0.36, flex: 0.35 });
  bendNormals(mesh, ranges);
  return shapePlantMesh(mesh, "shrub", variant);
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

/** High, LOD and stand-in over one vertex buffer (see the module comment). */
const joinLevels = (high: PropMesh, lod: PropMesh, standIn: PropMesh): PropMesh => {
  const meshes = [high, lod, standIn];
  const lodOffset = high.positions.length / 3;
  const standInOffset = lodOffset + lod.positions.length / 3;
  const standInCore = standIn.indices.subarray(0, standIn.coreIndexCount ?? standIn.indices.length);
  return {
    colors: concat(meshes, "colors"),
    contactRadius: high.contactRadius,
    height: Math.max(high.height, lod.height, standIn.height),
    indices: high.indices,
    lodMinimalIndices: offsetIndices(lod.indices, lodOffset),
    normals: concat(meshes, "normals"),
    positions: concat(meshes, "positions"),
    radius: Math.max(high.radius, lod.radius, standIn.radius),
    untexturedIndices: offsetIndices(standInCore, standInOffset),
    uvs: concat(meshes, "uvs"),
    wind: concat(meshes, "wind")
  };
};

/** Leafy shoots along the outer primaries; the lower stretch stays bare wood near the base. */
const addPrimarySprays = (graph: ShrubGraph) => {
  for (const primary of graph.primaries) {
    for (const fraction of PRIMARY_SPRAYS) graph.foliage.push(foliageAt(primary, fraction));
  }
};

/** Woody shrub from the leaf library, the procedural woody shrub (same seed stream) as its stand-in. */
export const createLibraryWoodyShrub = (random: Random, variant: number) => {
  const standIn = createWoodyShrub(random, variant);
  const graph = growShrubGraph({ ...SHRUB_SHAPE, primaries: [4, 6 + (variant % 2)] }, random);
  addPrimarySprays(graph);
  const clusters = groupClusters(graph, variant);
  const crownHeight = Math.max(0.3, ...clusters.map((cluster) => cluster.centre[1] + cluster.radius));
  const bark = withBaseShade(shaded(BARK.woody, random, BASE_SHADE));
  const high = buildHigh(graph, clusters, bark, crownHeight, random, variant);
  const lod = buildLod(graph, clusters, bark, crownHeight, random, variant);
  return joinLevels(high, lod, standIn);
};
