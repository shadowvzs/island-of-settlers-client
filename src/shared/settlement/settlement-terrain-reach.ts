import { DMath } from "../math/deterministic-math";
import type { WorldData } from "../world/world-data";
import { resourceApproaches } from "./settlement-resource-approaches";
import type { ResourceTarget, SettlementPoint } from "./settlement-types";

const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/** A building whose worker walks out from its road access. */
export interface TerrainReachOrigin {
  access: SettlementPoint;
  uid: number;
}

/** The walkable cells four-connected to the origin's cell within `radius` (occupied cells excluded). */
const floodReach = (world: WorldData, origin: SettlementPoint, radius: number, occupied?: ArrayLike<number>) => {
  const first = Math.floor(origin.z) * world.cellsX + Math.floor(origin.x);
  const cells = new Set<number>([first]), pending = [first];
  for (let index = 0; index < pending.length; index++) {
    const cell = pending[index]!, x = cell % world.cellsX, z = Math.floor(cell / world.cellsX);
    for (const [dx, dz] of NEIGHBOURS) {
      const nx = x + dx, nz = z + dz, next = nz * world.cellsX + nx;
      if (nx < 0 || nz < 0 || nx >= world.cellsX || nz >= world.cellsZ || cells.has(next) ||
        !world.walkCost[next] || occupied?.[next] === 1 ||
        DMath.hypot(nx + .5 - origin.x, nz + .5 - origin.z) > radius) continue;
      cells.add(next); pending.push(next);
    }
  }
  return cells;
};

/**
 * Static terrain reach of buildings for estimates (offline economy, offline jumps): one bounded flood
 * per building, shared by all of its checks. It excludes disconnected terrain (cliff tops, walled
 * pockets); fine actor footprints and traffic stay the live route search's job. The cells are a
 * snapshot: create a new reach after terrain or occupancy changes.
 */
export const createTerrainReach = (world: WorldData, radius: number, occupied?: ArrayLike<number>) => {
  const reach = new Map<number, Set<number>>();
  const reachable = (building: TerrainReachOrigin, point: SettlementPoint) => {
    let cells = reach.get(building.uid);
    if (!cells) {
      cells = floodReach(world, building.access, radius, occupied);
      reach.set(building.uid, cells);
    }
    return cells.has(Math.floor(point.z) * world.cellsX + Math.floor(point.x));
  };
  /** One of the target's approach points lies in the building's reach. */
  const accessible = (building: TerrainReachOrigin, target: ResourceTarget) =>
    resourceApproaches(target).some(point => reachable(building, point));
  return { accessible, reachable };
};
