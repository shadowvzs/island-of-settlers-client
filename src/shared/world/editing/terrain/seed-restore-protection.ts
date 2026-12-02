import type { CellRegion } from "../../grid-geometry";
import type { WorldData } from "../../world-data";
import { forEachScenarioFootprint } from "./scenario-footprints";
import type { TerrainEditState } from "./terrain-edit-state";
import { getStampBounds } from "./terrain-stamps";

/** Protect complete source geometry and cubic interpolation neighbourhoods, including editor drafts. */
export const seedRestoreProtectedVertices = (world: WorldData, state: TerrainEditState, region: CellRegion) => {
  const protectedVertices = new Set<number>(), stride = world.cellsX + 1;
  const rectangle = (left: number, top: number, right: number, bottom: number, halo = 3) => {
    if (right + halo < region.minX || left - halo > region.maxX + 1 ||
      bottom + halo < region.minZ || top - halo > region.maxZ + 1) return;
    for (let z = Math.max(0, Math.floor(top - halo)); z <= Math.min(world.cellsZ, Math.ceil(bottom + halo)); z++)
      for (let x = Math.max(0, Math.floor(left - halo)); x <= Math.min(world.cellsX, Math.ceil(right + halo)); x++)
        protectedVertices.add(z * stride + x);
  };
  const scenario = world.scenario;
  forEachScenarioFootprint(scenario, ({ bottom, left, right, top }, kind) =>
    rectangle(left, top, right, bottom, kind === "plot" ? 4 : 3));
  for (const unit of scenario?.units ?? []) for (const point of [unit, ...unit.patrol ?? []])
    rectangle(point.x, point.z, point.x, point.z);
  for (const source of [...world.colonyStoneDeposits ?? [], ...scenario?.marbleDeposits ?? []])
    rectangle(source.x - 1, source.z - 1, source.x + 1, source.z + 1);
  for (let z = Math.max(0, region.minZ - 3); z <= Math.min(world.cellsZ - 1, region.maxZ + 3); z++)
    for (let x = Math.max(0, region.minX - 3); x <= Math.min(world.cellsX - 1, region.maxX + 3); x++)
      if (world.mineZone[z * world.cellsX + x] || world.settlementGroundClearance?.[z * world.cellsX + x])
        rectangle(x, z, x + 1, z + 1);
  for (const river of [...world.authoredRivers ?? [], ...world.generatedRivers ?? []]) for (const patch of river.patches) {
    const x = patch.vertex % stride, z = Math.floor(patch.vertex / stride);
    rectangle(x, z, x, z);
  }
  // Authored stamp identities survive unchanged; only generated or already baked terrain is eligible.
  for (const stamp of state.stamps) {
    const bounds = getStampBounds(stamp);
    rectangle(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ);
  }
  return protectedVertices;
};
