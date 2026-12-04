import { CLIFF_LEVEL_HEIGHT } from "../../constants";
import { type CellRegion, expandRegion, isRegionEmpty } from "../../grid-geometry";
import type { WorldData } from "../../world-data";
import { NO_CLEARED_OBJECTS } from "../footprint-clearing";
import type { TerrainEditState } from "../terrain/terrain-edit-state";
import { clearCliffFootprint } from "./cliff-footprint";
import { resolveNarrowLedges } from "./cliff-ledges";
import { isLiveSettlementVertex } from "./cliff-protection";
import { addNarrowStepVertices, addSpikeVertices, findSheerDents } from "./cliff-spikes";
import { type CliffStroke, moveStrokeVertex, stepStrokeVertex, writeVertexHeight } from "./cliff-stroke";
import type { CliffWallPropChanges } from "./cliff-wall-props";
import { updateCliffWalls } from "./cliff-walls";
import { CLIFF_WALL_MARGIN, LIFT_EPSILON } from "./constants";

/** What a stroke's release did: the derived cells, what it cleared or moved and whether water changed. */
export interface CliffWallSettle extends CliffWallPropChanges {
  cells: CellRegion;
  waterChanged: boolean;
}

/**
 * A vertex the stroke changed goes back to its height at the stroke's start and loses that lift (the stroke
 * no longer counts it). Returns null when the stroke did not change it, else whether water changed.
 */
const restoreStrokeVertex = (world: WorldData, state: TerrainEditState, stroke: CliffStroke, vertex: number) => {
  const origin = stroke.origin.get(vertex);
  if (origin === undefined) return null;
  const lift = world.cliffLift![vertex]! - (world.heights[vertex]! - origin);
  // the stroke's lift came off exactly: no float residue that would still count as lifted ground
  world.cliffLift![vertex] = Math.abs(lift) <= LIFT_EPSILON ? 0 : lift;
  stroke.origin.delete(vertex);
  stroke.changed.delete(vertex);
  return writeVertexHeight(world, state, vertex, origin);
};

/** Rounds of the ledge, narrow step and teeth rules (one's change can leave work for another). */
const SETTLE_ROUNDS = 8;
/** Share of a stroke's raised vertices the ledge rule may return to widen ledges. */
const WIDEN_SHARE = 0.15;

/** A lowering stroke's ledge result (only a raise leaves ledges on lower tiers' tops). */
const NO_LEDGES = {
  dropped: new Set<number>(), filled: new Set<number>(), merged: new Set<number>(), widened: new Set<number>()
} as const;

/**
 * Sheer teeth (2026-12-02 review): a vertex the stroke lifted that stands alone (three axis neighbours
 * unlifted) or as a one-vertex-wide sliver, as a wobbly outline leaves on uneven ground, goes back to its
 * ground: no isolated lifted vertex survives a stroke. On a lower tier's top (nested tiers) no step
 * narrower than two cells survives either, and no pit or pocket is left inside a raised top. Returns
 * whether water changed.
 */
const dropSheerTeeth = (world: WorldData, state: TerrainEditState, stroke: CliffStroke) => {
  const stride = world.cellsX + 1;
  const keeps = (x: number, z: number) => isLiveSettlementVertex(world, x, z);
  // a vertex a ledge rule moved stays where it went (no rule turns it back: the rounds settle)
  const settled = new Set<number>();
  const keepsSettled = (x: number, z: number) => settled.has(z * stride + x) || keeps(x, z);
  let waterChanged = false;
  const raise = (vertex: number) => {
    waterChanged = stepStrokeVertex(world, state, stroke, vertex) || waterChanged;
  };
  const restore = (vertex: number) => {
    waterChanged = restoreStrokeVertex(world, state, stroke, vertex) === true || waterChanged;
  };
  const moveTo = (vertex: number, height: number) => {
    waterChanged = moveStrokeVertex(world, state, stroke, vertex, height) || waterChanged;
  };
  // widenings return at most a share of the stroke's raised vertices (the stroke's tier stays what was drawn)
  const widenBudget = { left: Math.floor(stroke.origin.size * WIDEN_SHARE) };
  // a raise leaves no pit or pocket in its new top: the dents go up with it
  if (stroke.settings.levels > 0) for (const vertex of findSheerDents(world, stroke.origin, keeps)) raise(vertex);
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    // a raise on a lower tier's top leaves no ledge under two cells: widened or merged into one wall
    const ledges = stroke.settings.levels > 0
      ? resolveNarrowLedges(world, {
        keeps: keepsSettled, moveTo, origin: stroke.origin, restore,
        step: stroke.settings.levels * CLIFF_LEVEL_HEIGHT, widenBudget
      })
      : NO_LEDGES;
    // a filled pocket stays open to the next round's ledge rule (a corner it leaves goes up with the wall)
    const moved = [...ledges.dropped, ...ledges.merged, ...ledges.widened];
    for (const vertex of moved) settled.add(vertex);
    const teeth = new Set<number>();
    addNarrowStepVertices(world, stroke.origin, teeth, keepsSettled);
    addSpikeVertices(world, () => stroke.changed, teeth, keepsSettled);
    for (const vertex of teeth) restore(vertex);
    if (moved.length + ledges.filled.size + teeth.size === 0) break;
  }
  return waterChanged;
};

/**
 * A stroke's release (the batch's last job): Sheer teeth go back to the ground, the wall mask of the
 * stroke's cells is derived, then the stroke's footprint is cleared (cliff-footprint.ts: authored objects
 * on moved ground or a new wall, the props the walls would swallow; quarry rocks move aside when they can).
 */
export const settleCliffWalls = (world: WorldData, state: TerrainEditState,
  stroke: CliffStroke): CliffWallSettle => {
  if (isRegionEmpty(stroke.region)) {
    return { cells: stroke.region, cleared: NO_CLEARED_OBJECTS, moved: [], removed: [], waterChanged: false };
  }
  const cells = expandRegion(world, stroke.region, CLIFF_WALL_MARGIN);
  const waterChanged = stroke.settings.mode === "sheer" && dropSheerTeeth(world, state, stroke);
  updateCliffWalls(world, stroke);
  const footprint = clearCliffFootprint(world, stroke.changed, cells);
  stroke.cleared = footprint.cleared;
  return { cells, ...footprint, waterChanged };
};
