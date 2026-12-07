import { RAMP_ROCK_DROP } from "../../cliff-relief";
import { RAMP_GRADED_STEP } from "./constants";

/**
 * The window's vertices as the bend pocket fill reads them: the ground before the ramp and as the ramp shaped it,
 * each vertex's nearest centreline arc length (NaN beyond the shoulders' reach; an end's past it) and whether it lies
 * on the walkable surface.
 */
export interface PocketGrid {
  along: Float32Array;
  ground: Float32Array;
  rows: number;
  shaped: Float32Array;
  stride: number;
  surface: Uint8Array;
}

type Heading = readonly [number, number];

/** What the fill reads of the ramp: the surface height and unit heading along it, a switchback strip test. */
export interface PocketRamp {
  isBetweenLegs: (vertex: number) => boolean;
  readHeading: (along: number) => Heading;
  readTarget: (along: number) => number;
}

/** Ray directions (vertex steps) cast from a vertex and their step counts: about 8 cells each way. */
const RAYS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
const RAY_STEPS = { axis: 8, diagonal: 6 } as const;
/** Rays of the eight a pocket's vertex has blocked by the ramp or by ground at least as high as its fill. */
const POCKET_BLOCKED_RAYS = 6;
/** Least rise (world units) of a shoulder vertex that blocks a ray (a shoulder's faint fringe far out does not). */
export const BLOCKING_RISE = 0.15;
/** Cosine of the least turn between a pocket's legs: 60 degrees (a straight ramp's corner by its plateau is none). */
const BEND_COSINE = 0.5;
/** Smoothing passes over the fill's heights (the nearest leg's target steps where the nearer leg changes). */
const SMOOTHING_PASSES = 3;
/** Closing rounds over the pocket's edge (a round closes misses beside the pocket as it stood before it). */
const CLOSING_ROUNDS = 2;
/** Rounds cutting the pocket's convex corners (each cuts one more vertex of the diagonal). */
const CHAMFER_ROUNDS = 2;
/** Vertices from a plateau's edge over which a landing raised to its top grades back down to the legs' heights. */
const PLATEAU_GRADE_REACH = 3;

const NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const;

/** The vertex `steps` along a direction from a vertex, or -1 off the window. */
export const stepVertex = (grid: PocketGrid, vertex: number, [dx, dz]: readonly [number, number], steps: number) => {
  const x = (vertex % grid.stride) + dx * steps, z = Math.floor(vertex / grid.stride) + dz * steps;
  if (x < 0 || z < 0 || x >= grid.stride || z >= grid.rows) return -1;
  return z * grid.stride + x;
};

/** The window's vertices around a vertex (8-neighbourhood). */
const listNeighbours = (grid: PocketGrid, vertex: number) =>
  NEIGHBOURS.map(offset => stepVertex(grid, vertex, offset, 1)).filter(neighbour => neighbour >= 0);

/** Whether the ramp's shoulder moved a vertex (off the surface). */
const isShoulder = (grid: PocketGrid, vertex: number) =>
  grid.surface[vertex] !== 1 && grid.shaped[vertex] !== grid.ground[vertex];

/** Whether a vertex stops a ray of a pocket filled to `fill`: the surface, a raised shoulder or high ground. */
const blocksRay = (grid: PocketGrid, vertex: number, fill: number) => grid.surface[vertex] === 1 ||
  grid.shaped[vertex]! >= grid.ground[vertex]! + BLOCKING_RISE || grid.ground[vertex]! >= fill;

/** Whether a ray from a vertex meets the ramp or ground at least `fill` high. */
const isRayBlocked = (grid: PocketGrid, vertex: number, direction: readonly [number, number], fill: number) => {
  const steps = direction[0] !== 0 && direction[1] !== 0 ? RAY_STEPS.diagonal : RAY_STEPS.axis;
  for (let step = 1; step <= steps; step += 1) {
    const reached = stepVertex(grid, vertex, direction, step);
    if (reached < 0) return false;
    if (blocksRay(grid, reached, fill)) return true;
  }
  return false;
};

