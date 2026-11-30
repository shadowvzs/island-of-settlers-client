import { abs, attribute, cos, float, Fn, max, mix, normalize, sin, varying, vec3 } from "three/tsl";
import type { Vector3 } from "three/webgpu";

import { JOINT_STEPS, type JointStep, PART } from "../../../render-common/wildlife/model/animal-rig";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

const PART_COUNT = Object.keys(PART).length;

export const rotateX = (v: TslNode, angle: TslNode): TslNode => {
  const c = cos(angle);
  const s = sin(angle);
  return vec3(v.x, v.y.mul(c).sub(v.z.mul(s)), v.y.mul(s).add(v.z.mul(c))) as TslNode;
};

export const rotateY = (v: TslNode, angle: TslNode): TslNode => {
  const c = cos(angle);
  const s = sin(angle);
  return vec3(v.x.mul(c).sub(v.z.mul(s)), v.y, v.x.mul(s).add(v.z.mul(c))) as TslNode;
};

export const rotateZ = (v: TslNode, angle: TslNode): TslNode => {
  const c = cos(angle);
  const s = sin(angle);
  return vec3(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)), v.z) as TslNode;
};

const ROTATIONS = { x: rotateX, y: rotateY, z: rotateZ } as const;

/** The step's angle (animal-rig.ts getStepAngle): the channel, or its coupled share. */
const stepAngle = (step: JointStep, pose: readonly TslNode[]): TslNode => {
  const value = pose[step.channel]!;
  if (!step.coupling) return value;
  const { gain, onset, side } = step.coupling;
  return max(value.mul(side).sub(onset), 0).mul(gain) as TslNode;
};

/** 1 when `part` is one of the step's parts (the GLSL bit test, resolved per listed part). */
const stepMask = (step: JointStep, part: TslNode): TslNode | null => {
  const listed = Array.from({ length: PART_COUNT }, (_, index) => index)
    .filter(index => (step.parts & (1 << index)) !== 0);
  if (listed.length === PART_COUNT) return null;
  return listed.map(index => abs(part.sub(index)).lessThan(0.5) as TslNode)
    .reduce((any, test) => any.or(test)) as TslNode;
};

/** GLSL `poseVertex`: the antler scale, then every joint step of the part, children first. */
const poseVertex = (position: TslNode, normal: TslNode, part: TslNode, antlers: TslNode, pose: readonly TslNode[],
  joints: readonly Vector3[], antlerPivot: Vector3) => {
  const pivot = vec3(antlerPivot.x, antlerPivot.y, antlerPivot.z) as TslNode;
  // Every step reads the previous result twice (moved or kept): without a variable per step TSL
  // inlines the chain and the shader doubles with every joint.
  let posed = abs(part.sub(PART.antler)).lessThan(0.5)
    .select(pivot.add(position.sub(pivot).mul(antlers)), position).toVar() as TslNode;
  let turned = normal.toVar() as TslNode;
  for (const step of JOINT_STEPS) {
    const joint = joints[step.joint]!;
    const pivotNode = vec3(joint.x, joint.y, joint.z) as TslNode;
    const angle = stepAngle(step, pose);
    const rotate = ROTATIONS[step.axis];
    const movedPosition = rotate(posed.sub(pivotNode), angle).add(pivotNode) as TslNode;
    const movedNormal = rotate(turned, angle) as TslNode;
    const mask = stepMask(step, part);
    posed = (mask === null ? movedPosition : mask.select(movedPosition, posed)).toVar();
    turned = (mask === null ? movedNormal : mask.select(movedNormal, turned)).toVar();
  }
  return { normal: turned, position: posed };
};

export interface AnimalRigInputs {
  antlerPivot: Vector3;
  joints: readonly Vector3[];
}

/**
 * TSL twin of the animal vertex stage (three-animal-material.ts VERTEX_GLSL with createRigGlsl):
 * both skin parts posed by the per-instance joint angles and blended, the body tilted to the
 * slope, scaled, turned to its heading and placed. Returns the world position and the varyings.
 */
export const createAnimalVertex = ({ antlerPivot, joints }: AnimalRigInputs) => {
  const position = attribute("position", "vec3") as TslNode;
  const normal = attribute("normal", "vec3") as TslNode;
  const parts = attribute("parts", "vec3") as TslNode;
  const place = attribute("animalPlace", "vec4") as TslNode;
  const body = attribute("animalBody", "vec4") as TslNode;
  const style = attribute("animalStyle", "vec4") as TslNode;
  const pose = [0, 1, 2, 3].flatMap(row => {
    const channel = attribute(`animalPose${row}`, "vec4") as TslNode;
    return [channel.x, channel.y, channel.z, channel.w] as TslNode[];
  });
  // The rig keeps one variable per joint step; TSL variables need a function stack, so the posed
  // position, normal and height are each read through an Fn.
  const posedBody = () => {
    const first = poseVertex(position, normal, parts.x, body.w, pose, joints, antlerPivot);
    const second = poseVertex(position, normal, parts.y, body.w, pose, joints, antlerPivot);
    const blend = parts.z.greaterThan(0).select(parts.z, float(0)) as TslNode;
    return {
      local: mix(first.position, second.position, blend) as TslNode,
      normal: normalize(mix(first.normal, second.normal, blend) as TslNode) as TslNode
    };
  };
  const world = Fn(() => {
    const tilted = rotateX(rotateZ(posedBody().local, body.x), body.y.negate()).mul(body.z) as TslNode;
    return rotateY(tilted, place.w).add(place.xyz);
  })() as TslNode;
  const worldNormal = Fn(() =>
    rotateY(rotateX(rotateZ(posedBody().normal, body.x), body.y.negate()), place.w))() as TslNode;
  const height = Fn(() => posedBody().local.y)() as TslNode;
  const tone = vec3(style.w.mul(0.07).add(1), 1, float(1).sub(style.w.mul(0.08))) as TslNode;
  const color = attribute("color", "vec3") as TslNode;
  return {
    appear: varying(style.y, "vAnimalAppear") as TslNode,
    coat: varying(attribute("animalCoat", "vec4"), "vAnimalCoat") as TslNode,
    color: varying(color.mul(style.x).mul(tone), "vAnimalColor") as TslNode,
    fur: varying(attribute("fur", "vec4"), "vAnimalFur") as TslNode,
    height: varying(height, "vAnimalHeight") as TslNode,
    masks: varying(color, "vAnimalMasks") as TslNode,
    normal: varying(worldNormal, "vAnimalNormal") as TslNode,
    rest: varying(position, "vAnimalRest") as TslNode,
    restNormal: varying(normal, "vAnimalRestNormal") as TslNode,
    roughness: varying(attribute("roughness", "float"), "vAnimalRoughness") as TslNode,
    spotRegion: varying(attribute("spotRegion", "float"), "vAnimalSpotRegion") as TslNode,
    tone: varying(tone.mul(style.x), "vAnimalTone") as TslNode,
    uv: varying(attribute("uv", "vec2"), "vAnimalUv") as TslNode,
    visibility: varying(style.z, "vAnimalVisibility") as TslNode,
    world,
    worldVarying: varying(world, "vAnimalWorld") as TslNode
  };
};

export type AnimalVertex = ReturnType<typeof createAnimalVertex>;
