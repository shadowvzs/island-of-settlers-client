import type { IUniform } from "three";
import {
  asin, atan, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, cos, Discard, float, floor,
  fract, Fn, int, ivec2, max, min, mix, mod, normalize, sin, texture, textureLoad, varying, vec2, vec3, vec4
} from "three/tsl";
import { DataTexture, type Material, MeshBasicNodeMaterial, RGBAFormat, type Texture } from "three/webgpu";

import {
  TREE_VIEW_AZIMUTHS, TREE_VIEW_ELEVATIONS, TREE_VIEW_MARGIN
} from "../../../render-common/baker/tree-view-layout";
import { createFaunaScene, type FaunaScene } from "./flyer-common";
import { createSeasonSprite } from "./prop-season";
import { createPropLight } from "./prop-surface";
import { createWinterNodes } from "./prop-winter";
import { sunShadowAt } from "./sun-shadow";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { bindScalar, bindVector, syncUniformBindings } from "./uniform-bindings";
import { createWindNodes } from "./wind";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

const AZIMUTH_STEP = Math.PI * 2 / TREE_VIEW_AZIMUTHS;
const ELEVATION_STEP = TREE_VIEW_ELEVATIONS[1]! - TREE_VIEW_ELEVATIONS[0]!;
const LAST_ROW = TREE_VIEW_ELEVATIONS.length - 1;
/** The bake's alpha cutoff: a thin frond that one of two blended views covers stays. */
const COVERAGE_CUT = 0.5;
/** Every chunk visible while the game has not bound its mask yet. */
const OPEN_MASK = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, RGBAFormat);
OPEN_MASK.needsUpdate = true;

/** TREE-VIEWS: the possessed far-tree material is a RawShaderMaterial tagged for the presenter. */
export const isTreeViewMaterial = (material: Material) =>
  (material as { userData?: { wgTreeViews?: boolean } }).userData?.wgTreeViews === true;

/** ROTATE_Y_GLSL of the tree views (its own sign convention). */
const rotateY = (value: TslNode, angle: TslNode): TslNode => {
  const c = cos(angle);
  const s = sin(angle);
  return vec3((c as TslNode).mul(value.x).add((s as TslNode).mul(value.z)), value.y,
    (s as TslNode).negate().mul(value.x).add((c as TslNode).mul(value.z))) as TslNode;
};

/** The view basis of one baked frame (azimuth, elevation). */
const viewBasis = (azimuth: TslNode, elevation: TslNode) => ({
  right: vec3(cos(azimuth), 0, sin(azimuth).negate()) as TslNode,
  up: vec3((sin(elevation) as TslNode).negate().mul(sin(azimuth)), cos(elevation),
    (sin(elevation) as TslNode).negate().mul(cos(azimuth))) as TslNode
});

/** The vertical extent of the tree seen at an elevation (VERTEX `viewRange`). */
const viewRange = (bounds: TslNode, elevation: TslNode): TslNode => {
  const c = cos(elevation);
  const s = sin(elevation);
  return vec2(bounds.y.mul(c).sub(bounds.x.mul(s)), bounds.z.mul(c).add(bounds.x.mul(s))) as TslNode;
};

/** Position inside a baked frame (0..1) of a mesh-space point (VERTEX `frameLocal`). */
const frameLocal = (bounds: TslNode, point: TslNode, column: TslNode, row: TslNode): TslNode => {
  const elevation = row.mul(ELEVATION_STEP) as TslNode;
  const basis = viewBasis(column.mul(AZIMUTH_STEP), elevation);
  const range = viewRange(bounds, elevation);
  return vec2(point.dot(basis.right).add(bounds.x).div(bounds.x.mul(2)),
    point.dot(basis.up).sub(range.x).div(range.y.sub(range.x))) as TslNode;
};

