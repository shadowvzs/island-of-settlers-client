import { hasCliffCells, isCliffFaceCell } from "../../shared/world/cliff-relief";
import type { WorldData } from "../../shared/world/world-data";
import { createCliffSkirtField, SKIRT_BAND_FADE, SKIRT_GRID_PAD } from "../formations/cliff-skirt-field";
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
/** Height over the foot level (world units) of the ground that runs level into the rock. */
const FOOT_BAND = 0.08;
/** Share of the wall's rise at its bottom that lies down on the foot level with the ground in front. */
const FOOT_SHARE = 0.35;
/** Where foot ground under the face stands outside the curve (cells): inside the slab's thinnest foot. */
const FOOT_OFFSET = 0.18;
/** Where the top's moved edge stands inside the curve (cells), at the top's own height. */
const EDGE_OFFSET = -0.02;
/**
 * Top ground this close inside the curve (cells, a render quad) moves onto it too, so the top stays flat to the
 * edge: a top vertex left inside would slope its last quad down into the rock (a tray look).
 */
const EDGE_REACH = 1;
/** Projection steps onto the curve (it is smooth: three land within a few hundredths). */
const NEWTON_STEPS = 3;
/** Step (cells) of the break distance's gradient. */
const GRADIENT_STEP = 0.25;

/** Where a moved vertex stands from the curve (cells): the top's edge, the foot under the face, or the wall sheet. */
const getTargetOffset = (isTop: boolean, isFoot: boolean) => {
  if (isTop) return EDGE_OFFSET;
  return isFoot ? FOOT_OFFSET : SHEET_OFFSET;
};

/** Writes the drawn offset of a vertex into `out`: x, z and a drop (negative: raised to the top level). */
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
    const isTop = groundY >= breakLevel, isFoot = groundY <= low + Math.max(FOOT_BAND, (high - low) * FOOT_SHARE);
    // top ground near or past the curve stands at the curve (a level top to the edge), wall ground just outside it,
    // foot ground under the slab's face (the ground runs level into the rock): every steep piece lies in the slab
    if (isTop && breakDistance <= -EDGE_REACH) return;
    if (isFoot && breakDistance <= FOOT_OFFSET) return;
    const target = getTargetOffset(isTop, isFoot);
    // level foot ground moves whole or not at all (a half-moved foot vertex would tilt a quad up the rock)
    const reach = isFoot ? Number(breakDistance <= UPRIGHT_REACH[1]) :
      1 - smoothstep(UPRIGHT_REACH[0], UPRIGHT_REACH[1], breakDistance);
    const band = (1 - smoothstep(SKIRT_BAND_FADE[0], SKIRT_BAND_FADE[1], at(grid.wallDistance, x, z))) * reach;
    if (band <= 0) return;
    // two Newton steps down the distance field's gradient onto the (curved) line
    let px = x, pz = z;
    for (let step = 0; step < NEWTON_STEPS; step += 1) {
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
    // the top's edge sits exactly on the top level (a level top to the edge; the slab lies just under it)
    if (isTop) out[2] = (groundY - high) * band;
    // the lowest part of the wall lies down on the foot level, under the slab's face (level ground into the rock)
    if (isFoot) out[2] = (groundY - low) * band;
  };
};

/** Horizontal distance (cells) from the break line within which a terrain vertex counts as the top's edge. */
const EDGE_BAND = 0.12;

/**
 * Which drawn terrain triangles the slab hides (rendering only): every vertex inside the detailed and the lite slab,
 * or on the top's edge, and at least one inside. Culling them leaves no terrain wall or fringe, whatever its shape;
 * the slab's top runs on under the top's edge. Null where no face wall reaches the region.
 */
export const createCliffSlabCull = (world: WorldData, region: VertexRegion, positions: Float32Array) => {
  if (!hasCliffCells(world, isCliffFaceCell)) return null;
  const field = createCliffSkirtField(world, { overlap: 1, rect: region });
  if (!field) return null;
  const flags = new Int8Array(positions.length / 3).fill(-1);
  /** 2 inside both slabs, 1 on the top's edge, 0 neither. */
  const flagOf = (vertex: number) => {
    if (flags[vertex]! >= 0) return flags[vertex]!;
    const x = positions[vertex * 3]!, y = positions[vertex * 3 + 1]!, z = positions[vertex * 3 + 2]!;
    const inside = field.distance(x, y, z) < 0 && field.liteSdf(x, y, z) < 0;
    const edge = Math.abs(field.breakDistance(x, z)) < EDGE_BAND;
    flags[vertex] = inside ? 2 : Number(edge);
    return flags[vertex]!;
  };
  return (a: number, b: number, c: number) => {
    const first = flagOf(a), second = flagOf(b), third = flagOf(c);
    return first > 0 && second > 0 && third > 0 && Math.max(first, second, third) === 2;
  };
};
