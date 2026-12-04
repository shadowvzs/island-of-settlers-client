import type { RoadSegment } from "../../settlement/road-types";
import type { MapScenario } from "../map-scenario";
import { PROP_REMOVED, type WorldData } from "../world-data";
import { removePropsAt, STONE_PROPS, TREE_PROPS } from "./prop-removal";
import {
  type FootprintRect, forEachScenarioBuilding, type ScenarioBuildingSource
} from "./terrain/scenario-footprints";

/**
 * Objects a ramp or Cliff brush edit clears off its footprint (owner Q22, 2026-12-04: removed
 * automatically, one undo step brings them back), counted by kind for the editor's notice.
 */
export interface ClearedObjects {
  buildings: number;
  /** Authored map decorations and stone deposits. */
  objects: number;
  plants: number;
  roads: number;
  stones: number;
  trees: number;
  units: number;
}

export const NO_CLEARED_OBJECTS: Readonly<ClearedObjects> = Object.freeze({
  buildings: 0, objects: 0, plants: 0, roads: 0, stones: 0, trees: 0, units: 0
});

/** Whether a cell (x, z) lies on the edit's footprint. */
export type FootprintCellTest = (cellX: number, cellZ: number) => boolean;

/** The objects standing on a footprint, found before they go (the same list the notice counts). */
export interface FootprintObjects {
  buildings: ScenarioBuildingSource[];
  decorations: number[];
  deposits: number[];
  props: number[];
  roads: RoadSegment[];
  units: number[];
}

/** What a footprint test reads: buildings and roads by their whole footprint, points by their cell. */
export interface FootprintTests {
  /** Cells under a building's plot or a road (they need level, unchanged ground). */
  ground: FootprintCellTest;
  /** Cells a prop may not stand on; absent: the caller deals with the props itself. */
  props?: FootprintCellTest;
  /** Cells a unit, decoration or deposit may not stand on (a wall, a ramp). */
  standing: FootprintCellTest;
}

/** Spacing (cells) of the points a road segment is tested at. */
const ROAD_STEP = 0.5;

const toCell = (value: number, cells: number) => Math.min(cells - 1, Math.max(0, Math.floor(value)));

const standsOn = (world: WorldData, test: FootprintCellTest, x: number, z: number) =>
  test(toCell(x, world.cellsX), toCell(z, world.cellsZ));

/** Whether any cell of the rectangle lies on the footprint. */
const rectTouches = (world: WorldData, rect: FootprintRect, test: FootprintCellTest) => {
  const maxX = Math.min(world.cellsX - 1, Math.ceil(rect.right) - 1);
  const maxZ = Math.min(world.cellsZ - 1, Math.ceil(rect.bottom) - 1);
  for (let z = Math.max(0, Math.floor(rect.top)); z <= maxZ; z += 1) {
    for (let x = Math.max(0, Math.floor(rect.left)); x <= maxX; x += 1) if (test(x, z)) return true;
  }
  return false;
};

/** Whether a road segment crosses the footprint (points along it every ROAD_STEP). */
const roadTouches = (world: WorldData, road: RoadSegment, test: FootprintCellTest) => {
  const length = Math.hypot(road.end.x - road.start.x, road.end.z - road.start.z);
  const steps = Math.max(1, Math.ceil(length / ROAD_STEP));
  for (let step = 0; step <= steps; step += 1) {
    const share = step / steps;
    const x = road.start.x + (road.end.x - road.start.x) * share;
    if (standsOn(world, test, x, road.start.z + (road.end.z - road.start.z) * share)) return true;
  }
  return false;
};

const findScenarioObjects = (world: WorldData, scenario: MapScenario, tests: FootprintTests) => {
  const buildings: ScenarioBuildingSource[] = [];
  forEachScenarioBuilding(scenario, ({ plot, source }) => {
    if (rectTouches(world, plot, tests.ground)) buildings.push(source);
  });
  return {
    buildings,
    deposits: (scenario.marbleDeposits ?? [])
      .filter(deposit => standsOn(world, tests.standing, deposit.x, deposit.z)).map(deposit => deposit.id),
    roads: (scenario.roads ?? []).filter(road => roadTouches(world, road, tests.ground)),
    units: scenario.units.filter(unit => standsOn(world, tests.standing, unit.x, unit.z)).map(unit => unit.id)
  };
};

