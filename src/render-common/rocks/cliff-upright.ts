import { hasCliffCells, isCliffFaceCell } from "../../shared/world/cliff-relief";
import type { WorldData } from "../../shared/world/world-data";
import { SKIRT_BAND_FADE, SKIRT_GRID_PAD, SKIRT_SINK } from "../formations/cliff-skirt-field";
import { BREAK_SHARE, createSkirtGrid, sampleSkirtGrid } from "../formations/cliff-skirt-grid";
import { smoothstep } from "../formations/sdf-math";
import type { VertexRegion } from "./face-upright";

/**
 * Cliff-face walls stood upright for rendering (terrain tiers plan v2, 3.5; render only, like MC-02): every terrain
 * render vertex over a face wall and its foot (and top ground past the curved break line) moves onto the break line
 * and drops under the slab's top, so the drawn wall is a vertical sheet hidden inside the wall skirt's rock slab, the
 * top tile runs to the curved edge and the ground in front stretches to the face. Heights, picking, walking,
 * building and saves keep the heightfield. A pure function of the world (the skirt's grid): chunk seams stay whole.
 */

/** Distance (cells) past the break line over which vertices still move (the wall and the foot of the step). */
const UPRIGHT_REACH: readonly [number, number] = [1.1, 1.5];
/** Where on the curve's outside the moved sheet stands (cells), so it never lies inside the top. */
const SHEET_OFFSET = 0.04;
/** How far under the slab's tucked top the moved sheet ends: no part of it shows above the rock. */
const SHEET_DROP = 0.22;
/** Step (cells) of the break distance's gradient. */
const GRADIENT_STEP = 0.25;

/** Writes the drawn offset of a vertex into `out`: x, z and how far it drops (0 where no face wall is near). */
export type CliffUpright = (x: number, z: number, groundY: number, out: Float32Array) => void;

export const createCliffUpright = (world: WorldData, region: VertexRegion): CliffUpright | undefined => {
  if (!hasCliffCells(world, isCliffFaceCell)) return undefined;
  const grid = createSkirtGrid(world, region, SKIRT_GRID_PAD);
  const at = (values: Float32Array, x: number, z: number) => sampleSkirtGrid(grid, values, x, z);
  return (x, z, groundY, out) => {
    out.fill(0);
    const breakDistance = at(grid.signedTop, x, z);
    const low = at(grid.low, x, z), high = at(grid.high, x, z);
    const breakLevel = high - (high - low) * BREAK_SHARE;
    // wall ground (under the break level) and top ground past the curved break line both stand on the curve
    if (breakDistance <= 0 && groundY >= breakLevel) return;
    const band = (1 - smoothstep(SKIRT_BAND_FADE[0], SKIRT_BAND_FADE[1], at(grid.wallDistance, x, z))) *
      (1 - smoothstep(UPRIGHT_REACH[0], UPRIGHT_REACH[1], breakDistance));
    if (band <= 0) return;
    // two Newton steps down the distance field's gradient onto the (curved) line
    let px = x, pz = z;
    for (let step = 0; step < 2; step += 1) {
      const towardX = at(grid.signedTop, px - GRADIENT_STEP, pz) - at(grid.signedTop, px + GRADIENT_STEP, pz);
      const towardZ = at(grid.signedTop, px, pz - GRADIENT_STEP) - at(grid.signedTop, px, pz + GRADIENT_STEP);
      const length = Math.hypot(towardX, towardZ);
      if (length < 1e-4) break;
      const move = (at(grid.signedTop, px, pz) - SHEET_OFFSET) / length;
      px += towardX * move;
      pz += towardZ * move;
    }
    out[0] = (px - x) * band;
    out[1] = (pz - z) * band;
    // the wall sheet drops under the slab's top; top ground keeps its height (a flat top right to the edge)
    if (groundY < breakLevel) out[2] = band * Math.max(0, groundY - (breakLevel - SKIRT_SINK - SHEET_DROP));
  };
};
