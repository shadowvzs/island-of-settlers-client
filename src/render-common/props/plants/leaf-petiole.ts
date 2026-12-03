import type { MeshBuilder, Vec3 } from "../mesh-builder";
import { add, scale } from "../tree-parts";
import { addStemTube } from "./plant-parts";

/** A leaf's visible stalk: its share of the leaf length and its colour. */
export interface Petiole {
  color: Vec3;
  share: number;
}

const PETIOLE_RADII: [number, number] = [0.0035, 0.0025];

/**
 * Adds the stalk (a thin three-sided tube) from the stem along the leaf's direction and returns
 * where the blade starts; without a petiole the blade sits on the stem.
 */
export const addPetiole = (builder: MeshBuilder, start: Vec3, direction: Vec3, length: number,
  path: number, petiole?: Petiole): Vec3 => {
  if (!petiole) return start;
  const reach = length * petiole.share;
  const end = add(start, scale(direction, reach));
  const style = { color: () => petiole.color, flutter: 0.5 };
  addStemTube(builder, { paths: [path, path + reach], points: [start, end] }, PETIOLE_RADII, 3, style);
  return end;
};
