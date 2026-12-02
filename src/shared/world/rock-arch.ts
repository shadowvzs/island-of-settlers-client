import type { FormationParams } from "./rock-formations";

/**
 * The arch model (owner 2026-12-02): a solid rock mass `archWidth` wide, `height` high and `archThickness` deep with
 * a gate cut through it. The rock either side of the gate (the pillars) and above it keeps a least thickness, the
 * gate keeps the walking clearance and a 3 to 12 unit width. The editor fits arches to these limits with a hint and
 * the load-time validator refuses the rest.
 */
export const ARCH_LIMITS = Object.freeze({
  clearance: 2.5,
  gateWidth: { max: 12, min: 3 },
  rockAbove: 1.5,
  sideRock: 1.5,
  thickness: { max: 10, min: 2 },
  width: { max: 30, min: 6 }
} as const);

/** Arch values the shared rules read. */
export type ArchShape = Pick<FormationParams, "archThickness" | "archWidth" | "gateHeight" | "gateWidth" | "height">;

/** Highest gate an arch of this height keeps (units). */
export const getMaxGateHeight = (height: number) => height - ARCH_LIMITS.rockAbove;

/** Lowest arch over a gate of this height (units). */
export const getMinArchHeight = (gateHeight: number) => gateHeight + ARCH_LIMITS.rockAbove;

/** Widest gate an arch of this width keeps (units). */
export const getMaxGateWidth = (archWidth: number) =>
  Math.min(ARCH_LIMITS.gateWidth.max, archWidth - 2 * ARCH_LIMITS.sideRock);

/** Narrowest arch around a gate of this width (units). */
export const getMinArchWidth = (gateWidth: number) => gateWidth + 2 * ARCH_LIMITS.sideRock;

const isWithin = (value: number, limits: { max: number; min: number }) => value >= limits.min && value <= limits.max;

/** Whether an arch holds together: walkable gate, its width range, and the least rock beside and above it. */
export const isArchValid = (arch: ArchShape) => arch.gateHeight >= ARCH_LIMITS.clearance &&
  arch.gateHeight <= getMaxGateHeight(arch.height) && arch.gateWidth >= ARCH_LIMITS.gateWidth.min &&
  arch.gateWidth <= getMaxGateWidth(arch.archWidth) && isWithin(arch.archWidth, ARCH_LIMITS.width) &&
  isWithin(arch.archThickness, ARCH_LIMITS.thickness);
