import { hasCliffCells, isCliffFaceCell } from "../../shared/world/cliff-relief";
import { sampleSmooth } from "../../shared/world/grid-geometry";
import type { WorldData } from "../../shared/world/world-data";
import {
  type CliffSkirtField, createCliffSkirtField, EDGE_DIP, LIP_OFFSET, SKIRT_BAND_FADE
} from "../formations/cliff-skirt-field";
import { isTopGround, sampleSkirtGrid, type SkirtGrid } from "../formations/cliff-skirt-grid";
import { smoothstep } from "../formations/sdf-math";
import type { VertexRegion } from "./face-upright";

/**
 * Cliff-face walls stood upright for rendering (terrain tiers plan v2, 3.5; render only, like MC-02): every terrain
 * render vertex over a face wall and its foot (and top ground near or past the curved break line) moves onto the
 * break line at its own height, so the drawn wall is a vertical sheet hidden inside the wall skirt's rock slab, the
 * top tile runs flat to the curved edge and the ground in front stretches to the face. Heights, picking, walking,
 * building and saves keep the heightfield. A pure function of the world (the skirt's grid): chunk seams stay whole.
 */

/**
 * Cells around a terrain chunk whose Cliff brush walls shape its drawn terrain and skirt (wall search, break search
 * and smoothing, the band and the meshed overlap): edits this close rebuild the chunk.
 */
export const CLIFF_RENDER_REACH = 8;
/** Distance (cells) past the break line over which vertices still move (the wall and the foot of the step). */
export const UPRIGHT_REACH: readonly [number, number] = [1.1, 1.5];
/** Where the moved wall sheet stands outside the curve (cells): inside the slab. */
const SHEET_OFFSET = 0.06;
/** Height over the foot level (world units) of the ground that runs level into the rock. */
const FOOT_BAND = 0.08;
/** Share of the wall's rise at its bottom that lies down on the foot level with the ground in front. */
const FOOT_SHARE = 0.35;
/** Where foot ground under the face stands outside the curve (cells): inside the slab's thinnest foot. */
const FOOT_OFFSET = 0.18;
/** Where the top's ground near the edge stands outside the curve (cells), at the top's own height: near the lip. */
export const TOP_OFFSET = LIP_OFFSET - 0.2;
/**
 * Where the top's outermost row stands (cells), EDGE_DIP under the top: just inside the slab's lip, so the top tile
 * runs to the thin rounded rock edge and the terrain's open edge always lies in the rock.
 */
const RIM_OFFSET = LIP_OFFSET - 0.08;
/**
 * Top ground this close inside the curve (cells, a render quad) moves to it too, so the top stays flat to the edge: a
 * top vertex left inside would slope its last quad down into the rock (a tray look).
 */
export const EDGE_REACH = 1;
/** Depth (cells) inside the curve from which lower ground is filled up to the top (a bridged pit). */
const FILL_DEPTH = 0.1;
/** Projection steps onto the curve (it is smooth: three land within a few hundredths). */
const NEWTON_STEPS = 3;
/** Step (cells) of the break distance's gradient. */
const GRADIENT_STEP = 0.25;

type VertexPlace = "foot" | "rim" | "top" | "wall";

/** The eight render neighbours of a vertex (a quad's diagonal joins it too). */
const NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const;

const TARGET_OFFSET: Record<VertexPlace, number> = {
  foot: FOOT_OFFSET, rim: RIM_OFFSET, top: TOP_OFFSET, wall: SHEET_OFFSET
};

/** Writes the drawn offset of a vertex into `out`: x, z and a drop (negative: raised to the top level). */
export type CliffUpright = (x: number, z: number, groundY: number, out: Float32Array) => void;

/**
 * The skirt field of a terrain chunk's region (its upright terrain and its cull share it), or null where no face wall
 * reaches the region.
 */
export const createChunkCliffField = (world: WorldData, region: VertexRegion) =>
  hasCliffCells(world, isCliffFaceCell) ? createCliffSkirtField(world, { overlap: 1, rect: region }) : null;

