import { bevelMax, clamp, createRandom, hash3, smoothstep, valueNoise2 } from "./sdf-math";

/**
 * Rock surface features shared by formations and tier wall skirts (plan v2, sections 4 and 6): finite joints,
 * joint-bounded blocks with dipping beds, terrace shelves grown out of the rock and arch passage cutters.
 */

export interface Joint {
  /** Half width of the seam (world units) and its recess depth. */
  depth: number;
  /** Vertical half extent. */
  extent: number;
  nx: number;
  nz: number;
  /** Horizontal half reach along the seam. */
  reach: number;
  tilt: number;
  width: number;
  x: number;
  y: number;
  z: number;
}

/** Cavity a joint's deep core adds over its baked occlusion (soft: no black drip down the face). */
const JOINT_SHADE = 0.45;
/** Cavity along a block's edge, and the edge distance range it fades over (a hairline, not a band). */
const BLOCK_EDGE_SHADE = 0.4;
const BLOCK_EDGE_WIDTH: readonly [number, number] = [0.02, 0.07];
/** Share by which a joint's core dulls the block tone. */
const JOINT_TONE = 0.35;

/** 0 beside a joint .. 1 in its deep core (joint field depth). */
const seamCore = (seam: number) => smoothstep(0.1, 0.5, seam);

/**
 * Cavity of joints and block edges (formations and wall skirts alike): a joint's recess is shaded by the baked
 * occlusion of its real geometry, its deep core adds only a soft cavity and a block edge is a hairline. `blockEdge`
 * is the block sample's edge distance, or null without blocks.
 */
export const getJointCavity = (seam: number, blockEdge: number | null) => Math.max(JOINT_SHADE * seamCore(seam),
  blockEdge === null ? 0 : BLOCK_EDGE_SHADE * (1 - smoothstep(BLOCK_EDGE_WIDTH[0], BLOCK_EDGE_WIDTH[1], blockEdge)));

/** Seams are a little duller than the block faces around them (colour variation, not black paint). */
export const dullJointTone = (tone: number, seam: number) => tone * (1 - JOINT_TONE * seamCore(seam));

/** Recess (positive = into the rock) of a set of finite oblique joints, capped. */
export const createJointField = (joints: readonly Joint[]) => (x: number, y: number, z: number): number => {
  let seam = 0;
  for (const joint of joints) {
    const ox = x - joint.x, oy = y - joint.y, oz = z - joint.z;
    if (Math.abs(ox) > joint.reach || Math.abs(oz) > joint.reach || Math.abs(oy) > joint.extent) continue;
    const across = ox * joint.nx + oz * joint.nz + oy * joint.tilt;
    const along = -ox * joint.nz + oz * joint.nx;
    const fade = (1 - smoothstep(joint.extent * 0.55, joint.extent, Math.abs(oy))) *
      (1 - smoothstep(joint.reach * 0.6, joint.reach, Math.abs(along)));
    seam += joint.depth * fade * (1 - smoothstep(joint.width * 0.4, joint.width * 2.2, Math.abs(across)));
  }
  return Math.min(seam, 0.7);
};

export interface BlockSample {
  /** Outward displacement of the block face (world units). */
  displacement: number;
  /** Distance to the nearest joint or bed boundary (for edge wear and joint darkening). */
  edge: number;
  /** Per-block tone in [0, 1] (blocks read as separate stones). */
  tone: number;
}

export interface BlockOptions {
  bedMax: number;
  bedMin: number;
  chamfer: number;
  dipX: number;
  dipZ: number;
  seed: number;
  setback: number;
  spacing: number;
  tilt: number;
  y0: number;
  y1: number;
}

interface VoronoiPair {
  edge: number;
  first: [number, number];
  second: [number, number];
}

/**
 * Joint-bounded blocks: irregular dipping beds split by vertical joints from a per-bed Voronoi (staggered
 * between beds). Every block gets its own planar setback and small tilt, blended over a narrow chamfer.
 */