/** The vertex stage: the card turned to the eye, its frame blend weights and atlas bases, wind lean. */
const createTreeViewVertex = (uniforms: Record<string, IUniform>, fauna: FaunaScene, elevationBlend: boolean,
  bare: (anchor: TslNode, transform: TslNode) => TslNode) => {
  const corner = attribute("corner", "vec2") as TslNode;
  const anchor = attribute("anchor", "vec3") as TslNode;
  const transform = attribute("transform", "vec4") as TslNode;
  const block = attribute("block", "vec4") as TslNode;
  const bounds = attribute("bounds", "vec4") as TslNode;
  const params = attribute("params", "vec4") as TslNode;
  const scale = transform.y as TslNode;
  const heightScale = scale.mul(transform.z) as TslNode;
  const centre = anchor.add(vec3(0, bounds.y.add(bounds.z).mul(0.5).mul(heightScale), 0)) as TslNode;
  const toEye = rotateY(normalize(cameraPosition.sub(centre)), transform.x.negate()) as TslNode;
  const azimuth = atan(toEye.x, toEye.z) as TslNode;
  const elevation = asin(clamp(toEye.y, 0, 1)) as TslNode;
  const basis = viewBasis(azimuth, elevation);
  const range = viewRange(bounds, elevation);
  const quad = vec2(mix(bounds.x.negate(), bounds.x, corner.x), mix(range.x, range.y, corner.y)) as TslNode;
  const point = basis.right.mul(quad.x).add(basis.up.mul(quad.y)) as TslNode;
  const column = mod(azimuth.div(AZIMUTH_STEP).add(TREE_VIEW_AZIMUTHS), TREE_VIEW_AZIMUTHS) as TslNode;
  const column0 = floor(column) as TslNode;
  const column1 = mod(column0.add(1), TREE_VIEW_AZIMUTHS) as TslNode;
  const row = clamp(elevation.div(ELEVATION_STEP), 0, LAST_ROW) as TslNode;
  const row0 = (elevationBlend ? floor(row) : floor(row.add(0.5))) as TslNode;
  const row1 = (elevationBlend ? min(row0.add(1), LAST_ROW) : row0) as TslNode;
  const rowBlend = (elevationBlend ? row.sub(row0) : float(0)) as TslNode;
  const columnBlend = column.sub(column0) as TslNode;
  const columnKeep = float(1).sub(columnBlend) as TslNode;
  const rowKeep = float(1).sub(rowBlend) as TslNode;
  const blendWeights = vec4(columnKeep.mul(rowKeep), columnBlend.mul(rowKeep), columnKeep.mul(rowBlend),
    columnBlend.mul(rowBlend)) as TslNode;
  const origin = bare(anchor, transform).select(attribute("bareBlock", "vec2"), block.xy) as TslNode;
  const baseAt = (columnIndex: TslNode, rowIndex: TslNode) => origin.add(vec2(columnIndex, rowIndex).mul(block.zw));
  const wind = createWindNodes(fauna.scene.valueNoise).windDisplacement(anchor.xz, transform.w, fauna.scene.time,
    bindVector(fauna.bindings, "uWind", 2), bindVector(fauna.bindings, "uWindPhase", 2)) as TslNode;
  const height = clamp(corner.y, 0, 1) as TslNode;
  const placed = anchor.add(rotateY(point.mul(vec3(scale, heightScale, scale)), transform.x)) as TslNode;
  const world = placed.add(vec3(wind.x, 0, wind.y).mul(height.mul(height).mul(scale))) as TslNode;
  const columns = floor(max(bindScalar(fauna.bindings, "uChunksX"), 1).add(0.5)) as TslNode;
  const chunk = floor(params.z.add(0.5)) as TslNode;
  const mask = textureLoad(texture(OPEN_MASK), ivec2(int(chunk.sub(floor(chunk.div(columns)).mul(columns))),
    int(floor(chunk.div(columns))))) as TslNode;
  fauna.bindings.sync.push(() => { mask.value = (uniforms.uChunkMask?.value as Texture | null) ?? OPEN_MASK; });
  const maskOn = bindScalar(fauna.bindings, "uMaskEnabled").greaterThan(0.5)
    .and(bindScalar(fauna.bindings, "uChunksX").greaterThan(0.5)) as TslNode;
  const hidden = params.w.lessThan(0.5).or(maskOn.and(mask.r.lessThan(0.5))) as TslNode;
  return {
    base01: varying(vec4(baseAt(column0, row0), baseAt(column1, row0)), "vTreeBase01") as TslNode,
    base23: varying(vec4(baseAt(column0, row1), baseAt(column1, row1)), "vTreeBase23") as TslNode,
    clip: hidden.select(vec4(2, 2, 2, 1), cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(world, 1))) as TslNode,
    frameSize: varying(block.zw, "vTreeFrameSize") as TslNode,
    local01: varying(vec4(frameLocal(bounds, point, column0, row0), frameLocal(bounds, point, column1, row0)),
      "vTreeLocal01") as TslNode,
    local23: varying(vec4(frameLocal(bounds, point, column0, row1), frameLocal(bounds, point, column1, row1)),
      "vTreeLocal23") as TslNode,
    params: varying(vec4(params.x, params.y, transform.x, mod(bounds.w, 2)), "vTreeParams") as TslNode,
    season: varying(vec2(floor(bounds.w.mul(0.5).add(0.25)), transform.w), "vTreeSeason") as TslNode,
    spot: varying(quad.mul(24), "vTreeSpot") as TslNode,
    tint: varying(attribute("tint", "vec3"), "vTreeTint") as TslNode,
    weights: varying(blendWeights, "vTreeWeights") as TslNode,
    world: varying(world, "vTreeWorld") as TslNode
  };
};

