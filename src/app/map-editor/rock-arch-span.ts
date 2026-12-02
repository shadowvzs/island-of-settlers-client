import { MAX_FORMATION_HEIGHT } from "../../shared/world/editing/cliffs/constants";
import { ARCH_LIMITS } from "../../shared/world/rock-arch";
import { createFormationParams, FORMATION_DEFAULTS, type FormationParams } from "../../shared/world/rock-formations";
import { type FormationFields, roundHundredths } from "./rock-formation-helpers";
import { toValueAsNumber } from "./section-store";

interface GroundPoint {
  x: number;
  z: number;
}

/** Why a two-click span was clamped to the arch width limits, or null when it fits. */
export type ArchSpanClamp = "long" | "short" | null;

/** The arch two end clicks describe (owner 2026-12-02): centre, passage direction and whole width. */
export interface ArchSpan {
  angle: number;
  centre: GroundPoint;
  clamp: ArchSpanClamp;
  /** The arch's outer ends the clamped span gives (the second one moves along the line when clamped). */
  endA: GroundPoint;
  endB: GroundPoint;
  width: number;
}

const toClamp = (width: number): ArchSpanClamp => {
  if (width < ARCH_LIMITS.width.min) return "short";
  if (width > ARCH_LIMITS.width.max) return "long";
  return null;
};

/**
 * The arch whose outer ends stand at A and B: its width is their distance, clamped to the arch width limits (the
 * second end slides along the line to the clamped distance). The passage runs across the A-B line.
 */
export const toArchSpan = (endA: GroundPoint, clicked: GroundPoint): ArchSpan => {
  const dx = clicked.x - endA.x, dz = clicked.z - endA.z;
  const distance = Math.hypot(dx, dz);
  const directionX = distance > 0 ? dx / distance : 0;
  const directionZ = distance > 0 ? dz / distance : 1;
  const width = roundHundredths(Math.min(ARCH_LIMITS.width.max, Math.max(ARCH_LIMITS.width.min, distance)));
  const endB = { x: endA.x + directionX * width, z: endA.z + directionZ * width };
  return {
    // the arch's width runs along the (-sin, cos) axis of its passage angle
    angle: Math.atan2(-directionX, directionZ),
    centre: { x: roundHundredths((endA.x + endB.x) / 2), z: roundHundredths((endA.z + endB.z) / 2) },
    clamp: toClamp(distance),
    endA,
    endB,
    width
  };
};

/** The panel values a new arch takes: its height and thickness and the gate's width and height. */
export type ArchPanelShape = Pick<FormationParams, "archThickness" | "gateHeight" | "gateWidth" | "height">;

const readValue = (text: string, low: number, high: number, fallback: number) => {
  const value = toValueAsNumber(text);
  return Number.isFinite(value) && value >= low && value <= high ? value : fallback;
};

/** The panel's arch values for a new arch (the arch defaults where a field is invalid). */
export const readArchShape = (fields: Pick<FormationFields, keyof ArchPanelShape>): ArchPanelShape => {
  const defaults = FORMATION_DEFAULTS.arch;
  const { clearance, gateWidth, thickness } = ARCH_LIMITS;
  return {
    archThickness: readValue(fields.archThickness, thickness.min, thickness.max, defaults.archThickness),
    gateHeight: readValue(fields.gateHeight, clearance, MAX_FORMATION_HEIGHT, defaults.gateHeight),
    gateWidth: readValue(fields.gateWidth, gateWidth.min, gateWidth.max, defaults.gateWidth),
    height: readValue(fields.height, 1, MAX_FORMATION_HEIGHT, defaults.height)
  };
};

/** The arch formation of a span with the arch defaults (`seed`) and the panel's shape (fitted by the editor). */
export const toArchSpanFormation = (span: ArchSpan, seed: number, shape: ArchPanelShape): FormationParams => ({
  ...createFormationParams("arch", span.centre.x, span.centre.z, seed),
  ...shape,
  archWidth: span.width,
  passageAngle: span.angle
});
