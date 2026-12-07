import { type CellRegion, expandRegion } from "../../grid-geometry";
import type { RampParams } from "../../ramps";
import type { WorldData } from "../../world-data";
import {
  type ClearedObjects, clearFootprintObjects, type FootprintCellTest, NO_CLEARED_OBJECTS
} from "../footprint-clearing";
import type { TerrainSculpt } from "../terrain/terrain-apply";
import { planRampChange, type RampPlan, writeRampPlan } from "./ramp-apply";
import { findRampChangeRegion, snapshotRampWindow } from "./ramp-change-region";
import { paintRampSurfaces } from "./ramp-paint";

/** Cells around a ramp change whose blocking, build layers and chunks follow it (the derived reach). */
const RAMP_REFRESH_MARGIN = 2;

/** Why a ramp list change may not happen (worked out on a copy; the world is untouched), or null. */
export const checkRampChange = (world: WorldData, before: readonly RampParams[], after: readonly RampParams[]) => {
  const plan = planRampChange(world, before, after);
  return { plan, refusal: plan.refusal };
};

/** The cells a ramp change refreshes: its window plus the derived margin. */
export const getRampChangeCells = (world: WorldData, plan: RampPlan): CellRegion =>
  expandRegion(world, plan.window.region, RAMP_REFRESH_MARGIN);

/**
 * The world cells of the ramps the change adds or edits (their surface and shoulders): the footprint whose
 * objects go (owner Q22). A removed ramp clears nothing.
 */
export const createRampFootprint = (world: WorldData, plan: RampPlan, before: readonly RampParams[],
  after: readonly RampParams[]): FootprintCellTest => {
  const cells = new Set<number>(), { region, stride } = plan.window, columns = stride - 1;
  for (const ramp of after) {
    const shape = before.includes(ramp) ? undefined : plan.shapes.get(ramp.id);
    if (!shape || shape.refusal) continue;
    for (const cell of shape.cells.keys()) {
      cells.add((region.minZ + Math.floor(cell / columns)) * world.cellsX + region.minX + (cell % columns));
    }
  }
  return (cellX, cellZ) => cells.has(cellZ * world.cellsX + cellX);
};

/**
 * Whether a ramp the change adds or edits left a slot against another cliff narrower than RAMP_SLOT_WIDTH (closed
 * by its shaping, ramp-slot.ts): the editor warns (owner 2026-12-05).
 */
export const hasRampSlots = (plan: RampPlan, before: readonly RampParams[], after: readonly RampParams[]) =>
  after.some(ramp => !before.includes(ramp) && (plan.shapes.get(ramp.id)?.slots ?? 0) > 0);

/**
 * A ramp list change (add, edit, remove) as a job of the terrain batch (the same apply, refresh and history
 * path as the Cliff brush): the ramps around it are shaped again from the ground without them and painted
 * with their tiles, the list is stored, and every authored object and prop on the added or edited ramps'
 * surface and shoulders is removed (owner Q22; `getCleared` counts them once applied). History captures the
 * whole window; the apply reports only the cells that changed, so only those chunks are rebuilt; `hasSlots` tells
 * whether an added or edited ramp closed a slot against another cliff. A change the check refuses must not be queued.
 */
export const createRampSculpt = (world: WorldData, before: readonly RampParams[],
  after: readonly RampParams[]): TerrainSculpt & { getCleared: () => ClearedObjects; hasSlots: () => boolean } => {
  const cells = getRampChangeCells(world, checkRampChange(world, before, after).plan);
  let cleared: ClearedObjects = NO_CLEARED_OBJECTS, slotted = false;
  return {
    apply: (target, state) => {
      const { plan, refusal } = checkRampChange(target, before, after);
      if (refusal) return { cells, mineChanged: false, removed: [], waterChanged: false };
      const footprint = createRampFootprint(target, plan, before, after);
      slotted = hasRampSlots(plan, before, after);
      const snapshot = snapshotRampWindow(target, plan.window.region);
      const { waterChanged } = writeRampPlan(target, state, plan);
      paintRampSurfaces(target, plan, after);
      // only what changed is rebuilt (chunks, cliff skirts, derived layers); history keeps the whole window
      const changed = expandRegion(target, findRampChangeRegion(target, snapshot), RAMP_REFRESH_MARGIN);
      target.ramps = after.length > 0 ? after.map(ramp => structuredClone(ramp)) : undefined;
      const tests = { ground: footprint, props: footprint, standing: footprint };
      const result = clearFootprintObjects(target, tests);
      cleared = result.cleared;
      return { cells: changed, mineChanged: false, removed: result.removed, waterChanged };
    },
    cells,
    getCleared: () => cleared,
    hasSlots: () => slotted
  };
};
