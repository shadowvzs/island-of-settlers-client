import { hasCliffCells, isCliffFaceCell } from "../../shared/world/cliff-relief";
import type { WorldData } from "../../shared/world/world-data";
import { SKIRT_BAND_FADE, SKIRT_GRID_PAD } from "../formations/cliff-skirt-field";
import { createSkirtGrid, sampleSkirtGrid } from "../formations/cliff-skirt-grid";
import { smoothstep } from "../formations/sdf-math";
import type { VertexRegion } from "./face-upright";

/**
 * Cliff-face walls stood upright for rendering (terrain tiers plan v2, 3.5; render only, like MC-02): every terrain
 * render vertex over a face wall and its foot moves straight back onto the break line of the edge,
 * so the drawn wall is a vertical sheet there that the wall skirt's rock slab encloses, the top tile runs right to the
 * edge and the ground in front stretches to the face. Heights, picking, walking, building and saves keep the
 * heightfield. A pure function of the world (the skirt's grid), so chunk seams stay watertight.
 */

/** Distance (cells) past the break line over which vertices still move (the wall and the Catmull dip at its foot). */
const UPRIGHT_REACH: readonly [number, number] = [1.1, 1.5];

/** Step (cells) of the break distance's gradient. */
const GRADIENT_STEP = 0.25;

/** Writes the drawn offset of a vertex into `out` (x, z); unset where no face wall is near. */
export type CliffUpright = (x: number, z: number, out: Float32Array) => void;

export const createCliffUpright = (world: WorldData, region: VertexRegion): CliffUpright | undefined => {
  if (!hasCliffCells(world, isCliffFaceCell)) return undefined;
  const grid = createSkirtGrid(world, region, SKIRT_GRID_PAD);
  const breakAt = (x: number, z: number) => sampleSkirtGrid(grid, grid.signedTop, x, z);
  return (x, z, out) => {
    out[0] = 0;
    out[1] = 0;
    const breakDistance = breakAt(x, z);
    if (breakDistance <= 0) return;
    // straight back onto the break line: down the distance field's gradient
    const towardX = breakAt(x - GRADIENT_STEP, z) - breakAt(x + GRADIENT_STEP, z);
    const towardZ = breakAt(x, z - GRADIENT_STEP) - breakAt(x, z + GRADIENT_STEP);
    const length = Math.hypot(towardX, towardZ);
    if (length < 1e-4) return;
    const band = 1 - smoothstep(SKIRT_BAND_FADE[0], SKIRT_BAND_FADE[1], sampleSkirtGrid(grid, grid.wallDistance, x, z));
    const move = breakDistance * band * (1 - smoothstep(UPRIGHT_REACH[0], UPRIGHT_REACH[1], breakDistance)) / length;
    out[0] = towardX * move;
    out[1] = towardZ * move;
  };
};
