import packPlantsGlb from "../../../../assets/models/plants/pack-plants/pack-plants.glb?url&inline";
import type { Random } from "../../../shared/world/rng";
import { decodeDataUrl, type GlbFile, readAccessor, readGlb } from "../../glb-reader";
import type { PropMesh } from "../mesh-builder";
import { toPlantAtlasUv } from "./leaf-library";
import { shaded, type ShadeOptions } from "./plant-colors";
import { createLeafAttribute, type LeafRecord } from "./shrub-leaves";

/**
 * Pack ferns from the shipped model (assets/models/plants/pack-plants, built by
 * ../island-of-settlers-asset-tools/src/build-pack-plants.ts from the CC-BY-4.0 Sketchfab fern
 * cards by misty-wind): each variant is one textured level (uvs in the pack atlas, moved into the
 * plant atlas's pack block, leaf-library.ts). The GLB is inlined by Vite, so the synchronous prop
 * mesh pipeline (world worker, tests) decodes it without a fetch.
 */

/** One pack variant in metres, uvs in the pack atlas. */
interface PackLevel {
  indices: Uint16Array;
  normals: Float32Array;
  positions: Float32Array;
  uvs: Float32Array;
}

/** A pack level's vertices grouped by connected card (one fern frond each) and the cards' ranges. */
interface CardOrder {
  level: PackLevel;
  /** Vertex range [first, last) of every card. */
  ranges: [number, number][];
}

const findRoot = (parents: Int32Array, vertex: number) => {
  let root = vertex;
  while (parents[root] !== root) root = parents[root]!;
  return root;
};

/** Connected card of every vertex (union of the triangles' corners). */
const getCards = (level: PackLevel) => {
  const count = level.positions.length / 3;
  const parents = Int32Array.from({ length: count }, (_, vertex) => vertex);
  for (let index = 0; index < level.indices.length; index += 3) {
    const root = findRoot(parents, level.indices[index]!);
    parents[findRoot(parents, level.indices[index + 1]!)] = root;
    parents[findRoot(parents, level.indices[index + 2]!)] = root;
  }
  return Array.from({ length: count }, (_, vertex) => findRoot(parents, vertex));
};

/** The level with its vertices reordered card by card, so each frond is one vertex range. */
const orderByCard = (level: PackLevel): CardOrder => {
  const cards = getCards(level);
  const order = cards.map((_, vertex) => vertex).sort((a, b) => cards[a]! - cards[b]! || a - b);
  const remap = new Int32Array(order.length);
  order.forEach((vertex, at) => { remap[vertex] = at; });
  const pick = (source: Float32Array, size: number) => Float32Array.from({ length: source.length },
    (_, at) => source[order[Math.floor(at / size)]! * size + (at % size)]!);
  const ranges: [number, number][] = [];
  order.forEach((vertex, at) => {
    if (at === 0 || cards[vertex] !== cards[order[at - 1]!]) ranges.push([at, at + 1]);
    else ranges[ranges.length - 1]![1] = at + 1;
  });
  return {
    level: { indices: level.indices.map((index) => remap[index]!), normals: pick(level.normals, 3),
      positions: pick(level.positions, 3), uvs: pick(level.uvs, 2) },
    ranges
  };
};

export type PackPlantName = "fern";

/** Look of one pack plant variant on the island. */
export interface PackPlantStyle {
  /** Bend weight at the top (MeshBuilder flex). */
  flex: number;
  /** Leaf flutter weight at the top (0 at the root). */
  flutter: number;
  /** Height in cells (one unit = one cell). */
  height: number;
  shade: ShadeOptions;
}

let variants: ReadonlyMap<string, CardOrder> | null = null;

const readLevel = (file: GlbFile, primitive: GlbFile["json"]["meshes"][number]["primitives"][number]) => {
  const { NORMAL: normals, POSITION: positions, TEXCOORD_0: uvs } = primitive.attributes;
  return {
    indices: Uint16Array.from(readAccessor(file, primitive.indices)),
    normals: readAccessor(file, normals!),
    positions: readAccessor(file, positions!),
    uvs: readAccessor(file, uvs!)
  };
};

const loadVariants = () => {
  if (variants) return variants;
  const file = readGlb(decodeDataUrl(packPlantsGlb));
  variants = new Map(file.json.meshes.map((mesh) => [mesh.name!, orderByCard(readLevel(file, mesh.primitives[0]!))]));
  return variants;
};

/** Variants of one pack plant in the shipped file. */
export const getPackVariantCount = (name: PackPlantName) =>
  [...loadVariants().keys()].filter((key) => key.startsWith(`${name}-`)).length;

const getSourceHeight = (level: PackLevel) => {
  let height = 0.01;
  for (let index = 1; index < level.positions.length; index += 3) height = Math.max(height, level.positions[index]!);
  return height;
};

/** Vertex arrays of the merged mesh: the pack level first, then the stand-in. */
interface MergedArrays {
  colors: number[];
  normals: number[];
  positions: number[];
  uvs: number[];
  wind: number[];
}

