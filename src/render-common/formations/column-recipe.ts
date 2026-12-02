import type { Summit } from "../../shared/world/rock-formations";
import {
  type BlockSample, createBlockField, createJointField, createShelf, dullJointTone, getJointCavity, type Joint,
  type ShelfOptions
} from "./rock-features";
import { createFacets } from "./sdf-facets";
import type { SdfBounds, SignedDistance } from "./sdf-field";
import { bevelMax, clamp, createRandom, smoothMax, smoothMin, smoothstep, valueNoise2 } from "./sdf-math";

/**
 * The shared column recipe behind pillars, hoodoos, buttes and crags (plan v2, section 4): a three-point
 * radius profile (base / middle / crown) with lean, a polygonal cross-section from seeded face planes blended
 * with the round distance, broad simplex facets, finite joints, joint-bounded blocks, a plateau / irregular /
 * pointed summit bevelled into the sides, terraces grown out of the solid and a buried foundation.
 */

export type GroundHeight = (x: number, z: number) => number;

export interface ColumnSettings {
  /** Share of the polygonal face-plane distance against the round distance (0 round .. 1 angular). */
  angular: number;
  baseRadius: number;
  bevel: number;
  /** Block (bed and joint) structure, or null for massive rock (hoodoo necks). */
  blocks: { bedMax: number; bedMin: number; setback: number; spacing: number } | null;
  centerX: number;
  centerZ: number;
  crownRadius: number;
  /** Subtractive passages and cuts (empty space is negative). */
  cutters: readonly SignedDistance[];
  /** Extra union/edit step applied after the core (satellites, cap rocks). */
  extra?: (distance: number, x: number, y: number, z: number) => number;
  faceCount: number;
  facetAmplitude: number;
  /** Outward flare at the foot (sealing into the ground). */
  flare: number;
  ground: GroundHeight;
  height: number;
  jointCount: number;
  leanX: number;
  leanZ: number;
  middleRadius: number;
  /** Optional radius profile override (elevation 0..1 → radius). */
  profile?: (elevation: number, x: number, y: number, z: number) => number;
  seed: number;
  /**
   * The crown carries a ground tile (owner 2026-12-02): the summit and terrace tops are a gently undulating, smooth
   * surface without rock facets; their rims and faces stay rough.
   */
  smoothCrown: boolean;
  summit: Summit;
  terraces: readonly ShelfOptions[];
}

export interface FormationSolid {
  bounds: SdfBounds;
  /** Moss/grass cover on top-facing surfaces near the summit or a terrace, 0..1. */
  coverAt: (x: number, y: number, z: number, normalY: number) => number;
  /** Joint and block edge darkening, 0..1. */
  edgeAt: (x: number, y: number, z: number) => number;
  /** Ground height under the formation centre. */
  foot: number;
  sdf: SignedDistance;
  /** Per-block tone, 0..1. */
  toneAt: (x: number, y: number, z: number) => number;
  top: number;
}

interface FacePlane {
  nx: number;
  nz: number;
  pitch: number;
  push: number;
}

const createFacePlanes = (seed: number, count: number): FacePlane[] => {
  const random = createRandom(seed);
  const offset = random() * Math.PI * 2;
  return Array.from({ length: count }, (_, index) => {
    const angle = offset + (index / count) * Math.PI * 2 + (random() - 0.5) * (Math.PI / count) * 0.9;
    return { nx: Math.cos(angle), nz: Math.sin(angle), pitch: (random() - 0.5) * 0.18, push: (random() - 0.5) * 0.12 };
  });
};

const createColumnJoints = (settings: ColumnSettings, foot: number): Joint[] => {
  const random = createRandom(settings.seed + 3);
  const { centerX, centerZ, height, middleRadius } = settings;
  return Array.from({ length: settings.jointCount }, () => {
    const around = random() * Math.PI * 2;
    const angle = around + Math.PI / 2 + (random() - 0.5) * 0.8;
    return {
      depth: 0.18 + 0.22 * random(), extent: height * (0.18 + 0.25 * random()),
      nx: Math.cos(angle), nz: Math.sin(angle), reach: 1.2 + middleRadius * 0.4, tilt: (random() - 0.5) * 0.8,
      width: 0.12 + 0.06 * random(), x: centerX + Math.cos(around) * middleRadius,
      y: foot + height * (0.3 + 0.5 * random()), z: centerZ + Math.sin(around) * middleRadius
    };
  });
};

