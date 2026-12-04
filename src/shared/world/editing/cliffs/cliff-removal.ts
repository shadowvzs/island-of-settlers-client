import { DMath } from "../../../math/deterministic-math";
import { getUnliftedHeight } from "../../cliff-relief";
import { type CellRegion, EMPTY_REGION, getCircleRegion, unionRegions } from "../../grid-geometry";
import { createSimplexNoise } from "../../noise";
import { doesFormationBlockAny } from "../../rock-formation-footprint";
import { type FormationParams, rockFormations } from "../../rock-formations";
import type { WorldData } from "../../world-data";
import type { EditRefusal } from "../edit-refusal";
import { type ClearedObjects, NO_CLEARED_OBJECTS } from "../footprint-clearing";
import { FORMATION_REACH } from "../formation-gameplay";
import { removePropsWhere } from "../prop-removal";
import { bakeTouchedStamps } from "../terrain/terrain-brush";
import type { TerrainEditState } from "../terrain/terrain-edit-state";
import { isCliffStrokeProtectedVertex } from "./cliff-protection";
import { addSpikeVertices, isLiftedVertex } from "./cliff-spikes";
import {
  type CliffDabResult, type CliffOutline, type CliffStyle, getSheerReach, isInsideSheerDab, writeVertexHeight
} from "./cliff-stroke";
import { CLIFF_REMOVER_ROCK_PROPS } from "./constants";

/** One stroke's remover settings (the Cliff brush fields, read at the press). */
export interface CliffRemovalSettings {
  radius: number;
  /** Edge roughness 0..1 of the outline (as the Sheer dab). */
  roughness: number;
  seed: number;
  /** The look of walls the removal opens along the remaining tier's new edge. */
  style: CliffStyle;
}

/**
 * One remover stroke (press to release): the vertices whose lift it removed, the cells inside its dabs, the
 * formations and rock props it took away and the first refusal.
 */
export interface CliffRemovalStroke extends CliffOutline {
  changed: Set<number>;
  /** The objects the release cleared off the stroke's footprint (owner Q22). */
  cleared: ClearedObjects;
  /** Cells whose centre lay inside a dab: their walls are derived again on release. */
  erased: Set<number>;
  formations: FormationParams[];
  props: number[];
  refusal: EditRefusal | null;
  region: CellRegion;
  settings: CliffRemovalSettings;
}

interface GroundPoint {
  x: number;
  z: number;
}

export const createCliffRemovalStroke = (settings: CliffRemovalSettings): CliffRemovalStroke => ({
  changed: new Set(),
  cleared: NO_CLEARED_OBJECTS,
  erased: new Set(),
  formations: [],
  noise: createSimplexNoise(settings.seed),
  props: [],
  refusal: null,
  region: EMPTY_REGION,
  settings
});

/** The cells a remover dab may change before it runs (the editor captures their history first). */
export const getCliffRemovalDabRegion = (world: WorldData, settings: CliffRemovalSettings, point: GroundPoint) =>
  getCircleRegion(world, point.x, point.z, getSheerReach(settings) + 1);

/** Formations whose anchor or blocking rock lies inside the dab leave the map; the stroke keeps them. */
const removeTouchingFormations = (world: WorldData, stroke: CliffRemovalStroke, point: GroundPoint) => {
  const formations = rockFormations(world);
  if (formations.length === 0) return;
  const reach = getSheerReach(stroke.settings) + FORMATION_REACH;
  const inside = (cellX: number, cellZ: number) => isInsideSheerDab(stroke, point, cellX + 0.5, cellZ + 0.5);
  const touches = (formation: FormationParams) =>
    DMath.hypot(formation.x - point.x, formation.z - point.z) <= reach &&
    (isInsideSheerDab(stroke, point, formation.x, formation.z) || doesFormationBlockAny(world, formation, inside));
  const removed = formations.filter(touches);
  if (removed.length === 0) return;
  const kept = formations.filter(formation => !removed.includes(formation));
  world.rockFormations = kept.length ? kept : undefined;
  stroke.formations.push(...removed);
};