/** Height bend and leaf flutter (rooted foot, tips move most), like the shipped cattail. */
const getWind = (y: number, style: PackPlantStyle) => {
  const relative = Math.max(0, Math.min(1, y / style.height));
  return [style.flex * relative * relative, style.flutter * relative];
};

const appendLevel = (merged: MergedArrays, level: PackLevel, scale: number, random: Random,
  style: PackPlantStyle) => {
  const first = merged.positions.length / 3;
  for (let vertex = 0; vertex < level.positions.length / 3; vertex += 1) {
    const at = vertex * 3;
    const position = [0, 1, 2].map((axis) => level.positions[at + axis]! * scale) as [number, number, number];
    const normal = [0, 1, 2].map((axis) => level.normals[at + axis]!) as [number, number, number];
    merged.positions.push(...position);
    merged.normals.push(...normal);
    merged.colors.push(...shaded([1, 1, 1], random, style.shade, 0.06).color(position, normal));
    merged.uvs.push(...toPlantAtlasUv(level.uvs[vertex * 2]!, level.uvs[vertex * 2 + 1]!));
    merged.wind.push(...getWind(position[1], style));
  }
  return Uint16Array.from(level.indices, (index) => index + first);
};

/** Appends a procedural stand-in's simplified (core) triangles with its own colours and wind. */
const appendStandIn = (merged: MergedArrays, standIn: PropMesh) => {
  const first = merged.positions.length / 3;
  merged.positions.push(...standIn.positions);
  merged.normals.push(...standIn.normals);
  merged.colors.push(...standIn.colors);
  merged.uvs.push(...standIn.uvs);
  merged.wind.push(...standIn.wind);
  const core = standIn.indices.subarray(0, standIn.coreIndexCount ?? standIn.indices.length);
  return Uint16Array.from(core, (index) => index + first);
};

const getRadius = (positions: ArrayLike<number>) => {
  let radius = 0.01;
  for (let index = 0; index < positions.length; index += 3) {
    radius = Math.max(radius, Math.hypot(positions[index]!, positions[index + 2]!));
  }
  return radius;
};

const getSource = (name: PackPlantName, variant: number) =>
  loadVariants().get(`${name}-${variant % getPackVariantCount(name)}`)!;

const finishMesh = (merged: MergedArrays, levels: Pick<PropMesh, "indices" | "untexturedIndices">,
  height: number, contactRadius: number): PropMesh => {
  const positions = Float32Array.from(merged.positions);
  return {
    ...levels,
    colors: Float32Array.from(merged.colors),
    contactRadius,
    height,
    normals: Float32Array.from(merged.normals),
    positions,
    radius: getRadius(positions),
    uvs: Float32Array.from(merged.uvs),
    wind: Float32Array.from(merged.wind)
  };
};

const emptyArrays = (): MergedArrays => ({ colors: [], normals: [], positions: [], uvs: [], wind: [] });

/**
 * Season data of the cards (PropMesh.leaves): each card turns, dries and regrows as one leaf, pivoted
 * at its lowest vertex (the frond's foot); the outer, wider-reaching cards turn first.
 */
const createCardRecords = (positions: Float32Array, ranges: [number, number][]): LeafRecord[] => {
  const reachOf = (vertex: number) => Math.hypot(positions[vertex * 3]!, positions[vertex * 3 + 2]!);
  const cards = ranges.map(([first, last]) => {
    let pivot = first;
    let reach = 0;
    for (let vertex = first; vertex < last; vertex += 1) {
      if (positions[vertex * 3 + 1]! < positions[pivot * 3 + 1]!) pivot = vertex;
      reach = Math.max(reach, reachOf(vertex));
    }
    return { first, last, pivot, reach };
  });
  const widest = Math.max(0.01, ...cards.map((card) => card.reach));
  return cards.map(({ first, last, pivot, reach }, index) =>
    ({ depth: 1 - reach / widest, first, id: index % 255, last, pivot, twig: 1 }));
};

/**
 * A pack plant prop mesh: the textured level as `indices` with per-card season data and the given
 * procedural stand-in over the same vertex buffer (`untexturedIndices`, NO_UV), drawn where no pack
 * atlas is loaded; the textured level is cheap enough for every zoom.
 */
export const createPackPlantMesh = (name: PackPlantName, variant: number, random: Random,
  style: PackPlantStyle, standIn: PropMesh): PropMesh => {
  const { level, ranges } = getSource(name, variant);
  const scale = style.height / getSourceHeight(level);
  const merged = emptyArrays();
  const indices = appendLevel(merged, level, scale, random, style);
  const untexturedIndices = appendStandIn(merged, standIn);
  const height = Math.max(style.height, standIn.height);
  const contactRadius = getRadius(level.positions) * scale * 0.55;
  const mesh = finishMesh(merged, { indices, untexturedIndices }, height, contactRadius);
  return { ...mesh, leaves: createLeafAttribute(mesh, createCardRecords(mesh.positions, ranges)) };
};
