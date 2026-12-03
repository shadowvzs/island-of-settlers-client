import { Group, type Material } from "three";

import type { PropMesh } from "../../render-common/props/mesh-builder";
import type { PropInstances } from "../../render-common/props/prop-instances";
import { PROP_TYPE_COUNT } from "../../shared/world/world-data";
import { type ChunkedPropMesh, createThreePropMeshes } from "./three-props";

interface KindMaterials {
  depth: Material | null;
  main: Material;
}

/**
 * Decorative crown and terrace vegetation of rock formations (plan v2, 4.4): render-only instances of the island's
 * own grass, plant and tree meshes with the vegetation materials (season, wind, fog). A small layer of its own
 * (a few hundred instances): always chunk-culled with the main view and switched between full and simplified
 * plant detail, never replaced by the world props' far impostors, so crowns keep their trees at every zoom.
 */
export const createFormationVegetationLayer = (meshes: PropMesh[], cellsX: number,
  materialsFor: (kind: number, meshId: number) => KindMaterials, grassMaterial: Material) => {
  const group = new Group();
  group.name = "formation-vegetation";
  const casters = new Group();
  let layer: ChunkedPropMesh[] = [];
  let visible: Uint8Array | null = null;
  const materials = (kind: number, meshId: number): KindMaterials =>
    kind >= PROP_TYPE_COUNT ? { depth: null, main: grassMaterial } : materialsFor(kind, meshId);

  const clear = () => {
    for (const prop of layer) {
      group.remove(prop.mesh);
      if (prop.caster) casters.remove(prop.caster);
      prop.mesh.geometry.dispose();
      prop.mesh.dispose();
      prop.caster?.dispose();
    }
    layer = [];
  };

  /** Replaces every formation's vegetation (island build, editor edits and undo). */
  const replace = (instances: PropInstances) => {
    clear();
    if (instances.count === 0) return;
    layer = createThreePropMeshes(meshes, instances, cellsX, materials);
    for (const prop of layer) {
      group.add(prop.mesh);
      if (prop.caster) casters.add(prop.caster);
      if (visible) prop.showChunks(visible);
    }
  };

  /** One frame: chunk culling when the visible set changed, plant detail, instance upload. */
  const update = (chunks: Uint8Array, changed: boolean, detail: boolean) => {
    if (changed || visible !== chunks) for (const prop of layer) prop.showChunks(chunks);
    visible = chunks;
    for (const prop of layer) {
      prop.setDetail(detail);
      prop.commitInstances();
    }
  };

  return { casters, dispose: clear, group, replace, update };
};

export type FormationVegetationLayer = ReturnType<typeof createFormationVegetationLayer>;
