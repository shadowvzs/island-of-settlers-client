import type { MessageDescriptor } from "@lingui/core";

import type { CliffMode } from "../../shared/world/editing/cliffs/cliff-stroke";
import { CLIFF_MODES, CLIFF_STYLES } from "../../shared/world/editing/cliffs/constants";
import { MAP_EDITOR_MESSAGES as M } from "./messages";
import type { FieldOption } from "./section-store";

/** The Cliff brush's roughness field is in percent of the 0..1 setting. */
export const CLIFF_ROUGHNESS_PERCENT = 100;

/** The Cliff brush's remover mode: erases Cliff brush tiers, formations and rock props (owner 2026-12-02). */
export const CLIFF_REMOVE_MODE = "remove";

/** The Cliff brush buttons in panel order; the index is the armed "cliff" tool's value. */
export const CLIFF_BRUSH_MODES = [...CLIFF_MODES, CLIFF_REMOVE_MODE] as const;

export type CliffBrushMode = CliffMode | typeof CLIFF_REMOVE_MODE;

/**
 * The Cliff brush mode buttons: Sheer (whole levels at once), Auto cliff (soft, walls on release) and Remove raised
 * terrain (tiers back to their ground, formations and rock props away).
 */
export const CLIFF_MODE_BUTTONS: Readonly<Record<CliffBrushMode, {
  caption: MessageDescriptor;
  icon: string;
  label: MessageDescriptor;
}>> = {
  auto: { caption: M.cliffs.captions.auto, icon: "terrain-raise", label: M.cliffs.actions.auto },
  remove: { caption: M.cliffs.captions.remove, icon: "cliff-remove", label: M.cliffs.actions.remove },
  sheer: { caption: M.cliffs.captions.sheer, icon: "formation-butte", label: M.cliffs.actions.sheer }
};

/** The Cliff brush's wall styles (owner 2026-12-02): a continuous rock face (default) or a boulder band. */
export const CLIFF_STYLE_OPTIONS: readonly FieldOption[] = CLIFF_STYLES.map(style => ({
  label: M.cliffs.styles[style],
  value: style
}));

/** The two-point arch tool's kind in the editor store (Cliffs & Rocks: arch by two end clicks). */
export const ARCH_SPAN_TOOL = "rockArchSpan";

/**
 * The two-point arch guide: ground samples of its line and end rings (ring radius in world units), colours and stroke
 * width (CSS px).
 */
/** The ramp tool's ghost (screen space): its path line and the slope heat map fills (plan 3.2). */
export const RAMP_GUIDE = Object.freeze({
  heat: { buildable: "rgb(70 200 95 / 45%)", refused: "rgb(230 60 50 / 55%)", road: "rgb(240 200 40 / 50%)" },
  endRadius: 5, lineWidth: 2, outlineColour: "rgb(0 0 0 / 45%)", pathColour: "#f6f1de", refusedColour: "#ff8a7a"
} as const);

export const ARCH_SPAN_GUIDE = Object.freeze({
  clampedColour: "#ff8a7a", colour: "#f6f1de", lineSegments: 24, lineWidth: 2, outlineColour: "rgb(0 0 0 / 45%)",
  ringRadius: 0.6, ringSegments: 32
} as const);
