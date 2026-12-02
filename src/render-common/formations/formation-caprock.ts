import { createBlockField, getJointCavity } from "./rock-features";
import { createFacets } from "./sdf-facets";
import { bevelMax, createRandom, smoothstep, valueNoise2 } from "./sdf-math";

/**
 * Hard caprock on a neck (hoodoo caps, and pillars whose crown overhangs their neck; owner 2026-12-02): a faceted
 * cap whose wide form (`wide` 0..1) gets a lobed rim, an underside rising a little toward the rim (a thick edge,
 * thicker over the neck), bedded layers with block joints stepping the rim in and out, a crisp top edge broken by
 * chipped facets of random depth and slope, and a fillet into the neck.
 */
const WIDE_CAP = { fillet: 1.4, lift: 0.2, lobes: 0.14 } as const;
const CAPROCK = {
  beds: { bedMax: 0.95, bedMin: 0.55, chamfer: 0.08, setback: 0.2, spacing: 2.4, tilt: 0.05 },
  bevel: { narrow: 0.38, wide: 0.16 },
  chips: { count: 11, depth: [0.2, 0.75], slope: [0.45, 1.05] },
  tone: 0.6
} as const;
/**
 * A domed underside (pillar caprocks, owner 2026-12-02): it rises from the neck to `rimThickness` under the top at
 * the rim (`curve` > 1 keeps it thick over the neck), lumpy by `lumps` units, with `drips.count` seeded lobes hanging
 * up to `drips.depth` below the rim over `drips.width` radians each.
 */
const DOMED_UNDERSIDE = {
  curve: 1.5, drips: { count: 7, depth: [0.25, 0.6], width: 0.3 }, lumps: 0.28
} as const;

export interface CaprockOptions {
  /** Height of the cap's underside over the neck. */
  bottom: number;
  centerX: number;
  centerZ: number;
  /** Radius of the neck's top (where the underside starts rising toward a wide rim). */
  neckTop: number;
  radius: number;
  /** Set: a domed, lumpy underside with drips, this thick at the rim (else a flat underside lifting a little). */
  rimThickness?: number;
  seed: number;
  /** The cap carries a crown tile: a smooth, gently undulating top instead of facets. */
  smoothCrown: boolean;
  /** Height of the cap's top. */
  top: number;
  /** 0 a plain faceted cap .. 1 full hard caprock. */
  wide: number;
}

