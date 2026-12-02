import type { FormationParams } from "../../shared/world/rock-formations";
import {
  type ColumnSettings, createColumn, type FormationSolid, type GroundHeight, padBounds
} from "./column-recipe";
import { createCaprock } from "./formation-caprock";
import { smoothMin, smoothstep } from "./sdf-math";

/** Share of the hoodoo height where the cap rock starts (the neck below, the cap above). */
export const HOODOO_CAP_SHARE = 0.74;
/**
 * How far a cap overhangs its neck top (units) before it counts as wide (owner option 2026-12-02: a mushroom cap
 * twice the base): a wide cap becomes hard caprock (formation-caprock.ts). Caps up to `from` (every default hoodoo)
 * keep the original shape.
 */
const WIDE_CAP = { from: 1.5, to: 5 } as const;

/**
 * Hoodoo (plan v2, section 4.1): a flared neck under a faceted cap. Wide (mushroom) caps become bedded caprock with
 * a lobed, chipped rim; the bed joints shade as hairlines like the wall skirt's blocks.
 */
export const createHoodoo = (params: FormationParams, ground: GroundHeight,
  base: (params: FormationParams, ground: GroundHeight) => ColumnSettings): FormationSolid => {
  const foot = ground(params.x, params.z);
  const capBottom = foot + params.height * HOODOO_CAP_SHARE;
  const neck = (elevation: number) => params.baseRadius +
    (params.middleRadius * 0.73 - params.baseRadius) * smoothstep(0, 0.58, elevation) +
    0.26 * smoothstep(0.6, 0.76, elevation) + 0.08 * smoothstep(0.76, 0.9, elevation);
  const neckTop = neck(HOODOO_CAP_SHARE);
  const settings = base(params, ground);
  const cap = createCaprock({
    bottom: capBottom + 0.15, centerX: params.x + 0.25, centerZ: params.z - 0.15, neckTop, radius: params.capRadius,
    seed: params.seed, smoothCrown: settings.smoothCrown, top: foot + params.height + 0.05,
    wide: smoothstep(WIDE_CAP.from, WIDE_CAP.to, params.capRadius - neckTop)
  });
  const solid = createColumn({
    ...settings, bevel: 0.2, blocks: null, flare: 0.55,
    extra: (distance, x, y, z) => smoothMin(Math.max(distance, y - capBottom - 0.4), cap.sdf(x, y, z), cap.fillet),
    profile: (elevation) => neck(elevation)
  });
  return {
    ...solid,
    bounds: padBounds(solid, cap.pad),
    edgeAt: (x, y, z) => cap.edgeAt(solid.edgeAt(x, y, z), x, y, z),
    toneAt: (x, y, z) => cap.toneAt(solid.toneAt(x, y, z), x, y, z)
  };
};
