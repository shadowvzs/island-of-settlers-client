import { MAX_FORMATION_HEIGHT } from "../../shared/world/editing/cliffs/constants";
import { sampleSmooth } from "../../shared/world/grid-geometry";
import { ARCH_LIMITS, getMaxGateHeight } from "../../shared/world/rock-arch";
import {
  type FormationParams, type GateCut, MAX_FORMATION_CUTS, rockFormations, type SphereCut
} from "../../shared/world/rock-formations";
import type { WorldData } from "../../shared/world/world-data";
import { editorMessage, type EditorText, MAP_EDITOR_MESSAGES as M } from "./messages";
import { toValueAsNumber } from "./section-store";

/** Carve radius and height above the ground (the panel fields' bounds and the new-field defaults). */
export const CARVE_RADIUS = { fallback: 1.2, max: 6, min: 0.2 } as const;
export const CARVE_HEIGHT = { fallback: 1.5, max: 40, min: 0 } as const;
/** A carved gate's width and clear height (the arch gate limits) and their new-field defaults. */
export const CARVE_GATE_WIDTH = {
  fallback: 4, max: ARCH_LIMITS.gateWidth.max, min: ARCH_LIMITS.gateWidth.min
} as const;
export const CARVE_GATE_HEIGHT = {
  fallback: 3.5, max: getMaxGateHeight(MAX_FORMATION_HEIGHT), min: ARCH_LIMITS.clearance
} as const;
/** The carve brush shapes: a sphere (niches, overhangs, caves) or a walkable gate through the formation. */
export const CARVE_SHAPES = ["sphere", "gate"] as const;
export type CarveShape = (typeof CARVE_SHAPES)[number];
/** Drag distance (cells) from which a gate stroke turns the gate along the drag. */
const GATE_TURN_DISTANCE = 0.5;
/** How far beyond its widest radius a click still carves a formation (world units). */
const CARVE_REACH_MARGIN = 1.5;
/** Drag spacing of the carve brush as a share of the cut radius. */
const CARVE_SPACING_SHARE = 0.6;

interface GroundPoint {
  x: number;
  z: number;
}

interface SphereSettings {
  height: number;
  radius: number;
  shape: "sphere";
}

interface GateSettings {
  height: number;
  shape: "gate";
  width: number;
}

type CarveSettings = GateSettings | SphereSettings;

/** The carve fields of the formation section. */
export interface CarveFields {
  carveGateHeight: string;
  carveGateWidth: string;
  carveHeight: string;
  carveRadius: string;
  carveShape: string;
}

const roundHundredths = (value: number) => Math.round(value * 100) / 100;

const isWithin = (value: number, limits: { max: number; min: number }) =>
  Number.isFinite(value) && value >= limits.min && value <= limits.max;

/** The carve fields of the chosen shape as numbers, or null when one is outside its bounds. */
export const toCarveSettings = (fields: CarveFields): CarveSettings | null => {
  if (fields.carveShape === "gate") {
    const height = toValueAsNumber(fields.carveGateHeight);
    const width = toValueAsNumber(fields.carveGateWidth);
    if (!isWithin(height, CARVE_GATE_HEIGHT) || !isWithin(width, CARVE_GATE_WIDTH)) return null;
    return { height, shape: "gate", width };
  }
  const height = toValueAsNumber(fields.carveHeight);
  const radius = toValueAsNumber(fields.carveRadius);
  if (!isWithin(height, CARVE_HEIGHT) || !isWithin(radius, CARVE_RADIUS)) return null;
  return { height, radius, shape: "sphere" };
};

/** The ring of the carve brush: the sphere's radius or half the gate's width. */
export const getCarveRingRadius = (settings: CarveSettings) =>
  settings.shape === "gate" ? settings.width / 2 : settings.radius;

/** How far from its centre a formation reaches (an arch: its rock mass; other kinds: their largest radius). */
const getCarveReach = (formation: FormationParams) => CARVE_REACH_MARGIN + (formation.kind === "arch"
  ? Math.max(formation.archWidth, formation.archThickness) / 2
  : Math.max(formation.baseRadius, formation.middleRadius, formation.crownRadius, formation.capRadius));

/** Index of the nearest formation whose reach covers the point, or -1 when none is near. */
export const findCarveFormation = (formations: readonly FormationParams[], point: GroundPoint) => {
  let nearest = -1;
  let nearestDistance = Infinity;
  formations.forEach((formation, index) => {
    const distance = Math.hypot(point.x - formation.x, point.z - formation.z);
    if (distance > getCarveReach(formation) || distance >= nearestDistance) return;
    nearest = index;
    nearestDistance = distance;
  });
  return nearest;
};

