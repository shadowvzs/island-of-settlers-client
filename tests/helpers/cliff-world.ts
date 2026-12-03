import { createCliffDabSculpt, createCliffWallSculpt } from "../../src/shared/world/editing/cliffs/cliff-sculpts";
import { isLiftedVertex } from "../../src/shared/world/editing/cliffs/cliff-spikes";
import {
  type CliffBrushSettings, createCliffStroke, getCliffDabRegion
} from "../../src/shared/world/editing/cliffs/cliff-stroke";
import { applyStampChanges } from "../../src/shared/world/editing/terrain/terrain-apply";
import type { TerrainEditState } from "../../src/shared/world/editing/terrain/terrain-edit-state";
import { EMPTY_REGION, unionRegions } from "../../src/shared/world/grid-geometry";
import type { WorldData } from "../../src/shared/world/world-data";
import { huntingWorld } from "./hunting-world";

/** A Sheer +1 dab of radius 6 (the Cliff brush defaults of the tests). */
export const SHEER: CliffBrushSettings = {
  levels: 1, mode: "sheer", radius: 6, roughness: 0.4, seed: 7, strength: 0.2, style: "cliff"
};

/** A private copy of the flat hunting world (64 cells): dry ground at height 2, sea level -1, no scenario. */
export const flatWorld = (size = 64) => {
  const world = structuredClone(huntingWorld(size));
  world.waterDepth.fill(0);
  world.waterSurface.fill(world.seaLevel);
  world.riverDistance.fill(64);
  world.coastDistance.fill(32);
  world.lakeWater = undefined;
  world.scenario = undefined;
  world.cliffLift = undefined;
  world.cliffWall = undefined;
  world.cliffStyle = undefined;
  world.settlementGroundClearance = undefined;
  return world;
};

/** One stroke's terrain batch jobs, as the editor queues them: the dabs, then the wall mask on release. */
export const planStroke = (world: WorldData, settings: CliffBrushSettings,
  points: readonly { x: number; z: number }[]) => {
  const stroke = createCliffStroke(world, settings);
  const dabs = points.map(point => createCliffDabSculpt(world, stroke, point));
  const dabCells = points.reduce((cells, point) =>
    unionRegions(cells, getCliffDabRegion(world, settings, point)), EMPTY_REGION);
  return { sculpts: [...dabs, createCliffWallSculpt(world, stroke, dabCells)], stroke };
};

export const brushStroke = (world: WorldData, state: TerrainEditState, settings: CliffBrushSettings,
  points: readonly { x: number; z: number }[]) => {
  const { sculpts, stroke } = planStroke(world, settings, points);
  applyStampChanges(world, state, [], null, [], sculpts);
  return stroke;
};

/**
 * No lifted vertex stands as a spike or a one-vertex sliver: at most two of its axis neighbours are original ground,
 * never two opposite ones. With `near`, only lifted vertices next to one of those vertices count.
 */
export const findLiftedSpikes = (world: WorldData, near?: ReadonlySet<number>) => {
  const stride = world.cellsX + 1;
  const spikes: number[] = [];
  for (let z = 1; z < world.cellsZ; z += 1) {
    for (let x = 1; x < world.cellsX; x += 1) {
      if (!isLiftedVertex(world.cliffLift, z * stride + x)) continue;
      const neighbours = [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]].map(([nx, nz]) => nz! * stride + nx!);
      if (near && !neighbours.some(vertex => near.has(vertex))) continue;
      const flat = neighbours.map(vertex => !isLiftedVertex(world.cliffLift, vertex));
      const sliver = (flat[0] && flat[1]) || (flat[2] && flat[3]);
      if (flat.filter(Boolean).length >= 3 || sliver) spikes.push(z * stride + x);
    }
  }
  return spikes;
};
