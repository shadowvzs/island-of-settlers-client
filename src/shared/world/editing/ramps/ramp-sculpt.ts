import { type CellRegion, expandRegion } from "../../grid-geometry";
import { RAMP_CELL, type RampParams } from "../../ramps";
import { PROP, type WorldData } from "../../world-data";
import { createCliffProtectedVertices } from "../cliffs/cliff-protection";
import type { EditRefusal } from "../edit-refusal";
import { removePropsWhere } from "../prop-removal";
import type { TerrainSculpt } from "../terrain/terrain-apply";
import { planRampChange, type RampPlan, writeRampPlan } from "./ramp-apply";
import { paintRampSurfaces } from "./ramp-paint";

/** Cells around a ramp change whose blocking, build layers and chunks follow it (the derived reach). */
const RAMP_REFRESH_MARGIN = 2;

const getPropCell = (world: WorldData, index: number) =>
  Math.floor(world.props.z[index]!) * world.cellsX + Math.floor(world.props.x[index]!);

const isSurfaceProp = (world: WorldData, index: number) =>
  world.rampCell?.[getPropCell(world, index)] === RAMP_CELL.surface;

/** Whether a quarry rock (a resource, never removed silently) stands on a surface cell of the plan. */
const findQuarryRockOnSurface = (world: WorldData, plan: RampPlan) => {
  const { region, stride } = plan.window, columns = stride - 1;
  for (let index = 0; index < world.props.count; index += 1) {
    if (world.props.types[index] !== PROP.largeRock) continue;
    const x = Math.floor(world.props.x[index]!) - region.minX, z = Math.floor(world.props.z[index]!) - region.minZ;
    if (x < 0 || z < 0 || x >= columns || z > region.maxZ - region.minZ) continue;
    if (plan.window.cells[z * columns + x] === RAMP_CELL.surface) return true;
  }
  return false;
};

/** Why a ramp list change may not happen (worked out on a copy; the world is untouched), or null. */
export const checkRampChange = (world: WorldData, before: readonly RampParams[], after: readonly RampParams[]) => {
  const plan = planRampChange(world, before, after, createCliffProtectedVertices(world));
  const refusal: EditRefusal | null = plan.refusal ?? (findQuarryRockOnSurface(world, plan) ? "rampRock" : null);
  return { plan, refusal };
};

/** The cells a ramp change refreshes: its window plus the derived margin. */
export const getRampChangeCells = (world: WorldData, plan: RampPlan): CellRegion =>
  expandRegion(world, plan.window.region, RAMP_REFRESH_MARGIN);

/**
 * A ramp list change (add, edit, remove) as a job of the terrain batch (the same apply, refresh and history path
 * as the Cliff brush): the ramps around it are shaped again from the ground without them and painted with their
 * tiles, the list is stored, and the props standing on a ramp's surface (other than quarry rocks, which refuse it)
 * are removed. A change the check refuses must not be queued.
 */
export const createRampSculpt = (world: WorldData, before: readonly RampParams[],
  after: readonly RampParams[]): TerrainSculpt => {
  const cells = getRampChangeCells(world, checkRampChange(world, before, after).plan);
  return {
    apply: (target, state) => {
      const { plan, refusal } = checkRampChange(target, before, after);
      if (refusal) return { cells, mineChanged: false, removed: [], waterChanged: false };
      const { waterChanged } = writeRampPlan(target, state, plan);
      paintRampSurfaces(target, plan, after);
      target.ramps = after.length > 0 ? after.map(ramp => structuredClone(ramp)) : undefined;
      const { removed } = removePropsWhere(target, index => target.props.types[index] !== PROP.largeRock,
        index => isSurfaceProp(target, index));
      return { cells, mineChanged: false, removed, waterChanged };
    },
    cells
  };
};
