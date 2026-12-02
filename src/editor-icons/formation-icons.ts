import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

import { MATERIAL_SEED, ROCK_SEED } from "../app/asset-seeds";
import {
  buildFormationMesh,
  FORMATION_DETAIL,
  formationMeshReady
} from "../render-common/formations/formation-mesh";
import {
  generateMaterialLayer,
  MATERIAL_TILE_SIZE,
  packGroundLayers
} from "../render-common/materials/material-textures";
import type { RockMeshData } from "../render-common/rocks/rock-mesh";
import type { RockTerrain } from "../render-common/rocks/rock-terrain";
import { createRockTexture } from "../render-common/rocks/rock-texture";
import { WORKER_ASSET_BASE } from "../render-common/workers/worker-assets";
import { createGroundLayerTextures } from "../renderers/three/three-ground-layers";
import { createRockPhotoLibrary } from "../renderers/three/three-rock-photo";
import { createThreeRocks } from "../renderers/three/three-rocks";
import {
  createFormationParams,
  type CrownTile,
  crownTileLayer,
  type FormationKind,
  type FormationParams
} from "../shared/world/rock-formations";
import { type IconStudio, STAGE_CENTRE } from "./icon-studio";

/** The map editor's default crown: the formations carry the grass tile as placed. */
const CROWN_TILE: CrownTile = "grass";
const FORMATION_SEED = 7;
/**
 * Passage directions (radians) turned toward the studio camera: the arch shows its opening and
 * both pillars, the crag its cleft (the split plane follows the passage angle).
 */
const ICON_PASSAGE_ANGLES: Partial<Record<FormationKind, number>> = { arch: 0.55, crag: 1.8 };

/** Triangles wholly below this height are buried foot (hidden by the ground in the game). */
const BURIED_BELOW = -0.02;

/** Flat, dry ground under the icon formations (the stage of the icon studio). */
const FLAT_GROUND: RockTerrain = {
  cellsX: STAGE_CENTRE * 2,
  cellsZ: STAGE_CENTRE * 2,
  height: () => 0,
  moisture: () => 0.3,
  mountain: () => 0,
  visibility: () => 1
};

/** A kind's editor defaults at the stage centre (passage or cleft turned toward the camera). */
const createIconParams = (kind: FormationKind): FormationParams => {
  const params = createFormationParams(kind, STAGE_CENTRE, STAGE_CENTRE, FORMATION_SEED);
  const passageAngle = ICON_PASSAGE_ANGLES[kind] ?? params.passageAngle;
  return { ...params, crownTile: CROWN_TILE, passageAngle };
};

/** The mesh without its buried foot: the icon has no ground to hide it. */
const dropBuriedTriangles = (data: RockMeshData): RockMeshData => {
  const heightOf = (corner: number) => data.positions[data.indices[corner]! * 3 + 1]!;
  const kept: number[] = [];
  for (let corner = 0; corner < data.indices.length; corner += 3) {
    const top = Math.max(heightOf(corner), heightOf(corner + 1), heightOf(corner + 2));
    if (top < BURIED_BELOW) continue;
    kept.push(data.indices[corner]!, data.indices[corner + 1]!, data.indices[corner + 2]!);
  }
  const indices = Uint32Array.from(kept);
  return { ...data, indices, lodIndices: undefined, triangles: indices.length / 3 };
};

/** The ground albedo array up to the crown tile's layer (the painted ground materials). */
const createCrownAlbedo = () => {
  const layerCount = crownTileLayer(CROWN_TILE) + 1;
  const layers = Array.from({ length: layerCount }, (_, material) =>
    generateMaterialLayer(material, MATERIAL_TILE_SIZE, MATERIAL_SEED)
  );
  return createGroundLayerTextures(packGroundLayers(layers), MATERIAL_TILE_SIZE).albedo;
};

/** Lets the rock layer's pending photo material swap (a promise callback) run first. */
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Rock formation icons from the real formation mesh (High detail) with the game's photo rock
 * material and the grass crown, as the map editor places each kind.
 */
export const createFormationIcons = (studio: IconStudio) => {
  const texture = createRockTexture(ROCK_SEED);
  const loader = new KTX2Loader()
    .setTranscoderPath(`${WORKER_ASSET_BASE}basis/`)
    .detectSupport(studio.renderer);
  const photos = {
    groundAlbedo: createCrownAlbedo(),
    library: createRockPhotoLibrary(loader, "high", studio.renderer.capabilities.getMaxAnisotropy())
  };

  /** One formation kind rendered in the studio (waits for its photo textures). */
  const renderFormation = async (kind: FormationKind) => {
    const params = createIconParams(kind);
    await Promise.all([formationMeshReady, photos.library.load(params.rockType)]);
    const { data } = buildFormationMesh(params, FLAT_GROUND, FORMATION_DETAIL.high);
    const mesh = {
      chunk: 0,
      data: dropBuriedTriangles(data),
      rockMaterial: params.rockType,
      small: false
    };
    const rocks = { chunks: [mesh], count: 1, pebbles: 0 };
    const layer = createThreeRocks(rocks, studio.uniforms, texture, true, photos);
    await nextTask();
    return studio.shoot({ casters: [layer.casters], main: layer.group });
  };

  return { renderFormation };
};
