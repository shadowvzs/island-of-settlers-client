import type { FormationParams } from "../../shared/world/rock-formations";
import {
  type ColumnSettings, createColumn, type FormationSolid, type GroundHeight, padBounds
} from "./column-recipe";
import { createBlockField, getJointCavity } from "./rock-features";
import { createFacets } from "./sdf-facets";
import { bevelMax, createRandom, smoothMin, smoothstep, valueNoise2 } from "./sdf-math";

/** Share of the hoodoo height where the cap rock starts (the neck below, the cap above). */
const HOODOO_CAP_SHARE = 0.74;
/**
 * How far a cap overhangs its neck top (units) before it counts as wide (owner option 2026-12-02: a mushroom cap
 * twice the base): a wide cap gets a lobed rim, an underside rising a little toward the rim (a thick edge, thicker
 * over the neck) and a fillet into the neck. Caps up to `from` (every default hoodoo) keep the original shape.
 */
const WIDE_CAP = { fillet: 1.4, from: 1.5, lift: 0.2, lobes: 0.14, to: 5 } as const;
/**
 * A wide cap reads as hard caprock (2026-12-02 review): bedded layers with block joints stepping the rim in and out
 * (`beds`), a crisp top edge (`bevel`) broken by chipped facets of random depth and slope (`chips`).
 */
const CAPROCK = {
  beds: { bedMax: 0.95, bedMin: 0.55, chamfer: 0.08, setback: 0.2, spacing: 2.4, tilt: 0.05 },
  bevel: { narrow: 0.38, wide: 0.16 },
  chips: { count: 11, depth: [0.2, 0.75], slope: [0.45, 1.05] },
  tone: 0.6
} as const;

/** The rim radius toward (dx, dz): lobed on wide caps, else the cap radius. */
const createRimRadius = (params: FormationParams, wide: number) => (dx: number, dz: number) => {
  if (wide === 0) return params.capRadius;
  const angle = Math.atan2(dz, dx);
  const lobe = valueNoise2(Math.cos(angle) * 1.7, Math.sin(angle) * 1.7, params.seed + 11) - 0.5;
  return params.capRadius * (1 + 2 * WIDE_CAP.lobes * wide * lobe);
};

type RimRadius = ReturnType<typeof createRimRadius>;

/**
 * Chipped facets along a wide cap's top edge: planes sloping down and out, each pushed `depth` into the rim at its
 * angle (positive inside the cut). Their union with the cap's top bevel breaks the rim into broken edge facets.
 */
const createChips = (seed: number, rimRadius: RimRadius, top: number) => {
  const random = createRandom(seed);
  const { count, depth, slope } = CAPROCK.chips;
  const chips = Array.from({ length: count }, (_, index) => {
    const angle = ((index + 0.3 + 0.4 * random()) / count) * Math.PI * 2;
    const tilt = slope[0] + (slope[1] - slope[0]) * random();
    const cut = depth[0] + (depth[1] - depth[0]) * random();
    const outX = Math.cos(angle) * Math.cos(tilt), outZ = Math.sin(angle) * Math.cos(tilt);
    // the plane passes `cut` inside the rim's top corner at this angle
    return { offset: rimRadius(Math.cos(angle), Math.sin(angle)) * Math.cos(tilt) - cut, outX, outY: Math.sin(tilt), outZ };
  });
  return (dx: number, y: number, dz: number) => {
    let distance = -1e9;
    for (const chip of chips) {
      distance = Math.max(distance, dx * chip.outX + dz * chip.outZ + (y - top) * chip.outY - chip.offset);
    }
    return distance;
  };
};

/**
 * Hoodoo (plan v2, section 4.1): a flared neck under a faceted cap. Wide (mushroom) caps become bedded caprock with
 * a lobed, chipped rim; the bed joints shade as hairlines like the wall skirt's blocks.
 */
