import { inflateMapPayload, splitMapHeader } from "../../../../../island-of-settlers-shared/src/map-file";
import { decodeHeaderScript } from "../../../../../island-of-settlers-shared/src/script/codec";
import { assignAuthoredObjectIds } from "../authored-object-ids";
import { type DerivedWorld, deriveWorldLayers } from "../derived-world";
import type { TerrainEditState } from "../editing/terrain/terrain-edit-state";
import type { MapContent } from "../map-content";
import type { MapScenario } from "../map-scenario";
import { decodePropPositionTicks, decodePropRotationTicks, decodePropScaleTicks, propPhase } from "../prop-quantum";
import { refreshFormationLayers } from "../rock-formation-road-clearance";
import { assignTilePolicies } from "../tile-buildable";
import type { PropSet, WorldData } from "../world-data";
import type { WorldRuntime } from "../world-runtime";
import { fromBytePlanes } from "./map-bytes";
import {
  checkMapPrefix,
  MAP_DAMAGED,
  MapFileError,
  type MapHeader,
  type MapMeta,
  type MapSaveProfile,
  type PlacedAnimal
} from "./map-format";
import {
  getLayerLength,
  type LayerArray,
  type LayerShape,
  MAP_LAYERS,
  toLayerArray,
  TYPE_BYTES} from "./map-layers";
import { applyResiduals, baseLayerName, hasResidualRule, isResidualName, residualName } from "./map-prediction";
import { readSavedTerrain, TERRAIN_LAYERS } from "./map-terrain";
import { checkMapContent, checkMapHeader } from "./map-validation";

/**
 * A loaded map: the world as saved (normals and fog made again), what the editor placed and its
 * terrain stamps (null when the map has none, e.g. a version 1 file).
 */
export interface LoadedMap {
  animals: PlacedAnimal[];
  meta: MapMeta;
  /** `map` for a content file (also older files without a profile), `game` for a save snapshot. */
  profile?: MapSaveProfile;
  terrain: TerrainEditState | null;
  world: WorldData;
}

/** Every layer a file may hold: the world's, then the editor's terrain layers. */
const STORED_LAYERS: readonly LayerShape[] = [...MAP_LAYERS, ...TERRAIN_LAYERS];

const QUANTISED_PROP_DECODERS: Record<string, (ticks: number) => number> = {
  "props.x": decodePropPositionTicks,
  "props.z": decodePropPositionTicks,
  "props.rotation": decodePropRotationTicks,
  "props.scale": decodePropScaleTicks
};

/** The layer a chunk holds: a plain layer, or a residual of a predicted layer (map format 3). */
const findChunkLayer = (chunkName: string) => {
  if (isResidualName(chunkName) && !hasResidualRule(baseLayerName(chunkName))) return undefined;
  return STORED_LAYERS.find(({ name }) => name === baseLayerName(chunkName));
};

/** The header checked field by field, its script decoded (structure, hash, flag) and frozen. */
const checkHeaderWithScript = (header: unknown) => {
  const checked = checkMapHeader(header);
  const script = decodeHeaderScript(checked as unknown as Record<string, unknown>);
  if (script) checked.script = script.script;
  return checked;
};

/** The checked JSON header and where the chunks start. */
const readHeader = (payload: Uint8Array) => {
  const { header, offset } = splitMapHeader(payload);
  try {
    return { header: checkHeaderWithScript(header), offset };
  } catch (error) {
    if (error instanceof MapFileError) throw error;
    throw new MapFileError(MAP_DAMAGED);
  }
};

/** Whether the layer is present, plain or as a residual chunk. */
const isStored = (layers: Map<string, LayerArray>, name: string) =>
  layers.has(name) || layers.has(residualName(name));

