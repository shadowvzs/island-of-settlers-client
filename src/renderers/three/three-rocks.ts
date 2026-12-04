import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  GLSL3,
  Group,
  type IUniform,
  Mesh,
  RawShaderMaterial,
  RepeatWrapping,
  type Texture,
  Vector3} from "three";

import {
  createMacroNormalPixels,
  NO_MACRO_NORMAL_PIXELS
} from "../../render-common/macro-normal-map";
import type {
  IslandRockMesh,
  IslandRocks,
  StoneGroup
} from "../../render-common/rocks/island-rocks";
import type { RockMeshData } from "../../render-common/rocks/rock-mesh";
import { createRockMeshRegistry } from "../../render-common/rocks/rock-mesh-registry";
import { SURFACE_COLOR_OUTPUT_GLSL } from "../../render-common/shaders/color-output-glsl";
import {
  COMMON_UNIFORMS_GLSL,
  FOG_OF_WAR_GLSL,
  LIGHTING_GLSL,
  NOISE_GLSL
} from "../../render-common/shaders/common-glsl";
import { PROP_FOG_GLSL } from "../../render-common/shaders/prop-glsl";
import {
  ROCK_DETAIL_GLSL,
  ROCK_FILL_GLSL,
  ROCK_SURFACE_GLSL
} from "../../render-common/shaders/rock-glsl";
import { ROCK_PHOTO_GLSL } from "../../render-common/shaders/rock-photo-glsl";
import type { PaintedTexture } from "../../render-common/trees/atlas-canvas";
import type { RockType } from "../../shared/world/rock-formations";
import type { WorldData } from "../../shared/world/world-data";
import { createAtlasTexture } from "./three-materials";
import type { RockPhotoLibrary, RockPhotoTextures } from "./three-rock-photo";
import { createThreeRockGrowth } from "./three-rock-growth";
import { SHADOW_NEAR_CASTER_LAYER, SUN_SHADOW_GLSL } from "./three-shadows";