/** Eased three-point radius profile: base → middle at half height → crown. */
export const threePointRadius = (base: number, middle: number, crown: number, elevation: number): number =>
  elevation <= 0.5
    ? base + (middle - base) * smoothstep(0, 0.5, elevation)
    : middle + (crown - middle) * smoothstep(0.5, 1, elevation);

/** A solid's bounds grown sideways by `pad` (and up by a third of it): room for parts beyond the column. */
export const padBounds = (solid: FormationSolid, pad: number) => ({
  max: [solid.bounds.max[0] + pad, solid.bounds.max[1] + pad * 0.3, solid.bounds.max[2] + pad] as const,
  min: [solid.bounds.min[0] - pad, solid.bounds.min[1], solid.bounds.min[2] - pad] as const
});

export const createColumn = (settings: ColumnSettings): FormationSolid => {
  const { centerX, centerZ, ground, height, seed } = settings;
  const foot = ground(centerX, centerZ);
  const planes = createFacePlanes(seed, settings.faceCount);
  const broad = createFacets(seed + 1, Math.max(1.3, settings.middleRadius * 0.85), 1.7);
  const fine = createFacets(seed + 2, 0.62, 1.2);
  const joints = createJointField(createColumnJoints(settings, foot));
  const blocks = settings.blocks && createBlockField({
    ...settings.blocks, chamfer: 0.08, dipX: 0.03, dipZ: -0.02, seed: seed + 21, tilt: 0.07,
    y0: foot - 2, y1: foot + height + 2
  });
  const radiusAt = settings.profile ??
    ((elevation: number) => threePointRadius(settings.baseRadius, settings.middleRadius, settings.crownRadius,
      elevation));
  const leanOffset = (above: number) => {
    const k = above / height;
    return [settings.leanX * height * k * k, settings.leanZ * height * k * k] as const;
  };
  const crossSection = (dx: number, dz: number, above: number) => {
    let face = -1e9;
    for (const plane of planes) {
      face = Math.max(face, dx * plane.nx + dz * plane.nz + plane.pitch * (above - height * 0.5) + plane.push);
    }
    return Math.hypot(dx, dz) * (1 - settings.angular) + face * settings.angular;
  };
  const summitAt = (x: number, z: number) => {
    const [lx, lz] = leanOffset(height);
    const radial = crossSection(x - centerX - lx, z - centerZ - lz, height) /
      Math.max(0.3, radiusAt(1, x, foot + height, z));
    const relief = { broad: broad(x, foot + height, z), fine: fine(x, foot + height, z),
      noise: valueNoise2(x * 0.5, z * 0.5, seed), swell: valueNoise2(x * 0.3, z * 0.3, seed + 5) };
    if (settings.smoothCrown) return smoothSummitHeight(settings.summit, foot + height, height, radial, relief);
    return summitHeight(settings.summit, foot + height, height, radial, relief);
  };
  const blockAt = (x: number, y: number, z: number): BlockSample | null => blocks ? blocks(x, y, z) : null;
  const core: SignedDistance = (x, y, z) => {
    const above = y - foot;
    const elevation = clamp(above / height, 0, 1);
    const [lx, lz] = leanOffset(above);
    let side = crossSection(x - centerX - lx, z - centerZ - lz, above) - radiusAt(elevation, x, y, z);
    const shell = 1 - smoothstep(0.8, 2.2, Math.abs(side));
    if (shell > 0) {
      side += shell * (settings.facetAmplitude * 2 * broad(x, y, z) + 0.16 * fine(x, y, z));
      side += shell * joints(x, y, z) * smoothstep(0.5, 1.5, above);
      side += shell * (blockAt(x, y, z)?.displacement ?? 0) * smoothstep(-0.3, 0.6, above);
    }
    side -= settings.flare * (1 - smoothstep(-0.3, 1.2, y - ground(x, z)));
    const distance = bevelMax(side, y - summitAt(x, z), settings.bevel);
    return settings.extra ? settings.extra(distance, x, y, z) : distance;
  };
  const shelves = settings.terraces.map(createShelf);
  const sdf: SignedDistance = (x, y, z) => {
    let distance = core(x, y, z);
    for (const [index, shelf] of shelves.entries()) {
      // a tiled terrace keeps a smooth top: the fine facets fade out toward it
      const fineShare = settings.smoothCrown ? smoothstep(0.2, 0.6, settings.terraces[index]!.top - y) : 1;
      distance = smoothMin(distance, shelf(x, y, z) + 0.12 * fineShare * fine(x, y, z), 0.3);
    }
    distance = Math.max(distance, ground(x, z) - 1.6 - y);
    for (const cutter of settings.cutters) distance = smoothMax(distance, -cutter(x, y, z), 0.2);
    return distance;
  };
  const reach = Math.max(settings.baseRadius, settings.middleRadius, settings.crownRadius) + 1.6 +
    Math.hypot(settings.leanX, settings.leanZ) * height;
  return {
    bounds: {
      max: [centerX + reach, foot + height + 1.4, centerZ + reach],
      min: [centerX - reach, foot - 1.4, centerZ - reach]
    },
    coverAt: (x, y, z, normalY) => Math.max(
      smoothstep(0.62, 0.88, normalY) * smoothstep(foot + height - 1.2, foot + height - 0.35, y),
      terraceCover(settings.terraces, x, y, z, normalY)),
    edgeAt: (x, y, z) => getJointCavity(joints(x, y, z), blocks ? blocks(x, y, z).edge : null),
    foot,
    sdf,
    toneAt: (x, y, z) => dullJointTone(blocks ? blocks(x, y, z).tone : 0.5, joints(x, y, z)),
    top: foot + height
  };
};

