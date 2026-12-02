import type { WorldData } from "../../world-data";
import { LIFT_EPSILON, SPIKE_FLAT_NEIGHBOURS, SPIKE_PASSES } from "./constants";

/** Whether a vertex carries Cliff brush lift (raised or lowered). */
export const isLiftedVertex = (lift: Float32Array | undefined, vertex: number) =>
  lift !== undefined && Math.abs(lift[vertex]!) > LIFT_EPSILON;

/**
 * How a lifted vertex's axis neighbours stand once `dropping` loses its lift: how many are on original ground,
 * whether both of an opposite pair are (a one-vertex-wide sliver) and whether one is dropped now.
 */
const readFlatNeighbours = (world: WorldData, dropping: ReadonlySet<number>, x: number, z: number) => {
  const stride = world.cellsX + 1;
  let nextToDropped = false;
  const isFlat = (nx: number, nz: number) => {
    if (nx < 0 || nz < 0 || nx > world.cellsX || nz > world.cellsZ) return false;
    const neighbour = nz * stride + nx;
    const dropped = dropping.has(neighbour);
    nextToDropped ||= dropped;
    return dropped || !isLiftedVertex(world.cliffLift, neighbour);
  };
  const [west, east, north, south] = [isFlat(x - 1, z), isFlat(x + 1, z), isFlat(x, z - 1), isFlat(x, z + 1)];
  const flat = [west, east, north, south].filter(Boolean).length;
  return { nextToDropped, spike: flat >= SPIKE_FLAT_NEIGHBOURS || (west && east) || (north && south) };
};

/**
 * Adds to `dropping` the lifted `candidates` that would stand as a spike (three axis neighbours on original ground)
 * or a one-vertex-wide sliver once `dropping` loses its lift; `keeps` vetoes a vertex (protected ground, or a
 * remover that only trims next to what it restores). Several passes: a dropped tooth can leave its neighbour alone.
 */
export const addSpikeVertices = (world: WorldData, candidates: () => Iterable<number>, dropping: Set<number>,
  keeps: (x: number, z: number, nextToDropped: boolean) => boolean) => {
  const stride = world.cellsX + 1;
  for (let pass = 0; pass < SPIKE_PASSES; pass += 1) {
    for (const vertex of candidates()) {
      if (dropping.has(vertex) || !isLiftedVertex(world.cliffLift, vertex)) continue;
      const x = vertex % stride, z = Math.floor(vertex / stride);
      const { nextToDropped, spike } = readFlatNeighbours(world, dropping, x, z);
      if (spike && !keeps(x, z, nextToDropped)) dropping.add(vertex);
    }
  }
};
