import { GROUND_VARIANT_COUNT } from "../../ground-variants";
import { RAMP_CELL, type RampParams } from "../../ramps";
import { MATERIAL_COUNT, type WorldData } from "../../world-data";
import type { RampPlan } from "./ramp-apply";
import { toWorldVertex } from "./ramp-window";

/** Paints one vertex fully with a material and clears the variant paint over it (the tile reads as chosen). */
const paintVertex = (world: WorldData, vertex: number, material: number) => {
  const splat = world.splat, offset = vertex * MATERIAL_COUNT;
  splat.fill(0, offset, offset + MATERIAL_COUNT);
  splat[offset + material] = 255;
  world.groundVariants?.fill(0, vertex * GROUND_VARIANT_COUNT, (vertex + 1) * GROUND_VARIANT_COUNT);
};

/**
 * Paints every shaped ramp's surface with its tile (plan R3): the corners of its surface cells take the material
 * fully, so the splat blend across the first shoulder cell fades it into the ground beside it. Part of the ramp's
 * undo step; a removed ramp leaves its paint, as the ground paint tool does.
 */
export const paintRampSurfaces = (world: WorldData, plan: RampPlan, ramps: readonly RampParams[]) => {
  const { stride } = plan.window, columns = stride - 1;
  for (const ramp of ramps) {
    const shape = plan.shapes.get(ramp.id);
    if (!shape || shape.refusal) continue;
    for (const [cell, kind] of shape.cells) {
      if (kind !== RAMP_CELL.surface) continue;
      const corner = Math.floor(cell / columns) * stride + (cell % columns);
      for (const vertex of [corner, corner + 1, corner + stride, corner + stride + 1]) {
        paintVertex(world, toWorldVertex(world, plan.window, vertex), ramp.tile);
      }
    }
  }
};
