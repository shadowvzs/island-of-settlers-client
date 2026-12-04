import { describe, expect, it } from "vitest";

import { createFieldCoverContext, isPaintedCoverCell } from "../src/render-common/props/field-cover";
import { placeProp } from "../src/shared/world/editing/prop-placement";
import { RAMP_CELL } from "../src/shared/world/ramps";
import { PROP, type WorldData } from "../src/shared/world/world-data";
import { rampedTierWorld } from "./helpers/cliff-world";

/** Cell centres of the ramp's surface and shoulder cells. */
const listRampCells = (world: WorldData) => {
  const cells: { kind: number; x: number; z: number }[] = [];
  world.rampCell!.forEach((kind, cell) => {
    if (kind === RAMP_CELL.none) return;
    cells.push({ kind, x: (cell % world.cellsX) + 0.5, z: Math.floor(cell / world.cellsX) + 0.5 });
  });
  return cells;
};

const WHOLE = { maxX: 63, maxZ: 63, minX: 0, minZ: 0 };

describe("decorations on a placed ramp (owner 2026-12-04)", () => {
  it.each([["tree", PROP.broadleafTree], ["boulder", PROP.largeRock], ["plant", PROP.fern]] as const)(
    "places a %s on every surface and shoulder cell, steep ones included", (_, kind) => {
      const world = rampedTierWorld(), cells = listRampCells(world);
      expect(cells.some(cell => cell.kind === RAMP_CELL.shoulder)).toBe(true);
      cells.forEach(({ x, z }, index) => {
        expect(typeof placeProp(world, { kind, seed: index, x, z }), `${x},${z}`).toBe("number");
      });
    });

  it("paints grass on every ramp cell", () => {
    const world = rampedTierWorld(), context = createFieldCoverContext(world, WHOLE);
    expect(listRampCells(world).filter(({ x, z }) => !isPaintedCoverCell(context, x, z))).toEqual([]);
  });
});
