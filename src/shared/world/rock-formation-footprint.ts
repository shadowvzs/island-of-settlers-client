import { createFormationSolid } from "../../render-common/formations/formation-recipes";
import { sampleSmooth } from "./grid-geometry";
import { type FormationParams, rockFormations } from "./rock-formations";
import type { WorldData } from "./world-data";

/**
 * Gameplay footprint of rock formations (terrain tiers plan v2, 4.3): the cells where rock stands at walking
 * height, derived deterministically from the authored parameters (same SDF as the meshes, pure CPU, no GPU), so
 * the editor, the game and a future Rust port agree. Rock above walking height (crowns, arch spans) does not
 * block: units walk through arch passages. Kept on the world as `formationFootprint` (cell layer, 1 = rock),
 * rebuilt on map load and after formation edits; `getCellTerrain` turns it into `BLOCKING.cliff`.
 */

/** Heights above the ground (units) and points inside the cell that test for rock (a walker's body). */
const PROBE_HEIGHTS = [0.3, 1.2, 2.4] as const;
const PROBE_POINTS = [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]] as const;

export type FootprintWorld = Pick<WorldData, "cellsX" | "cellsZ" | "heights"> & {
  rockFormations?: FormationParams[];
};

/** The smoothed ground the formation solids stand on (the meshes' own ground). */
export const createFormationGround = (world: FootprintWorld) =>
  (x: number, z: number) => sampleSmooth(world, world.heights, x, z);

const isRockCell = (solid: ReturnType<typeof createFormationSolid>, ground: (x: number, z: number) => number,
  cellX: number, cellZ: number) => PROBE_POINTS.some(([u, v]) => {
  const x = cellX + u, z = cellZ + v;
  const foot = ground(x, z);
  return PROBE_HEIGHTS.some((height) => solid.sdf(x, foot + height, z) < 0);
});

type CellTest = (cellX: number, cellZ: number) => boolean;

/**
 * Whether a cell the formation blocks passes `wanted` (cells inside its bounds only; `wanted` runs first, so a
 * cheap test skips the SDF probes). With `visit` every such cell is visited, else the scan stops at the first.
 */
const findFormationCell = (world: FootprintWorld, formation: FormationParams, wanted: CellTest,
  visit?: (cellX: number, cellZ: number) => void) => {
  const ground = createFormationGround(world);
  const solid = createFormationSolid(formation, ground);
  const minX = Math.max(0, Math.floor(solid.bounds.min[0]));
  const maxX = Math.min(world.cellsX - 1, Math.floor(solid.bounds.max[0]));
  const minZ = Math.max(0, Math.floor(solid.bounds.min[2]));
  const maxZ = Math.min(world.cellsZ - 1, Math.floor(solid.bounds.max[2]));
  let found = false;
  for (let cellZ = minZ; cellZ <= maxZ; cellZ++) {
    for (let cellX = minX; cellX <= maxX; cellX++) {
      if (!wanted(cellX, cellZ) || !isRockCell(solid, ground, cellX, cellZ)) continue;
      found = true;
      if (!visit) return true;
      visit(cellX, cellZ);
    }
  }
  return found;
};

/** Marks the cells one formation blocks (inside its bounds only). */
export const markFormationFootprint = (world: FootprintWorld, formation: FormationParams, footprint: Uint8Array) => {
  findFormationCell(world, formation, () => true, (cellX, cellZ) => {
    footprint[cellZ * world.cellsX + cellX] = 1;
  });
};

/** Whether the formation blocks a cell that `inside` accepts (the raised terrain remover's touch test). */
export const doesFormationBlockAny = (world: FootprintWorld, formation: FormationParams, inside: CellTest) =>
  findFormationCell(world, formation, inside);

/** The whole footprint layer of the world's formations (undefined when the map has none). */
export const createFormationFootprint = (world: FootprintWorld): Uint8Array | undefined => {
  const formations = rockFormations(world);
  if (formations.length === 0) return undefined;
  const footprint = new Uint8Array(world.cellsX * world.cellsZ);
  for (const formation of formations) markFormationFootprint(world, formation, footprint);
  return footprint;
};
