import { DIAGONAL_RISE, EASED_PEAK } from "../../shared/world/editing/ramps/constants";
import { RAMP_LAYOUT_MODES, type RampLayoutMode } from "../../shared/world/editing/ramps/ramp-layout";
import { createRampCentreline } from "../../shared/world/editing/ramps/ramp-path";
import {
  DEFAULT_RAMP, RAMP_LIMITS, RAMP_PROFILES, RAMP_RISE, RAMP_TILES, type RampParams, type RampPoint, type RampProfile
} from "../../shared/world/ramps";
import { GROUND_CHOICES } from "./editor-catalog";
import { editorMessage, MAP_EDITOR_MESSAGES as M } from "./messages";
import { type FieldOption, toValueAsNumber } from "./section-store";

/** The ramp fields (a section snapshot) and the placed ramp list's view. */
export interface RampFields {
  landing: string;
  /** A RAMP_LAYOUT_CHOICES id: a smart layout mode or "freehand". */
  layout: string;
  options: readonly FieldOption[];
  /** A RAMP_PROFILES id. */
  profile: string;
  /** The selected ramp's id, "" when none. */
  selected: string;
  /** A RAMP_TILES material byte. */
  tile: string;
  width: string;
}

/** The settings a new or edited ramp takes from the fields. */
export type RampSettings = Pick<RampParams, "landing" | "profile" | "tile" | "width">;

export const createDefaultRampFields = (): RampFields => ({
  landing: String(DEFAULT_RAMP.landing), layout: "auto", options: [], profile: DEFAULT_RAMP.profile, selected: "",
  tile: String(DEFAULT_RAMP.tile), width: String(DEFAULT_RAMP.width)
});

/** The layout choices (owner Q21): the smart layout's modes, then the freehand path. */
const RAMP_LAYOUT_CHOICES = [...RAMP_LAYOUT_MODES, "freehand"] as const;

export const RAMP_LAYOUT_OPTIONS: readonly FieldOption[] =
  RAMP_LAYOUT_CHOICES.map(layout => ({ label: M.ramps.layouts[layout], value: layout }));

/** The fields' smart layout mode, or null for a freehand path. */
export const toRampLayoutMode = (fields: Pick<RampFields, "layout">): RampLayoutMode | null =>
  (RAMP_LAYOUT_MODES.includes(fields.layout as RampLayoutMode) ? fields.layout as RampLayoutMode : null);

export const RAMP_PROFILE_OPTIONS: readonly FieldOption[] =
  RAMP_PROFILES.map(profile => ({ label: M.ramps.profiles[profile], value: profile }));

/** The surface tile choices: the ground palette's materials that roads may cross, in palette order. */
export const RAMP_TILE_OPTIONS: readonly FieldOption[] = GROUND_CHOICES
  .filter(choice => RAMP_TILES.includes(choice.value))
  .map(choice => ({ label: choice.message, value: String(choice.value) }));

const isWithin = (value: number, limits: { max: number; min: number }) =>
  Number.isFinite(value) && value >= limits.min && value <= limits.max;

const isRampProfile = (value: string): value is RampProfile => RAMP_PROFILES.includes(value as RampProfile);

/** The fields' settings, or null when one is out of bounds. */
export const toRampSettings = (fields: RampFields): RampSettings | null => {
  const width = toValueAsNumber(fields.width), landing = toValueAsNumber(fields.landing);
  const tile = toValueAsNumber(fields.tile);
  if (!isWithin(width, RAMP_LIMITS.width) || !isWithin(landing, RAMP_LIMITS.landing)) return null;
  if (!isRampProfile(fields.profile) || !RAMP_TILES.includes(tile)) return null;
  return { landing, profile: fields.profile, tile, width };
};

/** The fields showing a ramp's settings. */
export const toRampFields = (ramp: RampParams): Pick<RampFields, "landing" | "profile" | "tile" | "width"> =>
  ({ landing: String(ramp.landing), profile: ramp.profile, tile: String(ramp.tile), width: String(ramp.width) });

/** The placed ramp list: one option per ramp, by its id. */
export const toRampOptions = (ramps: readonly RampParams[]): FieldOption[] => ramps.map((ramp, index) => ({
  label: editorMessage(M.ramps.option, { number: index + 1 }), value: String(ramp.id)
}));

/** A free ramp id (one past the highest). */
export const nextRampId = (ramps: readonly RampParams[]) => ramps.reduce((id, ramp) => Math.max(id, ramp.id + 1), 0);

/** How much steeper a cell's corner range reads than the grade along the path's overall direction. */
const getDirectionRise = (path: readonly RampPoint[]) => {
  const first = path[0]!, last = path[path.length - 1]!;
  const spanX = Math.abs(last.x - first.x), spanZ = Math.abs(last.z - first.z), span = Math.hypot(spanX, spanZ);
  return span > 0 ? Math.min(DIAGONAL_RISE, (spanX + spanZ) / span) : 1;
};

/**
 * The live read-out while drawing (plan 3.2): the path's length, the drop and the length needed for a buildable
 * (20 deg) and a road-only (33 deg) ramp, by the profile's peak grade and the path's direction.
 */
export const getRampReadout = (path: readonly RampPoint[], drop: number, settings: RampSettings) => {
  const line = createRampCentreline(path);
  const peak = (settings.profile === "eased" ? EASED_PEAK : 1) * getDirectionRise(path);
  const needed = (rise: number) => 2 * settings.landing + (drop * peak) / rise;
  return editorMessage(M.ramps.hints.length, {
    buildable: needed(RAMP_RISE.buildable).toFixed(1), drop: drop.toFixed(1),
    length: (line?.length ?? 0).toFixed(1), road: needed(RAMP_RISE.road).toFixed(1)
  });
};