/** Small stones and pebble patches inside the dab are removed (trees, plants and quarry rocks stay). */
const removeRockProps = (world: WorldData, stroke: CliffRemovalStroke, point: GroundPoint) => {
  const { types, x, z } = world.props;
  const { removed } = removePropsWhere(world, index => CLIFF_REMOVER_ROCK_PROPS.has(types[index]!),
    index => isInsideSheerDab(stroke, point, x[index]!, z[index]!));
  stroke.props.push(...removed);
  return removed;
};

/** Notes the cells inside the dab and returns its lifted vertices not yet restored; protected ones refuse. */
const listLiftedVertices = (world: WorldData, stroke: CliffRemovalStroke, point: GroundPoint, cells: CellRegion) => {
  const vertices: number[] = [];
  const stride = world.cellsX + 1;
  for (let z = cells.minZ; z <= cells.maxZ + 1; z += 1) {
    for (let x = cells.minX; x <= cells.maxX + 1; x += 1) {
      const inCell = x <= cells.maxX && z <= cells.maxZ;
      if (inCell && isInsideSheerDab(stroke, point, x + 0.5, z + 0.5)) stroke.erased.add(z * world.cellsX + x);
      const vertex = z * stride + x;
      if (!isLiftedVertex(world.cliffLift, vertex) || !isInsideSheerDab(stroke, point, x, z)) continue;
      if (isCliffStrokeProtectedVertex(world, x, z)) {
        stroke.refusal ??= "blocked";
        continue;
      }
      vertices.push(vertex);
    }
  }
  return vertices;
};

/**
 * Lifted vertices of the dab's cells the restore would leave as a spike or a one-vertex-wide sliver, next to a vertex
 * restored now, join the restore: the remaining tier keeps no floating lip.
 */
const trimRemovalSpikes = (world: WorldData, stroke: CliffRemovalStroke, cells: CellRegion,
  restoring: Set<number>) => {
  const stride = world.cellsX + 1;
  const listCells = function* () {
    for (let z = cells.minZ; z <= cells.maxZ + 1; z += 1) {
      for (let x = cells.minX; x <= cells.maxX + 1; x += 1) yield z * stride + x;
    }
  };
  addSpikeVertices(world, listCells, restoring, (x, z, nextToRestored) =>
    !nextToRestored || isCliffStrokeProtectedVertex(world, x, z));
};

/** Restores the vertices to their ground under the tier (height minus lift) and clears their lift. */
const restoreGround = (world: WorldData, state: TerrainEditState, stroke: CliffRemovalStroke, point: GroundPoint,
  restoring: ReadonlySet<number>) => {
  if (restoring.size === 0 || !world.cliffLift) return false;
  const stride = world.cellsX + 1;
  bakeTouchedStamps(world, state, { radius: getSheerReach(stroke.settings) + 1, x: point.x, z: point.z },
    (x, z) => restoring.has(z * stride + x));
  let waterChanged = false;
  for (const vertex of restoring) {
    waterChanged = writeVertexHeight(world, state, vertex, getUnliftedHeight(world, vertex)) || waterChanged;
    world.cliffLift[vertex] = 0;
    stroke.changed.add(vertex);
  }
  return waterChanged;
};

/**
 * One remover dab (run inside the terrain batch, after the terrain tool's base is captured): formations touching
 * the roughened outline and the rock props inside it go, then every lifted vertex inside returns to the ground
 * under its tier (natural relief untouched). Walls follow on release (cliff-removal-walls.ts).
 */
export const applyCliffRemovalDab = (world: WorldData, state: TerrainEditState, stroke: CliffRemovalStroke,
  point: GroundPoint): CliffDabResult => {
  const cells = getCliffRemovalDabRegion(world, stroke.settings, point);
  removeTouchingFormations(world, stroke, point);
  const removed = removeRockProps(world, stroke, point);
  const restoring = new Set(listLiftedVertices(world, stroke, point, cells));
  if (restoring.size > 0) trimRemovalSpikes(world, stroke, cells, restoring);
  const waterChanged = restoreGround(world, state, stroke, point, restoring);
  stroke.region = unionRegions(stroke.region, cells);
  return { cells, mineChanged: false, removed, waterChanged };
};
