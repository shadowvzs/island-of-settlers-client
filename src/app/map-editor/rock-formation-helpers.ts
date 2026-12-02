import { deriveSeed } from "../../shared/world/rng";
import {
  CROWN_TILES, type CrownTile, type FormationKind, type FormationParams, ROCK_TYPES, type RockType, type Summit,
  SUMMITS, type TerraceParams
} from "../../shared/world/rock-formations";
import { BLOCKING, type WorldData } from "../../shared/world/world-data";
import type { MapAction } from "./editor-catalog";
import { CARVE_SHAPES } from "./rock-formation-carve";
import { type EditorState, isSameTool } from "./editor-store";
import { editorMessage, type EditorText, MAP_EDITOR_MESSAGES as M } from "./messages";
import { type FieldOption, toValueAsNumber } from "./section-store";

/** The formation palette in its button order; a kind's tool value is its index here. */
export const FORMATION_PALETTE: readonly FormationKind[] = ["pillar", "hoodoo", "butte", "crag", "arch"];

const PLACE_ACTIONS: Readonly<Record<FormationKind, EditorText>> = {
  arch: M.rocks.actions.placeArch,
  butte: M.rocks.actions.placeButte,
  crag: M.rocks.actions.placeCrag,
  hoodoo: M.rocks.actions.placeHoodoo,
  pillar: M.rocks.actions.placePillar
};

/** The palette buttons: caption (kind name), icon (render of the real mesh), full label (tooltip) and kind. */
export const FORMATION_KIND_BUTTONS = FORMATION_PALETTE.map(kind => ({
  caption: M.rocks.kinds[kind],
  icon: `formation-${kind}`,
  kind,
  label: PLACE_ACTIONS[kind]
}));

/** The palette buttons, pressed while their kind's placement is armed. */
export const toFormationKindRows = (tool: EditorState["tool"]) => FORMATION_KIND_BUTTONS.map(button => ({
  ...button,
  pressed: isSameTool(tool, "rockFormation", FORMATION_PALETTE.indexOf(button.kind))
}));

export const FORMATION_KIND_OPTIONS: readonly FieldOption[] =
  FORMATION_PALETTE.map(kind => ({ label: M.rocks.kinds[kind], value: kind }));

export const ROCK_MATERIAL_OPTIONS: readonly FieldOption[] =
  ROCK_TYPES.map(rockType => ({ label: M.rocks.materials[rockType], value: rockType }));

/** The map default select: "each kind's own material" (no map default) first. */
export const DEFAULT_MATERIAL_OPTIONS: readonly FieldOption[] =
  [{ label: M.rocks.materials.kindDefault, value: "" }, ...ROCK_MATERIAL_OPTIONS];

/** The carve brush shapes: sphere cuts and walkable gates. */
export const CARVE_SHAPE_OPTIONS: readonly FieldOption[] =
  CARVE_SHAPES.map(shape => ({ label: M.rocks.carveShapes[shape], value: shape }));

export const SUMMIT_OPTIONS: readonly FieldOption[] =
  SUMMITS.map(summit => ({ label: M.rocks.summits[summit], value: summit }));

/** The editor tile catalog's name key of a crown tile (`coarse-stones` → `coarseStones`). */
const toTileKey = (tile: Exclude<CrownTile, "none">) =>
  tile.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()) as keyof typeof M.catalog.tile;

