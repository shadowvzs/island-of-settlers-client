import { type FormationSolid, insideBounds } from "../../render-common/formations/column-recipe";
import { createFormationSolid } from "../../render-common/formations/formation-recipes";
import { WORKER_HEIGHT } from "../../render-common/workers/worker-dimensions";
import { ROAD_GRID_STEP, ROAD_PLACEMENT_HALF_WIDTH, ROAD_STONE_WIDTH } from "../settlement/road-types";
import {
  createFormationFootprint, createFormationGround, type FootprintWorld
} from "./rock-formation-footprint";
import { rockFormations } from "./rock-formations";

/**
 * Road room under rock formations (owner 2026-12-03): a road may run under rock (an arch gate, a carved gate,
 * an overhang) only where the opening is wide and high enough for it. Units on foot keep walking through every
 * gate. Derived deterministically from the formation SDF (pure CPU, data in / data out, worker safe), kept on
 * the world as `formationRoadClearance` on the road node grid (half cells, the road graph's own nodes) and
 * rebuilt with the footprint on map load and after formation edits.
 */

/**
 * The clear space a road node under rock needs, in every direction (the road may turn there):
 * - the stone road (`ROAD_STONE_WIDTH` 1.3, the width every road reserves from the start) keeps twice the
 *   settler's height (`WORKER_HEIGHT` 1.0625, worker-dimensions.ts) clear over its whole width (owner rule
 *   2026-12-03);
 * - the verges either side (`ROAD_PLACEMENT_WIDTH` 2.3, the strip placement keeps clear) keep a settler's
 *   height, so a settler steps aside there and a mounted unit (radius 1.05) or two passing carts (1.62) fit.
 */
export const ROAD_ROCK_CLEARANCE = Object.freeze({
  roadHalfWidth: ROAD_STONE_WIDTH / 2,
  roadHeight: 2 * WORKER_HEIGHT,
  sideHalfWidth: ROAD_PLACEMENT_HALF_WIDTH,
  sideHeight: WORKER_HEIGHT
});

/** Values of the clearance layer: open sky, under rock with room for a road, under rock without it. */
export const FORMATION_ROAD = Object.freeze({ open: 0, roadable: 1, tooTight: 2 } as const);

/** Lowest height above the ground a probe tests (the floor's own noise stays out). */
const PROBE_FLOOR = 0.15;
/** Vertical spacing of the probe levels (units). */
const LEVEL_SPACING = 0.45;
/** Least step of the column scan that looks for rock overhead (units). */
const COLUMN_STEP = 0.3;
/**
 * Safety factor on the SDF: a ring point closer to the level's centre than its rock distance divided by this
 * is clear without its own sample (the smooth unions and facet noise bend the field a little).
 */
const SDF_SLACK = 1.4;

interface RingPoint {
  dx: number;
  dz: number;
}

/** The probe points of one level: rings round the node out to `radius` (the road band, or with the verges). */
interface ProbeLevel {
  height: number;
  points: readonly RingPoint[];
}

const ring = (radius: number, directions: number): RingPoint[] =>
  Array.from({ length: directions }, (_, index) => ({
    dx: Math.cos(index * Math.PI * 2 / directions) * radius,
    dz: Math.sin(index * Math.PI * 2 / directions) * radius
  }));

const { roadHalfWidth, roadHeight, sideHalfWidth, sideHeight } = ROAD_ROCK_CLEARANCE;
const ROAD_RINGS = [...ring(roadHalfWidth / 2, 8), ...ring(roadHalfWidth, 12)];
const SIDE_RINGS = [
  ...ROAD_RINGS, ...ring((roadHalfWidth + sideHalfWidth) / 2, 12), ...ring(sideHalfWidth, 16)
];

/** Levels from the floor to the road height, plus the settler's height (the verges' top). */
const PROBE_LEVELS: readonly ProbeLevel[] = (() => {
  const count = Math.ceil((roadHeight - PROBE_FLOOR) / LEVEL_SPACING);
  const heights = Array.from({ length: count + 1 }, (_, index) =>
    PROBE_FLOOR + (roadHeight - PROBE_FLOOR) * index / count);
  return [...heights, sideHeight].sort((a, b) => a - b).map((height) => ({
    height, points: height <= sideHeight ? SIDE_RINGS : ROAD_RINGS
  }));
})();

type Ground = (x: number, z: number) => number;

