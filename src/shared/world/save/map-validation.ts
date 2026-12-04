import { checkMapAudioAssets } from "../../../../../island-of-settlers-shared/src/script/audio";
import { isFiniteNumber, isPlainObject } from "../../../../../island-of-settlers-shared/src/validation/index";
import { validAuthoredAnimals } from "../authored-animals";
import { isAuthoredObjectCounter, validAuthoredObjectIds } from "../authored-object-ids";
import { colonyResourcePair, isColonyResourceTier } from "../colony-resource-tiers";
import { MAX_CLIFF_LIFT } from "../constants";
import { isAuthoredRiverList } from "../editing/authored-rivers";
import { CLIFF_STYLES } from "../editing/cliffs/constants";
import { isGeneratedRiverList } from "../editing/generated-river-types";
import { type RiverWaterSuppression, validateRiverSuppressionBudget } from "../editing/river-water-suppression";
import { validEnvironmentDefaults } from "../environment-defaults";
import { validGeneratedFeatureIdentities } from "../generation/generated-feature-identities";
import { validGenerationProvenance } from "../generation/generation-provenance";
import { validGroundPalette } from "../ground-palette";
import { validMapDecorations } from "../map-decorations";
import { isMapScenario } from "../map-scenario";
import { validMarbleDeposits } from "../marble-deposit";
import { RAMP_CELL, RAMP_HIDDEN_WALL, validRamps } from "../ramps";
import { isRockType, validRockFormations } from "../rock-formations";
import { convertRetiredScenarioBanditSites } from "../scenario-bandit-sites";
import { getFormArchetype, getFormCompetition } from "../tree-forms";
import { PROP, PROP_REMOVED, PROP_TYPE_COUNT } from "../world-data";
import {
  MAP_DAMAGED,
  MAP_SAVE_PROFILES,
  MAP_SIDE_RANGE,
  type MapContentHeader,
  MapFileError,
  type MapHeader,
  type MapSaveProfile
} from "./map-format";
import { isWorldStateLayerName, type LayerArray } from "./map-layers";
import { validMapProvenance } from "./map-provenance";

export const hasNumbers = (value: unknown, keys: readonly string[]) =>
  isPlainObject(value) && keys.every((key) => isFiniteNumber(value[key]));

export const isListOf = (value: unknown, check: (item: unknown) => boolean) =>
  Array.isArray(value) && value.every(check);

const isSide = (value: unknown) =>
  Number.isInteger(value) &&
  (value as number) >= MAP_SIDE_RANGE.min &&
  (value as number) <= MAP_SIDE_RANGE.max;

const isChunk = (value: unknown) =>
  isPlainObject(value) &&
  typeof value.name === "string" &&
  ["f32", "u16", "u8"].includes(value.type as string) &&
  Number.isInteger(value.length);

/** The optional authored-with version: `contentCatalogVersion()` format, eight lower-case hex digits. */
const checkContentCatalogVersion = (value: unknown) => {
  if (value === undefined || (typeof value === "string" && /^[0-9a-f]{8}$/.test(value))) return;
  throw new MapFileError(`${MAP_DAMAGED} (content catalog version)`);
};

const ENVELOPE_SCALARS: [string, (value: unknown) => boolean][] = [
  ["name", (value) => typeof value === "string"],
  ["source", (value) => typeof value === "string"],
  ["savedAt", isFiniteNumber],
  ["cellsX", isSide],
  ["cellsZ", isSide],
  ["propCount", (value) => Number.isInteger(value) && (value as number) >= 0]
];

const CONTENT_FIELD_CHECKS: [string, (value: unknown) => boolean][] = [
  ["seaLevel", isFiniteNumber],
  ["start", (value) => hasNumbers(value, ["x", "z"])],
  ["sun", (value) => hasNumbers(value, ["azimuthX", "azimuthZ", "elevation"])],
  ["animals", (value) => isListOf(value, (item) => hasNumbers(item, ["species", "x", "z"]))],
  ["mineZones", (value) => isListOf(value, (item) => hasNumbers(item, ["id", "ore"]))],
  ["waterfalls", (value) => isListOf(value, (item) => hasNumbers(item, ["x", "z"]))]
];

/** Header keys a map must never carry: they belong to a game save's progress/runtime state. */
const PLAYER_STATE_HEADER_KEYS: readonly string[] = [
  "buildRevision", "clearedStoneGround", "exploredRevision", "fog", "fogDisplayDisabled", "fogRevision",
  "permanentFog", "roadGradeApplied", "roadGradeBase", "settlementGroundClearance",
  "settlementRoadTerrainPrepared", "shoreShellMoves", "surveyedBeforeReveal", "terrainRevision"
];