/** The live props standing on the footprint (their trunk or stone cell). */
const findProps = (world: WorldData, test: FootprintCellTest) => {
  const { props } = world, found: number[] = [];
  for (let index = 0; index < props.count; index += 1) {
    if (props.types[index] !== PROP_REMOVED && standsOn(world, test, props.x[index]!, props.z[index]!)) {
      found.push(index);
    }
  }
  return found;
};

/** The authored objects and props on the footprint (nothing changes). */
export const findFootprintObjects = (world: WorldData, tests: FootprintTests): FootprintObjects => {
  const scenario = world.scenario ? findScenarioObjects(world, world.scenario, tests)
    : { buildings: [], deposits: [], roads: [], units: [] };
  const decorations = (world.authoredDecorations ?? []).flatMap((decoration, index) =>
    (standsOn(world, tests.standing, decoration.x, decoration.z) ? [index] : []));
  return { ...scenario, decorations, props: tests.props ? findProps(world, tests.props) : [] };
};

/** The props found, counted by kind (trees, stones, other plants and props). */
const countProps = (world: WorldData, props: readonly number[]) => {
  const counts = { plants: 0, stones: 0, trees: 0 };
  for (const index of props) {
    const type = world.props.types[index]!;
    if (TREE_PROPS.has(type)) counts.trees += 1;
    else if (STONE_PROPS.has(type)) counts.stones += 1;
    else counts.plants += 1;
  }
  return counts;
};

/** Props counted by kind before they are removed (trees, stones, other plants and props). */
export const countClearedProps = (world: WorldData, props: readonly number[]): ClearedObjects =>
  ({ ...NO_CLEARED_OBJECTS, ...countProps(world, props) });

/** Two counts added up. */
export const addClearedObjects = (first: ClearedObjects, second: ClearedObjects): ClearedObjects => ({
  buildings: first.buildings + second.buildings, objects: first.objects + second.objects,
  plants: first.plants + second.plants, roads: first.roads + second.roads,
  stones: first.stones + second.stones,
  trees: first.trees + second.trees, units: first.units + second.units
});

/** The found objects counted by kind (read before they are removed). */
export const countFootprintObjects = (world: WorldData, found: FootprintObjects): ClearedObjects => ({
  buildings: found.buildings.length, objects: found.decorations.length + found.deposits.length,
  roads: found.roads.length, units: found.units.length, ...countProps(world, found.props)
});

/** Whether a count lists anything. */
export const hasClearedObjects = (cleared: ClearedObjects) =>
  Object.values(cleared).some(count => count > 0);

const removeScenarioObjects = (scenario: MapScenario, found: FootprintObjects) => {
  const buildings = new Set(found.buildings), units = new Set(found.units);
  const deposits = new Set(found.deposits);
  if (buildings.has("headquarters")) delete scenario.headquarters;
  if (buildings.has("harbour")) delete scenario.harbourPlot;
  scenario.buildings = scenario.buildings.filter(building => !buildings.has(building.id));
  scenario.units = scenario.units.filter(unit => !units.has(unit.id));
  if (scenario.roads && found.roads.length > 0) {
    scenario.roads = scenario.roads.filter(road => !found.roads.includes(road));
  }
  if (scenario.marbleDeposits && deposits.size > 0) {
    scenario.marbleDeposits = scenario.marbleDeposits.filter(deposit => !deposits.has(deposit.id));
  }
};

/**
 * Removes the found objects from the world (the edit's undo step keeps them: scenario, decorations and
 * props are history state) and returns their count and the removed prop indices (the batch refreshes them).
 */
export const removeFootprintObjects = (world: WorldData, found: FootprintObjects) => {
  const cleared = countFootprintObjects(world, found);
  if (world.scenario) removeScenarioObjects(world.scenario, found);
  if (world.authoredDecorations && found.decorations.length > 0) {
    const decorations = new Set(found.decorations);
    world.authoredDecorations = world.authoredDecorations.filter((_, index) => !decorations.has(index));
  }
  removePropsAt(world, found.props);
  return { cleared, removed: found.props };
};

/** Finds and removes the objects on a footprint in one go. */
export const clearFootprintObjects = (world: WorldData, tests: FootprintTests) =>
  removeFootprintObjects(world, findFootprintObjects(world, tests));
