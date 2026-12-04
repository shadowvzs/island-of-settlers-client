import { somePropInCell } from "../world/prop-cell-index";
import { PROP_REMOVED, type WorldData } from "../world/world-data";
import { isDecorativeTree } from "./fellable-trees";
import { entranceRoadCells } from "./settlement-entrance-road-clearance";
import type { SettlementBuilding, SettlementContext } from "./settlement-types";

/** The refusal a player or computer placement gets over a decorative tree (owner 2026-12-04). */
export const DECORATIVE_TREE_PLOT_REASON = "A decorative tree stands here and is never cleared";

const isStandingDecorativeTree = (world: WorldData, id: number) =>
  world.props.types[id] !== PROP_REMOVED && isDecorativeTree(world, id);

const hasDecorativeTreeInCell = (world: WorldData, cell: number) =>
  somePropInCell(world, cell, id => isStandingDecorativeTree(world, id));

/**
 * A decorative tree stands where the claim would clear props: on the plot cells or the entrance road
 * cells (`claimBuilding`). Owned placements (player and computer factions) are refused there; authored
 * map editor and scenario placements keep clearing them.
 */
export const decorativeTreeBlocksPlot = (context: SettlementContext, building: SettlementBuilding) => {
  const { world } = context.options;
  const left = building.x - building.width / 2, top = building.z - building.depth / 2;
  for (let z = top; z < top + building.depth; z++)
    for (let x = left; x < left + building.width; x++)
      if (hasDecorativeTreeInCell(world, z * world.cellsX + x)) return true;
  return entranceRoadCells(context, building).some(cell => hasDecorativeTreeInCell(world, cell));
};
