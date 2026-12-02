import type { CliffRemovalSettings } from "../../shared/world/editing/cliffs/cliff-removal";
import type { CliffBrushSettings, CliffStyle } from "../../shared/world/editing/cliffs/cliff-stroke";
import { CLIFF_BRUSH_LIMITS, CLIFF_MODES, CLIFF_STYLES } from "../../shared/world/editing/cliffs/constants";
import { CLIFF_BRUSH_MODES, CLIFF_MODE_BUTTONS, CLIFF_REMOVE_MODE, CLIFF_ROUGHNESS_PERCENT } from "./constants";
import { type EditorState, isSameTool } from "./editor-store";
import { toValueAsNumber } from "./section-store";

/** The Cliff brush's text fields (a section snapshot); roughness is in percent. */
export interface CliffBrushFields {
  levels: string;
  radius: string;
  roughness: string;
  seed: string;
  strength: string;
  /** A CLIFF_STYLES id (the wall style select). */
  style: string;
}

export const createDefaultCliffFields = (seed: number): CliffBrushFields => ({
  levels: String(CLIFF_BRUSH_LIMITS.levels.fallback),
  radius: String(CLIFF_BRUSH_LIMITS.radius.fallback),
  roughness: String(CLIFF_BRUSH_LIMITS.roughness.fallback * CLIFF_ROUGHNESS_PERCENT),
  seed: String(seed),
  strength: String(CLIFF_BRUSH_LIMITS.strength.fallback),
  style: CLIFF_STYLES[0]
});

const isCliffStyle = (value: string): value is CliffStyle => CLIFF_STYLES.includes(value as CliffStyle);

/** The mode buttons (Sheer, Auto cliff, Remove raised terrain), pressed while their mode is the armed brush. */
export const toCliffModeRows = (tool: EditorState["tool"]) => CLIFF_BRUSH_MODES.map((mode, index) => ({
  ...CLIFF_MODE_BUTTONS[mode],
  mode,
  pressed: isSameTool(tool, "cliff", index)
}));

const isWithin = (value: number, limits: { max: number; min: number }) =>
  Number.isFinite(value) && value >= limits.min && value <= limits.max;

/** Whether the outline fields every mode reads are valid: size and roughness within bounds, a whole seed. */
const isValidOutline = (radius: number, roughness: number, seed: number) =>
  isWithin(radius, CLIFF_BRUSH_LIMITS.radius) && isWithin(roughness, CLIFF_BRUSH_LIMITS.roughness) &&
  Number.isInteger(seed) && seed >= 0;

/** Whether the fields hold valid settings (whole non-zero levels, everything within its bounds). */
const areValidFields = (levels: number, radius: number, roughness: number, strength: number, seed: number) =>
  Number.isInteger(levels) && levels !== 0 && isWithin(levels, CLIFF_BRUSH_LIMITS.levels) &&
  isWithin(strength, CLIFF_BRUSH_LIMITS.strength) && isValidOutline(radius, roughness, seed);

/**
 * A stroke's settings from the fields and the armed mode, or null when a field is invalid. Ctrl (or the Lower
 * toggle) flips the direction: the level step's sign is also the Auto direction.
 */
export const toCliffSettings = (fields: CliffBrushFields, modeIndex: number, flip: boolean)
  : CliffBrushSettings | null => {
  const mode = CLIFF_MODES[modeIndex];
  const levels = toValueAsNumber(fields.levels);
  const radius = toValueAsNumber(fields.radius);
  const roughness = toValueAsNumber(fields.roughness) / CLIFF_ROUGHNESS_PERCENT;
  const strength = toValueAsNumber(fields.strength);
  const seed = toValueAsNumber(fields.seed);
  const { style } = fields;
  if (!mode || !isCliffStyle(style) || !areValidFields(levels, radius, roughness, strength, seed)) return null;
  return { levels: flip ? -levels : levels, mode, radius, roughness, seed, strength, style };
};

/** Whether the armed Cliff brush tool is the remover (Remove raised terrain). */
export const isCliffRemoverTool = (tool: EditorState["tool"]) =>
  isSameTool(tool, "cliff", CLIFF_BRUSH_MODES.indexOf(CLIFF_REMOVE_MODE));

/** The remover's settings from the shared fields (size, roughness, seed, wall style), or null when invalid. */
export const toCliffRemovalSettings = (fields: CliffBrushFields): CliffRemovalSettings | null => {
  const radius = toValueAsNumber(fields.radius);
  const roughness = toValueAsNumber(fields.roughness) / CLIFF_ROUGHNESS_PERCENT;
  const seed = toValueAsNumber(fields.seed);
  const { style } = fields;
  if (!isCliffStyle(style) || !isValidOutline(radius, roughness, seed)) return null;
  return { radius, roughness, seed, style };
};

/** The brush ring's radius: the size field, its default while invalid. */
export const toCliffRingRadius = (fields: CliffBrushFields) => {
  const radius = toValueAsNumber(fields.radius);
  return isWithin(radius, CLIFF_BRUSH_LIMITS.radius) ? radius : CLIFF_BRUSH_LIMITS.radius.fallback;
};
