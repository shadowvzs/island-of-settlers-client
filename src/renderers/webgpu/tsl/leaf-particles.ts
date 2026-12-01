import {
  faceDirection, float, Fn, instancedDynamicBufferAttribute, mat3, normalize, normalLocal, positionLocal, varying, vec4
} from "three/tsl";
import type { InstancedBufferAttribute, InstancedMesh, Material, NodeBuilder } from "three/webgpu";

import { createFaunaScene } from "./flyer-common";
import { instanceMatrixColumn } from "./prop-instance";
import { PropNodeMaterial } from "./props";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** LEAF-PARTICLES: the falling-leaf material is a RawShaderMaterial tagged for the presenter. */
export const isLeafParticleMaterial = (material: Material) =>
  (material as { userData?: { wgLeafParticles?: boolean } }).userData?.wgLeafParticles === true;

/**
 * The prop material without Three's instance colour multiply: the leaf reads its instance colour
 * as its albedo and lights it before the colour output (Three would tint the finished colour).
 */
class LeafNodeMaterial extends PropNodeMaterial {
  override setupDiffuseColor(builder: NodeBuilder) {
    const object = builder.object as InstancedMesh;
    const instanceColor = object.instanceColor;
    object.instanceColor = null;
    try { super.setupDiffuseColor(builder); } finally { object.instanceColor = instanceColor; }
  }
}

/** The drawn InstancedMesh's instance colour (resolved per render object). */
const instanceColorNode = (): TslNode => Fn((_inputs: unknown, builder: NodeBuilder) =>
  instancedDynamicBufferAttribute((builder.object as InstancedMesh).instanceColor as InstancedBufferAttribute,
    "vec3"))();

/**
 * TSL twin of the falling leaves (three-leaf-particles.ts): the instance matrix places and turns
 * each leaf, its instance colour is the albedo, shaded with the prop light and the colour tail.
 */
export const createTslLeafParticleMaterial = (sourceMaterial: Material): Material | null => {
  const fauna = createFaunaScene("leaf-particles", sourceMaterial);
  if (!fauna) return null;
  const columns = [0, 1, 2, 3].map(index => instanceMatrixColumn(index as 0 | 1 | 2 | 3)) as TslNode[];
  const worldPosition = columns[0].xyz.mul(positionLocal.x).add(columns[1].xyz.mul(positionLocal.y))
    .add(columns[2].xyz.mul(positionLocal.z)).add(columns[3].xyz) as TslNode;
  const turn = mat3(columns[0].xyz, columns[1].xyz, columns[2].xyz) as TslNode;
  const world = varying(worldPosition, "vLeafWorld") as TslNode;
  const normal = normalize(varying(normalize(turn.mul(normalLocal) as TslNode), "vLeafNormal"))
    .mul(faceDirection) as TslNode;
  const color = varying(instanceColorNode(), "vLeafColor") as TslNode;
  const lit = fauna.applyFogOfWar(fauna.lightProp(color, normal, float(1), world.xz), float(1), world.xz);
  const finish = createSurfaceColorTail(fauna.bindings);
  const air = createSurfaceAir(fauna.bindings);
  const material = new LeafNodeMaterial({ side: sourceMaterial.side });
  material.name = "wg6:leaf-particles";
  material.positionNode = worldPosition;
  material.colorNode = Fn(() => vec4(finish(lit, air.toward(world)), 1))();
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(fauna.bindings);
  return material;
};