/** The nearest leg's target per vertex the fill may raise (NaN elsewhere: no reach, surface or ground over it). */
const readFills = (grid: PocketGrid, ramp: PocketRamp) => Float32Array.from(grid.along, (along, vertex) => {
  if (Number.isNaN(along) || grid.surface[vertex] === 1) return NaN;
  const fill = ramp.readTarget(along);
  return grid.ground[vertex]! < fill ? fill : NaN;
});

/** Ground the ramp left as it was that most rays from it find enclosed (outside a switchback's strip). */
const findEnclosed = (grid: PocketGrid, ramp: PocketRamp, fills: Float32Array) =>
  Uint8Array.from(fills, (fill, vertex) => {
    if (Number.isNaN(fill) || isShoulder(grid, vertex)) return 0;
    const blocked = RAYS.filter(direction => isRayBlocked(grid, vertex, direction, fill)).length;
    return Number(blocked >= POCKET_BLOCKED_RAYS && !ramp.isBetweenLegs(vertex));
  });

/** The 8-connected component of a set from a vertex (its vertices). */
const collectComponent = (grid: PocketGrid, set: Uint8Array, start: number, seen: Uint8Array) => {
  const component = [start];
  seen[start] = 1;
  for (let index = 0; index < component.length; index += 1) {
    for (const neighbour of listNeighbours(grid, component[index]!)) {
      if (set[neighbour] !== 1 || seen[neighbour] === 1) continue;
      seen[neighbour] = 1;
      component.push(neighbour);
    }
  }
  return component;
};

/** The largest step between the fills of two neighbouring vertices of a component (where its nearer leg changes). */
const measureFillJump = (grid: PocketGrid, component: readonly number[], fills: Float32Array) =>
  Math.max(...component.map(vertex => Math.max(...listNeighbours(grid, vertex)
    .filter(neighbour => !Number.isNaN(fills[neighbour]!))
    .map(neighbour => Math.abs(fills[neighbour]! - fills[vertex]!)), 0)));

const dotHeadings = ([firstX, firstZ]: Heading, [secondX, secondZ]: Heading) => firstX * secondX + firstZ * secondZ;

/**
 * Whether an enclosed component lies in a bend: its vertices' nearest legs turn 60 degrees or more apart, and the
 * two legs' surfaces lie within a retaining step of each other where they meet across it (a shoulder grades that
 * step; legs further apart in height would need rock between them).
 */
const isBendComponent = (grid: PocketGrid, ramp: PocketRamp, component: readonly number[], fills: Float32Array) => {
  if (measureFillJump(grid, component, fills) >= RAMP_GRADED_STEP) return false;
  const headings = component.map(vertex => ramp.readHeading(grid.along[vertex]!));
  // the heading turned furthest from the first one bounds the widest turn between two of them
  const first = headings[0]!;
  const furthest = headings.reduce((best, heading) =>
    dotHeadings(heading, first) < dotHeadings(best, first) ? heading : best);
  return headings.some(heading => dotHeadings(heading, furthest) <= BEND_COSINE);
};

/** The enclosed components that lie in a bend. */
const keepBendComponents = (grid: PocketGrid, ramp: PocketRamp, enclosed: Uint8Array, fills: Float32Array) => {
  const pocket = new Uint8Array(enclosed.length), seen = new Uint8Array(enclosed.length);
  enclosed.forEach((inside, vertex) => {
    if (inside !== 1 || seen[vertex] === 1) return;
    const component = collectComponent(grid, enclosed, vertex, seen);
    if (isBendComponent(grid, ramp, component, fills)) for (const member of component) pocket[member] = 1;
  });
  return pocket;
};

