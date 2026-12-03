import { MAP_EDITOR_MESSAGES as M } from "./messages";

/**
 * The texts of a Cliff brush or Rock formations field (owner 2026-12-02): a short visible label, the full name as
 * the accessible name, and a hover tooltip with the detail.
 */
type RockFieldName = keyof typeof M.rocks.labels;
type CliffFieldName = keyof typeof M.cliffs.labels;
type RampFieldName = keyof typeof M.ramps.labels;

export const rockFieldText = (name: RockFieldName) => ({
  ariaLabel: M.rocks.fields[name],
  label: M.rocks.labels[name],
  tooltip: M.rocks.tooltips[name]
});

export const cliffFieldText = (name: CliffFieldName) => ({
  ariaLabel: M.cliffs.fields[name],
  label: M.cliffs.labels[name],
  tooltip: M.cliffs.tooltips[name]
});

export const rampFieldText = (name: RampFieldName) => ({
  ariaLabel: M.ramps.fields[name],
  label: M.ramps.labels[name],
  tooltip: M.ramps.tooltips[name]
});