/** Every layer of the chunk table, checked against the layer list and the map size. */
const readLayers = (payload: Uint8Array, header: MapHeader, start: number) => {
  const layers = new Map<string, LayerArray>();
  let offset = start;
  for (const chunk of header.chunks) {
    const spec = findChunkLayer(chunk.name);
    if (!spec || !(spec.acceptedTypes ?? [spec.type]).includes(chunk.type) || isStored(layers, spec.name)) {
      throw new MapFileError(`${MAP_DAMAGED} (layer ${chunk.name})`);
    }
    const byteLength = getLayerLength(spec, header) * TYPE_BYTES[chunk.type];
    if (chunk.length !== getLayerLength(spec, header) || offset + byteLength > payload.length) {
      throw new MapFileError(`${MAP_DAMAGED} (layer ${chunk.name} size)`);
    }
    const planes = payload.subarray(offset, offset + byteLength);
    layers.set(chunk.name, toLayerArray(chunk.type, fromBytePlanes(planes, TYPE_BYTES[chunk.type])));
    offset += byteLength;
  }
  if (offset !== payload.length) throw new MapFileError(MAP_DAMAGED);
  // Quantised prop layers are decoded into the ordinary float PropSet the rest of the app reads.
  for (const [name, decode] of Object.entries(QUANTISED_PROP_DECODERS)) {
    const array = layers.get(name);
    if (array instanceof Uint16Array) layers.set(name, Float32Array.from(array, decode));
  }
  const missing = MAP_LAYERS.find((spec) => !spec.optional && !isStored(layers, spec.name));
  if (missing) throw new MapFileError(`${MAP_DAMAGED} (no ${missing.name})`);
  applyResiduals(layers);
  return layers;
};

const createLayerReader = (layers: Map<string, LayerArray>) => ({
  f32: (name: string) => layers.get(name) as Float32Array,
  u16: (name: string) => layers.get(name) as Uint16Array,
  u8: (name: string) => layers.get(name) as Uint8Array
});

type LayerReader = ReturnType<typeof createLayerReader>;

const assembleProps = (take: LayerReader, count: number, seed: number, hasPhase: boolean): PropSet => ({
  count,
  form: take.u8("props.form"),
  phase: hasPhase ? take.f32("props.phase") : Float32Array.from({ length: count }, (_, id) => propPhase(seed, id)),
  rotation: take.f32("props.rotation"),
  scale: take.f32("props.scale"),
  types: take.u8("props.types"),
  x: take.f32("props.x"),
  y: take.f32("props.y"),
  z: take.f32("props.z")
});

/** The retired scenario decoration/counter fields are map-level data now; never carry them into a read world. */
const dropRetiredScenarioFields = (scenario: MapScenario) => {
  const retired = scenario as MapScenario & { decorations?: unknown; nextObjectId?: unknown };
  delete retired.decorations;
  delete retired.nextObjectId;
  return scenario;
};

/**
 * The world of the header and layers. Composition follows ownership: authored content, derived
 * projections (normals and start fog rebuilt here, never read from the file) and runtime/player
 * state. The arrays are spread into the flat live world, so no wrapper or copy is introduced.
 */
