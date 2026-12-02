import type { MessageDescriptor } from "@lingui/core";

import type { CliffMode } from "../../shared/world/editing/cliffs/cliff-stroke";
import { MAP_EDITOR_MESSAGES as M } from "./messages";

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