/** The ground tool's icon of a crown tile (`lushGrass` → `tile-lush-grass`). */
const toTileIcon = (tile: Exclude<CrownTile, "none">) =>
  `tile-${tile.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;

/** A crown tile as an icon button: the ground tool's tile icon and name; "none" shows the rock tile. */
const toCrownTileAction = (tile: CrownTile): MapAction => {
  if (tile === "none") return { icon: "tile-rock", label: "None – bare rock", message: M.rocks.fields.crownTileNone };
  const message = M.catalog.tile[toTileKey(tile)];
  return { icon: toTileIcon(tile), label: message.message ?? tile, message };
};

/** The crown tile picker buttons: "none" first, then the ground tiles in their layer order. */
export const CROWN_TILE_BUTTONS = CROWN_TILES.map(tile => ({ action: toCrownTileAction(tile), tile }));

export const isCrownTile = (value: string): value is CrownTile => (CROWN_TILES as readonly string[]).includes(value);

/** The current crown tile's button (an unknown value shows the first, like a select). */
export const getCrownTileButton = (value: string) =>
  CROWN_TILE_BUTTONS.find(button => button.tile === value) ?? CROWN_TILE_BUTTONS[0]!;

/** The picker buttons, the current one pressed. */
export const toCrownTileRows = (value: string) => CROWN_TILE_BUTTONS.map(button => ({
  ...button,
  pressed: button.tile === value
}));

/** Cells kept free along the map edge (formations stand inside the playable grid). */
const EDGE_CELLS = 1;

export const roundHundredths = (value: number) => Math.round(value * 100) / 100;
const toDegrees = (radians: number) => roundHundredths(radians * 180 / Math.PI);
const toRadians = (degrees: number) => degrees * Math.PI / 180;

/** The text fields of one terrace (angle in degrees). */
export interface TerraceFields {
  angle: string;
  heightShare: string;
  reach: string;
  width: string;
}

export type TerraceFieldName = keyof TerraceFields;

/** A new terrace: facing the camera's south (+z), half way up the formation. */
export const DEFAULT_TERRACE_FIELDS: TerraceFields = { angle: "90", heightShare: "0.5", reach: "1.5", width: "1.7" };

const toTerraceFields = (terrace: TerraceParams): TerraceFields => ({
  angle: String(toDegrees(terrace.angle)),
  heightShare: String(terrace.heightShare),
  reach: String(terrace.reach),
  width: String(terrace.width)
});

/** A terrace from its fields; invalid numbers come back as NaN (the shared validation refuses them). */
const toTerrace = (fields: TerraceFields): TerraceParams => ({
  angle: toRadians(toValueAsNumber(fields.angle)),
  heightShare: toValueAsNumber(fields.heightShare),
  reach: toValueAsNumber(fields.reach),
  width: toValueAsNumber(fields.width)
});

/** The editable text fields of a formation (number fields hold text, like every editor section). */
export interface FormationFields {
  angular: string;
  archThickness: string;
  archWidth: string;
  baseRadius: string;
  capRadius: string;
  crownPlants: string;
  crownRadius: string;
  crownTile: string;
  crownTrees: string;
  faceCount: string;
  facetAmplitude: string;
  gateHeight: string;
  gateRoundness: string;
  gateWidth: string;
  height: string;
  jointCount: string;
  kind: string;
  leanX: string;
  leanZ: string;
  middleRadius: string;
  passageAngle: string;
  rockType: string;
  satellites: string;
  seed: string;
  summit: string;
  terraces: readonly TerraceFields[];
  x: string;
  z: string;
}

/** A formation's values as its field texts (passage and terrace angles in degrees). */
export const toFormationFields = (formation: FormationParams): FormationFields => ({
  angular: String(formation.angular),
  archThickness: String(formation.archThickness),
  archWidth: String(formation.archWidth),
  baseRadius: String(formation.baseRadius),
  capRadius: String(formation.capRadius),
  crownPlants: String(formation.crownPlants),
  crownRadius: String(formation.crownRadius),
  crownTile: formation.crownTile,
  crownTrees: String(formation.crownTrees),
  faceCount: String(formation.faceCount),
  facetAmplitude: String(formation.facetAmplitude),
  gateHeight: String(formation.gateHeight),
  gateRoundness: String(formation.gateRoundness),
  gateWidth: String(formation.gateWidth),
  height: String(formation.height),
  jointCount: String(formation.jointCount),
  kind: formation.kind,
  leanX: String(formation.leanX),
  leanZ: String(formation.leanZ),
  middleRadius: String(formation.middleRadius),
  passageAngle: String(toDegrees(formation.passageAngle)),
  rockType: formation.rockType,
  satellites: String(formation.satellites),
  seed: String(formation.seed),
  summit: formation.summit,
  terraces: formation.terraces.map(toTerraceFields),
  x: String(formation.x),
  z: String(formation.z)
});

/**
 * The shape and terrace fields applied onto a formation (position and cuts stay); invalid numbers come back
 * as NaN, so the shared load-time validation refuses them.
 */
export const applyShapeFields = (formation: FormationParams, fields: FormationFields): FormationParams => ({
  ...formation,
  angular: toValueAsNumber(fields.angular),
  archThickness: toValueAsNumber(fields.archThickness),
  archWidth: toValueAsNumber(fields.archWidth),
  baseRadius: toValueAsNumber(fields.baseRadius),
  capRadius: toValueAsNumber(fields.capRadius),
  crownPlants: toValueAsNumber(fields.crownPlants),
  crownRadius: toValueAsNumber(fields.crownRadius),
  crownTile: fields.crownTile as CrownTile,
  crownTrees: toValueAsNumber(fields.crownTrees),
  faceCount: toValueAsNumber(fields.faceCount),
  facetAmplitude: toValueAsNumber(fields.facetAmplitude),
  gateHeight: toValueAsNumber(fields.gateHeight),
  gateRoundness: toValueAsNumber(fields.gateRoundness),
  gateWidth: toValueAsNumber(fields.gateWidth),
  height: toValueAsNumber(fields.height),
  jointCount: toValueAsNumber(fields.jointCount),
  kind: fields.kind as FormationKind,
  leanX: toValueAsNumber(fields.leanX),
  leanZ: toValueAsNumber(fields.leanZ),
  middleRadius: toValueAsNumber(fields.middleRadius),
  passageAngle: toRadians(toValueAsNumber(fields.passageAngle)),
  rockType: fields.rockType as RockType,
  satellites: toValueAsNumber(fields.satellites),
  seed: toValueAsNumber(fields.seed),
  summit: fields.summit as Summit,
  terraces: fields.terraces.map(toTerrace)
});

/** The terrace rows of the panel: index and numbered title. */
export const toTerraceRows = (terraces: readonly TerraceFields[]) => terraces.map((_, index) => ({
  index,
  title: editorMessage(M.rocks.fields.terraceTitle, { number: index + 1 })
}));

/** A bare rocky crown ("none") carries no decorative plants or trees, so their fields hide. */
export const hasCrownDecoration = (crownTile: string) => isCrownTile(crownTile) && crownTile !== "none";

/** Upper bound of decorative crown trees (the shared formation validation's limit). */
export const MAX_CROWN_TREES = 12;

const isCrownPlants = (value: number) => value >= 0 && value <= 1;
const isCrownTrees = (value: number) => Number.isInteger(value) && value >= 0 && value <= MAX_CROWN_TREES;

/**
 * The crown tile and decoration of a new formation from the fields (next placement): a known tile replaces
 * the kind's; plants and trees replace its defaults only while the crown carries ground and they are valid.
 */
export const applyCrownFields = (formation: FormationParams, fields: FormationFields): FormationParams => {
  if (!isCrownTile(fields.crownTile)) return formation;
  if (!hasCrownDecoration(fields.crownTile)) return { ...formation, crownTile: fields.crownTile };
  const crownPlants = toValueAsNumber(fields.crownPlants);
  const crownTrees = toValueAsNumber(fields.crownTrees);
  return {
    ...formation,
    crownPlants: isCrownPlants(crownPlants) ? crownPlants : formation.crownPlants,
    crownTile: fields.crownTile,
    crownTrees: isCrownTrees(crownTrees) ? crownTrees : formation.crownTrees
  };
};

/**
 * Which kind-specific fields a kind uses (cap: hoodoo, satellites: pillar, the arch's mass and gate: arch); an arch
 * is a rock mass, so it has no column radii.
 */
export const getKindFieldVisibility = (kind: string) => ({
  showArch: kind === "arch",
  showCap: kind === "hoodoo",
  showRadii: kind !== "arch",
  showSatellites: kind === "pillar"
});

/** A placement point rounded to hundredths of a cell (readable position fields). */
export const toFormationPoint = (point: { x: number; z: number }) =>
  ({ x: roundHundredths(point.x), z: roundHundredths(point.z) });

/** Deterministic seed of a new formation: the map seed, its position and the formation count. */
export const createFormationSeed = (world: Pick<WorldData, "seed">, point: { x: number; z: number },
  count: number) => deriveSeed(world.seed, `rock-formation:${point.x}:${point.z}:${count}`);

/** The next seed of a reroll (deterministic from the current one). */
export const rerollFormationSeed = (seed: number) => deriveSeed(Number.isInteger(seed) ? seed : 0, "reroll");

/** Why a formation cannot stand at the point (outside the map or in water), or null. */
export const getFormationSiteRefusal = (world: WorldData, point: { x: number; z: number }): EditorText | null => {
  const inside = point.x >= EDGE_CELLS && point.z >= EDGE_CELLS &&
    point.x < world.cellsX - EDGE_CELLS && point.z < world.cellsZ - EDGE_CELLS;
  if (!inside) return M.refusal.outside;
  const cell = Math.floor(point.z) * world.cellsX + Math.floor(point.x);
  if (world.blocking[cell] === BLOCKING.water) return M.refusal.water;
  return null;
};

/** A formation of the placed list: number, kind and material. */
export const toFormationOption = (formation: FormationParams, index: number): FieldOption => ({
  label: editorMessage(M.rocks.orderOption, {
    kind: M.rocks.kinds[formation.kind],
    material: M.rocks.materials[formation.rockType],
    number: index + 1
  }),
  value: String(index)
});
