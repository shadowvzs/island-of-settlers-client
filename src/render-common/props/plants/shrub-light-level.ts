import type { Random } from "../../../shared/world/rng";
import type { AtlasRect } from "../../trees/foliage-atlas";
import { MeshBuilder, normalize, type PropMesh, type Vec3, type VertexStyle } from "../mesh-builder";
import { add, addLeafCard, scale, subtract } from "../tree-parts";
import { shaded } from "./plant-colors";
import { shapePlantMesh } from "./plant-mesh-art";
import { addStemTube, type Stem } from "./plant-parts";
import type { FoliagePoint, ShrubGraph } from "./shrub-graph";
import { addShrubLeaves, createLeafAttribute, type ShrubLeafing } from "./shrub-leaves";

/**
 * Woody shrub light level (Minimal, the zoomed-out view and the far-zoom sprites): the primaries
 * as light stems and four large upright twig cards crossed around each branch cluster, so it keeps
 * the detailed crown's height and width; about 80-130 triangles. Shared by the leaf library shrubs
 * and the kept procedural woody shrub, and the depth shading they use.
 */

/**
 * Leaf light by depth in the crown: this dark at the centre, 1 at the outside, lifted on top (less on
 * the light level, whose sunlit top cards read lime).
 */
const DEPTH_LIGHT = { inner: 0.65, lightTop: 0.04, top: 0.12 } as const;
/**
 * Leaf gain of the light level over the detailed level's tint: its flat cards lack the detailed
 * crown's lit leaf faces and read 12-18 % darker at the zoom switch (High 1.3). Like the detailed
 * level's single leaves it lifts blue most, so the brighter cards keep their green instead of
 * turning yellow-green.
 */
const LIGHT_LEVEL_GAIN: Vec3 = [1.2, 1.2, 1.45];
/**
 * Cards: size per cluster radius; four cards per cluster, alternately an inner card (based this
 * share towards the crown centre, steep) and an outer one (at the cluster, leaning out), rising at
 * these angles above level, their planes a quarter of a half turn apart.
 */
const LOD_CARD_SCALE = 2.95;
/** Cards per cluster, their size factor and how many (longest) primaries get a stem. */
interface CardCount {
  count: number;
  scale: number;
  stems: number;
}
const LIGHT_CARDS: CardCount = { count: 4, scale: 1, stems: Infinity };
/** Lean Minimal level: two cards per cluster (inside the light level's envelope), four stems. */
export const LEAN_CARDS: CardCount = { count: 2, scale: 1, stems: 4 };
/** Lean Minimal level of the open shrubs: this many longest primaries carry the leaves. */
const LEAN_PRIMARIES = 4;
const LOD_INNER_PULL = 0.45;
const LOD_TILT = { inner: 1.1, outer: 0.6 } as const;
/** Cards fan this far apart (radians) about the cluster's heading. */
const LOD_FAN = 0.7;
const LOD_STEM_RADIUS = 0.018;
/** Light stems end this share along each primary, inside the cards. */
const LOD_STEM_REACH = 0.8;

const byLength = (stem: Stem) =>
  Math.hypot(...subtract(stem.points[stem.points.length - 1]!, stem.points[0]!));

/** The `count` longest stems (all of them when there are no more). */
const getLongest = (stems: Stem[], count: number) =>
  stems.length <= count ? stems : [...stems].sort((a, b) => byLength(b) - byLength(a)).slice(0, count);

/** Bark colour, wind and ground contact of a light level (its shrub's). */
export interface LightLevelBody {
  bark: Vec3;
  contactRadius: number;
  flex: number;
}

/** Leaf cards of a light level: atlas cell, vertex colour and the gain the depth shading applies. */
export interface LightLevelLeaves {
  base: Vec3;
  cell: AtlasRect;
  tint: Vec3;
}

const centreOf = (points: FoliagePoint[]) =>
  scale(points.reduce<Vec3>((sum, point) => add(sum, point.position), [0, 0, 0]), 1 / points.length);

const isLeafVertex = (mesh: PropMesh, vertex: number) => mesh.uvs[vertex * 2]! > -0.5;