const VERTEX_GLSL = `
precision highp float;
in vec3 position;
in vec3 normal;
in vec4 rockMask;
in vec4 rockExtra;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
out vec3 vWorld;
out vec3 vNormal;
out vec4 vMask;
out vec4 vExtra;

void main() {
  vWorld = position;
  vNormal = normal;
  vMask = rockMask;
  vExtra = rockExtra;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/**
 * Softer sun shadow on rock: the shared PCF sampled at five normal-offset points spread a little
 * over the surface (wider penumbra, no acne or jagged stair-steps on the smooth skin). The
 * offset (0.25) lifts the samples over the skin's own triangle facets, which otherwise shadow
 * each other in small dark polygons; shadows of real forms (ridges, peaks, trees) stay.
 */
const ROCK_SOFT_SHADOW_GLSL = `
float sampleSoftRockShadow(vec3 world, vec3 normal) {
  vec3 base = world + normal * 0.25;
  vec3 side = normalize(cross(normal, abs(normal.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 other = cross(normal, side);
  float lit = sampleSunShadow(base);
  lit += sampleSunShadow(base + side * 0.14) + sampleSunShadow(base - side * 0.14);
  lit += sampleSunShadow(base + other * 0.14) + sampleSunShadow(base - other * 0.14);
  return lit / 5.0;
}
`;

/** Soft sun highlight: fresh stone and damp recesses glint slightly, moss and gravel stay matte. */
const ROCK_SPECULAR_GLSL = `
vec3 getRockSpecular(vec3 normal, float roughness, float sunVisibility) {
  vec3 halfway = normalize(uSunDirection + uViewDirection);
  float gloss = 1.0 - roughness;
  float highlight = pow(max(dot(normal, halfway), 0.0), mix(6.0, 40.0, gloss));
  return uSunColor * highlight * gloss * gloss * 0.6 * sunVisibility * uHighlight;
}
`;

/** Where a tinted stone material appends its own close-up mineral detail. */
const STONE_DETAIL_MARKER = "// STONE_DEPOSIT_DETAIL";

/**
 * Sculpted rock with the island light: three blended cliff materials with detail normals (the
 * lite variant, ROCK_LITE, leaves them and the finer octaves out), roughness highlight, cavity
 * occlusion, sun shadow map, fog.
 */
const FRAGMENT_GLSL = `
precision highp float;
in vec3 vWorld;
in vec3 vNormal;
in vec4 vMask;
in vec4 vExtra;
out vec4 fragColor;
${COMMON_UNIFORMS_GLSL}
${NOISE_GLSL}
${LIGHTING_GLSL}
${FOG_OF_WAR_GLSL}
${PROP_FOG_GLSL}
${SUN_SHADOW_GLSL}
${ROCK_SURFACE_GLSL}
${ROCK_DETAIL_GLSL}
#ifdef ROCK_PHOTO
${ROCK_PHOTO_GLSL}
#endif
${ROCK_SPECULAR_GLSL}
${ROCK_FILL_GLSL}
${ROCK_SOFT_SHADOW_GLSL}
${SURFACE_COLOR_OUTPUT_GLSL}
#ifdef STONE_TINT
uniform vec3 uStoneTint;
#else
/** GROUND-PALETTE step 5: the island's rock palette (red sandstone, golden, limestone, basalt), like the ground rock. */
uniform vec3 uRockPropTint;
#endif

void main() {
  if (isHiddenByFog(vExtra.y, vWorld.xz)) discard;
#if defined(ROCK_PHOTO)
  // Formations and cliff skirts: the selectable CC0 photo materials (rock-photo-glsl.ts).
  RockSurface rock = getRockPhotoSurface(vWorld, normalize(vNormal), vMask, vExtra);
#elif defined(ROCK_LITE)
  RockSurface rock = getRockSurface(vWorld, normalize(vNormal), vMask, vExtra);
#else
  RockSurface rock = getRockDetailSurface(vWorld, normalize(vNormal), vMask, vExtra);
#endif
#if defined(ROCK_PHOTO)
  // photo colours are final: no island palette tint
#elif defined(STONE_TINT)
  // Stone material deposits: the boulder's own shading and texture detail in the material's colour.
  float shade = dot(rock.albedo, vec3(0.299, 0.587, 0.114));
  rock.albedo = uStoneTint * clamp(shade * 1.8, 0.4, 1.15);
  ${STONE_DETAIL_MARKER}
#else
  rock.albedo = min(rock.albedo * uRockPropTint, vec3(1.0));
#endif
  float sun = sampleSoftRockShadow(vWorld, normalize(vNormal));
  vec3 color = lightSurface(rock.albedo, rock.normal, sun, rock.occlusion, vWorld.xz)
    + getRockFill(rock.albedo, rock.normal, sun, rock.occlusion)
    + getRockSpecular(rock.normal, rock.roughness, sun) * rock.albedo;
  color *= getRockPlaneContrast(rock, sun);
  fragColor = vec4(finishSurface(applyFogOfWar(color, vExtra.y, vWorld.xz), vWorld), 1.0);
}
`;

const DEPTH_FRAGMENT_GLSL = `
precision highp float;
in vec3 vWorld;
in vec4 vExtra;
out vec4 fragColor;
${COMMON_UNIFORMS_GLSL}
${NOISE_GLSL}
${PROP_FOG_GLSL}
void main() {
  if (isHiddenByFog(vExtra.y, vWorld.xz)) discard;
  fragColor = vec4(1.0);
}
`;

/**
 * The index buffer of a rock mesh, room for its largest level: a level is copied into it (applyLevel), and a cliff
 * skirt's lite set can be the larger one (a ramp's rock retaining wall the detailed set mostly culls).
 */
const createIndexBuffer = ({ indices, liteIndices, lodIndices }: RockMeshData) => {
  const buffer = new Uint32Array(Math.max(indices.length, liteIndices?.length ?? 0, lodIndices?.length ?? 0));
  buffer.set(indices);
  return buffer;
};

export const toRockGeometry = (data: RockMeshData) => {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(data.positions, 3));
  geometry.setAttribute("normal", new BufferAttribute(data.normals, 3));
  geometry.setAttribute("rockMask", new BufferAttribute(data.mask, 4, true));
  geometry.setAttribute("rockExtra", new BufferAttribute(data.extra, 4, true));
  geometry.setIndex(new BufferAttribute(createIndexBuffer(data), 1));
  geometry.setDrawRange(0, data.indices.length);
  geometry.computeBoundingSphere();
  return geometry;
};

const createRepeat = (pixels: Uint8Array, texture: PaintedTexture) => {
  const result = createAtlasTexture(pixels, texture.width, texture.height);
  result.wrapS = RepeatWrapping;
  result.wrapT = RepeatWrapping;
  return result;
};

/** A shadow caster drawing another index set of the same vertices (the attributes are shared). */
const toCasterGeometry = (geometry: BufferGeometry, indices: Uint32Array) => {
  const caster = new BufferGeometry();
  for (const [name, attribute] of Object.entries(geometry.attributes)) caster.setAttribute(name, attribute);
  caster.setIndex(new BufferAttribute(indices, 1));
  caster.boundingSphere = geometry.boundingSphere;
  return caster;
};

/** Near and far index sets of a rock mesh: the lite rock preset draws a mesh's lite set at every distance. */
const pickLevels = (data: RockMeshData, detail: boolean) => {
  if (!detail && data.liteIndices) return { far: data.liteIndices, near: data.liteIndices };
  return { far: data.lodIndices, near: data.indices };
};

/** The landform normals the rock's broad planes follow (uMacroNormals). */
export const createMacroNormalTexture = (world: WorldData) => {
  const { height, pixels, width } = createMacroNormalPixels(world);
  return createAtlasTexture(pixels, width, height);
};

/** After a map edit: the landform normals from the edited heights. */
export const refreshMacroNormalTexture = (texture: DataTexture, world: WorldData) => {
  (texture.image.data as Uint8Array).set(createMacroNormalPixels(world).pixels);
  texture.needsUpdate = true;
};

/** Scenes without a world: the rock keeps its own normals. */
const noMacroNormals = createAtlasTexture(NO_MACRO_NORMAL_PIXELS, 1, 1);

/** Photo rock of the layer: the ground's albedo array (crown tiles), the KTX2 library and the island's material. */
interface RockPhotoOptions {
  groundAlbedo: Texture;
  /** Photo material of the island's boulders and loose stones (resolveIslandRockType); unset: the sculpted rock. */
  islandRock?: RockType;
  library: RockPhotoLibrary;
}

/** Island boulders and loose stones: every rock mesh without its own material except the ore-bearing mine stones. */
const isIslandStoneMesh = ({ group, rockMaterial }: IslandRockMesh) => !rockMaterial && group !== "mine";

/**
 * The island's sculpted rock layer: one mesh per terrain chunk plus its sun shadow caster;
 * without `detail` (QualityPreset.rockDetail) the lite rock shader. Formations and cliff skirts draw with their
 * own photo material, the island's boulders and loose stones with the island's (`setIslandRockType`).
 */
export const createThreeRocks = (
  { chunks, count }: IslandRocks,
  uniforms: Record<string, IUniform>,
  texture: PaintedTexture,
  detail: boolean,
  photos?: RockPhotoOptions
) => {
  const rockUniforms = {
    uMacroNormals: { value: noMacroNormals },
    uRockPropTint: { value: new Vector3(1, 1, 1) },
    ...uniforms,
    uRockNormal: { value: createRepeat(texture.normal, texture) },
    uRockTexture: { value: createRepeat(texture.color, texture) }
  };
  const material = new RawShaderMaterial({
    defines: detail ? {} : { ROCK_LITE: "" },
    fragmentShader: FRAGMENT_GLSL,
    glslVersion: GLSL3,
    uniforms: rockUniforms,
    vertexShader: VERTEX_GLSL
  });
  const depth = new RawShaderMaterial({
    fragmentShader: DEPTH_FRAGMENT_GLSL,
    glslVersion: GLSL3,
    uniforms: rockUniforms,
    vertexShader: VERTEX_GLSL
  });
  /**
   * Cliff skirts cast with their faces turned from the sun: a wall's sunlit face drawn into the map made the soft
   * shadow's blocker search darken a detached line on the lit ground in front of its foot (owner 2026-12-02).
   */
  const skirtDepth = new RawShaderMaterial({
    fragmentShader: DEPTH_FRAGMENT_GLSL,
    glslVersion: GLSL3,
    side: BackSide,
    uniforms: rockUniforms,
    vertexShader: VERTEX_GLSL
  });
  const group = new Group();
  const casters = new Group();
  /** Rubble and pebbles in their own groups: hidden when zoomed out (distance LOD). */
  const smallRocks = new Group();
  const smallCasters = new Group();
  group.add(smallRocks);
  casters.add(smallCasters);
  /** Main and caster mesh by chunk and stone group (the map editor replaces them). */
  const registry = createRockMeshRegistry<Mesh>((mesh) => {
    islandStones.delete(mesh);
    mesh.removeFromParent();
    mesh.geometry.dispose();
  });
  /** Island boulder and loose stone meshes: they follow the island's photo rock material. */
  const islandStones = new Set<Mesh>();
  let islandRock = photos?.islandRock;
  /** Respawning quarry boulders grow in with the meadow stones' material. */
  const growthMaterials = { depth, main: material };
  const levels = new Map<BufferGeometry, {
    applied?: "coarse" | "full"; caster: Mesh; full: Uint32Array; coarse: Uint32Array; mesh: Mesh;
  }>();
  let coarse = false;
  const applyLevel = (geometry: BufferGeometry, indices: Uint32Array) => {
    const index = geometry.getIndex()!;
    (index.array as Uint32Array).set(indices);
    index.needsUpdate = true;
    geometry.setDrawRange(0, indices.length);
    // An empty level (a skirt simplified away at distance) is hidden: WebGPU warns on a zero-count draw.
    const level = levels.get(geometry);
    if (!level) return;
    level.mesh.visible = indices.length > 0;
    // a caster drawing the same index set (not a skirt's own lite set) hides with it
    if (level.caster.geometry === geometry) level.caster.visible = level.mesh.visible;
  };
  let triangles = 0;
  /** One photo material per rock material id (formations of the same material share it). */
  const photoMaterials = new Map<string, RawShaderMaterial>();
  const photoMaterialOf = (id: string, textures: RockPhotoTextures) => {
    const existing = photoMaterials.get(id);
    if (existing) return existing;
    const photo = new RawShaderMaterial({
      defines: { ...material.defines, ROCK_PHOTO: "" },
      fragmentShader: FRAGMENT_GLSL,
      glslVersion: GLSL3,
      uniforms: {
        ...rockUniforms, uGroundAlbedo: { value: photos?.groundAlbedo }, uPhotoAlbedo: { value: textures.albedo },
        uPhotoScale: { value: textures.scale },
        uPhotoSurface: { value: textures.surface }
      },
      vertexShader: VERTEX_GLSL
    });
    photo.userData.rockPhotoMaterial = id;
    photoMaterials.set(id, photo);
    return photo;
  };
  /**
   * Photo meshes draw with the sculpted rock until their photo textures arrive, then swap (only to the material
   * last asked for: the island's material can change while a load is pending).
   */
  const applyPhotoMaterial = (mesh: Mesh, id: RockType, library: RockPhotoLibrary) => {
    mesh.userData.rockPhoto = id;
    void library.load(id).then((textures) => {
      if (mesh.parent && mesh.userData.rockPhoto === id) mesh.material = photoMaterialOf(id, textures);
    });
  };
  /** The island's boulders and loose stones (and the stones growing back) take another photo rock material. */
  const setIslandRockType = (id: RockType) => {
    islandRock = id;
    if (!photos) return;
    islandStones.forEach((mesh) => applyPhotoMaterial(mesh, id, photos.library));
    void photos.library.load(id).then((textures) => {
      if (islandRock === id) growthMaterials.main = photoMaterialOf(id, textures);
    });
  };
  const addMesh = (mesh: IslandRockMesh) => {
    const { chunk, data, group: stones, rockMaterial, small } = mesh;
    if (data.indices.length === 0) return;
    const geometry = toRockGeometry(data);
    const main = new Mesh(geometry, material);
    if (isIslandStoneMesh(mesh)) islandStones.add(main);
    const photo = rockMaterial ?? (isIslandStoneMesh(mesh) ? islandRock : undefined);
    if (photo && photos) applyPhotoMaterial(main, photo, photos.library);
    // Cliff skirts cast from their lite set (shadow casters use the lower LOD, plan 3.5).
    const caster = data.liteIndices?.length ? new Mesh(toCasterGeometry(geometry, data.liteIndices), skirtDepth)
      : new Mesh(geometry, depth);
    // World-space chunk geometry: no matrix to compose each frame. Rubble shadows are below a far
    // cascade texel, so only the detailed cascades and the single map draw them (R08).
    caster.matrixAutoUpdate = false;
    if (small) caster.layers.set(SHADOW_NEAR_CASTER_LAYER);
    const { far, near } = pickLevels(data, detail);
    if (far) {
      levels.set(geometry, { applied: coarse ? "coarse" : "full", caster, full: near, coarse: far, mesh: main });
      geometry.addEventListener("dispose", () => levels.delete(geometry));
      if (coarse || near !== data.indices) applyLevel(geometry, coarse ? far : near);
    }
    (small ? smallRocks : group).add(main);
    (small ? smallCasters : casters).add(caster);
    triangles += data.triangles;
    registry.add(chunk, stones, main);
    registry.add(chunk, stones, caster);
  };
  if (islandRock) setIslandRockType(islandRock);
  chunks.forEach((mesh) => addMesh(mesh));
  const growth = createThreeRockGrowth({ casters, group }, growthMaterials, toRockGeometry);
  const replaceStones = (stones: StoneGroup, ids: number[], meshes: IslandRockMesh[]) => {
    registry.remove(ids, stones);
    meshes.forEach((mesh) => addMesh(mesh));
  };
  const replaceRockChunks = (ids: number[], meshes: IslandRockMesh[]) => {
    registry.remove(ids);
    meshes.forEach((mesh) => addMesh(mesh));
  };
  const updateLod = (
    zoom: number,
    isIsoView: boolean,
    eye?: { x: number; z: number },
    distance = 55
  ) => {
    if (isIsoView) {
      const next = zoom < (coarse ? .72 : .58);
      if (next === coarse) return;
      coarse = next;
      levels.forEach((level, geometry) => {
        const applied = coarse ? "coarse" : "full";
        if (level.applied === applied) return;
        applyLevel(geometry, coarse ? level.coarse : level.full);
        level.applied = applied;
      });
      return;
    }
    if (!eye) {
      levels.forEach((level, geometry) => {
        if (level.applied === "full") return;
        applyLevel(geometry, level.full);
        level.applied = "full";
      });
      return;
    }
    levels.forEach((level, geometry) => {
      const sphere = level.mesh.geometry.boundingSphere;
      const far = sphere
        ? Math.max(0, Math.hypot(sphere.center.x - eye.x, sphere.center.z - eye.z) - sphere.radius) > distance
        : false;
      const applied = far ? "coarse" : "full";
      if (level.applied === applied) return;
      applyLevel(geometry, far ? level.coarse : level.full);
      level.applied = applied;
    });
  };
  /**
   * The same rock material recoloured (stone material deposits: boulder clusters per material).
   * `detail` appends close-up mineral structure after the flat tint (see stone-material-detail.ts);
   * `family` names that stone so the WebGPU TSL port can append the same detail.
   */
  const createTintedMaterial = (tint: readonly [number, number, number], detail = "",
    family?: string) => {
    const tinted = new RawShaderMaterial({
      defines: { ...material.defines, STONE_TINT: "" },
      fragmentShader: detail ? FRAGMENT_GLSL.replace(STONE_DETAIL_MARKER, () => detail) : FRAGMENT_GLSL,
      glslVersion: GLSL3,
      uniforms: { ...rockUniforms, uStoneTint: { value: new Color(...tint) } },
      vertexShader: VERTEX_GLSL
    });
    if (family !== undefined) tinted.userData.rockDepositFamily = family;
    return tinted;
  };
  const setSmallRocksVisible = (visible: boolean) => {
    smallRocks.visible = visible;
    smallCasters.visible = visible;
  };
  return {
    casters,
    count,
    createTintedMaterial,
    group,
    growStones: growth.grow,
    replaceRockChunks,
    replaceStones,
    setIslandRockType,
    setSmallRocksVisible,
    triangles,
    updateGrowth: growth.update,
    updateLod
  };
};
