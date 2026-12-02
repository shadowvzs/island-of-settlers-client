import { hasCliffCells, isCliffFaceCell } from "../../shared/world/cliff-relief";
import type { WorldData } from "../../shared/world/world-data";
import { SKIRT_BAND_FADE, SKIRT_GRID_PAD } from "../formations/cliff-skirt-field";
import { BREAK_SHARE, createSkirtGrid, sampleSkirtGrid } from "../formations/cliff-skirt-grid";
import { smoothstep } from "../formations/sdf-math";
import type { VertexRegion } from "./face-upright";

/**
 * Cliff-face walls stood upright for rendering (terrain tiers plan v2, 3.5; render only, like MC-02): every terrain
 * render vertex over a face wall and its foot (and top ground near or past the curved break line) moves onto the
 * break line at its own height, so the drawn wall is a vertical sheet hidden inside the wall skirt's rock slab, the
 * top tile runs flat to the curved edge and the ground in front stretches to the face. Heights, picking, walking,
 * building and saves keep the heightfield. A pure function of the world (the skirt's grid): chunk seams stay whole.
 */

/** Distance (cells) past the break line over which vertices still move (the wall and the foot of the step). */
const UPRIGHT_REACH: readonly [number, number] = [1.1, 1.5];
/** Where the moved wall sheet stands outside the curve (cells): under the slab's flush top. */
const SHEET_OFFSET = 0.06;
/** Where the top's moved edge stands inside the curve (cells), at the top's own height. */
const EDGE_OFFSET = -0.02;
/**
 * Top ground this close inside the curve (cells, a render quad) moves onto it too, so the top stays flat to the
 * edge: a top vertex left inside would slope its last quad down into the rock (a tray look).
 */
const EDGE_REACH = 1;
/** Step (cells) of the break distance's gradient. */
const GRADIENT_STEP = 0.25;

/** Writes the drawn offset of a vertex into `out`: x, z and a drop (always 0 now; 0 where no face wall is near). */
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
    const isTop = groundY >= breakLevel;
    // wall ground stands just outside the curve, top ground near or past it at the curve: a flat top to the edge
    if (isTop && breakDistance <= -EDGE_REACH) return;
    const target = isTop ? EDGE_OFFSET : SHEET_OFFSET;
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
      const move = (at(grid.signedTop, px, pz) - target) / length;
      px += towardX * move;
      pz += towardZ * move;
    }
    out[0] = (px - x) * band;
    out[1] = (pz - z) * band;
  };
};