export const createHoodoo = (params: FormationParams, ground: GroundHeight,
  base: (params: FormationParams, ground: GroundHeight) => ColumnSettings): FormationSolid => {
  const foot = ground(params.x, params.z);
  const capBottom = foot + params.height * HOODOO_CAP_SHARE;
  const capFacets = createFacets(params.seed + 10, 0.6, 0.8);
  const random = createRandom(params.seed + 9);
  const capPlanes = Array.from({ length: 10 }, (_, index) => {
    const angle = (index / 10) * Math.PI * 2 + (random() - 0.5) * 0.3;
    return [Math.cos(angle), Math.sin(angle)] as const;
  });
  const neck = (elevation: number) => params.baseRadius +
    (params.middleRadius * 0.73 - params.baseRadius) * smoothstep(0, 0.58, elevation) +
    0.26 * smoothstep(0.6, 0.76, elevation) + 0.08 * smoothstep(0.76, 0.9, elevation);
  const neckTop = neck(HOODOO_CAP_SHARE);
  const wide = smoothstep(WIDE_CAP.from, WIDE_CAP.to, params.capRadius - neckTop);
  const capThickness = params.height * (1 - HOODOO_CAP_SHARE);
  const topY = foot + params.height + 0.05;
  const rimRadius = createRimRadius(params, wide);
  const chips = wide > 0 ? createChips(params.seed + 12, rimRadius, topY) : null;
  const beds = wide > 0 ? createBlockField({
    ...CAPROCK.beds, dipX: 0.02, dipZ: -0.015, seed: params.seed + 31, y0: capBottom - 1, y1: topY + 1
  }) : null;
  const bevel = CAPROCK.bevel.narrow + (CAPROCK.bevel.wide - CAPROCK.bevel.narrow) * wide;
  const cap = (x: number, y: number, z: number) => {
    const dx = x - params.x - 0.25, dz = z - params.z + 0.15;
    const rim = rimRadius(dx, dz);
    let face = -1e9;
    for (const [nx, nz] of capPlanes) face = Math.max(face, dx * nx + dz * nz);
    const tilt = 0.08 * dx - 0.05 * dz;
    const radial = Math.hypot(dx, dz);
    const layered = beds ? wide * beds(x, y, z).displacement : 0;
    const side = 0.55 * (face - rim) + 0.45 * (radial - rim) + 0.3 * capFacets(x, y, z) - layered;
    const droop = 0.22 * (1 - wide) * Math.max(0, face - rim * 0.6);
    const lift = wide * WIDE_CAP.lift * capThickness * smoothstep(neckTop, rim, radial);
    const under = capBottom + 0.15 + tilt + lift - y - droop + 0.12 * capFacets(x, y - 2, z);
    const top = bevelMax(side, y - topY - tilt - 0.25 * capFacets(x, y + 3, z), bevel);
    const chipped = chips ? Math.max(top, chips(dx, y - tilt, dz)) : top;
    return bevelMax(chipped, under, 0.35);
  };
  const fillet = 0.38 + wide * WIDE_CAP.fillet;
  const solid = createColumn({
    ...base(params, ground), bevel: 0.2, blocks: null, flare: 0.55,
    extra: (distance, x, y, z) => smoothMin(Math.max(distance, y - capBottom - 0.4), cap(x, y, z), fillet),
    profile: (elevation) => neck(elevation)
  });
  /** On the caprock (above the cap's base) the bed joints shade and tone the stone. */
  const onCap = (y: number) => wide * smoothstep(capBottom - 0.6, capBottom, y);
  return {
    ...solid,
    bounds: padBounds(solid, params.capRadius * (1 + WIDE_CAP.lobes * wide)),
    edgeAt: (x, y, z) => {
      const share = beds ? onCap(y) : 0;
      if (share === 0) return solid.edgeAt(x, y, z);
      return Math.max(solid.edgeAt(x, y, z), share * getJointCavity(0, beds!(x, y, z).edge));
    },
    toneAt: (x, y, z) => {
      const share = beds ? onCap(y) * CAPROCK.tone : 0;
      const tone = solid.toneAt(x, y, z);
      return share === 0 ? tone : tone + (beds!(x, y, z).tone - tone) * share;
    }
  };
};
