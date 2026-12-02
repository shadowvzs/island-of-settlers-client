import { type CellRegion, expandRegion } from "../../grid-geometry";
import type { WorldData } from "../../world-data";
import type { TerrainSculpt } from "../terrain/terrain-apply";
import { applyCliffDab, type CliffStroke, getCliffDabRegion } from "./cliff-stroke";
import { updateCliffWalls } from "./cliff-walls";
import { CLIFF_WALL_MARGIN } from "./constants";

interface GroundPoint {
  x: number;
  z: number;
}

/** One Cliff brush dab as a job of the terrain batch (the same apply, refresh and history path as brushes). */
export const createCliffDabSculpt = (world: WorldData, stroke: CliffStroke, point: GroundPoint): TerrainSculpt => ({
  apply: (target, state) => applyCliffDab(target, state, stroke, point),
  cells: getCliffDabRegion(world, stroke.settings, point)
});

/**
 * The stroke's release as the batch's last job: the wall mask of the dabs' cells (`dabCells`, known before they
 * ran) plus the margin is derived again; the batch then refreshes blocking, build classes and chunks there.
 */
export const createCliffWallSculpt = (world: WorldData, stroke: CliffStroke, dabCells: CellRegion): TerrainSculpt => {
  const cells = expandRegion(world, dabCells, CLIFF_WALL_MARGIN);
  return {
    apply: target => {
      updateCliffWalls(target, stroke);
      return { cells, mineChanged: false, removed: [], waterChanged: false };
    },
    cells
  };
};