/** The rim radius toward (dx, dz): lobed on wide caps, else the cap radius. */
const createRimRadius = (cap: CaprockOptions) => (dx: number, dz: number) => {
  if (cap.wide === 0) return cap.radius;
  const angle = Math.atan2(dz, dx);
  const lobe = valueNoise2(Math.cos(angle) * 1.7, Math.sin(angle) * 1.7, cap.seed + 11) - 0.5;
  return cap.radius * (1 + 2 * WIDE_CAP.lobes * cap.wide * lobe);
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
    const offset = rimRadius(Math.cos(angle), Math.sin(angle)) * Math.cos(tilt) - cut;
    return { offset, outX, outY: Math.sin(tilt), outZ };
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
 * Height of a domed underside over the cap's base at (dx, dz): rising toward the rim along the dome, lumpy, lowered
 * where a drip hangs from the rim.
 */
const createDomedLift = (cap: CaprockOptions, rimThickness: number) => {
  const random = createRandom(cap.seed + 43);
  const { depth, width } = DOMED_UNDERSIDE.drips;
  const drips = Array.from({ length: DOMED_UNDERSIDE.drips.count }, (_, index) => ({
    angle: ((index + random()) / DOMED_UNDERSIDE.drips.count) * Math.PI * 2,
    depth: depth[0] + (depth[1] - depth[0]) * random()
  }));
  const rise = Math.max(0, cap.top - rimThickness - cap.bottom);
  return (dx: number, dz: number, radial: number, rim: number) => {
    const share = smoothstep(cap.neckTop * 0.8, rim, radial);
    const angle = Math.atan2(dz, dx);
    let drip = 0;
    for (const hanging of drips) {
      const apart = Math.abs(Math.atan2(Math.sin(angle - hanging.angle), Math.cos(angle - hanging.angle)));
      drip = Math.max(drip, hanging.depth * smoothstep(width, 0, apart));
    }
    const lumps = DOMED_UNDERSIDE.lumps * (valueNoise2(dx * 0.7, dz * 0.7, cap.seed + 41) - 0.5) * 2;
    return rise * share ** DOMED_UNDERSIDE.curve + lumps * share - drip * smoothstep(0.55, 0.95, share);
  };
};

/** Ten seeded face planes around the cap (its polygonal outline). */
const createCapPlanes = (seed: number) => {
  const random = createRandom(seed + 9);
  return Array.from({ length: 10 }, (_, index) => {
    const angle = (index / 10) * Math.PI * 2 + (random() - 0.5) * 0.3;
    return [Math.cos(angle), Math.sin(angle)] as const;
  });
};

/**
 * The caprock: its SDF, the fillet radius into the neck, the sideways padding of its bounds, and the bed joints'
 * edge shading and tone over the formation's own (`onCap` share above the cap's base).
 */
export const createCaprock = (cap: CaprockOptions) => {
  const { bottom, centerX, centerZ, neckTop, seed, top: topY, wide } = cap;
  const capFacets = createFacets(seed + 10, 0.6, 0.8);
  const capPlanes = createCapPlanes(seed);
  const thickness = topY - bottom;
  const rimRadius = createRimRadius(cap);
  const domedLift = cap.rimThickness === undefined ? null : createDomedLift(cap, cap.rimThickness);
  const chips = wide > 0 ? createChips(seed + 12, rimRadius, topY) : null;
  const beds = wide > 0 ? createBlockField({
    ...CAPROCK.beds, dipX: 0.02, dipZ: -0.015, seed: seed + 31, y0: bottom - 1, y1: topY + 1
  }) : null;
  const bevel = CAPROCK.bevel.narrow + (CAPROCK.bevel.wide - CAPROCK.bevel.narrow) * wide;
  // a tiled cap keeps a smooth top: gentle undulation instead of facets
  const topRelief = cap.smoothCrown
    ? (x: number, z: number) => 0.2 * (valueNoise2(x * 0.3, z * 0.3, seed + 5) - 0.5)
    : (x: number, z: number) => 0.25 * capFacets(x, topY + 3, z);
  const sdf = (x: number, y: number, z: number) => {
    const dx = x - centerX, dz = z - centerZ;
    const rim = rimRadius(dx, dz);
    let face = -1e9;
    for (const [nx, nz] of capPlanes) face = Math.max(face, dx * nx + dz * nz);
    const tilt = 0.08 * dx - 0.05 * dz;
    const radial = Math.hypot(dx, dz);
    const layered = beds ? wide * beds(x, y, z).displacement : 0;
    const side = 0.55 * (face - rim) + 0.45 * (radial - rim) + 0.3 * capFacets(x, y, z) - layered;
    const droop = 0.22 * (1 - wide) * Math.max(0, face - rim * 0.6);
    const lift = domedLift
      ? domedLift(dx, dz, radial, rim)
      : wide * WIDE_CAP.lift * thickness * smoothstep(neckTop, rim, radial);
    const under = bottom + tilt + lift - y - droop + 0.12 * capFacets(x, y - 2, z);
    const top = bevelMax(side, y - topY - tilt - topRelief(x, z), bevel);
    const chipped = chips ? Math.max(top, chips(dx, y - tilt, dz)) : top;
    return bevelMax(chipped, under, 0.35);
  };
  /** On the caprock (above the cap's base) the bed joints shade and tone the stone. */
  const onCap = (y: number) => wide * smoothstep(bottom - 0.75, bottom - 0.15, y);
  return {
    edgeAt: (formationEdge: number, x: number, y: number, z: number) => {
      const share = beds ? onCap(y) : 0;
      if (share === 0) return formationEdge;
      return Math.max(formationEdge, share * getJointCavity(0, beds!(x, y, z).edge));
    },
    fillet: 0.38 + wide * WIDE_CAP.fillet,
    pad: cap.radius * (1 + WIDE_CAP.lobes * wide),
    sdf,
    toneAt: (formationTone: number, x: number, y: number, z: number) => {
      const share = beds ? onCap(y) * CAPROCK.tone : 0;
      return share === 0 ? formationTone : formationTone + (beds!(x, y, z).tone - formationTone) * share;
    }
  };
};