/** The pocket with the shoulder ring between it and the legs (the low retaining step a fill buries). */
const addShoulderRing = (grid: PocketGrid, ramp: PocketRamp, pocket: Uint8Array, fills: Float32Array) =>
  pocket.map((inPocket, vertex) => {
    if (inPocket === 1) return 1;
    if (!isShoulder(grid, vertex) || Number.isNaN(fills[vertex]!)) return 0;
    if (!listNeighbours(grid, vertex).some(neighbour => pocket[neighbour] === 1)) return 0;
    return Number(!ramp.isBetweenLegs(vertex));
  });

/** Vertices that bound a pocket: the surface and ground at least as high as the pocket's lowest fill. */
const readBounds = (grid: PocketGrid, pocket: Uint8Array, fills: Float32Array) => {
  let lowest = Infinity;
  pocket.forEach((inPocket, vertex) => {
    if (inPocket === 1 && fills[vertex]! < lowest) lowest = fills[vertex]!;
  });
  return Uint8Array.from(grid.surface, (surface, vertex) => Number(surface === 1 || grid.ground[vertex]! >= lowest));
};

const countIn = (grid: PocketGrid, set: Uint8Array, vertex: number) =>
  listNeighbours(grid, vertex).filter(neighbour => set[neighbour] === 1).length;

/**
 * The pocket closed with its bounds (a dilation then an erosion over 3x3 vertices): single misses and notches in
 * its edge fill, so the open edge runs as one clean retaining step. Only vertices beside the pocket join it (also
 * past the shoulders' reach: a one-vertex trench between the pocket and a plateau).
 */
const closePocket = (grid: PocketGrid, pocket: Uint8Array, fills: Float32Array) => {
  const bounds = readBounds(grid, pocket, fills);
  const held = pocket.map((inPocket, vertex) => inPocket | bounds[vertex]!);
  const dilated = held.map((inside, vertex) => Number(inside === 1 || countIn(grid, held, vertex) > 0));
  return pocket.map((inPocket, vertex) => {
    if (inPocket === 1) return 1;
    if (bounds[vertex] === 1 || countIn(grid, pocket, vertex) === 0) return 0;
    return Number(countIn(grid, dilated, vertex) === NEIGHBOURS.length);
  });
};

/** Whether a vertex lies outside the pocket and its bounds (open ground), off-window counting as open. */
const isOpenVertex = (pocket: Uint8Array, bounds: Uint8Array, vertex: number) =>
  vertex < 0 || (pocket[vertex] !== 1 && bounds[vertex] !== 1);

/**
 * The pocket with its convex corners cut (a vertex with open ground on two adjacent sides): the open edge turns
 * through a diagonal, not a square corner whose rock would stand as a thin spur.
 */
const chamferPocket = (grid: PocketGrid, pocket: Uint8Array, fills: Float32Array) => {
  const bounds = readBounds(grid, pocket, fills);
  const isOpen = (vertex: number, offset: readonly [number, number]) =>
    isOpenVertex(pocket, bounds, stepVertex(grid, vertex, offset, 1));
  return pocket.map((inPocket, vertex) => {
    if (inPocket !== 1) return 0;
    const acrossX = isOpen(vertex, [-1, 0]) || isOpen(vertex, [1, 0]);
    const acrossZ = isOpen(vertex, [0, -1]) || isOpen(vertex, [0, 1]);
    return Number(!(acrossX && acrossZ));
  });
};