const checkProfile = (value: unknown): MapSaveProfile | undefined => {
  if (value === undefined) return undefined;
  if (!MAP_SAVE_PROFILES.includes(value as MapSaveProfile))
    throw new MapFileError(`${MAP_DAMAGED} (profile)`);
  return value as MapSaveProfile;
};

/**
 * The content section of the header. Older files (and the API's header readers) keep these fields
 * at the top level; the reader normalizes both layouts into `MapHeader.content`.
 */
const contentOf = (header: Record<string, unknown>): Record<string, unknown> => {
  if (header.content === undefined) return header;
  if (!isPlainObject(header.content)) throw new MapFileError(`${MAP_DAMAGED} (content)`);
  return header.content;
};

const rejectPlayerStateInMap = (
  header: Record<string, unknown>, content: Record<string, unknown>, profile: MapSaveProfile | undefined
) => {
  if (profile !== "map") return;
  if (PLAYER_STATE_HEADER_KEYS.some(key => key in header || key in content))
    throw new MapFileError(`${MAP_DAMAGED} (player state in a map)`);
  const chunks = header.chunks as { name: string }[];
  if (chunks.some(chunk => isWorldStateLayerName(chunk.name)))
    throw new MapFileError(`${MAP_DAMAGED} (player world layers in a map)`);
};

