import { type CellRegion, expandRegion, forEachRegionCell, isRegionEmpty } from "../../grid-geometry";
import { RAMP_HIDDEN_WALL } from "../../ramps";
import type { WorldData } from "../../world-data";
import type { TerrainSculpt } from "../terrain/terrain-apply";
import { clearCliffFootprint } from "./cliff-footprint";
import { applyCliffRemovalDab, type CliffRemovalStroke, getCliffRemovalDabRegion } from "./cliff-removal";
import { isLiftedVertex } from "./cliff-spikes";
import { readCorners } from "./cliff-walls";
import { CLIFF_STYLES, CLIFF_WALL_MARGIN, CLIFF_WALL_RISE } from "./constants";

interface GroundPoint {
  x: number;
  z: number;
}

type Corners = ReturnType<typeof readCorners>;

/** Whether the stroke touched the cell: a corner lost its lift or the cell lay inside a dab. */
const isAffectedCell = (stroke: CliffRemovalStroke, cell: number, corners: Corners) =>
  stroke.erased.has(cell) || corners.vertices.some(vertex => stroke.changed.has(vertex));

/**
 * Whether a touched cell is a wall of the remaining tier: it keeps a lifted corner and its corner rise
 * reaches the Sheer rule (an existing wall keeps it down to the hysteresis rise). A new wall needs a corner
 * on original ground too (the tier's new edge); cells without any lift are ground again, so no wall stands
 * on flat or natural ground.
 */
const isRemainingWall = (world: WorldData, corners: Corners, wasWall: boolean) => {
  const lifted = corners.vertices.filter(vertex => isLiftedVertex(world.cliffLift, vertex)).length;
  if (lifted === 0) return false;
  const rise = corners.high - corners.low;
  if (wasWall) return rise >= CLIFF_WALL_RISE.keep;
  return lifted < corners.vertices.length && rise >= CLIFF_WALL_RISE.sheer;
};

/**
 * On stroke release: the walls and wall styles of the touched cells (plus the margin scan) in a fixed
 * row-major order. Walls of removed ground go, the remaining tier's new edge becomes wall with the stroke's
 * style, walls that remain keep theirs. Returns the scanned cells (empty when the stroke touched nothing).
 */
export const updateCliffRemovalWalls = (world: WorldData, stroke: CliffRemovalStroke): CellRegion => {
  if (isRegionEmpty(stroke.region)) return stroke.region;
  const cells = expandRegion(world, stroke.region, CLIFF_WALL_MARGIN);
  if (!world.cliffWall && stroke.changed.size === 0) return cells;
  const walls = (world.cliffWall ??= new Uint8Array(world.cellsX * world.cellsZ));
  const styles = (world.cliffStyle ??= new Uint8Array(world.cellsX * world.cellsZ));
  const newStyle = CLIFF_STYLES.indexOf(stroke.settings.style);
  forEachRegionCell(world, cells, (cell, x, z) => {
    const corners = readCorners(world, x, z);
    if (walls[cell] === RAMP_HIDDEN_WALL || !isAffectedCell(stroke, cell, corners)) return;
    const wasWall = walls[cell] === 1;
    const wall = isRemainingWall(world, corners, wasWall);
    walls[cell] = wall ? 1 : 0;
    if (!wall) styles[cell] = 0;
    else if (!wasWall) styles[cell] = newStyle;
  });
  return cells;
};

/** One remover dab as a job of the terrain batch (the Cliff brush's apply, refresh and history path). */
export const createCliffRemovalDabSculpt = (world: WorldData, stroke: CliffRemovalStroke,
  point: GroundPoint): TerrainSculpt => ({
  apply: (target, state) => applyCliffRemovalDab(target, state, stroke, point),
  cells: getCliffRemovalDabRegion(world, stroke.settings, point)
});

/**
 * The stroke's release as the batch's last job: the walls of the dabs' cells plus the margin are derived
 * again and the stroke's footprint is cleared (cliff-footprint.ts: authored objects on the lowered ground
 * or a new wall, the props the remaining tier's new walls would swallow; quarry rocks move aside when they
 * can).
 */
export const createCliffRemovalWallSculpt = (world: WorldData, stroke: CliffRemovalStroke,
  dabCells: CellRegion): TerrainSculpt => {
  const cells = expandRegion(world, dabCells, CLIFF_WALL_MARGIN);
  return {
    apply: target => {
      const derived = updateCliffRemovalWalls(target, stroke);
      if (isRegionEmpty(derived)) return { cells, mineChanged: false, removed: [], waterChanged: false };
      const { cleared, removed } = clearCliffFootprint(target, stroke.changed, derived);
      stroke.cleared = cleared;
      return { cells, mineChanged: false, removed, waterChanged: false };
    },
    cells
  };
};
