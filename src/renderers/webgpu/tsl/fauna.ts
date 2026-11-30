import type { Material } from "three/webgpu";

import { createTslBirdMaterial } from "./birds";
import { createTslButterflyMaterial } from "./butterflies";
import { createTslCritterMaterial } from "./critters";
import { type FaunaKind, faunaKindOf, isFaunaDepthKind } from "./flyer-common";

const CREATORS: Record<string, (source: Material, depth: boolean) => Material | null> = {
  bird: createTslBirdMaterial,
  butterfly: createTslButterflyMaterial,
  critter: createTslCritterMaterial
};

const create = (source: Material, kind: FaunaKind) =>
  CREATORS[kind.replace("-depth", "")]!(source, isFaunaDepthKind(kind));

/**
 * The lit fauna draw of a tagged critter, bird or butterfly material: undefined when the material
 * is not one, null when its port could not start (the presenter keeps its stand-in).
 */
export const createTslFaunaMaterial = (source: Material): Material | null | undefined => {
  const kind = faunaKindOf(source);
  if (kind === undefined || isFaunaDepthKind(kind)) return undefined;
  return create(source, kind);
};

/** The sun-shadow caster of a tagged fauna depth material, or null. */
export const createTslFaunaDepthMaterial = (source: Material): Material | null => {
  const kind = faunaKindOf(source);
  return kind !== undefined && isFaunaDepthKind(kind) ? create(source, kind) : null;
};