/** Facet and noise samples of a summit point (facets about +-0.5, noises 0..1). */
interface SummitRelief {
  broad: number;
  fine: number;
  noise: number;
  /** Low-frequency noise: the gentle undulation of a smooth crown. */
  swell: number;
}

const summitHeight = (summit: Summit, top: number, height: number, radial: number, relief: SummitRelief): number => {
  if (summit === "plateau") {
    return top - 0.22 * smoothstep(0.45, 0.95, radial) - 0.25 * smoothstep(0.95, 1.15, radial) +
      0.18 * relief.fine + 0.12 * (relief.noise - 0.5);
  }
  if (summit === "irregular") {
    return top + 0.9 * relief.broad + 0.35 * relief.fine - 0.6 * smoothstep(0.3, 1.1, radial);
  }
  return top - height * 0.18 * smoothstep(0, 1.1, radial) + 0.5 * relief.broad;
};

/**
 * Summit under a crown tile: the same summit forms without the fine facets and lumps (a levelled, gently undulating
 * top where the tiles and grass sit); only the rim keeps a little roughness before the rounded edge.
 */
const smoothSummitHeight = (summit: Summit, top: number, height: number, radial: number,
  relief: SummitRelief): number => {
  const swell = 0.2 * (relief.swell - 0.5);
  const rim = 0.18 * relief.fine * smoothstep(0.85, 1.1, radial);
  if (summit === "plateau") {
    return top - 0.18 * smoothstep(0.35, 1, radial) - 0.25 * smoothstep(0.95, 1.15, radial) + swell + rim;
  }
  if (summit === "irregular") return top + 0.45 * relief.broad - 0.6 * smoothstep(0.3, 1.1, radial) + swell + rim;
  return top - height * 0.18 * smoothstep(0, 1.1, radial) + 0.3 * relief.broad + swell;
};

/** How far a terrace shelf's anchor sits inside the wall (units): the shelf sticks out its reach minus this. */
export const TERRACE_INSET = 0.35;
/** Least ledge size (protrusion and full width, units) that carries crown cover: smaller ledges stay bare rock. */
const COVERED_LEDGE_MIN = 1.5;

const terraceCover = (terraces: readonly ShelfOptions[], x: number, y: number, z: number, normalY: number) => {
  let cover = 0;
  for (const terrace of terraces) {
    if (Math.min(terrace.reach - TERRACE_INSET, terrace.width * 2) < COVERED_LEDGE_MIN) continue;
    const distance = Math.hypot(x - (terrace.ax + terrace.nx * terrace.reach * 0.5),
      z - (terrace.az + terrace.nz * terrace.reach * 0.5));
    cover = Math.max(cover, smoothstep(0.5, 0.85, normalY) *
      (1 - smoothstep(terrace.width + 0.3, terrace.width + 1.2, distance)) *
      (1 - smoothstep(0.25, 0.7, Math.abs(y - terrace.top))));
  }
  return cover;
};

/** True when the point lies inside the solid's bounds grown by `margin` (cheap skip before evaluating). */
export const insideBounds = (solid: FormationSolid, x: number, y: number, z: number, margin: number): boolean =>
  x > solid.bounds.min[0] - margin && x < solid.bounds.max[0] + margin &&
  y > solid.bounds.min[1] - margin && y < solid.bounds.max[1] + margin &&
  z > solid.bounds.min[2] - margin && z < solid.bounds.max[2] + margin;
