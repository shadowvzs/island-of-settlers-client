import { RESOURCE_TIERS } from "@shared/catalog/balance";

import type { BuildingPart, BuildingRecipe, Point3 } from "./building-recipe";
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

/** The oriented axis a tier ware fills to the base ware's slot: a stone block's height; a log's length. */
const filledAxis = (baseWare: string, baseSize: Point3) => {
  if (TIER_OUTPUTS[19]!.base.includes(baseWare)) return 1;
  return baseSize[0] >= baseSize[2] ? 0 : 2;
};

/**
 * The oriented per-axis scale ([x, y, z] after the slot's yaw) of a tier ware shown in a tier bay. The bay is packed
 * for its base ware, so the tier ware's other axes shrink uniformly (at most 1) into the base ware's oriented envelope
 * and keep its proportions; the filled axis (a stone block's height, a log bundle's length) matches the base ware's,
 * so the tier ware reads as large as the base ware without reaching into its neighbours, the bench edge or the wall.
 */
export const materialTierStockFit = (stock: BayStock | undefined, ware: string, scale: number, yaw: number,
  horizontalSpan: readonly [number, number]): Point3 => {
  if (!stock || ware === stock.ware || !isMaterialTierBay(stock)) return [1, 1, 1];
  const base = stockWareDimensions(stock.ware, scale, yaw, horizontalSpan).size;
  const shown = stockWareDimensions(ware, scale, yaw, horizontalSpan).size;
  const filled = filledAxis(stock.ware, base);
  const fitted = Math.min(1, ...base.flatMap((size, axis) => axis === filled ? [] : [size / shown[axis]!]));
  return base.map((size, axis) => axis === filled ? size / shown[axis]! : fitted) as Point3;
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
