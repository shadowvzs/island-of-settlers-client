import type { WorldData } from "../../world-data";
import { LIFT_EPSILON, NARROW_STEP_TOLERANCE, SPIKE_FLAT_NEIGHBOURS, SPIKE_PASSES } from "./constants";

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

/** Whether a raised vertex lies in a 2x2-cell window (3x3 vertices) that stands at its height all through. */
const isInWideStep = (world: WorldData, heightOf: (vertex: number) => number, x: number, z: number) => {
  const stride = world.cellsX + 1, floor = heightOf(z * stride + x) - NARROW_STEP_TOLERANCE;
  const isWindowHigh = (left: number, top: number) => {
    if (left < 0 || top < 0 || left + 2 > world.cellsX || top + 2 > world.cellsZ) return false;
    for (let dz = 0; dz <= 2; dz += 1) for (let dx = 0; dx <= 2; dx += 1) {
      if (heightOf((top + dz) * stride + left + dx) < floor) return false;
    }
    return true;
  };
  for (let top = z - 2; top <= z; top += 1) for (let left = x - 2; left <= x; left += 1) {
    if (isWindowHigh(left, top)) return true;
  }
  return false;
};

/** Passes of the dent fill (a pocket a few vertices long fills from its ends). */
const DENT_PASSES = 4;

/** Least of a vertex's eight neighbours that must stand at the lower top's level for it to go back there. */
const LOWER_TOP_NEIGHBOURS = 3;

/**
 * Whether a vertex dropped to `level` joins a lower top there (enough neighbours at that level), rather than cutting
 * a one-vertex notch into the lip of a stack of strokes on one spot.
 */
const joinsLowerTop = (world: WorldData, heightOf: (vertex: number) => number, x: number, z: number,
  level: number) => {
  const stride = world.cellsX + 1;
  let atLevel = 0;
  for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
    const nx = x + dx, nz = z + dz;
    if ((dx === 0 && dz === 0) || nx < 0 || nz < 0 || nx > world.cellsX || nz > world.cellsZ) continue;
    if (Math.abs(heightOf(nz * stride + nx) - level) <= NARROW_STEP_TOLERANCE) atLevel += 1;
  }
  return atLevel >= LOWER_TOP_NEIGHBOURS;
};

/**
 * Adds to `dropping` the vertices a raising stroke lifted further on already lifted ground (a step on a lower tier's
 * top) that would stand in a tier narrower than two cells once `dropping` loses its lift, where it joins the lower
 * top: a pillar, a sliver or a tooth over the lower top (owner 2026-12-02, nested tiers).
 * `origin` holds their heights before the stroke; `keeps` vetoes a vertex. Ground the stroke raised from unlifted
 * land keeps the teeth rule (addSpikeVertices) only.
 */
export const addNarrowStepVertices = (world: WorldData, origin: ReadonlyMap<number, number>, dropping: Set<number>,
  keeps: (x: number, z: number) => boolean) => {
  const stride = world.cellsX + 1;
  const heightOf = (vertex: number) => dropping.has(vertex) ? origin.get(vertex)! : world.heights[vertex]!;
  const isRaisedStep = (vertex: number, start: number) => {
    const raise = world.heights[vertex]! - start;
    return raise > LIFT_EPSILON && Math.abs(world.cliffLift![vertex]! - raise) > LIFT_EPSILON;
  };
  for (let pass = 0, found = true; pass < SPIKE_PASSES && found; pass += 1) {
    found = false;
    for (const [vertex, start] of origin) {
      if (dropping.has(vertex) || !world.cliffLift || !isRaisedStep(vertex, start)) continue;
      const x = vertex % stride, z = Math.floor(vertex / stride);
      if (isInWideStep(world, heightOf, x, z) || keeps(x, z)) continue;
      if (!joinsLowerTop(world, heightOf, x, z, start)) continue;
      dropping.add(vertex);
      found = true;
    }
  }
};

/**
 * The vertices a raising stroke left as a dent inside its new top: not raised itself, with three axis neighbours
 * raised past it or both of an opposite pair (a rough outline's pocket or pit, owner 2026-12-02: no pits in a tall
 * top). They go up with the stroke; several passes fill a pocket a few vertices long. `keeps` vetoes a vertex.
 */
export const findSheerDents = (world: WorldData, origin: ReadonlyMap<number, number>,
  keeps: (x: number, z: number) => boolean) => {
  const stride = world.cellsX + 1, dents = new Set<number>();
  /** A neighbour the stroke raised past `height` (or a dent found already, going up with it). */
  const isRaisedOver = (neighbour: number, height: number) => {
    if (dents.has(neighbour)) return true;
    const start = origin.get(neighbour);
    return start !== undefined && world.heights[neighbour]! > Math.max(start, height) + NARROW_STEP_TOLERANCE;
  };
  for (let pass = 0; pass < DENT_PASSES; pass += 1) {
    for (const raised of origin.keys()) {
      const rx = raised % stride, rz = Math.floor(raised / stride);
      for (const [x, z] of [[rx - 1, rz], [rx + 1, rz], [rx, rz - 1], [rx, rz + 1]] as const) {
        if (x < 1 || z < 1 || x >= world.cellsX || z >= world.cellsZ) continue;
        const vertex = z * stride + x;
        if (origin.has(vertex) || dents.has(vertex) || keeps(x, z)) continue;
        const height = world.heights[vertex]!;
        const [west, east, north, south] = [vertex - 1, vertex + 1, vertex - stride, vertex + stride]
          .map(neighbour => isRaisedOver(neighbour, height));
        const raisedCount = [west, east, north, south].filter(Boolean).length;
        if (raisedCount >= SPIKE_FLAT_NEIGHBOURS || (west && east) || (north && south)) dents.add(vertex);
      }
    }
  }
  return dents;
};
