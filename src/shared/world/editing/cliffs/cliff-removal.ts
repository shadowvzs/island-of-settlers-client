import { DMath } from "../../../math/deterministic-math";
import { getReliefHeight } from "../../cliff-relief";
import { type CellRegion, EMPTY_REGION, getCircleRegion, unionRegions } from "../../grid-geometry";
import { createSimplexNoise } from "../../noise";
import { doesFormationBlockAny } from "../../rock-formation-footprint";
import { type FormationParams, rockFormations } from "../../rock-formations";
import type { WorldData } from "../../world-data";
import type { EditRefusal } from "../edit-refusal";
import { FORMATION_REACH } from "../formation-gameplay";
import { removePropsWhere } from "../prop-removal";
import { bakeTouchedStamps } from "../terrain/terrain-brush";
import type { TerrainEditState } from "../terrain/terrain-edit-state";
import { createCliffProtectedVertices, isCliffProtectedVertex } from "./cliff-protection";
import {
  type CliffDabResult, type CliffOutline, type CliffStyle, getSheerReach, isInsideSheerDab, writeVertexHeight
} from "./cliff-stroke";
import { CLIFF_REMOVER_ROCK_PROPS, LIFT_EPSILON, SPIKE_FLAT_NEIGHBOURS, SPIKE_PASSES } from "./constants";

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
  /** Cells whose centre lay inside a dab: their walls are derived again on release. */
  erased: Set<number>;
  formations: FormationParams[];
  props: number[];
  protectedVertices: ReadonlySet<number>;
  refusal: EditRefusal | null;
  region: CellRegion;
  settings: CliffRemovalSettings;
}

interface GroundPoint {
  x: number;
  z: number;
}

export const createCliffRemovalStroke = (world: WorldData, settings: CliffRemovalSettings): CliffRemovalStroke => ({
  changed: new Set(),
  erased: new Set(),
  formations: [],
  noise: createSimplexNoise(settings.seed),
  props: [],
  protectedVertices: createCliffProtectedVertices(world),
  refusal: null,
  region: EMPTY_REGION,
  settings
});

/** The cells a remover dab may change before it runs (the editor captures their history first). */
export const getCliffRemovalDabRegion = (world: WorldData, settings: CliffRemovalSettings, point: GroundPoint) =>
  getCircleRegion(world, point.x, point.z, getSheerReach(settings) + 1);

/** Whether the vertex carries a Cliff brush lift (raised or lowered). */
export const isLiftedVertex = (lift: Float32Array | undefined, vertex: number) =>
  Math.abs(lift?.[vertex] ?? 0) > LIFT_EPSILON;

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
      if (isCliffProtectedVertex(world, stroke.protectedVertices, x, z)) {
        stroke.refusal ??= "blocked";
        continue;
      }
      vertices.push(vertex);
    }
  }
  return vertices;
};

/**
 * How a lifted vertex's axis neighbours stand once `restoring` is restored: how many are on original ground,
 * whether both of an opposite pair are (a one-vertex-wide sliver) and whether one is restored now.
 */
const readFlatNeighbours = (world: WorldData, restoring: ReadonlySet<number>, x: number, z: number) => {
  const stride = world.cellsX + 1;
  let nextToRestored = false;
  const isFlat = (nx: number, nz: number) => {
    if (nx < 0 || nz < 0 || nx > world.cellsX || nz > world.cellsZ) return false;
    const neighbour = nz * stride + nx;
    const restored = restoring.has(neighbour);
    nextToRestored ||= restored;
    return restored || !isLiftedVertex(world.cliffLift, neighbour);
  };
  const [west, east, north, south] = [isFlat(x - 1, z), isFlat(x + 1, z), isFlat(x, z - 1), isFlat(x, z + 1)];
  const flat = [west, east, north, south].filter(Boolean).length;
  return { flat, nextToRestored, sliver: (west && east) || (north && south) };
};

/**
 * Lifted vertices of the dab's cells the restore would leave as a spike (three axis neighbours on original ground)
 * or a one-vertex-wide sliver, next to a vertex restored now, join the restore: the remaining tier keeps no floating
 * lip.
 */
const addSpikeVertices = (world: WorldData, stroke: CliffRemovalStroke, cells: CellRegion,
  restoring: Set<number>) => {
  const stride = world.cellsX + 1;
  for (let pass = 0; pass < SPIKE_PASSES; pass += 1) {
    for (let z = cells.minZ; z <= cells.maxZ + 1; z += 1) {
      for (let x = cells.minX; x <= cells.maxX + 1; x += 1) {
        const vertex = z * stride + x;
        if (restoring.has(vertex) || !isLiftedVertex(world.cliffLift, vertex)) continue;
        const { flat, nextToRestored, sliver } = readFlatNeighbours(world, restoring, x, z);
        if (!nextToRestored || (flat < SPIKE_FLAT_NEIGHBOURS && !sliver)) continue;
        if (isCliffProtectedVertex(world, stroke.protectedVertices, x, z)) continue;
        restoring.add(vertex);
      }
    }
  }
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
    waterChanged = writeVertexHeight(world, state, vertex, getReliefHeight(world, vertex)) || waterChanged;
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
  if (restoring.size > 0) addSpikeVertices(world, stroke, cells, restoring);
  const waterChanged = restoreGround(world, state, stroke, point, restoring);
  stroke.region = unionRegions(stroke.region, cells);
  return { cells, mineChanged: false, removed, waterChanged };
};
