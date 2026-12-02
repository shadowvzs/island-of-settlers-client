import { InstancedBufferAttribute, InstancedMesh, type IUniform, Matrix4 } from "three";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

import { getTreeSpecies, getTreeVariant } from "../render-common/props/island-trees";
import { isPackPlantKind } from "../render-common/props/pack-plant-kinds";
import { createBiomeGrassHeroMesh } from "../render-common/props/plants/biome-grass-mesh";
import { PROP_MESH_SEED } from "../render-common/props/prop-mesh-seed";
import { createPropMesh, hasAuthoredGrassModel } from "../render-common/props/prop-meshes";
import { WORKER_ASSET_BASE } from "../render-common/workers/worker-assets";
import { createPackPlantUniforms, loadPackPlantAtlas } from "../renderers/three/plants/pack-plant-atlas";
import {
  createPropDepthMaterial,
  createPropMaterial
} from "../renderers/three/three-prop-materials";
import { createPropGeometry } from "../renderers/three/three-props";
import { TREE_SCALE } from "../shared/world/editing/prop-placement";
import { type IconStudio, STAGE_CENTRE, type StudioItem } from "./icon-studio";

/** Per instance data: wind phase, sun visibility, fog visibility, hidden. */
const INSTANCE_DATA = [0, 1, 1, 0];
const NO_TINT = [1, 1, 1];

/** The mesh variant the editor places: trees mature (the editor's tree scale), others first. */
const getPlacedVariant = (kind: number) =>
  getTreeSpecies(kind) === undefined ? 0 : getTreeVariant(kind, TREE_SCALE.base);

/**
 * One instance of a prop mesh with the game's prop material (and its sun shadow twin); pack plants
 * bind the pack plant atlas (`packUniforms`) and show their textured High model.
 */
const createPropInstance = (
  studio: IconStudio,
  kind: number,
  packUniforms: Record<string, IUniform> | null,
  variant = getPlacedVariant(kind)): StudioItem => {
  // The authored grasses render their detailed hero model; every other kind (savanna's procedural stalks
  // included) renders the exact field model the game draws.
  const mesh = hasAuthoredGrassModel(kind)
    ? createBiomeGrassHeroMesh(kind, variant)
    : createPropMesh(PROP_MESH_SEED, kind, variant);
  const geometry = createPropGeometry(mesh);
  geometry.setAttribute(
    "instanceData",
    new InstancedBufferAttribute(new Float32Array(INSTANCE_DATA), 4)
  );
  geometry.setAttribute("instanceTint", new InstancedBufferAttribute(new Float32Array(NO_TINT), 3));
  const place = new Matrix4().makeTranslation(STAGE_CENTRE, 0, STAGE_CENTRE);
  const create = (material: ReturnType<typeof createPropMaterial>) => {
    const mesh = new InstancedMesh(geometry, material, 1);
    mesh.setMatrixAt(0, place);
    mesh.frustumCulled = false;
    return mesh;
  };
  const uniforms = packUniforms && isPackPlantKind(kind) ? packUniforms : studio.uniforms;
  return {
    casters: [create(createPropDepthMaterial(uniforms))],
    main: create(createPropMaterial(uniforms, false))
  };
};

/** The studio's prop icon renderer: loads the pack plant atlas once, on the first pack plant. */
export const createPropIcons = (studio: IconStudio) => {
  let packUniforms: Promise<Record<string, IUniform>> | null = null;
  const loadPackUniforms = () => {
    const loader = new KTX2Loader()
      .setTranscoderPath(`${WORKER_ASSET_BASE}basis/`)
      .detectSupport(studio.renderer);
    return loadPackPlantAtlas(loader, studio.renderer.capabilities.getMaxAnisotropy())
      .then(atlas => createPackPlantUniforms(studio.uniforms, atlas));
  };
  /** A prop (tree, sapling, plant) as the game draws it, rendered in the studio. */
  const renderPropIcon = async (kind: number) => {
    if (!isPackPlantKind(kind)) return studio.shoot(createPropInstance(studio, kind, null));
    packUniforms ??= loadPackUniforms();
    return studio.shoot(createPropInstance(studio, kind, await packUniforms));
  };
  return { renderPropIcon };
};
