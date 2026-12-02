import { sampleSmooth } from "../../shared/world/grid-geometry";
import type { WorldData } from "../../shared/world/world-data";
import { createCliffDrawnGround } from "../rocks/cliff-drawn-ground";
import { GRASS_RING_SAMPLE_SPACING } from "./grass-ring-layout";

/**
 * Grass ring samples near Cliff brush walls (cliff-drawn-ground.ts) as the blade shader blends them: bilinearly per
 * quad of four samples. A quad blending two levels (a top and the foot or a lower ledge, two steps of nested tiers)
 * would root blades off the drawn ground: hanging down a face, floating over a ledge. So every quad with a growing
 * corner gets one level all over: a growing sample yields to a higher growing neighbour, a hidden sample takes the
 * highest level of its growing neighbours (the top's, so blades still reach the lip), and a sample grows only where
 * every neighbour stands at its level.
 */

/** Level difference (world units) between neighbouring samples from which they stand on different ground. */
const LEVEL_TOLERANCE = 0.3;
/** The eight neighbouring samples (every other corner of the four quads a sample is a corner of). */
const NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const;
/** Memoised samples kept at most (a ring refill reads each sample and its neighbours a few times). */
const MEMO_LIMIT = 65536;

/** A grass sample near a cliff wall: its drawn level and whether blades root there. */
export interface CliffGrassSample {
  grows: boolean;
  level: number;
}

interface RawSample {
  grows: boolean;
  level: number;
}

/** A coordinate kept inside the world's sampled area. */
export const clampToWorld = (value: number, size: number) => Math.min(size - 1e-3, Math.max(0, value));

/** Memoises a function of sample indices (the ring's samples sit on a fixed lattice). */
const memoise = <T>(read: (column: number, row: number) => T) => {
  const values = new Map<number, T>();
  return (column: number, row: number) => {
    const key = row * 65536 + column;
    if (values.has(key)) return values.get(key)!;
    if (values.size >= MEMO_LIMIT) values.clear();
    const value = read(column, row);
    values.set(key, value);
    return value;
  };
};

/**
 * The cliff grass sample at a ring sample's world point (x, z on the sample lattice), or undefined far from cliff
 * walls (the heightfield, the zone's own cover).
 */
export const createCliffGrassLevels = (world: WorldData) => {
  const drawnGround = createCliffDrawnGround(world);
  const spacing = GRASS_RING_SAMPLE_SPACING;
  const raw = memoise<RawSample | undefined>((column, row) => {
    const x = clampToWorld(column * spacing, world.cellsX), z = clampToWorld(row * spacing, world.cellsZ);
    const drawn = drawnGround(x, z);
    if (drawn) return { grows: drawn.grows, level: drawn.level };
    return { grows: true, level: sampleSmooth(world, world.heights, column * spacing, row * spacing) };
  });
  const neighboursOf = (column: number, row: number) => NEIGHBOURS.map(([dx, dz]) => raw(column + dx, row + dz)!);
  /** Grows unless a growing neighbour stands higher (the lower ground's edge sample yields to the higher one). */
  const growsFirst = memoise((column: number, row: number) => {
    const own = raw(column, row)!;
    if (!own.grows) return false;
    return !neighboursOf(column, row).some(next => next.grows && next.level > own.level + LEVEL_TOLERANCE);
  });
  /** The level a sample is blended at: its own if it grows, else its highest growing neighbour's. */
  const blendLevel = memoise((column: number, row: number) => {
    if (growsFirst(column, row)) return raw(column, row)!.level;
    let highest = -Infinity;
    NEIGHBOURS.forEach(([dx, dz]) => {
      if (growsFirst(column + dx, row + dz)) highest = Math.max(highest, raw(column + dx, row + dz)!.level);
    });
    return highest === -Infinity ? raw(column, row)!.level : highest;
  });
  const sample: CliffGrassSample = { grows: true, level: 0 };
  return (x: number, z: number): CliffGrassSample | undefined => {
    const clampedX = clampToWorld(x, world.cellsX), clampedZ = clampToWorld(z, world.cellsZ);
    if (!drawnGround(clampedX, clampedZ)) return undefined;
    const column = Math.round(x / spacing), row = Math.round(z / spacing);
    const level = blendLevel(column, row);
    sample.level = level;
    sample.grows = growsFirst(column, row) && NEIGHBOURS.every(([dx, dz]) =>
      Math.abs(blendLevel(column + dx, row + dz) - level) <= LEVEL_TOLERANCE);
    return sample;
  };
};