/** Diagonal sides of a vertex an inside corner can open towards (x step, z step). */
const CORNER_SIDES = [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

/**
 * The pocket with its edge's inside corners filled: open ground held (by the pocket or a plateau, not the ramp's
 * surface) on two adjacent sides, each holding edge running on past the corner (a plateau's wall meeting the
 * landing's step). They meet through a diagonal, not a square inside corner; a chamfer's single steps stay open.
 */
const filletPocket = (grid: PocketGrid, pocket: Uint8Array, fills: Float32Array) => {
  const bounds = readBounds(grid, pocket, fills);
  const isHeld = (vertex: number, x: number, z: number) => {
    const neighbour = stepVertex(grid, vertex, [x, z], 1);
    return neighbour >= 0 && grid.surface[neighbour] !== 1 && !isOpenVertex(pocket, bounds, neighbour);
  };
  const isPocketAt = (vertex: number, x: number, z: number) => pocket[stepVertex(grid, vertex, [x, z], 1)] === 1;
  // one of its holding sides is the landing itself (a plateau's own inside corner elsewhere stays as it is)
  const isInsideCorner = (vertex: number, [x, z]: readonly [number, number]) =>
    isHeld(vertex, x, 0) && isHeld(vertex, 0, z) && isHeld(vertex, x, -z) && isHeld(vertex, -x, z) &&
    (isPocketAt(vertex, x, 0) || isPocketAt(vertex, 0, z));
  return pocket.map((inPocket, vertex) => {
    if (inPocket === 1) return 1;
    if (bounds[vertex] === 1 || grid.surface[vertex] === 1) return 0;
    return Number(CORNER_SIDES.some(side => isInsideCorner(vertex, side)));
  });
};

/** A pass of the 3x3 mean over the pocket's vertices (NaN neighbours skipped). */
const smoothPass = (grid: PocketGrid, pocket: Uint8Array, source: Float32Array) => source.map((height, vertex) => {
  if (pocket[vertex] !== 1) return height;
  const values = [height, ...listNeighbours(grid, vertex).map(neighbour => source[neighbour]!)]
    .filter(value => !Number.isNaN(value));
  return values.reduce((sum, value) => sum + value, 0) / values.length;
});

/**
 * The fill's heights smoothed across the pocket, the surface and the high ground beside it (one landing, no step at
 * a bisector, graded up into a plateau it meets); a vertex the closing added takes its neighbours' mean.
 */
const smoothFills = (grid: PocketGrid, ramp: PocketRamp, pocket: Uint8Array, fills: Float32Array) => {
  const bounds = readBounds(grid, pocket, fills);
  let heights = Float32Array.from(fills, (fill, vertex) => {
    if (grid.surface[vertex] === 1) return ramp.readTarget(grid.along[vertex]!);
    if (pocket[vertex] === 1) return fill;
    return bounds[vertex] === 1 ? grid.shaped[vertex]! : NaN;
  });
  for (let pass = 0; pass < SMOOTHING_PASSES; pass += 1) heights = smoothPass(grid, pocket, heights);
  return heights;
};

/**
 * The plateau heights a landing joins (vertex: its top's height; NaN elsewhere): unmoved ground beside the pocket
 * standing above it by less than a rock step. The landing rises to it, so no low rock strip stands along its edge.
 */
const readPlateauEdges = (grid: PocketGrid, pocket: Uint8Array, heights: Float32Array) =>
  Float32Array.from(grid.ground, (ground, vertex) => {
    if (pocket[vertex] === 1 || grid.surface[vertex] === 1 || grid.shaped[vertex] !== ground) return NaN;
    const joins = listNeighbours(grid, vertex).some(neighbour => pocket[neighbour] === 1 &&
      ground > heights[neighbour]! && ground - heights[neighbour]! < RAMP_ROCK_DROP);
    return joins ? ground : NaN;
  });

/**
 * The fill raised to the plateaus it nearly meets (owner 2026-12-04): a band along a plateau's edge stands at its top
 * height and grades down to the legs' heights over PLATEAU_GRADE_REACH vertices, so the plateau and the landing are
 * one continuous ground (the plateau's wall cells there are then the ramp's shoulder and hidden). Only raises.
 */
const raiseToPlateaus = (grid: PocketGrid, pocket: Uint8Array, heights: Float32Array) => {
  let front = readPlateauEdges(grid, pocket, heights);
  const raised = Float32Array.from(heights);
  for (let distance = 1; distance <= PLATEAU_GRADE_REACH; distance += 1) {
    const next = new Float32Array(front.length).fill(NaN), share = (distance - 1) / PLATEAU_GRADE_REACH;
    front.forEach((plateau, vertex) => {
      if (Number.isNaN(plateau)) return;
      for (const neighbour of listNeighbours(grid, vertex)) {
        if (pocket[neighbour] !== 1 || !Number.isNaN(next[neighbour]!) || raised[neighbour]! >= plateau) continue;
        next[neighbour] = plateau;
        raised[neighbour] = Math.max(raised[neighbour]!, plateau + (heights[neighbour]! - plateau) * share);
      }
    });
    front = next;
  }
  return raised;
};

/**
 * The lower tier tops a landing meets (vertex: its top's height; NaN elsewhere): unmoved ground beside the pocket
 * standing below it by less than a graded step (a shoulder grades it; deeper ground is the open edge's drop).
 */
const readLowerTierEdges = (grid: PocketGrid, pocket: Uint8Array, heights: Float32Array) =>
  Float32Array.from(grid.ground, (ground, vertex) => {
    if (pocket[vertex] === 1 || grid.surface[vertex] === 1 || grid.shaped[vertex] !== ground) return NaN;
    const joins = listNeighbours(grid, vertex).some(neighbour => pocket[neighbour] === 1 &&
      ground < heights[neighbour]! && heights[neighbour]! - ground < RAMP_GRADED_STEP);
    return joins ? ground : NaN;
  });

/**
 * The fill graded down to a lower tier it meets: the landing's edge there stands at the tier's top and rises to the
 * legs' heights over PLATEAU_GRADE_REACH vertices (no odd half-level step between them). Never below the ground.
 */
const lowerToTiers = (grid: PocketGrid, pocket: Uint8Array, heights: Float32Array) => {
  let front = readLowerTierEdges(grid, pocket, heights);
  const lowered = Float32Array.from(heights);
  for (let distance = 1; distance <= PLATEAU_GRADE_REACH; distance += 1) {
    const next = new Float32Array(front.length).fill(NaN), share = (distance - 1) / PLATEAU_GRADE_REACH;
    front.forEach((tier, vertex) => {
      if (Number.isNaN(tier)) return;
      for (const neighbour of listNeighbours(grid, vertex)) {
        if (pocket[neighbour] !== 1 || !Number.isNaN(next[neighbour]!) || lowered[neighbour]! <= tier) continue;
        next[neighbour] = tier;
        const graded = Math.max(grid.ground[neighbour]!, tier + (heights[neighbour]! - tier) * share);
        lowered[neighbour] = Math.min(lowered[neighbour]!, graded);
      }
    });
    front = next;
  }
  return lowered;
};

/**
 * The inside of a ramp's bend filled (owner 2026-12-04): ground the ramp and high ground enclose, beside legs turned
 * 60 degrees or more apart, rises to the nearest leg's surface, so the bend is one landing with no pit, rock fin or
 * plateau stub in it; its open edge stands as one retaining step. A switchback's strip between its legs is left to
 * the legs' grade and retaining walls. The fill only raises: the new height per raised vertex.
 */
export const fillBendPockets = (grid: PocketGrid, ramp: PocketRamp) => {
  const raised = new Map<number, number>();
  const fills = readFills(grid, ramp);
  const bend = keepBendComponents(grid, ramp, findEnclosed(grid, ramp, fills), fills);
  if (!bend.includes(1)) return raised;
  let pocket = addShoulderRing(grid, ramp, bend, fills);
  for (let round = 0; round < CLOSING_ROUNDS; round += 1) pocket = closePocket(grid, pocket, fills);
  for (let round = 0; round < CHAMFER_ROUNDS; round += 1) pocket = chamferPocket(grid, pocket, fills);
  pocket = filletPocket(grid, pocket, fills);
  const heights = lowerToTiers(grid, pocket, raiseToPlateaus(grid, pocket, smoothFills(grid, ramp, pocket, fills)));
  pocket.forEach((inPocket, vertex) => {
    if (inPocket === 1 && heights[vertex]! > grid.ground[vertex]!) raised.set(vertex, heights[vertex]!);
  });
  return raised;
};
