import { ARCH_PILLAR_OFFSET, getMinArchHeight } from "../../render-common/formations/formation-arch";
import { ARCH_PASSAGE_HALF_WIDTH, createFormationParams, FORMATION_DEFAULTS, type FormationParams }
  from "../../shared/world/rock-formations";
import { roundHundredths } from "./rock-formation-helpers";

interface GroundPoint {
  x: number;
  z: number;
}

/** Why a two-pillar span was clamped to the passage limits, or null when it fits. */
export type ArchSpanClamp = "long" | "short" | null;

/** The arch two pillar clicks describe (owner 2026-12-02): centre, passage direction and half width. */
export interface ArchSpan {
  angle: number;
  centre: GroundPoint;
  clamp: ArchSpanClamp;
  halfWidth: number;
  /** The pillar centres the clamped span gives (the second one moves along the line when clamped). */
  pillarA: GroundPoint;
  pillarB: GroundPoint;
}

const toClamp = (halfWidth: number): ArchSpanClamp => {
  if (halfWidth < ARCH_PASSAGE_HALF_WIDTH.min) return "short";
  if (halfWidth > ARCH_PASSAGE_HALF_WIDTH.max) return "long";
  return null;
};

/**
 * The arch whose pillars stand at A and B: pillar centres sit `ARCH_PILLAR_OFFSET` half widths either side of the
 * passage, so the half width is the pillar distance / (2 x offset), clamped to the validator limits (the second
 * pillar slides along the line to the clamped distance). The passage runs across the A-B line.
 */
export const toArchSpan = (pillarA: GroundPoint, clicked: GroundPoint): ArchSpan => {
  const dx = clicked.x - pillarA.x, dz = clicked.z - pillarA.z;
  const distance = Math.hypot(dx, dz);
  const directionX = distance > 0 ? dx / distance : 0;
  const directionZ = distance > 0 ? dz / distance : 1;
  const wanted = distance / (2 * ARCH_PILLAR_OFFSET);
  const halfWidth = Math.min(ARCH_PASSAGE_HALF_WIDTH.max, Math.max(ARCH_PASSAGE_HALF_WIDTH.min, wanted));
  const span = 2 * ARCH_PILLAR_OFFSET * halfWidth;
  const pillarB = { x: pillarA.x + directionX * span, z: pillarA.z + directionZ * span };
  return {
    // the pillars stand along the arch's (-sin, cos) axis of its passage angle
    angle: Math.atan2(-directionX, directionZ),
    centre: { x: roundHundredths((pillarA.x + pillarB.x) / 2), z: roundHundredths((pillarA.z + pillarB.z) / 2) },
    clamp: toClamp(wanted),
    halfWidth: roundHundredths(halfWidth),
    pillarA,
    pillarB
  };
};

/**
 * The arch formation of a span with the arch defaults (`seed`), tall enough for its span thickness: the height
 * field then shows the height the recipe builds.
 */
export const toArchSpanFormation = (span: ArchSpan, seed: number): FormationParams => {
  const defaults = FORMATION_DEFAULTS.arch;
  return {
    ...createFormationParams("arch", span.centre.x, span.centre.z, seed),
    height: roundHundredths(Math.max(defaults.height, getMinArchHeight(span.halfWidth, defaults.passageSpring))),
    passageAngle: span.angle,
    passageHalfWidth: span.halfWidth
  };
};
