import { RAMP_LIMITS, RAMP_RISE, type RampParams, type RampPoint } from "../../ramps";
import type { WorldData } from "../../world-data";
import type { EditRefusal } from "../edit-refusal";
import { EASED_PEAK, RAMP_LAYOUT, RAMP_MIN_DROP } from "./constants";
import type { RampPlan } from "./ramp-apply";
import { findLayoutMisfit, findLayoutSite, findWallNormal, type LayoutSite } from "./ramp-layout-fit";
import {
  getQuarterRadius, getTurnSide, type GroundDirection, type LayoutFrame, layStraight, laySwitchback, layTurn
} from "./ramp-layout-geometry";
import { createRampCentreline, toStoredRampPath } from "./ramp-path";
import { createDropProfile } from "./ramp-profile";
import { checkRampChange } from "./ramp-sculpt";

/** The smart layout's modes (owner Q21; the spiral is a later milestone). */
export const RAMP_LAYOUT_MODES = ["auto", "straight", "turnLeft", "turnRight", "switchback"] as const;
export type RampLayoutMode = typeof RAMP_LAYOUT_MODES[number];

/** A layout to work out: the new ramp's settings, its start on the lip and a point along the way down. */
export interface RampLayoutRequest {
  /** A point the way down points at (the drag's end or the second click). */
  aim: RampPoint;
  /** The aim's own direction (Shift held); otherwise the way down snaps to the wall's normal at the start. */
  free?: boolean;
  mode: RampLayoutMode;
  /** The new ramp (its path is replaced by the layout). */
  ramp: RampParams;
  start: RampPoint;
}

/** A worked out layout: its stored path, its plan (null when it does not fit) and why it may not stand. */
export interface RampLayout {
  path: RampPoint[];
  plan: RampPlan | null;
  refusal: EditRefusal | null;
}

/** One shape the layout tries. */
type LayoutCandidate =
  | { kind: "straight" }
  | { kind: "turn"; left: boolean }
  | { kind: "switchback"; left: boolean; legLength: number };

const SWITCHBACKS = (left: boolean) => RAMP_LAYOUT.legLengths.map(legLength =>
  ({ kind: "switchback", left, legLength }) as const);

const CANDIDATES: Record<RampLayoutMode, readonly LayoutCandidate[]> = {
  auto: [
    { kind: "straight" }, { kind: "turn", left: true }, { kind: "turn", left: false },
    ...SWITCHBACKS(true), ...SWITCHBACKS(false)
  ],
  straight: [{ kind: "straight" }],
  switchback: [...SWITCHBACKS(true), ...SWITCHBACKS(false)],
  turnLeft: [{ kind: "turn", left: true }],
  turnRight: [{ kind: "turn", left: false }]
};

/** Rounds that fit a layout's legs to the slope length it needs (the turns' landings take some). */
const LENGTH_ROUNDS = 3;
/** Slope length shortfall (cells) a layout's legs may keep. */
const LENGTH_TOLERANCE = 0.5;
/** Least growth of a layout that came out too steep. */
const MIN_GROWTH = 1.08;

interface CandidateLayout {
  /** Arc length up to which the ribbon may cross the start's wall. */
  crossing: number;
  /** The centreline for an extra length on each adjustable run. */
  build: (extra: number) => RampPoint[];
  /** Runs the extra length is added to. */
  runs: number;
}

/** The candidate's geometry for a slope length `needed`. */
const describeCandidate = (candidate: LayoutCandidate, frame: LayoutFrame, site: LayoutSite,
  ramp: RampParams, needed: number): CandidateLayout => {
  const { landing, width } = ramp;
  if (candidate.kind === "straight") {
    return {
      build: extra => layStraight(frame.start, frame.down, needed + 2 * landing + extra),
      crossing: site.foot + width / 2 + 1, runs: 1
    };
  }
  const radius = getQuarterRadius(width);
  const crossing = Math.max(landing + 1, site.foot + RAMP_LAYOUT.turnClearance + width / 2 - radius);
  const turned = { ...frame, side: getTurnSide(frame.down, candidate.left) };
  const crossed = crossing + (Math.PI / 2) * radius;
  if (candidate.kind === "turn") {
    const leg = needed - crossing + width;
    return { build: extra => layTurn(turned, width, crossing, leg + extra), crossing: crossed, runs: 1 };
  }
  const legs = Math.max(2, Math.ceil((needed - crossing) / candidate.legLength));
  const length = (needed - crossing) / legs + width;
  const build = (extra: number) => laySwitchback(turned, width, crossing, legs, length + extra);
  return { build, crossing: crossed, runs: legs };
};

