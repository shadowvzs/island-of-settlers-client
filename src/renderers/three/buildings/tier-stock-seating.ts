import type { Group } from "three";

import { isMaterialTierBay } from "../../../render-common/buildings/material-tier-stock-recipes";
import type { RomanWareStockSlot } from "../../../render-common/buildings/roman-ware-stock";

/** The canonical placement's floor and vertical scale, and the actual mesh's vertical extent in the ware's units. */
export interface TierStockSeat { bottom: number; meshBottom: number; meshTop: number; verticalScale: number }
export interface TierStockResident {
  model?: { root: Group };
  seat?: TierStockSeat;
  slot: RomanWareStockSlot;
  ware: string;
}

const sameSlot = (a: RomanWareStockSlot, b: RomanWareStockSlot) => a.stock.slot === b.stock.slot &&
  (a.stock.kind ?? "output") === (b.stock.kind ?? "output");

/**
 * Material tier bays only: irregular tier rock sits inset in its recipe box, and a column may mix tiers after a
 * switch. Each shown item's actual lowest vertex rests on the actual top of the item below it (or on its own floor),
 * so no block hovers above the bench or the stone beneath it. The bay's base ware keeps its canonical placement.
 */
export const seatTierStockColumns = (residents: readonly TierStockResident[]) => {
  const column = residents.filter(resident => isMaterialTierBay(resident.slot.stock))
    .sort((a, b) => a.slot.bottom - b.slot.bottom);
  const tops = new Map<TierStockResident, number>();
  for (const resident of column) {
    const { model, seat, slot, ware } = resident;
    if (!model?.root.visible || !seat) continue;
    const support = slot.support && column.find(candidate => sameSlot(candidate.slot, slot.support!));
    const floor = (support && tops.get(support)) ?? seat.bottom;
    if (ware !== slot.stock.ware) model.root.position.y = floor - seat.meshBottom * seat.verticalScale;
    tops.set(resident, model.root.position.y + seat.meshTop * seat.verticalScale);
  }
};
