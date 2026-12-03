import library from "../../../../assets/textures/plants/leaf-library.json";
import type { AtlasRect } from "../../trees/foliage-atlas";

/**
 * The shared leaf library (assets/textures/plants, built by
 * ../island-of-settlers-asset-tools/src/build-leaf-library.ts from the owner's CC-BY-4.0 plant
 * packs): photographic leaf cells in the 2048² plant atlas, whose lower left quarter holds the pack
 * plant atlas. Cells follow the foliage atlas convention: a spray's twig starts at v0 and grows
 * towards v1.
 */
export type LeafCellName = (typeof library.cells)[number]["name"];

const cells = new Map(library.cells.map((cell) => [cell.name, cell]));

/** Atlas rectangle of a leaf library cell. */
export const getLeafCell = (name: LeafCellName): AtlasRect => {
  const cell = cells.get(name);
  if (!cell) throw new Error(`leaf library without ${name}`);
  const [u0, v0, u1, v1] = cell.uv as [number, number, number, number];
  return { u0, u1, v0, v1 };
};

const [packU, packV, packWidth, packHeight] = library.packBlock as [number, number, number, number];

/** A pack plant uv (pack-plants.glb, 0..1 over the pack atlas) in the plant atlas. */
export const toPlantAtlasUv = (u: number, v: number): [number, number] =>
  [packU + u * packWidth, packV + v * packHeight];
