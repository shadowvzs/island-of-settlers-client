import { isBuildingFirstNation, type WorkerNation } from "../workers/worker-nation";

/**
 * Owner 2026-11-02: all building caps increased 50%, for both High and Minimal.
 * Historical measurements below describe the earlier geometry; budgets include the increase.
 */
const BUILDING_TRIANGLE_BUDGETS: Readonly<Record<number, readonly [number, number]>> = {
  7: [14250, 2550] // Supplied Roman monument; other nations have their authored caps below.
};

/** [High, Minimal] cap of an ordinary building (the asset export's shared default). */
const DEFAULT_TRIANGLE_BUDGET = [15000, 3450] as const;

/** The building's [High, Minimal] cap: its measured exception, else the shared default. */
export const buildingTriangleBudget = (id: number) => BUILDING_TRIANGLE_BUDGETS[id] ?? DEFAULT_TRIANGLE_BUDGET;

/**
 * Per-occupation native [High, Minimal] budgets, including the approved Minimal dragon-head
 * refinement. Measured exceptions:
 * Japanese monument63: eleven closed storey heads, bearing soffits and Minimal floor slabs restore
 * continuity in possessed views (measured24,220 High/5,650 Minimal, with no extra draw calls).
 * Leatherworks High (owner 2026-10-20): six bench cuirasses with skirt and shoulder guards, ≤11584 (cap12000).
 */
const NATION_TRIANGLE_BUDGETS: Readonly<Record<WorkerNation, Readonly<Record<number, readonly [number, number]>>>> = {
  maya: { 7: [14250, 2550] },
  persian: { 7: [14250, 2550] },
  chinese: { 7: [14250, 2550] },
  indigenous: { 7: [14250, 2550] },
  japanese: { 7: [36750, 8550], 0: [39000, 6750], 29: [21000, 4275], 34: [39000, 6750],
    15: [18000, 3450] },
  nubian: { 7: [14250, 3000], 15: [18000, 3450] },
  roman: { 5: [18450, 3600], 7: [14250, 2550] },
  viking: { 7: [21750, 4800], 0: [25500, 6000], 15: [18000, 3450] }
};

/** A nation's [High, Minimal] cap for a building; every level (1-5) shares it. */
export const nationTriangleBudget = (nation: WorkerNation, id: number) => {
  if (isBuildingFirstNation(nation)) {
    if (id === 7 || id === 0 || id === 9) return [48000, 9000] as const;
    return [27000, 5250] as const;
  }
  return NATION_TRIANGLE_BUDGETS[nation][id] ?? buildingTriangleBudget(id);
};
