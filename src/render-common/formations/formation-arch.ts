import type { FormationParams } from "../../shared/world/rock-formations";
import {
  createColumn, insideBounds, type ColumnSettings, type FormationSolid, type GroundHeight
} from "./column-recipe";
import { archClearHeight, createArchCutter } from "./rock-features";
import { createFacets } from "./sdf-facets";
import { bevelMax, smoothMax, smoothMin, smoothstep } from "./sdf-math";

/** Half distance between the two pillar centres, as a share of the passage half width. */
const PILLAR_OFFSET = 1.92;
/** Without a plateau the pillars rise above the span as rocky peaks (units). */
const PEAK_RISE = 1.6;
/** Without a plateau the span top falls away from its spine into a rough ridge (units). */
const RIDGE_FALL = 0.7;

export interface ArchSolid extends FormationSolid {
  /** Clear height of the passage above its floor (gameplay check: >= 2.5 units, plan section 5). */
  clearHeight: number;
}

/**
 * Arch gate (plan v2, section 5): a pillar pair joined by a bedrock span, with a carved arch passage along
 * `passageAngle`. The passage floor sits on the ground, so units walk through on the heightfield.
 */
export const createArch = (params: FormationParams, ground: GroundHeight,
  base: (params: FormationParams, ground: GroundHeight) => ColumnSettings): ArchSolid => {
  const foot = ground(params.x, params.z);
  const ux = Math.cos(params.passageAngle), uz = Math.sin(params.passageAngle);
  const vx = -uz, vz = ux;
  const offset = params.passageHalfWidth * PILLAR_OFFSET;
  const plateau = params.summit === "plateau";
  const peakRise = plateau ? 0 : PEAK_RISE;
  const pillarAt = (side: number, heightBonus: number, seedOffset: number) => createColumn({
    ...base(params, ground), centerX: params.x + vx * offset * side, centerZ: params.z + vz * offset * side,
    height: params.height + heightBonus + peakRise, seed: params.seed + seedOffset, summit: params.summit
  });
  const left = pillarAt(1, 0, 0);
  const right = pillarAt(-1, 0.8, 50);
  const spanFacets = createFacets(params.seed + 5, 1.6, 1.4);
  const spanDetail = createFacets(params.seed + 6, 0.6, 1.1);
  const passage = { halfWidth: params.passageHalfWidth, spring: params.passageSpring };
  // carve brush cuts also bite into the span (the pillars already carry them)
  const cuts = base(params, ground).cutters;
  const cutter = createArchCutter({
    ...passage, cx: params.x, cz: params.z, floor: foot - 0.05, halfLength: offset * 1.8, pointed: 0,
    seed: params.seed + 3, ux, uz
  });
  const sdf = (x: number, y: number, z: number) => {
    const ox = x - params.x, oz = z - params.z;
    const along = ox * ux + oz * uz, across = ox * vx + oz * vz;
    const ridge = plateau ? 0 : RIDGE_FALL * smoothstep(0.2, 1.55, Math.abs(along));
    const topY = foot + params.height - 0.4 + 0.35 * (across / offset) - ridge +
      (plateau ? 0.35 : 0.6) * spanFacets(x, foot + params.height, z);
    const span = bevelMax(
      bevelMax(Math.abs(across) - offset, Math.abs(along) - 1.55 - 0.3 * spanFacets(x, y, z), 0.4),
      bevelMax(y - topY, foot + archClearHeight(passage) + 1.2 - y, 0.5), 0.5) + 0.12 * spanDetail(x, y, z);
    const leftDistance = insideBounds(left, x, y, z, 0.8) ? left.sdf(x, y, z) : 1e3;
    const rightDistance = insideBounds(right, x, y, z, 0.8) ? right.sdf(x, y, z) : 1e3;
    let distance = smoothMin(smoothMin(leftDistance, rightDistance, 0.6), span, 0.9);
    distance = Math.max(distance, ground(x, z) - 1.6 - y);
    distance = smoothMax(distance, -cutter(x, y, z), 0.25);
    for (const cut of cuts) distance = smoothMax(distance, -cut(x, y, z), 0.2);
    return distance;
  };
  const reach = offset + params.baseRadius + 1.6;
  return {
    bounds: { max: [params.x + reach, foot + params.height + 2.3 + peakRise, params.z + reach],
      min: [params.x - reach, foot - 1.4, params.z - reach] },
    clearHeight: archClearHeight(passage),
    coverAt: (x, y, z, normalY) => Math.max(left.coverAt(x, y, z, normalY), right.coverAt(x, y, z, normalY),
      plateau ? spanCover(foot + params.height, y, normalY) : 0),
    edgeAt: (x, y, z) => Math.max(left.edgeAt(x, y, z), right.edgeAt(x, y, z)),
    foot,
    sdf,
    toneAt: (x, y, z) => left.toneAt(x, y, z),
    top: foot + params.height + 0.8 + peakRise
  };
};

/** Crown-tile cover on a flat span top (plateau summit only). */
const spanCover = (top: number, y: number, normalY: number) =>
  smoothstep(0.6, 0.85, normalY) * smoothstep(top - 1.6, top - 0.9, y);
