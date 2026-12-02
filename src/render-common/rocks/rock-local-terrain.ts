import type { RockTerrain } from "./rock-terrain";

/** Spacing (world units) of the cached height samples around one rock. */
const STEP = 0.1;

/**
 * The terrain around one rock with its height read from a lazily filled fine grid (bilinear between samples):
 * settling, posing and measuring a rock read the same few square metres thousands of times, and the smoothed
 * terrain height is costly. Outside `radius` of (x, z) the height is read directly.
 */
export const createLocalTerrain = (terrain: RockTerrain, x: number, z: number, radius: number): RockTerrain => {
  const size = Math.ceil((radius * 2) / STEP) + 2;
  const [minX, minZ] = [x - radius, z - radius];
  const samples = new Float64Array(size * size).fill(Number.NaN);
  const sample = (column: number, row: number) => {
    const index = row * size + column;
    let value = samples[index]!;
    if (Number.isNaN(value)) {
      value = terrain.height(minX + column * STEP, minZ + row * STEP);
      samples[index] = value;
    }
    return value;
  };
  const height = (px: number, pz: number) => {
    const u = (px - minX) / STEP;
    const v = (pz - minZ) / STEP;
    const column = Math.floor(u);
    const row = Math.floor(v);
    if (column < 0 || row < 0 || column >= size - 1 || row >= size - 1) return terrain.height(px, pz);
    const [fu, fv] = [u - column, v - row];
    const top = sample(column, row) * (1 - fu) + sample(column + 1, row) * fu;
    const bottom = sample(column, row + 1) * (1 - fu) + sample(column + 1, row + 1) * fu;
    return top * (1 - fv) + bottom * fv;
  };
  return { ...terrain, height };
};
