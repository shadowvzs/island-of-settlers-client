import { getBuildingDefinition } from "../../../render-common/buildings/building-catalog";
import { getPlacedBuildingLogistics } from "../../../render-common/buildings/building-grid-metrics";
import { doesFormationBlockAny } from "../rock-formation-footprint";
import type { FormationParams } from "../rock-formations";
import type { WorldData } from "../world-data";
import { type FootprintRect, forEachScenarioBuilding } from "./terrain/scenario-footprints";

/**
 * Formations keep clear of buildings (owner 2026-12-02): no blocking cell of a formation lies within `plot` units of a
 * building's plot or within `flag` units of its flag cell, nor in the corridor running from the flag outward in the
 * building's facing direction (`corridor.width` cells wide, `corridor.length` cells long).
 */
export const FORMATION_BUILDING_CLEARANCE = Object.freeze({
  corridor: { length: 4, width: 2 }, flag: 4, plot: 2
} as const);

interface GroundPoint {
  x: number;
  z: number;
}

/** A building a formation keeps clear of: its plot, and its flag with the facing (none for bandit camps). */
export interface BuildingSite {
  entrance: { facing: GroundPoint; flag: GroundPoint } | null;
  plot: FootprintRect;
}

/** A placed building (live settlement or authored): catalog type, centre and quarter turns. */
export interface PlacedBuilding {
  rotation: number;
  typeId: number;
  x: number;
  z: number;
}

/** The facing of a building turned by quarter turns (its front, where the flag stands). */
const toFacing = (rotation: number): GroundPoint => {
  const angle = ((((Math.round(rotation) % 4) + 4) % 4) * Math.PI) / 2;
  return { x: Math.round(Math.sin(angle)), z: Math.round(Math.cos(angle)) };
};

const toPlot = ({ rotation, typeId, x, z }: PlacedBuilding): FootprintRect => {
  const [width, depth] = getBuildingDefinition(typeId).gridFootprint;
  const turned = rotation % 2 === 1;
  const halfX = (turned ? depth : width) / 2, halfZ = (turned ? width : depth) / 2;
  return { bottom: z + halfZ, left: x - halfX, right: x + halfX, top: z - halfZ };
};

/** A building's clearance site: the build placement's plot and flag (its road attachment). */
export const toBuildingSite = (building: PlacedBuilding): BuildingSite => ({
  entrance: {
    facing: toFacing(building.rotation),
    flag: getPlacedBuildingLogistics(building.typeId, building.x, building.z, building.rotation).road
  },
  plot: toPlot(building)
});

/** The clearance sites of the map's authored buildings and the live settlement's buildings. */
export const listBuildingSites = (world: Pick<WorldData, "scenario">, live: readonly PlacedBuilding[]) => {
  const sites: BuildingSite[] = live.map(toBuildingSite);
  forEachScenarioBuilding(world.scenario, ({ bandit, plot, rotation, type, x, z }) => {
    sites.push(bandit ? { entrance: null, plot } : toBuildingSite({ rotation, typeId: type, x, z }));
  });
  return sites;
};

/** Gap (units) between a cell's square and a rectangle; 0 when they touch or overlap. */
const getCellGap = (cellX: number, cellZ: number, rect: FootprintRect) => Math.hypot(
  Math.max(rect.left - (cellX + 1), cellX - rect.right, 0),
  Math.max(rect.top - (cellZ + 1), cellZ - rect.bottom, 0)
);

/** Whether the cell's square reaches into the corridor in front of the flag. */
const isInCorridor = (cellX: number, cellZ: number, entrance: NonNullable<BuildingSite["entrance"]>) => {
  const { facing, flag } = entrance;
  const { length, width } = FORMATION_BUILDING_CLEARANCE.corridor;
  const dx = cellX + 0.5 - flag.x, dz = cellZ + 0.5 - flag.z;
  const along = dx * facing.x + dz * facing.z, across = Math.abs(dx * facing.z - dz * facing.x);
  return along > -0.5 && along < length + 0.5 && across < width / 2 + 0.5;
};

/** Whether a formation may not block this cell next to the building (plot, flag or entrance corridor). */
const isCellTooClose = (site: BuildingSite, cellX: number, cellZ: number) => {
  if (getCellGap(cellX, cellZ, site.plot) < FORMATION_BUILDING_CLEARANCE.plot) return true;
  if (!site.entrance) return false;
  const { flag } = site.entrance;
  const flagCell = { bottom: Math.floor(flag.z) + 1, left: Math.floor(flag.x), right: Math.floor(flag.x) + 1,
    top: Math.floor(flag.z) };
  return getCellGap(cellX, cellZ, flagCell) < FORMATION_BUILDING_CLEARANCE.flag ||
    isInCorridor(cellX, cellZ, site.entrance);
};

/** Whether a blocking cell of the formation comes too close to one of the buildings. */
export const isFormationNearBuilding = (world: Pick<WorldData, "cellsX" | "cellsZ" | "heights">,
  formation: FormationParams, sites: readonly BuildingSite[]) =>
  sites.length > 0 && doesFormationBlockAny(world, formation,
    (cellX, cellZ) => sites.some(site => isCellTooClose(site, cellX, cellZ)));