const assembleWorld = (header: MapHeader, layers: Map<string, LayerArray>): WorldData => {
  const take = createLayerReader(layers);
  const { cellsX, cellsZ, propCount, seed } = header;
  const contentHeader = header.content;
  const { start } = contentHeader;
  const heights = take.f32("heights");
  const sector = take.u16("sector");
  const derivedLoad = deriveWorldLayers({ cellsX, cellsZ, heights, sector, start });
  const scenario = contentHeader.scenario && dropRetiredScenarioFields(structuredClone(contentHeader.scenario));
  const content: MapContent = {
    restoreBaselineName: contentHeader.restoreBaselineName,
    colonyResourceTier: contentHeader.colonyResourceTier,
    generationProvenance: contentHeader.generationProvenance && structuredClone(contentHeader.generationProvenance),
    colonyStoneDeposits: contentHeader.colonyStoneDeposits && structuredClone(contentHeader.colonyStoneDeposits),
    restoreBaselineHeights: layers.has("restoreBaselineHeights") ? take.f32("restoreBaselineHeights") : undefined,
    restoreBaselineWater: layers.has("restoreBaselineWater") ? take.f32("restoreBaselineWater") : undefined,
    restoreBaselineLake: layers.has("restoreBaselineLake") ? take.u8("restoreBaselineLake") : undefined,
    authoredRivers: contentHeader.authoredRivers && structuredClone(contentHeader.authoredRivers),
    generatedRivers: contentHeader.generatedRivers && structuredClone(contentHeader.generatedRivers),
    generatedFeatureIdentities: contentHeader.generatedFeatureIdentities &&
      structuredClone(contentHeader.generatedFeatureIdentities),
    authoredDecorations: contentHeader.authoredDecorations && structuredClone(contentHeader.authoredDecorations),
    rockFormations: contentHeader.rockFormations && structuredClone(contentHeader.rockFormations),
    rockMaterialDefault: contentHeader.rockMaterialDefault,
    ramps: contentHeader.ramps && structuredClone(contentHeader.ramps),
    nextAuthoredObjectId: contentHeader.nextAuthoredObjectId,
    environmentDefaults: contentHeader.environmentDefaults && { ...contentHeader.environmentDefaults },
    groundPalette: contentHeader.groundPalette && { ...contentHeader.groundPalette },
    script: header.script,
    authoredTreeAges: contentHeader.authoredTreeAges && { ...contentHeader.authoredTreeAges },
    audioAssets: contentHeader.audioAssets?.map(asset => ({ ...asset })),
    playableIslands: contentHeader.playableIslands,
    cellsX,
    cellsZ,
    coastDistance: take.f32("coastDistance"),
    flow: take.f32("flow"),
    heights,
    lakeWater: layers.has("lakeWater") ? take.u8("lakeWater") : undefined,
    groundVariants: layers.has("groundVariants") ? take.u8("groundVariants") : undefined,
    coverPaint: layers.has("coverPaint") ? take.u8("coverPaint") : undefined,
    coverDensity: layers.has("coverDensity") ? take.u8("coverDensity") : undefined,
    tileOverride: layers.has("tileOverride") ? take.u8("tileOverride") : undefined,
    cliffLift: layers.has("cliffLift") ? take.f32("cliffLift") : undefined,
    cliffWall: layers.has("cliffWall") ? take.u8("cliffWall") : undefined,
    cliffStyle: layers.has("cliffStyle") ? take.u8("cliffStyle") : undefined,
    rampDelta: layers.has("rampDelta") ? take.f32("rampDelta") : undefined,
    rampCell: layers.has("rampCell") ? take.u8("rampCell") : undefined,
    rampFill: layers.has("rampFill") ? take.u8("rampFill") : undefined,
    mineZone: take.u16("mineZone"),
    mineZones: contentHeader.mineZones,
    moisture: take.u8("moisture"),
    oreAmount: take.u8("oreAmount"),
    props: assembleProps(take, propCount, seed, layers.has("props.phase")),
    riverDistance: take.f32("riverDistance"),
    seaLevel: contentHeader.seaLevel,
    seed,
    splat: take.u8("splat"),
    start: { x: start.x, z: start.z },
    sun: contentHeader.sun,
    themeWeights: take.u8("themeWeights"),
    waterDepth: take.f32("waterDepth"),
    waterSurface: take.f32("waterSurface"),
    waterfalls: contentHeader.waterfalls,
    wetRock: take.u8("wetRock")
  };
  const derived: DerivedWorld = {
    ambientOcclusion: take.u8("ambientOcclusion"),
    blocking: take.u8("blocking"),
    buildCap: take.u8("buildCap"),
    buildClass: take.u8("buildClass"),
    heightLevels: take.u8("heightLevels"),
    normals: derivedLoad.normals,
    sector,
    slopeClass: take.u8("slopeClass"),
    sunShadow: take.u8("sunShadow"),
    walkCost: take.u8("walkCost")
  };
  const runtime: WorldRuntime = {
    fog: derivedLoad.fog,
    expeditionKind: contentHeader.colonyResourceTier !== undefined ? "colony" : undefined,
    // Player-produced world layers exist only in a game save's world snapshot (profile `game`).
    clearedStoneGround: layers.has("clearedStoneGround") ? take.u8("clearedStoneGround") : undefined,
    roadGradeBase: layers.has("roadGradeBase") ? take.f32("roadGradeBase") : undefined,
    roadGradeApplied: layers.has("roadGradeApplied") ? take.f32("roadGradeApplied") : undefined
  };
  const world: WorldData = { ...content, ...derived, ...runtime, scenario };
  assignAuthoredObjectIds(world);
  // Derived from the saved splat; deliberately not a map layer.
  assignTilePolicies(world);
  // Derived from the authored formations; blocking (a saved layer) already contains the footprint.
  refreshFormationLayers(world);
  return world;
};

/**
 * Reads a map file (map-writer.ts): checks the magic, version, header and every layer's size,
 * so a foreign, newer or damaged file throws a MapFileError with a message for the player.
 */
export const readMapFile = async (bytes: Uint8Array): Promise<LoadedMap> => {
  checkMapPrefix(bytes);
  const payload = await inflateMapPayload(bytes);
  const { header, offset } = readHeader(payload);
  const layers = readLayers(payload, header, offset);
  checkMapContent(layers, header);
  const { contentCatalogVersion, name, provenance, savedAt, source } = header;
  const authoredWith = contentCatalogVersion === undefined ? {} : { contentCatalogVersion };
  return {
    animals: header.content.animals,
    meta: { ...authoredWith, name, provenance: provenance && { ...provenance }, savedAt, source },
    profile: header.profile ?? "map",
    terrain: readSavedTerrain(header, layers),
    world: assembleWorld(header, layers)
  };
};
