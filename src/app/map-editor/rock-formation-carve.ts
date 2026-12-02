import { sampleSmooth } from "../../shared/world/grid-geometry";
import {
  type FormationCut, type FormationParams, MAX_FORMATION_CUTS, rockFormations
} from "../../shared/world/rock-formations";
import type { WorldData } from "../../shared/world/world-data";
import { editorMessage, type EditorText, MAP_EDITOR_MESSAGES as M } from "./messages";
import { toValueAsNumber } from "./section-store";

/** Carve radius and height above the ground (the panel fields' bounds and the new-field defaults). */
export const CARVE_RADIUS = { fallback: 1.2, max: 6, min: 0.2 } as const;
export const CARVE_HEIGHT = { fallback: 1.5, max: 40, min: 0 } as const;
/** How far beyond its widest radius a click still carves a formation (world units). */
const CARVE_REACH_MARGIN = 1.5;
/** Drag spacing of the carve brush as a share of the cut radius. */
const CARVE_SPACING_SHARE = 0.6;

interface GroundPoint {
  x: number;
  z: number;
}

interface CarveSettings {
  height: number;
  radius: number;
}

const roundHundredths = (value: number) => Math.round(value * 100) / 100;

const isWithin = (value: number, limits: { max: number; min: number }) =>
  Number.isFinite(value) && value >= limits.min && value <= limits.max;

/** The carve fields as numbers, or null when one is outside its bounds. */
export const toCarveSettings = (fields: { carveHeight: string; carveRadius: string }): CarveSettings | null => {
  const height = toValueAsNumber(fields.carveHeight);
  const radius = toValueAsNumber(fields.carveRadius);
  if (!isWithin(height, CARVE_HEIGHT) || !isWithin(radius, CARVE_RADIUS)) return null;
  return { height, radius };
};

const getCarveReach = (formation: FormationParams) =>
  Math.max(formation.baseRadius, formation.middleRadius, formation.crownRadius, formation.capRadius) +
  CARVE_REACH_MARGIN;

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

/** A cut at the point, `height` above the ground there, stored relative to the formation's centre and foot. */
export const toFormationCut = (world: WorldData, formation: FormationParams, point: GroundPoint,
  settings: CarveSettings): FormationCut => {
  const ground = (x: number, z: number) => sampleSmooth(world, world.heights, x, z);
  const foot = ground(formation.x, formation.z);
  return {
    dx: roundHundredths(point.x - formation.x),
    dy: roundHundredths(ground(point.x, point.z) + settings.height - foot),
    dz: roundHundredths(point.z - formation.z),
    radius: settings.radius
  };
};

export interface FormationCarverOptions {
  /** The carve radius and height fields. */
  readFields: () => { carveHeight: string; carveRadius: string };
  refuse: (hint: EditorText) => boolean;
  world: WorldData;
  /** Writes the formation at the index with its new cut (inside the stroke's undo step); false when refused. */
  writeCut: (index: number, formation: FormationParams) => boolean;
}

/**
 * The carve brush: every press or drag point (at least radius × 0.6 apart within a stroke) adds a cut to the
 * nearest formation in reach, at the clicked point and the chosen height above the ground.
 */
export const createFormationCarver = ({ readFields, refuse, world, writeCut }: FormationCarverOptions) => {
  let lastCut: GroundPoint | null = null;
  const isTooClose = (point: GroundPoint, radius: number) =>
    lastCut !== null && Math.hypot(point.x - lastCut.x, point.z - lastCut.z) < radius * CARVE_SPACING_SHARE;
  return (point: GroundPoint, first: boolean) => {
    if (first) lastCut = null;
    const settings = toCarveSettings(readFields());
    if (!settings) { refuse(M.rocks.hints.carveInvalid); return; }
    if (isTooClose(point, settings.radius)) return;
    const formations = rockFormations(world);
    const index = findCarveFormation(formations, point);
    if (index < 0) { refuse(M.rocks.hints.carveNoFormation); return; }
    const formation = formations[index]!;
    if (formation.cuts.length >= MAX_FORMATION_CUTS) {
      refuse(editorMessage(M.rocks.hints.carveLimit, { count: MAX_FORMATION_CUTS }));
      return;
    }
    const cut = toFormationCut(world, formation, point, settings);
    if (writeCut(index, { ...formation, cuts: [...formation.cuts, cut] })) lastCut = point;
  };
};
