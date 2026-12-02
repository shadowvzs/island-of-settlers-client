import type { CliffBrushSettings } from "../../shared/world/editing/cliffs/cliff-stroke";
import { CLIFF_BRUSH_LIMITS, CLIFF_MODES } from "../../shared/world/editing/cliffs/constants";
import { CLIFF_MODE_BUTTONS, CLIFF_ROUGHNESS_PERCENT } from "./constants";
import { type EditorState, isSameTool } from "./editor-store";
import { toValueAsNumber } from "./section-store";

/** The Cliff brush's text fields (a section snapshot); roughness is in percent. */
export interface CliffBrushFields {
  levels: string;
  radius: string;
  roughness: string;
  seed: string;
  strength: string;
}

export const createDefaultCliffFields = (seed: number): CliffBrushFields => ({
  levels: String(CLIFF_BRUSH_LIMITS.levels.fallback),
  radius: String(CLIFF_BRUSH_LIMITS.radius.fallback),
  roughness: String(CLIFF_BRUSH_LIMITS.roughness.fallback * CLIFF_ROUGHNESS_PERCENT),
  seed: String(seed),
  strength: String(CLIFF_BRUSH_LIMITS.strength.fallback)
});

/** The mode buttons, pressed while their mode is the armed Cliff brush. */
export const toCliffModeRows = (tool: EditorState["tool"]) => CLIFF_MODES.map((mode, index) => ({
  ...CLIFF_MODE_BUTTONS[mode],
  mode,
  pressed: isSameTool(tool, "cliff", index)
}));

const isWithin = (value: number, limits: { max: number; min: number }) =>
  Number.isFinite(value) && value >= limits.min && value <= limits.max;

/** Whether the fields hold valid settings (whole non-zero levels, everything within its bounds). */
const areValidFields = (levels: number, radius: number, roughness: number, strength: number, seed: number) =>
  Number.isInteger(levels) && levels !== 0 && isWithin(levels, CLIFF_BRUSH_LIMITS.levels) &&
  isWithin(radius, CLIFF_BRUSH_LIMITS.radius) && isWithin(roughness, CLIFF_BRUSH_LIMITS.roughness) &&
  isWithin(strength, CLIFF_BRUSH_LIMITS.strength) && Number.isInteger(seed) && seed >= 0;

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
  if (!mode || !areValidFields(levels, radius, roughness, strength, seed)) return null;
  return { levels: flip ? -levels : levels, mode, radius, roughness, seed, strength };
};

/** The brush ring's radius: the size field, its default while invalid. */
export const toCliffRingRadius = (fields: CliffBrushFields) => {
  const radius = toValueAsNumber(fields.radius);
  return isWithin(radius, CLIFF_BRUSH_LIMITS.radius) ? radius : CLIFF_BRUSH_LIMITS.radius.fallback;
};