/** The parsed header, checked field by field (a damaged or foreign header throws). */
export const checkMapHeader = (header: unknown): MapHeader => {
  if (!isPlainObject(header)) throw new MapFileError(MAP_DAMAGED);
  for (const [key, check] of ENVELOPE_SCALARS) {
    if (!check(header[key])) throw new MapFileError(`${MAP_DAMAGED} (${key})`);
  }
  if (!isFiniteNumber(header.seed)) throw new MapFileError(`${MAP_DAMAGED} (seed)`);
  if (!isListOf(header.chunks, isChunk)) throw new MapFileError(`${MAP_DAMAGED} (chunks)`);
  const profile = checkProfile(header.profile);
  const content = contentOf(header);
  rejectPlayerStateInMap(header, content, profile);

  if (content.restoreBaselineName !== undefined &&
    (typeof content.restoreBaselineName !== "string" || !content.restoreBaselineName.trim() ||
      content.restoreBaselineName.length > 80))
    throw new MapFileError(`${MAP_DAMAGED} (restoreBaselineName)`);
  if (content.environmentDefaults !== undefined && !validEnvironmentDefaults(content.environmentDefaults))
    throw new MapFileError(`${MAP_DAMAGED} (environmentDefaults)`);
  if (content.groundPalette !== undefined && !validGroundPalette(content.groundPalette))
    throw new MapFileError(`${MAP_DAMAGED} (groundPalette)`);
  for (const [key, check] of CONTENT_FIELD_CHECKS) {
    if (!check(content[key])) throw new MapFileError(`${MAP_DAMAGED} (${key})`);
  }
  if (content.authoredRivers !== undefined &&
    !isAuthoredRiverList(content.authoredRivers, header.cellsX as number, header.cellsZ as number))
    throw new MapFileError(`${MAP_DAMAGED} (authoredRivers)`);
  if (content.generatedRivers !== undefined &&
    !isGeneratedRiverList(content.generatedRivers, header.cellsX as number, header.cellsZ as number))
    throw new MapFileError(`${MAP_DAMAGED} (generatedRivers)`);
  try {
    validateRiverSuppressionBudget([...(content.authoredRivers as RiverWaterSuppression[] ?? []),
      ...(content.generatedRivers as RiverWaterSuppression[] ?? [])],
      ((header.cellsX as number) + 1) * ((header.cellsZ as number) + 1));
  } catch { throw new MapFileError(`${MAP_DAMAGED} (river water-erasure budget)`); }
  if (content.generatedFeatureIdentities !== undefined && !validGeneratedFeatureIdentities(
    content.generatedFeatureIdentities, { cellsX: header.cellsX as number, cellsZ: header.cellsZ as number }))
    throw new MapFileError(`${MAP_DAMAGED} (generatedFeatureIdentities)`);
  if (!validAuthoredAnimals(content.animals, header.cellsX as number, header.cellsZ as number))
    throw new MapFileError(`${MAP_DAMAGED} (animal species, age, position or population)`);
  convertRetiredScenarioBanditSites(content.scenario);
  if (content.scenario !== undefined &&
    !isMapScenario(content.scenario, header.cellsX as number, header.cellsZ as number))
    throw new MapFileError(`${MAP_DAMAGED} (scenario)`);
  if (content.authoredDecorations !== undefined &&
    !validMapDecorations(content.authoredDecorations, header.cellsX as number, header.cellsZ as number))
    throw new MapFileError(`${MAP_DAMAGED} (authoredDecorations)`);
  if (content.rockFormations !== undefined &&
    !validRockFormations(content.rockFormations, header.cellsX as number, header.cellsZ as number))
    throw new MapFileError(`${MAP_DAMAGED} (rockFormations)`);
  if (content.rockMaterialDefault !== undefined && !isRockType(content.rockMaterialDefault))
    throw new MapFileError(`${MAP_DAMAGED} (rockMaterialDefault)`);
  if (content.ramps !== undefined && !validRamps(content.ramps, header.cellsX as number, header.cellsZ as number))
    throw new MapFileError(`${MAP_DAMAGED} (ramps)`);
  if (content.nextAuthoredObjectId !== undefined && !isAuthoredObjectCounter(content.nextAuthoredObjectId))
    throw new MapFileError(`${MAP_DAMAGED} (nextAuthoredObjectId)`);
  if (!validAuthoredObjectIds({
    authoredDecorations: content.authoredDecorations,
    nextAuthoredObjectId: content.nextAuthoredObjectId,
    scenario: content.scenario
  })) throw new MapFileError(`${MAP_DAMAGED} (authored object ids)`);
  if (content.colonyResourceTier !== undefined && !isColonyResourceTier(content.colonyResourceTier))
    throw new MapFileError(`${MAP_DAMAGED} (colony resource tier)`);
  if (!validMarbleDeposits(content.colonyStoneDeposits, header.cellsX as number, header.cellsZ as number) ||
    (content.colonyStoneDeposits as { sourceProp?: number }[] | undefined)?.some(source =>
      source.sourceProp !== undefined && source.sourceProp >= (header.propCount as number)))
    throw new MapFileError(`${MAP_DAMAGED} (colony stone sources)`);
  const colonyTier = content.colonyResourceTier;
  if (!validGenerationProvenance(content.generationProvenance))
    throw new MapFileError(`${MAP_DAMAGED} (generation provenance)`);
  const provenance = content.generationProvenance as { options?: { cellsX?: unknown; cellsZ?: unknown; seed?: unknown } };
  if (provenance && (provenance.options?.cellsX !== header.cellsX ||
    provenance.options?.cellsZ !== header.cellsZ || provenance.options?.seed !== header.seed))
    throw new MapFileError(`${MAP_DAMAGED} (generation provenance world identity)`);
  checkContentCatalogVersion(header.contentCatalogVersion);
  if (header.provenance !== undefined && !validMapProvenance(header.provenance))
    throw new MapFileError(`${MAP_DAMAGED} (catalog provenance)`);
  if (isColonyResourceTier(colonyTier) && (content.colonyStoneDeposits as { material: unknown }[] | undefined)?.some(
    source => source.material !== colonyResourcePair(colonyTier).stone))
    throw new MapFileError(`${MAP_DAMAGED} (colony stone material)`);
  if (content.audioAssets !== undefined && checkMapAudioAssets(content.audioAssets).length > 0)
    throw new MapFileError(`${MAP_DAMAGED} (audioAssets)`);
  if (content.authoredTreeAges !== undefined && (!isPlainObject(content.authoredTreeAges) ||
    !Object.entries(content.authoredTreeAges).every(([id, age]) => /^(0|[1-9]\d*)$/.test(id) &&
      Number(id) < (header.propCount as number) && isFiniteNumber(age) && age >= 0 && age <= 120)))
    throw new MapFileError(`${MAP_DAMAGED} (authoredTreeAges)`);
  if (content.playableIslands !== undefined) {
    const layout = content.playableIslands as Record<string, unknown>;
    if (!isPlainObject(layout) || !hasNumbers(layout.minimumBuildingArea, ["width", "depth"]) ||
      !isFiniteNumber(layout.channelWidth) || !isListOf(layout.sites, site =>
        hasNumbers(site, ["x", "z", "radius", "phase", "spaceWidth", "spaceDepth", "buildingCount"]) &&
        isPlainObject(site) &&
        hasNumbers(site.headquarters, ["x", "z"]) && hasNumbers(site.harbour, ["x", "z", "rotation"]) &&
        (site.harbourSpots === undefined || isListOf(site.harbourSpots, isHarbourSpot))))
      throw new MapFileError(`${MAP_DAMAGED} (playableIslands)`);
  }
  return { ...header, content } as unknown as MapHeader;
};

