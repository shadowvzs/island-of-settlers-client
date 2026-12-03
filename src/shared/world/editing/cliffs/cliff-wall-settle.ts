import { CLIFF_LEVEL_HEIGHT } from "../../constants";
import { type CellRegion, expandRegion, isRegionEmpty } from "../../grid-geometry";
import type { WorldData } from "../../world-data";
import type { TerrainEditState } from "../terrain/terrain-edit-state";
import { resolveNarrowLedges } from "./cliff-ledges";
import { isCliffProtectedVertex } from "./cliff-protection";
import { addNarrowStepVertices, addSpikeVertices, findSheerDents } from "./cliff-spikes";
import { type CliffStroke, moveStrokeVertex, stepStrokeVertex, writeVertexHeight } from "./cliff-stroke";
import {
  clearCliffWallProps, type CliffWallPropChanges, hasQuarryRockIn, planQuarryRockMoves
} from "./cliff-wall-props";
import { updateCliffWalls } from "./cliff-walls";
import { CLIFF_WALL_MARGIN, LIFT_EPSILON, ROCK_REFUSAL_PASSES } from "./constants";

/** What a stroke's release did: the derived cells, the props it moved or removed and whether water changed. */
export interface CliffWallSettle extends CliffWallPropChanges {
  cells: CellRegion;
  waterChanged: boolean;
}

/** The wall layers as they were before the release (a refused rock cell derives the walls again from them). */
const captureWallLayers = (world: WorldData) =>
  ({ styles: world.cliffStyle?.slice(), walls: world.cliffWall?.slice() });

type WallLayers = ReturnType<typeof captureWallLayers>;

/** Writes the layers back in place (a layer the release created goes again). */
const restoreWallLayers = (world: WorldData, layers: WallLayers) => {
  if (layers.walls) world.cliffWall!.set(layers.walls);
  else world.cliffWall = undefined;
  if (layers.styles) world.cliffStyle!.set(layers.styles);
  else world.cliffStyle = undefined;
};

/**
 * A vertex the stroke changed goes back to its height at the stroke's start and loses that lift (the stroke no
 * longer counts it). Returns null when the stroke did not change it, else whether water changed.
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

/**
 * The cells of the stuck quarry rocks go back to their ground (the stroke refuses them, as it refuses authored
 * buildings): every corner the stroke changed returns to its height at the stroke's start.
 */
const restoreRockCells = (world: WorldData, state: TerrainEditState, stroke: CliffStroke, rocks: number[]) => {
  const stride = world.cellsX + 1;
  let restored = false, waterChanged = false;
  for (const index of rocks) {
    const corner = Math.floor(world.props.z[index]!) * stride + Math.floor(world.props.x[index]!);
    for (const vertex of [corner, corner + 1, corner + stride, corner + stride + 1]) {
      const changed = restoreStrokeVertex(world, state, stroke, vertex);
      if (changed === null) continue;
      restored = true;
      waterChanged ||= changed;
    }
  }
  return { restored, waterChanged };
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
 * Sheer teeth (2026-12-02 review): a vertex the stroke lifted that stands alone (three axis neighbours unlifted) or
 * as a one-vertex-wide sliver, as a wobbly outline leaves on uneven ground, goes back to its ground: no isolated
 * lifted vertex survives a stroke. On a lower tier's top (nested tiers) no step narrower than two cells survives
 * either, and no pit or pocket is left inside a raised top. Returns whether water changed.
 */
const dropSheerTeeth = (world: WorldData, state: TerrainEditState, stroke: CliffStroke) => {
  const stride = world.cellsX + 1;
  const keeps = (x: number, z: number) => isCliffProtectedVertex(world, stroke.protectedVertices, x, z);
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
 * While a quarry rock in the new walls has no free cell to move to, its cell goes back to the ground and the walls
 * are derived again from the layers before the release (each pass may wall in further rocks). Returns whether
 * water changed.
 */
const refuseStuckRockCells = (world: WorldData, state: TerrainEditState, stroke: CliffStroke, cells: CellRegion,
  before: WallLayers) => {
  let waterChanged = false;
  for (let pass = 0; pass < ROCK_REFUSAL_PASSES; pass += 1) {
    const { stuck } = planQuarryRockMoves(world, stroke.protectedVertices, cells);
    if (stuck.length === 0) break;
    stroke.refusal ??= "quarryRock";
    const restore = restoreRockCells(world, state, stroke, stuck);
    if (!restore.restored) break;
    waterChanged ||= restore.waterChanged;
    restoreWallLayers(world, before);
    updateCliffWalls(world, stroke);
  }
  return waterChanged;
};

/**
 * A stroke's release (the batch's last job): Sheer teeth go back to the ground, the wall mask of the stroke's cells is
 * derived, then the props the new walls would swallow are dealt with (cliff-wall-props.ts). A quarry rock with no free cell to move to refuses its
 * own cell: that cell's corners return to the ground and the walls are derived again around it.
 */
export const settleCliffWalls = (world: WorldData, state: TerrainEditState,
  stroke: CliffStroke): CliffWallSettle => {
  if (isRegionEmpty(stroke.region)) {
    return { cells: stroke.region, moved: [], removed: [], stuck: [], waterChanged: false };
  }
  const cells = expandRegion(world, stroke.region, CLIFF_WALL_MARGIN);
  const teethWater = stroke.settings.mode === "sheer" && dropSheerTeeth(world, state, stroke);
  const before = hasQuarryRockIn(world, cells) ? captureWallLayers(world) : null;
  updateCliffWalls(world, stroke);
  const rockWater = before ? refuseStuckRockCells(world, state, stroke, cells, before) : false;
  const waterChanged = teethWater || rockWater;
  const props = clearCliffWallProps(world, stroke.protectedVertices, cells);
  if (props.stuck.length > 0) stroke.refusal ??= "quarryRock";
  return { cells, ...props, waterChanged };
};
