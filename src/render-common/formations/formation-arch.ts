import { ARCH_LIMITS } from "../../shared/world/rock-arch";
import type { FormationParams } from "../../shared/world/rock-formations";
import type { ColumnSettings, FormationSolid, GroundHeight } from "./column-recipe";
import { createGateCutter } from "./formation-arch-gate";
import {
  createBlockField, createJointField, dullJointTone, getJointCavity, type Joint
} from "./rock-features";
import { createFacets, type FacetField } from "./sdf-facets";
import { bevelMax, clamp, createRandom, smoothMax, smoothstep, valueNoise2 } from "./sdf-math";

/**
 * The arch's rock mass: its extra depth at the foot and lean-in of its ends toward the top (a mass that widens
 * downward), the rounding of its ends (share of the smaller half extent), the rise of its top over the arch height
 * (keeps the least rock over the gate through the top's undulation) and the rounding of its top edge (rough rock,
 * smooth tiled crown).
 */
const MASS = {
  bevel: { rough: 0.5, smooth: 0.75 }, endLean: 0.05, endRound: 0.85, footSpread: 0.25, topRise: 0.25
} as const;
/** Blocks and beds of the mass faces (the column recipe's block structure). */
const MASS_BLOCKS = { bedMax: 2.4, bedMin: 1.1, chamfer: 0.08, setback: 0.2, spacing: 1.35, tilt: 0.07 } as const;
/**
 * Without a plateau the mass top sags over the gate between its ends (at most `saddle` units, never into the least
 * rock above the gate) and falls from its spine toward the faces (`ridge`, a pointed summit further).
 */
const SUMMIT_FORM = { ridge: { irregular: 0.7, pointed: 1.3 }, saddle: 1.6 } as const;
/** Margin of rock kept over the least rock above the gate through the top's undulation (units). */
const ROCK_MARGIN = 0.15;
/** How far the gate cut reaches past the mass faces (units). */
const GATE_OVERRUN = 3;

export interface ArchSolid extends FormationSolid {
  /** Clear height of the gate above its floor (gameplay: >= ARCH_LIMITS.clearance). */
  clearHeight: number;
}

/** The mass's frame: centre, passage axis (u along the passage, v across) and half extents. */
interface MassFrame {
  foot: number;
  halfDepth: number;
  halfWidth: number;
  params: FormationParams;
  smoothCrown: boolean;
  topFacets: FacetField;
  ux: number;
  uz: number;
}

const toLocal = (frame: MassFrame, x: number, z: number) => {
  const ox = x - frame.params.x, oz = z - frame.params.z;
  return { across: -ox * frame.uz + oz * frame.ux, along: ox * frame.ux + oz * frame.uz };
};

/**
 * Height of the mass top over (x, z): level on a plateau (gentle undulation under a tiled crown, rock facets
 * without); other summits sag over the gate between higher ends and fall from the spine into a ridge. The top never
 * comes closer than the least rock to the gate.
 */
const getMassTop = (frame: MassFrame, x: number, z: number) => {
  const { foot, halfDepth, halfWidth, params, smoothCrown, topFacets } = frame;
  const { across, along } = toLocal(frame, x, z);
  const least = foot + params.gateHeight + ARCH_LIMITS.rockAbove + ROCK_MARGIN;
  const relief = smoothCrown
    ? 0.2 * (valueNoise2(x * 0.3, z * 0.3, params.seed + 4) - 0.5)
    : (params.summit === "irregular" ? 0.9 : 0.35) * topFacets(x, foot + params.height, z);
  const top = foot + params.height + MASS.topRise + relief;
  if (params.summit === "plateau") return Math.max(top, least);
  const room = Math.max(0, top - least);
  const saddle = Math.min(SUMMIT_FORM.saddle, room) *
    (1 - smoothstep(params.gateWidth / 2, halfWidth * 0.85, Math.abs(across)));
  const ridge = SUMMIT_FORM.ridge[params.summit] * smoothstep(0.2, halfDepth, Math.abs(along));
  return Math.max(top - saddle - ridge, least);
};

/** Joints on the two long faces of the mass (finite oblique seams, as on the columns). */
const createMassJoints = (frame: MassFrame): Joint[] => {
  const { foot, halfDepth, halfWidth, params, ux, uz } = frame;
  const random = createRandom(params.seed + 3);
  return Array.from({ length: params.jointCount }, () => {
    const side = random() < 0.5 ? -1 : 1;
    const across = (random() * 2 - 1) * halfWidth * 0.85;
    const angle = Math.atan2(uz, ux) + Math.PI / 2 + (random() - 0.5) * 0.8;
    return {
      depth: 0.18 + 0.22 * random(), extent: params.height * (0.18 + 0.25 * random()),
      nx: Math.cos(angle), nz: Math.sin(angle), reach: 2, tilt: (random() - 0.5) * 0.8, width: 0.12 + 0.06 * random(),
      x: params.x + ux * halfDepth * side - uz * across, y: foot + params.height * (0.3 + 0.5 * random()),
      z: params.z + uz * halfDepth * side + ux * across
    };
  });
};

