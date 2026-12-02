import type { MessageDescriptor } from "@lingui/core";

import type { CliffMode } from "../../shared/world/editing/cliffs/cliff-stroke";
import { CLIFF_STYLES } from "../../shared/world/editing/cliffs/constants";
import { MAP_EDITOR_MESSAGES as M } from "./messages";
import type { FieldOption } from "./section-store";

/** The Cliff brush's roughness field is in percent of the 0..1 setting. */
export const CLIFF_ROUGHNESS_PERCENT = 100;

/** The Cliff brush mode buttons: Sheer (whole levels at once) and Auto cliff (soft, walls on release). */
export const CLIFF_MODE_BUTTONS: Readonly<Record<CliffMode, {
  caption: MessageDescriptor;
  icon: string;
  label: MessageDescriptor;
}>> = {
  auto: { caption: M.cliffs.captions.auto, icon: "terrain-raise", label: M.cliffs.actions.auto },
  sheer: { caption: M.cliffs.captions.sheer, icon: "formation-butte", label: M.cliffs.actions.sheer }
};

/** The Cliff brush's wall styles (owner 2026-12-02): a continuous rock face (default) or a boulder band. */
export const CLIFF_STYLE_OPTIONS: readonly FieldOption[] = CLIFF_STYLES.map(style => ({
  label: M.cliffs.styles[style],
  value: style
}));
