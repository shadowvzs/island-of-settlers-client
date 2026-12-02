import { MAX_FORMATION_HEIGHT } from "../../shared/world/editing/cliffs/constants";
import {
  ARCH_LIMITS, getMaxGateHeight, getMaxGateWidth, getMinArchHeight, getMinArchWidth
} from "../../shared/world/rock-arch";
import type { FormationParams } from "../../shared/world/rock-formations";
import { roundHundredths } from "./rock-formation-helpers";

/**
 * What fitting changed on an arch (owner 2026-12-02): its gate lowered or narrowed under a lowered or narrowed arch,
 * or the arch raised or widened around a raised or widened gate.
 */
export type ArchFit = "gateLowered" | "gateNarrowed" | "archRaised" | "archWidened";

export interface FittedArch {
  fits: readonly ArchFit[];
  formation: FormationParams;
}

const toFitted = (formation: FormationParams, fit: ArchFit, change: Partial<FormationParams>): FittedArch =>
  ({ fits: [fit], formation: { ...formation, ...change } });

/** The height step: too little rock above the gate clamps the gate under a lowered arch, else raises the arch. */
const fitHeight = (formation: FormationParams, previous?: FormationParams): FittedArch => {
  if (formation.gateHeight <= getMaxGateHeight(formation.height)) return { fits: [], formation };
  if (previous && formation.height < previous.height) {
    const gateHeight = roundHundredths(Math.max(ARCH_LIMITS.clearance, getMaxGateHeight(formation.height)));
    return toFitted(formation, "gateLowered", { gateHeight });
  }
  const height = roundHundredths(Math.min(MAX_FORMATION_HEIGHT, getMinArchHeight(formation.gateHeight)));
  return toFitted(formation, "archRaised", { height });
};

/** The width step: too little rock beside the gate narrows the gate in a narrowed arch, else widens the arch. */
const fitWidth = (formation: FormationParams, previous?: FormationParams): FittedArch => {
  if (formation.gateWidth <= getMaxGateWidth(formation.archWidth)) return { fits: [], formation };
  if (previous && formation.archWidth < previous.archWidth) {
    const gateWidth = roundHundredths(Math.max(ARCH_LIMITS.gateWidth.min, getMaxGateWidth(formation.archWidth)));
    return toFitted(formation, "gateNarrowed", { gateWidth });
  }
  const archWidth = roundHundredths(Math.min(ARCH_LIMITS.width.max, getMinArchWidth(formation.gateWidth)));
  return toFitted(formation, "archWidened", { archWidth });
};

/**
 * An arch fitted to the shared limits in the editor, each change reported for a hint: the least rock above the gate
 * (height) and beside it (width). A lowered or narrowed arch (against `previous`) clamps its gate; otherwise the arch
 * grows around the gate. Other kinds and arches that fit come back unchanged; what still breaks the limits is left
 * to the validator.
 */
export const fitArch = (formation: FormationParams, previous?: FormationParams): FittedArch => {
  if (formation.kind !== "arch") return { fits: [], formation };
  const height = fitHeight(formation, previous);
  const width = fitWidth(height.formation, previous);
  return { fits: [...height.fits, ...width.fits], formation: width.formation };
};