/** Signed distance of the mass's plan outline at an elevation share: a rectangle with rounded ends. */
const getOutline = (frame: MassFrame, across: number, along: number, elevation: number) => {
  const halfWidth = frame.halfWidth * (1 - MASS.endLean * elevation);
  const halfDepth = frame.halfDepth * (1 + MASS.footSpread * (1 - elevation));
  const round = Math.min(halfWidth, halfDepth) * MASS.endRound;
  const qx = Math.abs(across) - (halfWidth - round), qz = Math.abs(along) - (halfDepth - round);
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - round;
};

/**
 * Arch (plan v2, section 5; owner 2026-12-02): a solid rock mass `archWidth` wide, `height` high and `archThickness`
 * deep, with a gate `gateWidth` x `gateHeight` cut through its middle along `passageAngle`. The rock either side of
 * the gate is the pillars; everything above the gate is solid rock, so a tall arch reads as an opening through a rock
 * mass and only an arch barely above its gate as a slim bridge. The gate floor sits on the ground: units walk through.
 */
export const createArch = (params: FormationParams, ground: GroundHeight,
  base: (params: FormationParams, ground: GroundHeight) => ColumnSettings): ArchSolid => {
  const settings = base(params, ground);
  const foot = ground(params.x, params.z);
  const frame: MassFrame = {
    foot, halfDepth: params.archThickness / 2, halfWidth: params.archWidth / 2, params,
    smoothCrown: settings.smoothCrown, topFacets: createFacets(params.seed + 5, 1.6, 1.4),
    ux: Math.cos(params.passageAngle), uz: Math.sin(params.passageAngle)
  };
  const broad = createFacets(params.seed + 1, 1.7, 1.7);
  const detail = createFacets(params.seed + 6, 0.6, 1.1);
  const joints = createJointField(createMassJoints(frame));
  const blocks = createBlockField({
    ...MASS_BLOCKS, dipX: 0.03, dipZ: -0.02, seed: params.seed + 23, y0: foot - 2, y1: foot + params.height + 3
  });
  const gate = createGateCutter({
    cx: params.x, cz: params.z, floor: ground, halfLength: frame.halfDepth * 1.3 + GATE_OVERRUN,
    halfWidth: params.gateWidth / 2, height: params.gateHeight, roundness: params.gateRoundness, seed: params.seed + 3,
    ux: frame.ux, uz: frame.uz
  });
  const bevel = frame.smoothCrown ? MASS.bevel.smooth : MASS.bevel.rough;
  const mass = (x: number, y: number, z: number) => {
    const { across, along } = toLocal(frame, x, z);
    const above = y - foot;
    let side = getOutline(frame, across, along, clamp(above / params.height, 0, 1));
    const shell = 1 - smoothstep(0.8, 2.2, Math.abs(side));
    if (shell > 0) {
      side += shell * (params.facetAmplitude * 2 * broad(x, y, z) + joints(x, y, z) * smoothstep(0.5, 1.5, above));
      side += shell * blocks(x, y, z).displacement * smoothstep(-0.3, 0.6, above);
    }
    const top = getMassTop(frame, x, z);
    // a tiled crown keeps its top smooth: the fine detail fades out toward it
    const fineShare = frame.smoothCrown ? smoothstep(0.25, 0.9, top - y) : 1;
    return bevelMax(side - settings.flare * (1 - smoothstep(-0.3, 1.2, y - ground(x, z))), y - top, bevel) +
      0.14 * fineShare * detail(x, y, z);
  };
  const sdf = (x: number, y: number, z: number) => {
    let distance = Math.max(mass(x, y, z), ground(x, z) - 1.6 - y);
    distance = smoothMax(distance, -gate(x, y, z), 0.25);
    for (const cut of settings.cutters) distance = smoothMax(distance, -cut(x, y, z), 0.2);
    return distance;
  };
  const reach = Math.hypot(frame.halfWidth, frame.halfDepth * (1 + MASS.footSpread)) + 1.6;
  return {
    bounds: { max: [params.x + reach, foot + params.height + 1.6, params.z + reach],
      min: [params.x - reach, foot - 1.4, params.z - reach] },
    clearHeight: params.gateHeight,
    coverAt: (x, y, z, normalY) => {
      const top = getMassTop(frame, x, z);
      return smoothstep(0.6, 0.85, normalY) * smoothstep(top - 1.4, top - 0.7, y);
    },
    edgeAt: (x, y, z) => getJointCavity(joints(x, y, z), blocks(x, y, z).edge),
    foot,
    sdf,
    toneAt: (x, y, z) => dullJointTone(blocks(x, y, z).tone, joints(x, y, z)),
    top: foot + params.height + 0.8
  };
};