const positionOf = (mesh: PropMesh, vertex: number): Vec3 =>
  [mesh.positions[vertex * 3]!, mesh.positions[vertex * 3 + 1]!, mesh.positions[vertex * 3 + 2]!];

/** Leaf vertices tinted and darkened by their depth in the crown (wood keeps its colour). */
export const shadeByDepth = (mesh: PropMesh, tint: Vec3, top: number = DEPTH_LIGHT.top) => {
  const leaves: number[] = [];
  for (let vertex = 0; vertex < mesh.positions.length / 3; vertex += 1) {
    if (isLeafVertex(mesh, vertex)) leaves.push(vertex);
  }
  const centre = scale(leaves.reduce<Vec3>((sum, vertex) => add(sum, positionOf(mesh, vertex)), [0, 0, 0]),
    1 / leaves.length);
  const reachOf = (vertex: number) => Math.hypot(...subtract(positionOf(mesh, vertex), centre));
  const radius = Math.max(0.05, ...leaves.map(reachOf));
  for (const vertex of leaves) {
    const outside = Math.min(1, reachOf(vertex) / radius);
    const above = Math.max(0, mesh.positions[vertex * 3 + 1]! - centre[1]) / radius;
    const light = DEPTH_LIGHT.inner + (1 - DEPTH_LIGHT.inner) * outside + top * above;
    for (let axis = 0; axis < 3; axis += 1) {
      mesh.colors[vertex * 3 + axis] = mesh.colors[vertex * 3 + axis]! * tint[axis]! * light;
    }
  }
  return mesh;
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

/** A light level card cluster: its centre, path, card size and the direction it faces out. */
interface CardCluster {
  away: Vec3;
  centre: Vec3;
  outward: Vec3;
  path: number;
  size: number;
}

/** The light level's card clusters of a shrub graph (one per primary with foliage). */
const getCardClusters = (graph: ShrubGraph): CardCluster[] => {
  const crown = centreOf(graph.foliage);
  return groupByPrimary(graph).map((points) => {
    const centre = centreOf(points);
    const radius = Math.max(0.08, ...points.map((point) => Math.hypot(...subtract(point.position, centre))));
    const away = subtract(centre, crown);
    const outward = normalize(add(normalize(away), [0, 0.6, 0]));
    return { away, centre, outward, path: points[0]!.path, size: radius * LOD_CARD_SCALE };
  });
};

/**
 * Upright twig cards per cluster, crossed about the cluster's outward direction like a star, inner
 * ones filling the crown centre: the crown keeps a volume and an upright silhouette from any side.
 */
const addClusterCards = (builder: MeshBuilder, cluster: CardCluster, cell: AtlasRect, style: VertexStyle,
  random: Random, { count, scale: grow }: CardCount) => {
  const { away, centre, outward } = cluster;
  const size = cluster.size * grow;
  const heading = Math.atan2(away[2], away[0]);
  const innerBase = add(centre, scale(away, -LOD_INNER_PULL));
  for (let card = 0; card < count; card += 1) {
    const turn = heading + (card - (count - 1) / 2) * LOD_FAN + (random() - 0.5) * 0.3;
    const inner = card % 2 === 0;
    const tilt = inner ? LOD_TILT.inner : LOD_TILT.outer;
    const growth = normalize([Math.cos(turn) * Math.cos(tilt), Math.sin(tilt), Math.sin(turn) * Math.cos(tilt)]);
    const plane = heading + (card * Math.PI) / count;
    const facing: Vec3 = [Math.cos(plane), 0, Math.sin(plane)];
    addLeafCard(builder, inner ? innerBase : centre, { anchor: 0.25, cell, facing, growth, outward, size },
      random, style, cluster.path);
  }
};

/**
 * The light level of a woody shrub graph (see the module comment); the lean Minimal level passes
 * fewer, larger cards per cluster.
 */
export const buildShrubLightLevel = (graph: ShrubGraph, variant: number, leaves: LightLevelLeaves,
  random: Random, options: LightLevelBody, cards: CardCount = LIGHT_CARDS) => {
  const builder = new MeshBuilder();
  const bark = shaded(options.bark, random);
  for (const stem of getLongest(graph.primaries, cards.stems)) {
    const end = Math.max(1, Math.round((stem.points.length - 1) * LOD_STEM_REACH));
    const light: Stem = { paths: [stem.paths[0]!, stem.paths[end]!], points: [stem.points[0]!, stem.points[end]!] };
    addStemTube(builder, light, [LOD_STEM_RADIUS, LOD_STEM_RADIUS * 0.4], 3, bark);
  }
  const style: VertexStyle = { color: () => leaves.base, flutter: 1 };
  for (const cluster of getCardClusters(graph)) addClusterCards(builder, cluster, leaves.cell, style, random, cards);
  const { contactRadius, flex } = options;
  const mesh = shapePlantMesh(builder.finish({ contactRadius, flex }), "shrub", variant);
  const [red, green, blue] = leaves.tint;
  const gain: Vec3 = [red * LIGHT_LEVEL_GAIN[0], green * LIGHT_LEVEL_GAIN[1], blue * LIGHT_LEVEL_GAIN[2]];
  return shadeByDepth(mesh, gain, DEPTH_LIGHT.lightTop);
};

/** A stem through every `step`th path point (and its tip): fewer rings, still along the path. */
const alongPath = (stem: Stem, step: number): Stem => {
  const keep = stem.points.map((_, index) => index).filter((index) =>
    index % step === 0 || index === stem.points.length - 1);
  return { paths: keep.map((index) => stem.paths[index]!), points: keep.map((index) => stem.points[index]!) };
};

/**
 * Light level of an open shrub: its primaries and secondaries as three-sided stems (along their
 * path, so the leaves stay on them; no twigs) carrying fewer, larger flat leaves of its own species
 * (shrub-leaves.ts), so it keeps its open, twiggy form.
 */
export const buildLeafLightLevel = (graph: ShrubGraph, variant: number, leafing: ShrubLeafing,
  gain: Vec3, random: Random, options: LightLevelBody) => {
  const builder = new MeshBuilder();
  const bark = shaded(options.bark, random);
  const addLightStem = (stem: Stem, radius: number, step: number) =>
    addStemTube(builder, alongPath(stem, step), [radius, radius * 0.4], 3, bark);
  for (const stem of graph.primaries) addLightStem(stem, LOD_STEM_RADIUS, 3);
  for (const stem of graph.secondaries) addLightStem(stem, LOD_STEM_RADIUS * 0.45, 3);
  // Without the many short twigs (most of its cost) the leaves sit along the drawn stems.
  const records = addShrubLeaves(builder, { ...graph, twigs: [] }, leafing, random);
  const { contactRadius, flex } = options;
  const mesh = shadeByDepth(shapePlantMesh(builder.finish({ contactRadius, flex }), "shrub", variant), gain,
    DEPTH_LIGHT.lightTop);
  return { ...mesh, leaves: createLeafAttribute(mesh, records) };
};


/**
 * Lean Minimal level of an open shrub: its longest primaries as single-segment stems carrying a
 * few large flat leaves of its species along their outer half (about 40-70 triangles).
 */
export const buildLeanLeafLevel = (graph: ShrubGraph, variant: number, leafing: ShrubLeafing,
  gain: Vec3, random: Random, options: LightLevelBody) => {
  const builder = new MeshBuilder();
  const bark = shaded(options.bark, random);
  const primaries = getLongest(graph.primaries, LEAN_PRIMARIES);
  for (const stem of primaries) {
    addStemTube(builder, alongPath(stem, stem.points.length), [LOD_STEM_RADIUS, LOD_STEM_RADIUS * 0.4], 3, bark);
  }
  const records = addShrubLeaves(builder, { ...graph, primaries, secondaries: [], twigs: [] }, leafing, random);
  const { contactRadius, flex } = options;
  const mesh = shadeByDepth(shapePlantMesh(builder.finish({ contactRadius, flex }), "shrub", variant), gain,
    DEPTH_LIGHT.lightTop);
  return { ...mesh, leaves: createLeafAttribute(mesh, records) };
};