/** Distance to the nearest rock (the SDF; infinite outside every solid's bounds). */
const rockDistance = (solids: readonly FormationSolid[], x: number, y: number, z: number) => {
  let nearest = Number.POSITIVE_INFINITY;
  for (const solid of solids) {
    if (insideBounds(solid, x, y, z, 0)) nearest = Math.min(nearest, solid.sdf(x, y, z));
  }
  return nearest;
};

/** Whether rock stands anywhere above the node's ground (scanned upward in SDF sized steps). */
const isUnderRock = (solids: readonly FormationSolid[], ground: Ground, x: number, z: number) => {
  const top = Math.max(...solids.map((solid) => solid.bounds.max[1]));
  for (let y = ground(x, z) + PROBE_FLOOR; y < top;) {
    const distance = rockDistance(solids, x, y, z);
    if (distance < 0) return true;
    y += Math.max(COLUMN_STEP, Math.min(distance, top - y));
  }
  return false;
};

/** One level clear: the centre's rock distance vouches for near ring points, the rest are sampled. */
const isLevelClear = (solids: readonly FormationSolid[], ground: Ground, x: number, z: number,
  level: ProbeLevel) => {
  const centreY = ground(x, z) + level.height;
  const centreDistance = rockDistance(solids, x, centreY, z);
  if (centreDistance < 0) return false;
  return level.points.every(({ dx, dz }) => {
    const pointX = x + dx, pointZ = z + dz;
    const pointY = ground(pointX, pointZ) + level.height;
    if (Math.hypot(dx, pointY - centreY, dz) * SDF_SLACK < centreDistance) return true;
    return rockDistance(solids, pointX, pointY, pointZ) >= 0;
  });
};

const hasRoadRoom = (solids: readonly FormationSolid[], ground: Ground, x: number, z: number) =>
  PROBE_LEVELS.every((level) => isLevelClear(solids, ground, x, z, level));

const classifyNode = (solids: readonly FormationSolid[], ground: Ground, x: number, z: number) => {
  if (!isUnderRock(solids, ground, x, z)) return FORMATION_ROAD.open;
  return hasRoadRoom(solids, ground, x, z) ? FORMATION_ROAD.roadable : FORMATION_ROAD.tooTight;
};

type ClearanceWorld = Pick<FootprintWorld, "cellsX" | "cellsZ">;

/** Index of the road node at (x, z) (`createRoadTraversal`'s node numbering), or -1 off the map. */
const nodeIndex = (world: ClearanceWorld, x: number, z: number) => {
  const nodeX = Math.round(x / ROAD_GRID_STEP), nodeZ = Math.round(z / ROAD_GRID_STEP);
  if (nodeX < 0 || nodeZ < 0 || nodeX > world.cellsX * 2 || nodeZ > world.cellsZ * 2) return -1;
  return nodeZ * (world.cellsX * 2 + 1) + nodeX;
};

const nodeRange = (low: number, high: number, last: number) => ({
  first: Math.max(0, Math.floor(low / ROAD_GRID_STEP)),
  last: Math.min(last, Math.ceil(high / ROAD_GRID_STEP))
});

/** Whether (x, z) lies within a solid's plan bounds grown by the verge reach (solids a node's probes meet). */
const isInPlan = (solid: FormationSolid, x: number, z: number) =>
  x > solid.bounds.min[0] - sideHalfWidth && x < solid.bounds.max[0] + sideHalfWidth &&
  z > solid.bounds.min[2] - sideHalfWidth && z < solid.bounds.max[2] + sideHalfWidth;

interface NodeScan {
  footprint: Uint8Array;
  ground: Ground;
  layer: Uint8Array;
  solids: readonly FormationSolid[];
  visited: Uint8Array;
}

/** A node in a footprint cell (the cell road steps test there) is blocked anyway: no probes. */
const isFootprintNode = (world: ClearanceWorld, footprint: Uint8Array, x: number, z: number) => {
  const cellX = Math.min(world.cellsX - 1, Math.floor(x)), cellZ = Math.min(world.cellsZ - 1, Math.floor(z));
  return footprint[cellZ * world.cellsX + cellX] === 1;
};

