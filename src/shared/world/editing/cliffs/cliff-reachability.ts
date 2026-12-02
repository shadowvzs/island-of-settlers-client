import type { ScenarioPoint } from "../../map-scenario";
import { BLOCKING, BUILD, type WorldData } from "../../world-data";

/**
 * Where players start: the scenario's headquarters, harbour plot, landing and computer faction depots
 * (headquarters type 0); without any, the island's generated start (as the map library does).
 */
export const listStartPoints = (world: WorldData): ScenarioPoint[] => {
  const scenario = world.scenario;
  const points: ScenarioPoint[] = [];
  if (scenario?.headquarters) points.push(scenario.headquarters);
  if (scenario?.harbourPlot) points.push(scenario.harbourPlot);
  if (scenario?.landing) points.push(scenario.landing);
  for (const building of scenario?.buildings ?? []) if (building.type === 0) points.push(building);
  return points.length > 0 ? points : [world.start];
};

/** Ground a walker may cross: everything except water and cliffs (trees and stones can be felled). */
const isWalkable = (world: WorldData, cell: number) =>
  world.blocking[cell] !== BLOCKING.water && world.blocking[cell] !== BLOCKING.cliff;

const isBuildable = (world: WorldData, cell: number) =>
  world.buildClass[cell]! >= BUILD.small && world.buildClass[cell]! <= BUILD.large;

/** Marks the 4-connected walkable cells reachable from the cells under the points (a flood fill). */
const floodFromPoints = (world: WorldData, points: readonly ScenarioPoint[]) => {
  const { cellsX, cellsZ } = world;
  const reached = new Uint8Array(cellsX * cellsZ);
  const queue = new Int32Array(cellsX * cellsZ);
  let head = 0, tail = 0;
  const visit = (cell: number) => {
    if (reached[cell] || !isWalkable(world, cell)) return;
    reached[cell] = 1;
    queue[tail++] = cell;
  };
  for (const { x, z } of points) {
    const cellX = Math.min(cellsX - 1, Math.max(0, Math.floor(x)));
    const cellZ = Math.min(cellsZ - 1, Math.max(0, Math.floor(z)));
    visit(cellZ * cellsX + cellX);
  }
  while (head < tail) {
    const cell = queue[head++]!, x = cell % cellsX;
    if (x > 0) visit(cell - 1);
    if (x < cellsX - 1) visit(cell + 1);
    if (cell >= cellsX) visit(cell - cellsX);
    if (cell < cellsX * (cellsZ - 1)) visit(cell + cellsX);
  }
  return reached;
};

/**
 * Buildable cells no start reaches on foot (terrain tiers plan v2, 3.2: the reachability chip after every cliff
 * edit). One bounded flood fill over the map's cells; nothing is changed.
 */
export const countUnreachableBuildable = (world: WorldData) => {
  const reached = floodFromPoints(world, listStartPoints(world));
  let unreachable = 0;
  for (let cell = 0; cell < reached.length; cell += 1) {
    if (!reached[cell] && isBuildable(world, cell)) unreachable += 1;
  }
  return unreachable;
};
