import type { WorldData } from "../../world-data";
import { type FootprintRect,forEachScenarioFootprint } from "../terrain/scenario-footprints";
import { CLIFF_PROTECTED_HALO } from "./constants";

/** Adds the vertices of a rectangle plus the halo (clamped to the map). */
const addRectVertices = (world: WorldData, rect: FootprintRect, vertices: Set<number>) => {
  const stride = world.cellsX + 1;
  const minZ = Math.max(0, Math.floor(rect.top - CLIFF_PROTECTED_HALO));
  const maxZ = Math.min(world.cellsZ, Math.ceil(rect.bottom + CLIFF_PROTECTED_HALO));
  const minX = Math.max(0, Math.floor(rect.left - CLIFF_PROTECTED_HALO));
  const maxX = Math.min(world.cellsX, Math.ceil(rect.right + CLIFF_PROTECTED_HALO));
  for (let z = minZ; z <= maxZ; z += 1) {
    for (let x = minX; x <= maxX; x += 1) vertices.add(z * stride + x);
  }
};

/**
 * Vertices the Cliff brush never moves (owner Q2: refuse, never move objects): authored buildings, the
 * headquarters, the harbour plot and roads with their flags; built at a stroke's start (a few rectangles).
 */
export const createCliffProtectedVertices = (world: WorldData): ReadonlySet<number> => {
  const vertices = new Set<number>();
  forEachScenarioFootprint(world.scenario, rect => addRectVertices(world, rect, vertices));
  return vertices;
};

/** Whether a corner cell of the vertex carries a live settlement building, road or flag (their ground clearance). */
const isSettlementVertex = (world: WorldData, x: number, z: number) => {
  const clearance = world.settlementGroundClearance;
  if (!clearance) return false;
  for (let cellZ = Math.max(0, z - 1); cellZ <= Math.min(world.cellsZ - 1, z); cellZ += 1) {
    for (let cellX = Math.max(0, x - 1); cellX <= Math.min(world.cellsX - 1, x); cellX += 1) {
      if (clearance[cellZ * world.cellsX + cellX]) return true;
    }
  }
  return false;
};

/** Whether the Cliff brush must leave the vertex alone (authored or live settlement objects). */
export const isCliffProtectedVertex = (world: WorldData, authored: ReadonlySet<number>, x: number, z: number) =>
  authored.has(z * (world.cellsX + 1) + x) || isSettlementVertex(world, x, z);

/** Whether a ramp shapes the vertex (the ramp tool edits it; brushes and Cliff strokes leave it alone). */
const isRampVertex = (world: WorldData, x: number, z: number) =>
  (world.rampDelta?.[z * (world.cellsX + 1) + x] ?? 0) !== 0;

/** Whether a Cliff stroke must leave the vertex alone: objects on it, or a ramp shaping it. */
export const isCliffStrokeProtectedVertex = (world: WorldData, authored: ReadonlySet<number>, x: number,
  z: number) => isCliffProtectedVertex(world, authored, x, z) || isRampVertex(world, x, z);