/** Classifies the nodes under one formation's bounds not classified before (overlaps see every solid near). */
const markFormationNodes = (world: ClearanceWorld, scan: NodeScan, solid: FormationSolid) => {
  const { footprint, ground, layer, solids, visited } = scan;
  const stride = world.cellsX * 2 + 1;
  const columns = nodeRange(solid.bounds.min[0], solid.bounds.max[0], world.cellsX * 2);
  const rows = nodeRange(solid.bounds.min[2], solid.bounds.max[2], world.cellsZ * 2);
  for (let row = rows.first; row <= rows.last; row++) {
    for (let column = columns.first; column <= columns.last; column++) {
      const node = row * stride + column;
      const x = column * ROAD_GRID_STEP, z = row * ROAD_GRID_STEP;
      if (visited[node] || isFootprintNode(world, footprint, x, z)) continue;
      visited[node] = 1;
      const near = solids.filter((other) => isInPlan(other, x, z));
      layer[node] = classifyNode(near, ground, x, z);
    }
  }
};

/**
 * The road clearance layer of the world's formations (road node grid; undefined when the map has none).
 * Nodes in `footprint` cells stay unclassified: rock at walking height blocks roads there already.
 */
export const createFormationRoadClearance = (world: FootprintWorld, footprint: Uint8Array | undefined) => {
  const formations = rockFormations(world);
  if (formations.length === 0 || !footprint) return undefined;
  const ground = createFormationGround(world);
  const solids = formations.map((formation) => createFormationSolid(formation, ground));
  const size = (world.cellsX * 2 + 1) * (world.cellsZ * 2 + 1);
  const scan: NodeScan = {
    footprint, ground, layer: new Uint8Array(size), solids, visited: new Uint8Array(size)
  };
  for (const solid of solids) markFormationNodes(world, scan, solid);
  return scan.layer;
};

type RoadClearanceWorld = ClearanceWorld & { formationRoadClearance?: Uint8Array };

/** The clearance value at the road node nearest (x, z). */
export const formationRoadAt = (world: RoadClearanceWorld, x: number, z: number): number => {
  const node = nodeIndex(world, x, z);
  if (node < 0) return FORMATION_ROAD.open;
  return world.formationRoadClearance?.[node] ?? FORMATION_ROAD.open;
};

/** Construction: a road step may not start or end under rock without room for a road. */
export const isRoadStepTooTight = (world: RoadClearanceWorld, start: { x: number; z: number },
  end: { x: number; z: number }) => Boolean(world.formationRoadClearance) &&
  (formationRoadAt(world, start.x, start.z) === FORMATION_ROAD.tooTight ||
    formationRoadAt(world, end.x, end.z) === FORMATION_ROAD.tooTight);

/** Whether the straight line between two points passes a rock gate too tight for a road (the refusal hint). */
export const doesLineCrossTightRock = (world: RoadClearanceWorld, start: { x: number; z: number },
  end: { x: number; z: number }) => {
  if (!world.formationRoadClearance) return false;
  const steps = Math.max(1, Math.ceil(Math.hypot(end.x - start.x, end.z - start.z) / (ROAD_GRID_STEP / 2)));
  for (let step = 0; step <= steps; step++) {
    const x = start.x + (end.x - start.x) * step / steps, z = start.z + (end.z - start.z) * step / steps;
    if (formationRoadAt(world, x, z) === FORMATION_ROAD.tooTight) return true;
  }
  return false;
};

/** Whether any road node inside the ground rectangle lies under rock (road decorations stay out of gates). */
export const isAreaUnderRock = (world: RoadClearanceWorld, minX: number, minZ: number, maxX: number,
  maxZ: number) => {
  if (!world.formationRoadClearance) return false;
  for (let z = Math.floor(minZ / ROAD_GRID_STEP); z <= Math.ceil(maxZ / ROAD_GRID_STEP); z++) {
    for (let x = Math.floor(minX / ROAD_GRID_STEP); x <= Math.ceil(maxX / ROAD_GRID_STEP); x++) {
      if (formationRoadAt(world, x * ROAD_GRID_STEP, z * ROAD_GRID_STEP) !== FORMATION_ROAD.open) return true;
    }
  }
  return false;
};

/** Derives both formation layers of the world anew (map load, formation edits). */
export const refreshFormationLayers = (world: FootprintWorld & RoadClearanceWorld & {
  formationFootprint?: Uint8Array;
}) => {
  world.formationFootprint = createFormationFootprint(world);
  world.formationRoadClearance = createFormationRoadClearance(world, world.formationFootprint);
};
