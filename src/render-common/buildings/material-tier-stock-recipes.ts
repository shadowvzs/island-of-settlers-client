import { RESOURCE_TIERS } from "@shared/catalog/balance";

import type { BuildingPart, BuildingRecipe } from "./building-recipe";
import { stockWareDimensions } from "./ware-stock-envelope";

type BayStock = Pick<NonNullable<BuildingPart["stock"]>, "kind" | "ware" | "wares">;

/** The output stock wares of each tier, in tier order (the base ware first, as authored). */
const TIER_OUTPUTS: Readonly<Record<number, { base: readonly string[]; wares: readonly string[] }>> = {
  17: { base: ["log", "logs"], wares: RESOURCE_TIERS.map(pair => pair.logs) },
  19: { base: ["stone"], wares: RESOURCE_TIERS.map(pair => pair.stone) }
};

/**
 * A Woodcutter log or Quarry stone output bay that also holds the other tiers: it keeps the authored packing of its
 * base ware (the look of every ordinary stock); a tier ware stands in the same places, fitted to the base ware's size.
 */
export const isMaterialTierBay = (stock: BayStock | undefined) => !!stock && stock.kind !== "input" &&
  Object.values(TIER_OUTPUTS).some(outputs => outputs.base.includes(stock.ware) && !!stock.wares);

/**
 * The uniform scale (at most 1) of a tier ware shown in a tier bay: the bay is packed for its base ware, so a larger
 * tier ware (granite block, two-log bundle) shrinks into the base ware's oriented envelope. It keeps its own shape and
 * rests where the base ware rests, without reaching into its neighbours, the bench edge or the wall.
 */
export const materialTierStockFit = (stock: BayStock | undefined, ware: string, scale: number, yaw: number,
  horizontalSpan: readonly [number, number]) => {
  if (!stock || ware === stock.ware || !isMaterialTierBay(stock)) return 1;
  const base = stockWareDimensions(stock.ware, scale, yaw, horizontalSpan).size;
  const shown = stockWareDimensions(ware, scale, yaw, horizontalSpan).size;
  return Math.min(1, ...base.map((size, axis) => size / shown[axis]!));
};

/**
 * The Woodcutter's log and the Quarry's stone output bays hold every material tier (owner 2026-12-02: the tier
 * specialists merged into the base buildings), as the Sawmill's plank bays hold every recipe. Shape, clearance and
 * contacts stay the base building's; only the bay's accepted wares widen.
 */
export const withMaterialTierStockRecipes = (recipe: BuildingRecipe, typeId: number) => {
  const outputs = TIER_OUTPUTS[typeId];
  if (!outputs) return recipe;
  for (const part of recipe.parts) {
    const stock = part.stock;
    if (stock && stock.kind !== "input" && outputs.base.includes(stock.ware))
      part.stock = { ...stock, wares: outputs.wares };
  }
  return recipe;
};
