import { banditCampPlan } from "../../../../render-common/buildings/bandit-camp-plan";
import { getBuildingDefinition } from "../../../../render-common/buildings/building-catalog";
import type { MapScenario } from "../../map-scenario";

/** A world-space rectangle (cells) an authored object stands on. */
export interface FootprintRect {
  bottom: number;
  left: number;
  right: number;
  top: number;
}

/** What stands on a rectangle: a building plot (headquarters, harbour, buildings) or a road. */
export type FootprintKind = "plot" | "road";

const plotRect = (entry: { rotation: number; x: number; z: number }, cells: readonly number[]): FootprintRect => {
  const turned = entry.rotation % 2 === 1;
  const width = cells[turned ? 1 : 0]!, depth = cells[turned ? 0 : 1]!;
  return {
    bottom: entry.z + depth / 2, left: entry.x - width / 2, right: entry.x + width / 2, top: entry.z - depth / 2
  };
};

/** An authored building: its catalog type, placement and plot (`bandit`: a bandit camp, no own flag). */
export interface ScenarioBuildingPlot {
  bandit: boolean;
  plot: FootprintRect;
  rotation: number;
  type: number;
  x: number;
  z: number;
}

const HEADQUARTERS_TYPE = 0;
const HARBOUR_TYPE = 39;

/** Visits a scenario's authored buildings: headquarters, harbour plot, buildings and bandit camps. */
export const forEachScenarioBuilding = (scenario: MapScenario | undefined,
  visit: (building: ScenarioBuildingPlot) => void) => {
  if (!scenario) return;
  const visitTyped = (entry: { rotation: number; x: number; z: number }, type: number) => visit({
    bandit: false, plot: plotRect(entry, getBuildingDefinition(type).gridFootprint), rotation: entry.rotation, type,
    x: entry.x, z: entry.z
  });
  if (scenario.headquarters) visitTyped(scenario.headquarters, HEADQUARTERS_TYPE);
  if (scenario.harbourPlot) visitTyped(scenario.harbourPlot, HARBOUR_TYPE);
  for (const building of scenario.buildings) {
    if (building.bandit === undefined) { visitTyped(building, building.type); continue; }
    visit({
      bandit: true, plot: plotRect(building, banditCampPlan(building.bandit).cells), rotation: building.rotation,
      type: building.type, x: building.x, z: building.z
    });
  }
};

/**
 * Visits the rectangles of a scenario's authored buildings (headquarters, harbour plot, buildings and bandit
 * camps) and roads (with their end flags), the objects terrain edits must not reshape.
 */
export const forEachScenarioFootprint = (scenario: MapScenario | undefined,
  visit: (rect: FootprintRect, kind: FootprintKind) => void) => {
  if (!scenario) return;
  forEachScenarioBuilding(scenario, ({ plot }) => visit(plot, "plot"));
  for (const road of scenario.roads ?? []) {
    visit({
      bottom: Math.max(road.start.z, road.end.z), left: Math.min(road.start.x, road.end.x),
      right: Math.max(road.start.x, road.end.x), top: Math.min(road.start.z, road.end.z)
    }, "road");
  }
};