/** The candidate's stored path and centreline with legs fitted to the slope length it needs. */
const sizeCandidate = (layout: CandidateLayout, ramp: RampParams, needed: number) => {
  let extra = 0, path = toStoredRampPath(layout.build(extra)), line = createRampCentreline(path);
  for (let round = 0; round < LENGTH_ROUNDS && line; round += 1) {
    const slope = createDropProfile(line, ramp.profile, ramp.landing, ramp.width).slope;
    if (Math.abs(needed - slope) < LENGTH_TOLERANCE) break;
    extra += (needed - slope) / layout.runs;
    path = toStoredRampPath(layout.build(extra));
    line = createRampCentreline(path);
  }
  return { line, path };
};

/** The steepest surface cell's rise of the planned ramp (0 without a shape). */
const findSteepest = (plan: RampPlan, ramp: RampParams) =>
  Math.max(0, ...(plan.shapes.get(ramp.id)?.rises.values() ?? []));

interface LayoutAttempt {
  frame: LayoutFrame;
  ramps: readonly RampParams[];
  request: RampLayoutRequest;
  site: LayoutSite;
}

/**
 * One candidate laid out, fitted and shaped; lengthened while its steepest cell is over the buildable rise (a few
 * rounds: it may end road-only, shown yellow). A misfit or a refusal about the ramp itself ends it.
 */
const tryCandidate = (world: WorldData, attempt: LayoutAttempt, candidate: LayoutCandidate,
  needed: number): RampLayout => {
  const { frame, ramps, request, site } = attempt;
  let length = needed, last: RampLayout | null = null;
  for (let round = 0; round < RAMP_LAYOUT.sizingRounds; round += 1) {
    const layout = describeCandidate(candidate, frame, site, request.ramp, length);
    const { line, path } = sizeCandidate(layout, request.ramp, length);
    if (!line || line.length > RAMP_LIMITS.maxLength) {
      return last ?? { path, plan: null, refusal: "rampLayoutEdge" };
    }
    const misfit = findLayoutMisfit(world, line, { crossing: layout.crossing, site, width: request.ramp.width });
    // a lengthened layout that no longer fits leaves the last one that did (road-only: shown yellow)
    if (misfit) return last ?? { path, plan: null, refusal: misfit };
    const ramp = { ...request.ramp, path };
    const { plan, refusal } = checkRampChange(world, ramps, [...ramps, ramp]);
    last = { path, plan, refusal };
    if (refusal && refusal !== "rampSteep") return last;
    const steepest = findSteepest(plan, ramp);
    if (!refusal && steepest <= RAMP_RISE.buildable) return last;
    length *= Math.max(MIN_GROWTH, steepest / (RAMP_RISE.buildable * RAMP_LAYOUT.riseMargin));
  }
  return last!;
};

/** How much steeper a cell's corner range reads along a direction than the grade (1 straight, 1.41 diagonal). */
const getDirectionRise = (down: GroundDirection) => Math.abs(down.x) + Math.abs(down.z);

/** The slope length a drop needs at the buildable rise (plan 3.4: the profile's peak and the direction). */
const getNeededSlope = (drop: number, ramp: RampParams, down: GroundDirection) =>
  (drop * (ramp.profile === "eased" ? EASED_PEAK : 1) * getDirectionRise(down)) /
  (RAMP_RISE.buildable * RAMP_LAYOUT.riseMargin);

/**
 * The smart layout (owner Q21): from a start on the upper lip and the way down, the slope length the drop needs
 * (eased peak, direction, landings) laid out as the mode asks; Auto takes the first shape that fits (straight, a
 * turn either way, then switchbacks with ever shorter legs). The way down faces the wall's normal at the start unless
 * the request is free. The result is an ordinary stored path. Null until the aim points somewhere.
 */
export const layoutRamp = (world: WorldData, ramps: readonly RampParams[],
  request: RampLayoutRequest): RampLayout | null => {
  const dx = request.aim.x - request.start.x, dz = request.aim.z - request.start.z, aim = Math.hypot(dx, dz);
  if (aim < 1) return null;
  const aimed = { x: dx / aim, z: dz / aim };
  const down = request.free ? aimed : findWallNormal(world, request.start, aimed) ?? aimed;
  const site = findLayoutSite(world, request.start, down);
  const refusedStart: RampLayout = { path: [request.start, request.aim], plan: null, refusal: "rampLayoutStart" };
  if (!site || site.topHeight - site.footHeight < RAMP_MIN_DROP) return refusedStart;
  const attempt: LayoutAttempt = { frame: { down, side: down, start: site.start }, ramps, request, site };
  const needed = getNeededSlope(site.topHeight - site.footHeight, request.ramp, down);
  let first: RampLayout | null = null;
  for (const candidate of CANDIDATES[request.mode]) {
    const layout = tryCandidate(world, attempt, candidate, needed);
    if (!layout.refusal) return layout;
    first ??= layout;
  }
  return first;
};