/**
 * TSL twin of the possessed far-tree cards (three-tree-views.ts, three-tree-view-shaders.ts): the
 * card turned to the eye blends the two (four with VIEW_ELEVATION_BLEND) nearest baked views,
 * keeps the dominant view's coverage, takes the winter crown, the season look and the leaf/prop
 * light, sun shadow, fog of war and the colour tail.
 */
export const createTslTreeViewMaterial = (sourceMaterial: Material): Material | null => {
  const source = sourceMaterial as { defines?: Record<string, unknown> };
  const fauna = createFaunaScene("tree-views", sourceMaterial);
  const albedoMap = fauna?.uniforms.uViewAlbedo?.value as Texture | undefined;
  const normalMap = fauna?.uniforms.uViewNormal?.value as Texture | undefined;
  if (!fauna || !albedoMap || !normalMap) return null;
  const snowMap = fauna.uniforms.uSnowMap?.value as Texture | null | undefined;
  const winter = source.defines?.WINTER !== undefined && snowMap ? createWinterNodes(snowMap, fauna.scene.valueNoise)
    : null;
  const bare = (anchor: TslNode, transform: TslNode): TslNode => winter === null ? float(0).greaterThan(1)
    : winter.snowAt(anchor.xz).mul(0.88).greaterThan(fract(transform.w.mul(0.15915494).add(0.37)));
  const elevationBlend = source.defines?.VIEW_ELEVATION_BLEND !== undefined;
  const vertex = createTreeViewVertex(fauna.uniforms, fauna, elevationBlend, bare);
  const { height, width } = albedoMap.image as { height: number; width: number };
  const margin = vec2(TREE_VIEW_MARGIN / width, TREE_VIEW_MARGIN / height) as TslNode;
  const views: Array<[TslNode, TslNode, TslNode]> = [
    [vertex.base01.xy, vertex.local01.xy, vertex.weights.x], [vertex.base01.zw, vertex.local01.zw, vertex.weights.y],
    ...(elevationBlend ? [[vertex.base23.xy, vertex.local23.xy, vertex.weights.z],
      [vertex.base23.zw, vertex.local23.zw, vertex.weights.w]] as Array<[TslNode, TslNode, TslNode]> : [])
  ];
  let albedoSum: TslNode = vec4(0);
  let normalSum: TslNode = vec4(0);
  for (const [base, local, weight] of views) {
    const inside = weight.greaterThanEqual(0.002).and(local.x.greaterThanEqual(0)).and(local.y.greaterThanEqual(0))
      .and(local.x.lessThanEqual(1)).and(local.y.lessThanEqual(1)) as TslNode;
    const uv = base.add(margin).add(local.mul(vertex.frameSize.sub(margin.mul(2)))) as TslNode;
    const albedo = texture(albedoMap, uv) as TslNode;
    const normal = texture(normalMap, uv) as TslNode;
    const coverage = inside.select(albedo.a.mul(weight), 0) as TslNode;
    albedoSum = albedoSum.add(vec4(albedo.rgb.mul(coverage), coverage));
    normalSum = normalSum.add(vec4(normal.xyz.mul(2).sub(1).mul(coverage), normal.a.mul(coverage)));
  }
  const dominant = max(max(vertex.weights.x, vertex.weights.y), max(vertex.weights.z, vertex.weights.w)) as TslNode;
  const finish = createSurfaceColorTail(fauna.bindings);
  const air = createSurfaceAir(fauna.bindings);
  const { lightLeaf, lightProp } = createPropLight({ highlight: bindScalar(fauna.bindings, "uHighlight"),
    lightSurface: fauna.scene.lighting.lightSurface, sunColor: fauna.scene.sunColor, sunDirection: fauna.scene.sun,
    viewDirection: bindVector(fauna.bindings, "uViewDirection", 3) }, fauna.backLightWeight);
  const seasonSprite = createSeasonSprite(fauna.bindings, fauna.scene.valueNoise);
  const material = new MeshBasicNodeMaterial({ side: sourceMaterial.side });
  material.name = "wg6:tree-views";
  material.vertexNode = vertex.clip;
  material.colorNode = Fn(() => {
    const summed = albedoSum.toVar() as TslNode;
    const normals = normalSum.toVar() as TslNode;
    const leafClass = normals.a.div(max(summed.a, 1e-4)) as TslNode;
    const normal = normalize(rotateY(normals.xyz, vertex.params.z)) as TslNode;
    let albedo = summed.rgb.div(max(summed.a, 1e-4)) as TslNode;
    if (winter !== null) {
      const themeWinter = winter.snowAt(vertex.world.xz) as TslNode;
      const load = source.defines?.SEASON_SNOW !== undefined
        ? winter.seasonLoadAt(vertex.world, themeWinter, bindVector(fauna.bindings, "uSeasonCover", 4)) : themeWinter;
      const kind = leafClass.greaterThan(0.75).select(vertex.params.w, 0) as TslNode;
      albedo = winter.sprite(albedo, normal, kind, themeWinter, load, vertex.spot.mul(0.2)).rgb;
    }
    const season = seasonSprite(albedo, vertex.season.x, leafClass, vertex.season.y, vertex.spot).toVar() as TslNode;
    Discard(fauna.scene.hidden(vertex.params.y, vertex.world.xz).or(summed.a.lessThan(dominant.mul(COVERAGE_CUT)))
      .or(season.a.lessThan(0.5)));
    const sunVisibility = mix(1, vertex.params.x, bindScalar(fauna.bindings, "uBakedShadowWeight"))
      .mul(sunShadowAt(fauna.uniforms, vertex.world)) as TslNode;
    const tinted = season.rgb.mul(vertex.tint) as TslNode;
    const xz = vertex.world.xz as TslNode;
    const lit = leafClass.greaterThan(0.75).select(lightLeaf(tinted, normal, sunVisibility, xz),
      lightProp(tinted, normal, sunVisibility, xz)) as TslNode;
    return vec4(finish(fauna.applyFogOfWar(lit, vertex.params.y, xz), air.toward(vertex.world)), 1);
  })();
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(fauna.bindings);
  return material;
};