export const createBlockField = (options: BlockOptions) => {
  const { bedMax, bedMin, chamfer, dipX, dipZ, seed, setback, spacing, tilt } = options;
  const random = createRandom(seed);
  const beds: number[] = [];
  for (let y = options.y0; y < options.y1; y += bedMin + (bedMax - bedMin) * random()) beds.push(y);
  const inverse = 1 / spacing;
  const cellsAt = (x: number, z: number, bed: number): VoronoiPair => {
    const px = x * inverse, pz = z * inverse;
    const ix = Math.floor(px), iz = Math.floor(pz);
    let d1 = 9, d2 = 9;
    let first: [number, number] = [0, 0], second: [number, number] = [0, 0];
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const cx = ix + i, cz = iz + j;
        const ox = cx + 0.1 + 0.8 * hash3(cx, cz, bed, seed);
        const oz = cz + 0.1 + 0.8 * hash3(cx, cz, bed + 7919, seed);
        const d = (px - ox) ** 2 + (pz - oz) ** 2;
        if (d < d1) {
          d2 = d1; second = first; d1 = d; first = [cx, cz];
        } else if (d < d2) {
          d2 = d; second = [cx, cz];
        }
      }
    }
    return { edge: (Math.sqrt(d2) - Math.sqrt(d1)) * spacing * 0.5, first, second };
  };
  const blockOffset = (cell: readonly [number, number], bed: number, y: number, middle: number) =>
    (hash3(cell[0], cell[1], bed, seed + 11) - 0.5) * 2 * setback +
    (hash3(cell[0], cell[1], bed, seed + 13) - 0.5) * 2 * tilt * (y - middle);
  return (x: number, y: number, z: number): BlockSample => {
    const yd = y + dipX * x + dipZ * z + (valueNoise2(x * 0.06, z * 0.06, seed) - 0.5) * 0.8;
    const bed = findBed(beds, yd);
    if (bed < 0) return { displacement: 0, edge: 1, tone: 0.5 };
    const middle = (beds[bed]! + beds[bed + 1]!) * 0.5;
    const cells = cellsAt(x, z, bed);
    const own = blockOffset(cells.first, bed, yd, middle);
    const other = blockOffset(cells.second, bed, yd, middle);
    let displacement = own + (0.5 * (own + other) - own) * (1 - smoothstep(0, chamfer, cells.edge));
    const below = yd - beds[bed]!, above = beds[bed + 1]! - yd;
    const nearBoundary = Math.min(below, above);
    const neighbourBed = below < above ? bed - 1 : bed + 1;
    if (nearBoundary < chamfer && neighbourBed >= 0 && neighbourBed < beds.length - 1) {
      const neighbourMiddle = (beds[neighbourBed]! + beds[neighbourBed + 1]!) * 0.5;
      const neighbour = blockOffset(cellsAt(x, z, neighbourBed).first, neighbourBed, yd, neighbourMiddle);
      displacement += (0.5 * (displacement + neighbour) - displacement) * (1 - smoothstep(0, chamfer, nearBoundary));
    }
    const tone = hash3(cells.first[0], cells.first[1], bed, seed + 29);
    return { displacement, edge: Math.min(cells.edge, nearBoundary * 1.3), tone };
  };
};

/** Index of the bed that holds `y` (binary search), or -1 outside the bedded range. */
const findBed = (beds: readonly number[], y: number): number => {
  let low = 0, high = beds.length - 1;
  if (high < 1 || y <= beds[0]! || y >= beds[high]!) return -1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (beds[middle]! <= y) low = middle;
    else high = middle;
  }
  return low;
};

export interface ShelfOptions {
  /** Anchor on the wall and outward direction. */
  ax: number;
  az: number;
  nx: number;
  nz: number;
  /** How far the shelf reaches out, its half width along the wall, and its top height. */
  reach: number;
  seed: number;
  top: number;
  width: number;
}

/**
 * Terrace shelf grown out of a wall: a flat, slightly outward-tilted top and a corbel underside that tapers
 * back into the wall, so it is always part of the solid (never a floating plate, plan 4.4).
 */
export const createShelf = (shelf: ShelfOptions) => (x: number, y: number, z: number): number => {
  const out = (x - shelf.ax) * shelf.nx + (z - shelf.az) * shelf.nz;
  const side = -(x - shelf.ax) * shelf.nz + (z - shelf.az) * shelf.nx;
  const wobble = (valueNoise2(side * 0.9 + shelf.seed, out * 0.9, shelf.seed) - 0.5) * 0.45;
  const outline = (Math.hypot(Math.max(out, 0) / (shelf.reach + wobble), side / shelf.width) - 1) *
    Math.min(shelf.reach, shelf.width);
  const topSurface = y - (shelf.top - 0.06 * Math.max(out, 0));
  const t = clamp(out / shelf.reach, 0, 1);
  const underside = (shelf.top - 0.45 - 1.6 * (1 - t) * (1 - t)) - y;
  return bevelMax(bevelMax(bevelMax(outline, topSurface, 0.25), underside, 0.3), -out - 2.5, 0.1);
};

export interface ArchOptions {
  cx: number;
  cz: number;
  floor: number;
  halfLength: number;
  halfWidth: number;
  /** Extra width that turns the round head into a pointed one (0 = round). */
  pointed: number;
  seed: number;
  /** Height where the arch head starts. */
  spring: number;
  ux: number;
  uz: number;
}

/**
 * SDF of an arch passage (box below the spring height plus a round or pointed head). The two parts overlap by
 * 0.45 units: if they only touched at the spring, surface noise left a thin rock sheet across the passage
 * (prototype finding, plan 6.3).
 */
export const createArchCutter = (arch: ArchOptions) => (x: number, y: number, z: number): number => {
  const ox = x - arch.cx, oz = z - arch.cz;
  const along = ox * arch.ux + oz * arch.uz;
  const across = -ox * arch.uz + oz * arch.ux;
  const height = y - arch.floor;
  const rough = (valueNoise2(along * 0.8 + arch.seed, height * 0.8 + across * 0.3, arch.seed) - 0.5) * 0.25;
  const box = Math.max(Math.abs(across) - arch.halfWidth, Math.max(-height - 0.6, height - arch.spring - 0.45));
  const headY = height - arch.spring;
  const head = Math.hypot(Math.abs(across) + arch.pointed, headY) - (arch.halfWidth + arch.pointed);
  const profile = Math.min(box, Math.max(head, -headY - 0.6)) + rough;
  return Math.max(profile, Math.abs(along) - arch.halfLength);
};

/** Clear height of an arch passage above its floor. */
export const archClearHeight = (arch: Pick<ArchOptions, "halfWidth" | "spring">): number =>
  arch.spring + arch.halfWidth;
