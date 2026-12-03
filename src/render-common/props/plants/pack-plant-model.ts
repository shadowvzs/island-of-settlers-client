import packPlantsGlb from "../../../../assets/models/plants/pack-plants/pack-plants.glb?url&inline";
import type { Random } from "../../../shared/world/rng";
import { decodeDataUrl, type GlbFile, readAccessor, readGlb } from "../../glb-reader";
import type { PropMesh } from "../mesh-builder";
import { toPlantAtlasUv } from "./leaf-library";
import { shaded, type ShadeOptions } from "./plant-colors";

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

let variants: ReadonlyMap<string, PackLevel> | null = null;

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
  variants = new Map(file.json.meshes.map((mesh) => [mesh.name!, readLevel(file, mesh.primitives[0]!)]));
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
 * A pack plant prop mesh: the textured level as `indices` and the given procedural stand-in over
 * the same vertex buffer (`untexturedIndices`, NO_UV), drawn where no pack atlas is loaded; the
 * textured level is cheap enough for every zoom.
 */
export const createPackPlantMesh = (name: PackPlantName, variant: number, random: Random,
  style: PackPlantStyle, standIn: PropMesh): PropMesh => {
  const source = getSource(name, variant);
  const scale = style.height / getSourceHeight(source);
  const merged = emptyArrays();
  const indices = appendLevel(merged, source, scale, random, style);
  const untexturedIndices = appendStandIn(merged, standIn);
  const height = Math.max(style.height, standIn.height);
  const contactRadius = getRadius(source.positions) * scale * 0.55;
  return finishMesh(merged, { indices, untexturedIndices }, height, contactRadius);
};
