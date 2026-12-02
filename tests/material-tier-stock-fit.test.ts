import { describe, expect, it } from "vitest";

import { getRomanPartBounds } from "../src/render-common/buildings/building-recipe-fit";
import { getBuildingStockLayout } from "../src/render-common/buildings/building-stock-layout";
import {
  getRomanWareStockSlots, isCanonicalRomanWareStock, romanWareStockPlacement, romanWareStockSlotWare,
  seatRomanWareStockParts
} from "../src/render-common/buildings/roman-ware-stock";

type Box = { max: readonly number[]; min: readonly number[] };
const NATIONS = ["roman", "japanese", "chinese", "persian", "maya", "nubian", "indigenous", "viking"] as const;
const TIER_WARES: Readonly<Record<number, readonly string[]>> = {
  17: ["hardwoodLogs", "cedarLogs", "walnutLogs", "mahoganyLogs"],
  19: ["marble", "limestone", "basalt", "granite"]
};
const TOLERANCE = .004;

const union = (boxes: readonly Box[]): Box => ({
  max: [0, 1, 2].map(axis => Math.max(...boxes.map(box => box.max[axis]!))),
  min: [0, 1, 2].map(axis => Math.min(...boxes.map(box => box.min[axis]!)))
});
const penetration = (a: Box, b: Box) => Math.min(...[0, 1, 2].map(axis =>
  Math.min(a.max[axis]!, b.max[axis]!) - Math.max(a.min[axis]!, b.min[axis]!)));
const footprintTouches = (a: Box, b: Box) => [0, 2].every(axis =>
  Math.min(a.max[axis]!, b.max[axis]!) > Math.max(a.min[axis]!, b.min[axis]!));

/** Every displayed item of a full output bay holding only `ware`, with its seated bounds. */
const fullBay = (typeId: number, nation: typeof NATIONS[number], level: 1 | 5, ware: string) => {
  const { recipe, scale } = getBuildingStockLayout(typeId, { level, nation });
  const inventory = { [ware]: 6 };
  const items = getRomanWareStockSlots(recipe, scale).filter(slot => isCanonicalRomanWareStock(slot.stock) &&
    slot.stock.kind !== "input" && slot.stock.wares && romanWareStockSlotWare(slot, inventory) === ware)
    .map(slot => ({ box: union(seatRomanWareStockParts(slot, ware, scale, true).map(part => getRomanPartBounds(part))),
      slot }));
  const statics = recipe.parts.filter(part => !part.stock).map(part => getRomanPartBounds(part) as Box);
  return { items, scale, statics };
};

describe("material tier wares in the base Woodcutter and Quarry bays", () => {
  it.each(NATIONS)("%s: six tier items stay apart, rest on a support and reach no new part", nation => {
    for (const typeId of [17, 19]) for (const level of [1, 5] as const) {
      const base = fullBay(typeId, nation, level, typeId === 17 ? "logs" : "stone");
      const touchedByBase = new Set(base.statics.filter(part =>
        base.items.some(item => penetration(item.box, part) > TOLERANCE)));
      for (const ware of TIER_WARES[typeId]!) {
        const { items, scale, statics } = fullBay(typeId, nation, level, ware);
        const label = `${nation}/${typeId}/L${level}/${ware}`;
        expect(items, label).toHaveLength(6);
        for (const [index, item] of items.entries()) {
          for (const other of items.slice(index + 1))
            expect(penetration(item.box, other.box), `${label} items`).toBeLessThanOrEqual(TOLERANCE);
          for (const [partIndex, part] of statics.entries())
            if (!touchedByBase.has(base.statics[partIndex]!))
              expect(penetration(item.box, part), `${label} part ${partIndex}`).toBeLessThanOrEqual(TOLERANCE);
          const bottom = item.box.min[1]!;
          if (bottom * scale <= .02) continue;
          const supports = [...statics, ...items.filter(other => other !== item).map(other => other.box)];
          expect(supports.some(support => Math.abs(support.max[1]! - bottom) < .02 &&
            footprintTouches(support, item.box)), `${label} slot ${item.slot.stock.slot} rests`).toBe(true);
        }
      }
    }
  });

  it("keeps the base ware at its canonical size and shrinks only a larger tier ware", () => {
    const { recipe, scale } = getBuildingStockLayout(19, { level: 1, nation: "indigenous" });
    const slot = getRomanWareStockSlots(recipe, scale).find(candidate => candidate.stock.wares?.includes("granite"))!;
    const stone = romanWareStockPlacement(slot, "stone", scale);
    const granite = romanWareStockPlacement(slot, "granite", scale);
    expect(stone.ratio).toBeCloseTo(romanWareStockPlacement({ ...slot, stock: undefined }, "stone", scale).ratio, 10);
    expect(granite.ratio).toBeLessThan(stone.ratio);
    expect(granite.ratio).toBeGreaterThan(stone.ratio * .4);
  });
});
