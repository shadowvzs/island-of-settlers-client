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

/**
 * Visits the rectangles of a scenario's authored buildings (headquarters, harbour plot, buildings and bandit
 * camps) and roads (with their end flags), the objects terrain edits must not reshape.
 */
export const forEachScenarioFootprint = (scenario: MapScenario | undefined,
  visit: (rect: FootprintRect, kind: FootprintKind) => void) => {
  if (!scenario) return;
  if (scenario.headquarters) visit(plotRect(scenario.headquarters, getBuildingDefinition(0).gridFootprint), "plot");
  if (scenario.harbourPlot) visit(plotRect(scenario.harbourPlot, getBuildingDefinition(39).gridFootprint), "plot");
  for (const building of scenario.buildings) {
    const cells = building.bandit === undefined
      ? getBuildingDefinition(building.type).gridFootprint : banditCampPlan(building.bandit).cells;
    visit(plotRect(building, cells), "plot");
  }
  for (const road of scenario.roads ?? []) {
    visit({
      bottom: Math.max(road.start.z, road.end.z), left: Math.min(road.start.x, road.end.x),
      right: Math.max(road.start.x, road.end.x), top: Math.min(road.start.z, road.end.z)
    }, "road");
  }
};
