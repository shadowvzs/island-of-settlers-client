import type { IUniform } from "three";
import { objectGroup, uniform } from "three/tsl";
import type { Object3D, Vector3, Vector4 } from "three/webgpu";

import { objectSourceOf } from "./object-source";

type TslNode = any; // TSL's generated types do not model the proxied node methods.
type Uniforms = Record<string, IUniform>;
type LayerValue = number | Vector3 | Vector4;

/** The drawn layer's uniforms: its WebGL source material (object-source.ts), else the twin's first source. */
const uniformsOf = (object: Object3D, fallback: Uniforms): Uniforms =>
  (objectSourceOf(object) as { uniforms?: Uniforms } | undefined)?.uniforms ?? fallback;

/** A uniform refreshed per draw from the drawn layer's source material. */
const perDraw = (fallback: Uniforms, read: (uniforms: Uniforms) => LayerValue): TslNode =>
  (uniform(read(fallback) as Vector4) as TslNode).setGroup(objectGroup)
    .onObjectUpdate(({ object }: { object: Object3D }) => read(uniformsOf(object, fallback)));

/**
 * The per-layer values of the animal twin: rest joint pivots and antler pivot of the life stage, its coat
 * (warmth tint, spot strength and colour, rabbit juvenile share, elk rump patch, winter grade). Uniforms
 * instead of baked constants, so one twin per species and pass serves every life stage and level of detail
 * (63 node builds per pass before, one per species after).
 */
export const createAnimalLayerValues = (first: Uniforms) => {
  const value = (key: string) => (uniforms: Uniforms) => (uniforms[key] ?? first[key])!.value as LayerValue;
  const firstJoints = first.uJoints!.value as Vector3[];
  return {
    antlerPivot: perDraw(first, value("uAntlerPivot")),
    joints: firstJoints.map((joint, index) =>
      perDraw(first, uniforms => (uniforms.uJoints?.value as Vector3[] | undefined)?.[index] ?? joint)),
    juvenile: perDraw(first, uniforms => Number(uniforms.uJuvenile?.value ?? 0)),
    rumpPatch: perDraw(first, value("uRumpPatch")),
    spotColor: perDraw(first, value("uSpotColor")),
    spots: perDraw(first, uniforms => Number(uniforms.uSpots?.value ?? 0)),
    warmTint: perDraw(first, value("uWarmTint")),
    winterGrade: perDraw(first, value("uWinterGrade"))
  };
};

export type AnimalLayerValues = ReturnType<typeof createAnimalLayerValues>;