/** A sphere cut at the point, `height` above the ground there, stored relative to the formation's centre and foot. */
export const toSphereCut = (world: WorldData, formation: FormationParams, point: GroundPoint,
  settings: SphereSettings): SphereCut => {
  const ground = (x: number, z: number) => sampleSmooth(world, world.heights, x, z);
  const foot = ground(formation.x, formation.z);
  return {
    dx: roundHundredths(point.x - formation.x),
    dy: roundHundredths(ground(point.x, point.z) + settings.height - foot),
    dz: roundHundredths(point.z - formation.z),
    radius: settings.radius,
    shape: "sphere"
  };
};

/**
 * A gate cut through the point (relative to the formation's centre), running toward `toward` (a drag's end) or,
 * without one, toward the formation's centre (a click: straight through the formation).
 */
export const toGateCut = (formation: FormationParams, point: GroundPoint, settings: GateSettings,
  toward?: GroundPoint): GateCut => {
  const target = toward ?? formation;
  const fallback = Math.hypot(target.x - point.x, target.z - point.z) < 1e-6;
  return {
    angle: fallback ? 0 : roundHundredths(Math.atan2(target.z - point.z, target.x - point.x)),
    dx: roundHundredths(point.x - formation.x),
    dz: roundHundredths(point.z - formation.z),
    height: settings.height,
    shape: "gate",
    width: settings.width
  };
};

export interface FormationCarverOptions {
  /** The carve shape, size and height fields. */
  readFields: () => CarveFields;
  refuse: (hint: EditorText) => boolean;
  world: WorldData;
  /** Writes the formation at the index with its new cut (inside the stroke's undo step); false when refused. */
  writeCut: (index: number, formation: FormationParams) => boolean;
}

/** The formation a carve stroke changes: its index, or a refusal hint. */
const findStrokeFormation = (world: WorldData, point: GroundPoint): number | EditorText => {
  const formations = rockFormations(world);
  const index = findCarveFormation(formations, point);
  if (index < 0) return M.rocks.hints.carveNoFormation;
  if (formations[index]!.cuts.length >= MAX_FORMATION_CUTS) {
    return editorMessage(M.rocks.hints.carveLimit, { count: MAX_FORMATION_CUTS });
  }
  return index;
};

/**
 * The carve brush. A sphere stroke adds a cut at every press or drag point (at least radius × 0.6 apart) to the
 * nearest formation in reach, at the chosen height above the ground. A gate stroke adds one gate at the press point
 * (a click runs it through the formation's centre) and turns it along the drag; the stroke stays one undo step.
 */
export const createFormationCarver = ({ readFields, refuse, world, writeCut }: FormationCarverOptions) => {
  let lastCut: GroundPoint | null = null;
  let gateStroke: { index: number; point: GroundPoint } | null = null;
  const isTooClose = (point: GroundPoint, radius: number) =>
    lastCut !== null && Math.hypot(point.x - lastCut.x, point.z - lastCut.z) < radius * CARVE_SPACING_SHARE;
  const carveSphere = (point: GroundPoint, settings: SphereSettings) => {
    if (isTooClose(point, settings.radius)) return;
    const index = findStrokeFormation(world, point);
    if (typeof index !== "number") { refuse(index); return; }
    const formation = rockFormations(world)[index]!;
    const cut = toSphereCut(world, formation, point, settings);
    if (writeCut(index, { ...formation, cuts: [...formation.cuts, cut] })) lastCut = point;
  };
  /** The press adds the gate; a drag replaces it with the gate turned toward the cursor. */
  const carveGate = (point: GroundPoint, settings: GateSettings, first: boolean) => {
    if (!first && gateStroke) {
      const { index, point: start } = gateStroke;
      if (Math.hypot(point.x - start.x, point.z - start.z) < GATE_TURN_DISTANCE) return;
      const formation = rockFormations(world)[index]!;
      const cuts = [...formation.cuts.slice(0, -1), toGateCut(formation, start, settings, point)];
      writeCut(index, { ...formation, cuts });
      return;
    }
    const index = findStrokeFormation(world, point);
    if (typeof index !== "number") { refuse(index); return; }
    const formation = rockFormations(world)[index]!;
    const cut = toGateCut(formation, point, settings);
    if (writeCut(index, { ...formation, cuts: [...formation.cuts, cut] })) gateStroke = { index, point };
  };
  return (point: GroundPoint, first: boolean) => {
    if (first) {
      lastCut = null;
      gateStroke = null;
    }
    const settings = toCarveSettings(readFields());
    if (!settings) { refuse(M.rocks.hints.carveInvalid); return; }
    if (settings.shape === "gate") carveGate(point, settings, first);
    else carveSphere(point, settings);
  };
};
