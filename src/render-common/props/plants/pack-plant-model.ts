import packPlantsGlb from "../../../../assets/models/plants/pack-plants/pack-plants.glb?url&inline";
import type { Random } from "../../../shared/world/rng";
import { decodeDataUrl, type GlbFile, readAccessor, readGlb } from "../../glb-reader";
import { NO_UV, type PropMesh } from "../mesh-builder";
import { toPlantAtlasUv } from "./leaf-library";
import { shaded, type ShadeOptions } from "./plant-colors";

/**
 * Pack plants from the shipped model (assets/models/plants/pack-plants, built by
 * ../island-of-settlers-asset-tools/src/build-pack-plants.ts from two CC-BY-4.0 Sketchfab packs):
 * fern cards (misty-wind) and the taro / elephant ear and tropical herb (Salman Ramezani). Each
 * variant has a textured High level (uvs in the pack atlas, moved into the plant atlas's pack block,
 * leaf-library.ts) and, for taro
 * and herb, a vertex coloured Minimal level. The GLB is inlined by Vite, so the synchronous prop
 * mesh pipeline (world worker, tests) decodes it without a fetch.
 */

/** One level of a pack variant in metres: the High level has uvs, the Minimal level colours. */
interface PackLevel {
  colors?: Float32Array;
  indices: Uint16Array;
  normals: Float32Array;
  positions: Float32Array;
  uvs?: Float32Array;
}

interface PackVariant {
  high: PackLevel;
  minimal?: PackLevel;
}

export type PackPlantName = "fern" | "herb" | "taro";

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

let variants: ReadonlyMap<string, PackVariant> | null = null;

const readLevel = (file: GlbFile, primitive: GlbFile["json"]["meshes"][number]["primitives"][number]) => {
  const { COLOR_0: colors, NORMAL: normals, POSITION: positions, TEXCOORD_0: uvs } = primitive.attributes;
  return {
    colors: colors === undefined ? undefined : readAccessor(file, colors),
    indices: Uint16Array.from(readAccessor(file, primitive.indices)),
    normals: readAccessor(file, normals!),
    positions: readAccessor(file, positions!),
    uvs: uvs === undefined ? undefined : readAccessor(file, uvs)
  };
};

const loadVariants = () => {
  if (variants) return variants;
  const file = readGlb(decodeDataUrl(packPlantsGlb));
  variants = new Map(file.json.meshes.map((mesh) => {
    const [high, minimal] = mesh.primitives;
    return [mesh.name!, { high: readLevel(file, high!), minimal: minimal && readLevel(file, minimal) }];
  }));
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

/** Vertex arrays of the merged mesh: High first, then Minimal (or another stand-in). */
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
    const base = level.colors ? [level.colors[at]!, level.colors[at + 1]!, level.colors[at + 2]!] : [1, 1, 1];
    merged.positions.push(...position);
    merged.normals.push(...normal);
    merged.colors.push(...shaded(base as [number, number, number], random, style.shade, 0.06).color(position, normal));
    merged.uvs.push(...(level.uvs ? toPlantAtlasUv(level.uvs[vertex * 2]!, level.uvs[vertex * 2 + 1]!) : NO_UV));
    merged.wind.push(...getWind(position[1], style));
  }
  return Uint16Array.from(level.indices, (index) => index + first);
};

/** Appends a procedural stand-in's simplified (core) triangles with its own colours and wind. */
const appendStandIn = (merged: MergedArrays, standIn: PropMesh | undefined) => {
  if (!standIn) throw new Error("a pack plant without a Minimal level needs a stand-in mesh");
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

const finishMesh = (merged: MergedArrays, levels: Pick<PropMesh, "indices" | "lodMinimalIndices" |
  "untexturedIndices">, height: number, contactRadius: number): PropMesh => {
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
 * A pack plant prop mesh: the textured High level as `indices` and an untextured stand-in over the
 * same vertex buffer (`untexturedIndices`, NO_UV): the variant's own Minimal level, which is also
 * the zoomed-out LOD (`lodMinimalIndices`), or the given procedural stand-in (the fern keeps its
 * procedural model where no pack atlas is loaded; its High level is cheap enough for every zoom).
 */
export const createPackPlantMesh = (name: PackPlantName, variant: number, random: Random,
  style: PackPlantStyle, standIn?: PropMesh): PropMesh => {
  const source = getSource(name, variant);
  const scale = style.height / getSourceHeight(source.high);
  const merged = emptyArrays();
  const indices = appendLevel(merged, source.high, scale, random, style);
  const minimal = source.minimal && appendLevel(merged, source.minimal, scale, random, style);
  const untexturedIndices = minimal ?? appendStandIn(merged, standIn);
  const height = Math.max(style.height, standIn?.height ?? 0);
  const contactRadius = getRadius(source.high.positions) * scale * 0.55;
  return finishMesh(merged, { indices, lodMinimalIndices: minimal, untexturedIndices }, height, contactRadius);
};

/**
 * Only the vertex coloured Minimal level of a pack plant (no texture, no detail levels): the
 * small copies planted by a field cover at grass density.
 */
export const createPackMinimalMesh = (name: Exclude<PackPlantName, "fern">, variant: number,
  random: Random, style: PackPlantStyle): PropMesh => {
  const source = getSource(name, variant);
  const scale = style.height / getSourceHeight(source.high);
  const merged = emptyArrays();
  const indices = appendLevel(merged, source.minimal!, scale, random, style);
  const contactRadius = getRadius(source.minimal!.positions) * scale * 0.55;
  return finishMesh(merged, { indices }, style.height, contactRadius);
};
