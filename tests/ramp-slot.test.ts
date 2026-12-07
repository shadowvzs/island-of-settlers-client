import { describe, expect, it } from "vitest";

import { RAMP_ROCK_DROP } from "../src/shared/world/cliff-relief";
import { RAMP_SLOT_WIDTH } from "../src/shared/world/editing/ramps/constants";
import { bankSlots, closeSlots, findSlots, type SlotGrid } from "../src/shared/world/editing/ramps/ramp-slot";

/** Vertices of the test window along x and z. */
const COLUMNS = 8;
const ROWS = 5;
const MEADOW = 1;
const TIER = 4.3;
const TIER_LIFT = 3.3;
/** A raised side less than a cliff level under the tier (the closing's rims). */
const SHOULDER = 3.5;

/**
 * A window row by row: a higher tier's column at x 0..tierEnd, then meadow, a ramp's raised side from
 * x = shoulderStart on (every vertex within the ramp's reach).
 */
const createSlotGrid = ({ shoulder = SHOULDER, shoulderStart, tierEnd }:
  { shoulder?: number; shoulderStart: number; tierEnd: number }): SlotGrid => {
  const count = COLUMNS * ROWS;
  const ground = new Float32Array(count), shaped = new Float32Array(count), lift = new Float32Array(count);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const x = vertex % COLUMNS, tier = x <= tierEnd;
    ground[vertex] = tier ? TIER : MEADOW;
    lift[vertex] = tier ? TIER_LIFT : 0;
    shaped[vertex] = x >= shoulderStart ? shoulder : ground[vertex]!;
  }
  return {
    along: new Float32Array(count).fill(1), ground, readLift: vertex => lift[vertex]!, rows: ROWS, shaped,
    stride: COLUMNS, surface: new Uint8Array(count)
  };
};

describe("ramp slot", () => {
  it("closes a slot between two rock faces to the lower rim", () => {
    const raised = closeSlots(createSlotGrid({ shoulderStart: 2, tierEnd: 0 }));
    expect([...raised.keys()].map(vertex => vertex % COLUMNS)).toEqual(Array(ROWS).fill(1));
    expect([...raised.values()].every(height => height === SHOULDER)).toBe(true);
  });

  it("marks the cells around a slot for the shoulder's full reach", () => {
    expect(findSlots(createSlotGrid({ shoulderStart: 2, tierEnd: 0 }), 1).cells.size).toBe((ROWS - 1) * 2);
  });

  it("leaves a gap wider than the slot width open", () => {
    expect(closeSlots(createSlotGrid({ shoulderStart: RAMP_SLOT_WIDTH + 2, tierEnd: 0 })).size).toBe(0);
  });

  it("leaves ground beside a shoulder without a higher tier across from it", () => {
    expect(closeSlots(createSlotGrid({ shoulderStart: 2, tierEnd: -1 })).size).toBe(0);
  });

  it("leaves ground beside an earth shoulder (no rock face) open", () => {
    expect(closeSlots(createSlotGrid({ shoulder: MEADOW + 0.5, shoulderStart: 2, tierEnd: 0 })).size).toBe(0);
  });
  it("leaves a slot between rims a cliff level or more apart open (no ledge under the higher face)", () => {
    expect(closeSlots(createSlotGrid({ shoulder: 3, shoulderStart: 2, tierEnd: 0 })).size).toBe(0);
  });

  it("leaves a lone deep vertex open (no rock sliver on a raised point)", () => {
    const grid = createSlotGrid({ shoulderStart: 2, tierEnd: 0 });
    grid.along.fill(NaN);
    grid.along[2 * COLUMNS + 1] = 1;
    expect(closeSlots(grid).size).toBe(0);
  });

  it("banks a graded slot vertex up to within a rock drop of the tier beside it", () => {
    const grid = createSlotGrid({ shoulderStart: 2, tierEnd: 0 }), vertex = 2 * COLUMNS + 1;
    grid.shaped[vertex] = MEADOW + 1;
    const raised = bankSlots(grid, new Set([vertex]));
    expect(TIER - raised.get(vertex)!).toBeLessThan(RAMP_ROCK_DROP);
  });
});