/** HARBOUR-SPOTS entry: plot centre, quarter-turn rotation, shore workpoint, berth water point and yaw. */
const isHarbourSpot = (spot: unknown) => hasNumbers(spot, ["x", "z", "rotation", "yaw"]) && isPlainObject(spot) &&
  Number.isInteger(spot.rotation) && (spot.rotation as number) >= 0 && (spot.rotation as number) <= 3 &&
  hasNumbers(spot.land, ["x", "z"]) && hasNumbers(spot.water, ["x", "z"]);

const hasValidPropTypes = (types: LayerArray) =>
  types.every((type) => type < PROP_TYPE_COUNT || type === PROP_REMOVED);

const hasValidZoneIds = (mineZone: LayerArray, zoneCount: number) =>
  mineZone.every((id) => id <= zoneCount);

/** Content checks the renderers rely on: known prop types, mine zone ids with a record. */
/**
 * Cliff wall cells are 0, 1 or a wall a ramp covers, styles a known look; the lift is a finite height within the
 * brush's reach; ramp cells a known cover, fill marks 0 or 1 and ramp deltas finite.
 */
const hasValidCliffLayers = (layers: Map<string, LayerArray>) =>
  !layers.get("cliffWall")?.some(value => value > RAMP_HIDDEN_WALL) &&
  !layers.get("rampCell")?.some(value => value > RAMP_CELL.shoulder) &&
  !layers.get("rampFill")?.some(value => value > 1) &&
  !layers.get("rampDelta")?.some(value => !Number.isFinite(value) || Math.abs(value) > MAX_CLIFF_LIFT) &&
  !layers.get("cliffStyle")?.some(value => value >= CLIFF_STYLES.length) &&
  !layers.get("cliffLift")?.some(value => !Number.isFinite(value) || Math.abs(value) > MAX_CLIFF_LIFT);

export const checkMapContent = (layers: Map<string, LayerArray>, header: MapHeader) => {
  const content: MapContentHeader = header.content;
  const baselineNames = ["restoreBaselineHeights", "restoreBaselineWater", "restoreBaselineLake"];
  const baselineCount = baselineNames.filter(name => layers.has(name)).length;
  if ((baselineCount !== 0 && baselineCount !== 3) ||
    Boolean(content.restoreBaselineName) !== (baselineCount === 3) ||
    baselineNames.some(name => layers.get(name)?.some(value => !Number.isFinite(value))) ||
    layers.get("restoreBaselineLake")?.some(value => value > 1))
    throw new MapFileError(`${MAP_DAMAGED} (terrain restore baseline)`);
  const treeTypes: readonly number[] = [PROP.broadleafTree, PROP.coniferTree, PROP.birchTree,
    PROP.palmTree, PROP.cedarTree, PROP.walnutTree, PROP.mahoganyTree, PROP.hardwoodTree, PROP_REMOVED];
  if (Object.keys(content.authoredTreeAges ?? {}).some(id =>
    !treeTypes.includes(layers.get("props.types")![Number(id)]!)))
    throw new MapFileError(`${MAP_DAMAGED} (authored tree types)`);
  if (!hasValidPropTypes(layers.get("props.types")!)) {
    throw new MapFileError(`${MAP_DAMAGED} (prop types)`);
  }
  const propTypes = layers.get("props.types")!, forms = layers.get("props.form")!;
  if (propTypes.some((type, id) => (type === PROP.hardwoodTree || type === PROP.mahoganyTree) &&
    (getFormArchetype(forms[id]!) > (type === PROP.hardwoodTree ? 8 : 3) || getFormCompetition(forms[id]!) > 2)))
    throw new MapFileError(`${MAP_DAMAGED} (hardwood forms)`);
  if (!hasValidZoneIds(layers.get("mineZone")!, content.mineZones.length)) {
    throw new MapFileError(`${MAP_DAMAGED} (mine zones)`);
  }
  if (!hasValidCliffLayers(layers)) throw new MapFileError(`${MAP_DAMAGED} (cliff layers)`);
};
