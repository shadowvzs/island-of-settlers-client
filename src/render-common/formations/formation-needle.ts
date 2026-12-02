import type { FormationParams } from "../../shared/world/rock-formations";
import { type ColumnSettings, threePointRadius } from "./column-recipe";
import { createRandom, smoothstep, valueNoise2 } from "./sdf-math";

/**
 * A bare-tip pillar (crown 0–1, owner 2026-12-02): a slim needle, not a cone. Its shaft narrows to about the crown
 * plus `baseOverCrown` at the foot (at least `minBase`), keeps `middleShare` of that width at half height (a gentle,
 * slightly convex taper) and carries irregular vertical ribs; the tip keeps the crown radius (at least `minTip`).
 */
export const BARE_TIP = { baseOverCrown: 0.8, middleShare: 0.72, minBase: 0.9, minTip: 0.15 } as const;
/**
 * The needle's ribs: two seeded angular waves (`count` around the shaft) of `depth` share of the local radius, fading
 * toward the tip (`tipFade`); `twist` turns them a little with height so they read as weathered, not turned.
 */
const RIBS = { counts: [5, 3], depth: 0.16, tipFade: 0.55, twist: 0.6 } as const;
/**
 * Softer surface than a full pillar (a shaft under a unit thick would be chewed through): small facets and flare,
 * rounded edges, few flat faces, shallow block beds (`blockSetback`) and no joint seams.
 */
const NEEDLE_SURFACE = { angular: 0.3, bevel: 0.25, facetAmplitude: 0.06, flare: 0.2, jointCount: 0 } as const;
const NEEDLE_BLOCK_SETBACK = 0.05;

/** The bare-tip pillar's slim radii (the saved radii stay as they are). */
export const toNeedleParams = (params: FormationParams): FormationParams => {
  const base = Math.max(BARE_TIP.minBase, params.crownRadius + BARE_TIP.baseOverCrown);
  const tip = Math.max(BARE_TIP.minTip, params.crownRadius);
  return { ...params, baseRadius: base, crownRadius: tip, middleRadius: tip + (base - tip) * BARE_TIP.middleShare };
};

/** Column settings of a needle: its slim radii (toNeedleParams) with a ribbed, gently tapering profile. */
export const toNeedleSettings = (settings: ColumnSettings): ColumnSettings => {
  const random = createRandom(settings.seed + 211);
  const phases = RIBS.counts.map(() => random() * Math.PI * 2);
  const ribAt = (x: number, z: number, elevation: number) => {
    const angle = Math.atan2(z - settings.centerZ, x - settings.centerX) + RIBS.twist * elevation;
    const wave = RIBS.counts.reduce((sum, count, index) =>
      sum + Math.sin(angle * count + phases[index]!) * (index === 0 ? 0.6 : 0.4), 0);
    const irregular = 0.6 + 0.8 * valueNoise2(angle * 1.7, elevation * 3, settings.seed + 13);
    return RIBS.depth * wave * irregular * (1 - RIBS.tipFade * smoothstep(0.4, 1, elevation));
  };
  return {
    ...settings, ...NEEDLE_SURFACE,
    blocks: settings.blocks && { ...settings.blocks, setback: NEEDLE_BLOCK_SETBACK },
    facetAmplitude: Math.min(settings.facetAmplitude, NEEDLE_SURFACE.facetAmplitude),
    profile: (elevation, x, _y, z) => {
      const radius = threePointRadius(settings.baseRadius, settings.middleRadius, settings.crownRadius, elevation);
      return radius * (1 + ribAt(x, z, elevation));
    }
  };
};