/** Cliff upright of render vertices `spacing` apart (their neighbours tell the top's outermost row) on a skirt grid. */
export const createCliffUpright = (world: WorldData, grid: SkirtGrid, spacing: number): CliffUpright => {
  const at = (values: Float32Array, x: number, z: number) => sampleSkirtGrid(grid, values, x, z);
  /** Top ground, or ground inside the curve (a pit the outline's closing bridged: filled to the top level). */
  const isTopAt = (x: number, z: number, y: number, low: number, high: number) =>
    isTopGround(y, low, high, at(grid.wallDistance, x, z)) || at(grid.signedTop, x, z) < -FILL_DEPTH;
  /** Whether a top vertex borders ground off the top, diagonals too (the top's outermost render row). */
  const isRim = (x: number, z: number, low: number, high: number) => NEIGHBOURS.some(([dx, dz]) => {
    const nx = x + dx * spacing, nz = z + dz * spacing;
    return !isTopAt(nx, nz, sampleSmooth(world, world.heights, nx, nz), low, high);
  });
  const placeOf = (x: number, z: number, groundY: number, low: number, high: number): VertexPlace => {
    if (isTopAt(x, z, groundY, low, high)) return isRim(x, z, low, high) ? "rim" : "top";
    return groundY <= low + Math.max(FOOT_BAND, (high - low) * FOOT_SHARE) ? "foot" : "wall";
  };
  /** Newton steps down the distance field's gradient onto the (curved) line at `target`. */
  const project = (x: number, z: number, target: number) => {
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
    return [px, pz] as const;
  };
  return (x, z, groundY, out) => {
    out.fill(0);
    const breakDistance = at(grid.signedTop, x, z);
    const low = at(grid.low, x, z), high = at(grid.high, x, z);
    const place = placeOf(x, z, groundY, low, high);
    const isTop = place === "top" || place === "rim";
    // top ground near the curve stands at its edge, wall ground just outside it, foot ground under the slab's face
    // (the ground runs level into the rock): every steep piece lies in the slab
    if (isTop && breakDistance <= -EDGE_REACH) return;
    if (place === "foot" && breakDistance <= FOOT_OFFSET) return;
    // level foot ground moves whole or not at all (a half-moved foot vertex would tilt a quad up the rock)
    const reach = place === "foot" ? Number(breakDistance <= UPRIGHT_REACH[1]) :
      1 - smoothstep(UPRIGHT_REACH[0], UPRIGHT_REACH[1], breakDistance);
    const band = (1 - smoothstep(SKIRT_BAND_FADE[0], SKIRT_BAND_FADE[1], at(grid.wallDistance, x, z))) * reach;
    if (band <= 0) return;
    const [px, pz] = project(x, z, TARGET_OFFSET[place]);
    out[0] = (px - x) * band;
    out[1] = (pz - z) * band;
    // levels where the vertex is drawn (the slab's own there: a lower lip a cell along must not leave it outside)
    const drawnX = x + out[0]!, drawnZ = z + out[1]!;
    // the top runs level over the slab's top; its outermost row dips into the shoulder, where the rock takes over
    const dip = place === "rim" ? EDGE_DIP : 0;
    if (isTop) out[2] = (groundY - at(grid.high, drawnX, drawnZ) + dip) * band;
    // the lowest part of the wall lies down on the foot level, under the slab's face (level ground into the rock)
    if (place === "foot") out[2] = (groundY - at(grid.low, drawnX, drawnZ)) * band;
  };
};

/** How far inside both slabs (field units) a terrain vertex must lie to be culled. */
const CULL_DEPTH = 0.02;

/**
 * Which drawn terrain triangles the slab hides (rendering only): every vertex inside the detailed and the lite slab.
 * The open edge the cull leaves then always lies inside the rock, so no slit or hole shows at any camera angle.
 */
export const createCliffSlabCull = (field: CliffSkirtField, positions: Float32Array) => {
  const flags = new Int8Array(positions.length / 3).fill(-1);
  const isInside = (vertex: number) => {
    if (flags[vertex]! >= 0) return flags[vertex] === 1;
    const x = positions[vertex * 3]!, y = positions[vertex * 3 + 1]!, z = positions[vertex * 3 + 2]!;
    const inside = field.distance(x, y, z) < -CULL_DEPTH && field.liteSdf(x, y, z) < -CULL_DEPTH;
    flags[vertex] = Number(inside);
    return inside;
  };
  return (a: number, b: number, c: number) => isInside(a) && isInside(b) && isInside(c);
};
