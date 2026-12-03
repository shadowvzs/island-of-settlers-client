import type { Random } from "../../../shared/world/rng";
import type { AtlasRect } from "../../trees/foliage-atlas";
import { cross, dot, LEAF_DATA_BASE, type MeshBuilder, normalize, type PropMesh, type Vec3, type VertexStyle }
  from "../mesh-builder";
import { add, scale, subtract } from "../tree-parts";
import { getLeafCell } from "./leaf-library";
import { addPetiole, type Petiole } from "./leaf-petiole";
import { attachAlong, getHeading, type Stem } from "./plant-parts";
import type { ShrubGraph } from "./shrub-graph";

/**
 * Individually placed leaves on a woody shrub's stems (rules from ez-tree, SpeedTree and Ghost of
 * Tsushima, scratch research notes): each leafy stem part is split into height slots with one
 * jittered leaf per slot plus a terminal leaf; successive leaves turn by the golden angle
 * (alternate phyllotaxis) in the stem's own frame; each leaf leaves its stem at a 30-60 degree
 * pitch, is pulled part way towards the sky, rolled a little and never upside down. Leaves are
 * largest mid-stem; the crown's outer, middle and inner shells differ in size and pose spread.
 * Every leaf is its own card from the single-leaf cell, folded along the midrib (4 triangles),
 * with sphere-blended normals, and records its season data (PropMesh.leaves).
 */

/** Share of the cell kept clear at each edge of a leaf card's uvs. */
const UV_INSET = 0.025;
/** Share of the largest (mid-stem) leaf length at the stem base and tip; random variance. */
const LEAF_END_SHARE = 0.6;
const LEAF_VARIANCE = 0.2;
/** The halves of a folded leaf rise by this share of the half width (~20 deg). */
const LEAF_FOLD = 0.36;
/** The tip curls down along the blade normal by this share of the leaf length. */
const LEAF_CURL = 0.08;
/** Golden angle between successive leaves, with jitter (radians). */
const GOLDEN_ANGLE = (137.5 * Math.PI) / 180;
const ANGLE_JITTER = (12 * Math.PI) / 180;
/** Pitch from the stem (radians) and roll spread. */
const PITCH = { max: Math.PI / 3, min: Math.PI / 6 } as const;
const ROLL = (20 * Math.PI) / 180;
/** Crown shells by reach (share of the crown radius): inner below, outer above; leaf size each. */
const SHELL = { inner: 0.45, outer: 0.75 } as const;
const SHELL_SIZE = { inner: 0.85, middle: 1, outer: 1.1 } as const;
/** Lighting normal: share of the crown's radial direction against the blade's, plus a y lift. */
const CROWN_NORMAL = 0.65;
const NORMAL_LIFT = 0.15;
/** Leaf value: inside, lift towards the outside, per-leaf jitter (+-6 %); tips a little lighter, warmer. */
const LEAF_VALUE = { inside: 0.72, jitter: 0.06, lift: 0.16 } as const;
const TIP_TINT: Vec3 = [1.07, 1.06, 0.96];
const BASE_TINT: Vec3 = [1, 1, 1];
/** Stem parts that carry leaves: from this fraction to the tip (twigs, secondaries, primaries). */
const LEAFY_FROM = { primary: 0.5, secondary: 0.3, twig: 0 } as const;
const NO_LEAF = [0, 0, 0, -1] as const;
const UP: Vec3 = [0, 1, 0];

/**
 * How a shrub's leaves face: their pull towards the sky (negative: they hang) and their lowest
 * direction (y), for the inner and the outer crown.
 */
export interface LeafPosture {
  lowest: { inner: number; outer: number };
  skyPull: { inner: number; outer: number };
}

/** Leaves held up towards the light, the inner ones spread wider. */
export const UPRIGHT_POSTURE: LeafPosture = { lowest: { inner: -0.45, outer: -0.1 },
  skyPull: { inner: 0.2, outer: 0.45 } };

/** A shrub species' single leaf: its library cell and posture. */
export interface ShrubLeaf {
  /** The cell's leaf base lies at v1 (grows towards v0), against the library's usual v0. */
  baseAtV1?: boolean;
  cell: AtlasRect;
  /** A visible stalk lifting the blade off its stem (detailed level). */
  petiole?: Petiole;
  posture: LeafPosture;
  /** Card width per the cell's aspect (below 1: a narrower leaf). */
  width: number;
}

/** The deep green glossy leaf (vein contrast, darker edges); lighter leaves are value shifts of it. */
export const GLOSSY_LEAF: ShrubLeaf = { cell: getLeafCell("glossyDark"), posture: UPRIGHT_POSTURE, width: 1 };

/** Where a leaf sits: its vertices, pivot vertex and season data (see packLeafData). */
export interface LeafRecord {
  depth: number;
  first: number;
  id: number;
  last: number;
  pivot: number;
  twig: number;
}

interface LeafPose {
  direction: Vec3;
  face: Vec3;
  length: number;
}

interface LeafSite {
  along: number;
  attach: ReturnType<typeof attachAlong>;
  heading: Vec3;
  turn: number;
}

/** Crown frame of the leaves: centre and reach of the foliage points. */
interface Crown {
  centre: Vec3;
  reach: number;
}

const stemLength = (stem: Stem) =>
  stem.points.slice(1).reduce((sum, point, index) => sum + Math.hypot(...subtract(point, stem.points[index]!)), 0);

/** A unit vector perpendicular to `axis`, turned by `angle` about it (the stem's own frame). */
const turnedPerpendicular = (axis: Vec3, angle: number): Vec3 => {
  const base = normalize(cross(axis, Math.abs(axis[1]) > 0.9 ? [1, 0, 0] : UP));
  const other = cross(axis, base);
  return add(scale(base, Math.cos(angle)), scale(other, Math.sin(angle)));
};

/** Rotates `vector` about the unit `axis` by `angle` (Rodrigues; vector perpendicular to axis). */
const rotateAbout = (vector: Vec3, axis: Vec3, angle: number) =>
  normalize(add(scale(vector, Math.cos(angle)), scale(cross(axis, vector), Math.sin(angle))));

const getShell = (outside: number) => {
  if (outside < SHELL.inner) return "inner";
  return outside > SHELL.outer ? "outer" : "middle";
};

const getLeafPose = (site: LeafSite, outside: number, largest: number, posture: LeafPosture,
  random: Random): LeafPose => {
  const shell = getShell(outside);
  const inner = shell === "inner";
  const side = turnedPerpendicular(site.heading, site.turn);
  const pitch = PITCH.min + random() * (PITCH.max - PITCH.min) + (inner ? (random() - 0.5) * 0.6 : 0);
  const leaving = add(scale(site.heading, Math.cos(pitch)), scale(side, Math.sin(pitch)));
  const pull = inner ? posture.skyPull.inner : posture.skyPull.outer;
  const blend = normalize(add(scale(leaving, 1 - Math.abs(pull)), scale(UP, pull)));
  const lowest = inner ? posture.lowest.inner : posture.lowest.outer;
  const direction = normalize([blend[0], Math.max(lowest, blend[1]), blend[2]]);
  const upright = subtract(UP, scale(direction, dot(UP, direction)));
  const flat = Math.hypot(...upright) < 1e-3 ? side : normalize(upright);
  const roll = (random() - 0.5) * 2 * (inner ? ROLL * 2 : ROLL);
  const sized = LEAF_END_SHARE + (1 - LEAF_END_SHARE) * Math.sin(Math.PI * site.along);
  const length = largest * sized * SHELL_SIZE[shell] * (1 + (random() - 0.5) * 2 * LEAF_VARIANCE);
  return { direction, face: rotateAbout(flat, direction, roll), length };
};

/**
 * Uv inside the leaf cell, inset from its edges: the leaf fills its cell, and the neighbouring
 * cells' leaves bled into the card edges as dark specks in the mips.
 */
const toCellUv = (leaf: ShrubLeaf, u: number, v: number): [number, number] => {
  const { cell } = leaf;
  const across = UV_INSET + (1 - 2 * UV_INSET) * u;
  const along = UV_INSET + (1 - 2 * UV_INSET) * (leaf.baseAtV1 ? 1 - v : v);
  return [cell.u0 + (cell.u1 - cell.u0) * across, cell.v0 + (cell.v1 - cell.v0) * along];
};

/** Card width per length: the cell's aspect times the leaf's width share. */
const getAspect = ({ cell, width }: ShrubLeaf) => ((cell.u1 - cell.u0) / (cell.v1 - cell.v0)) * width;

/** Card columns: left edge, midrib and right edge (folded) or the two edges (flat, light level). */
const FOLDED_COLUMNS = [0, 0.5, 1];
const FLAT_COLUMNS = [0, 1];

/** Leaf geometry of one shrub level: the species leaf, folded (4 triangles) or flat (2). */
interface LeafCard {
  flat: boolean;
  leaf: ShrubLeaf;
}

/** One leaf card: rows base / tip, columns across (FOLDED_COLUMNS or FLAT_COLUMNS); the tip curls. */
const addLeaf = (builder: MeshBuilder, pivot: Vec3, pose: LeafPose, crown: Vec3, value: number,
  path: number, card: LeafCard) => {
  const across = normalize(cross(pose.direction, pose.face));
  const half = (pose.length * getAspect(card.leaf)) / 2;
  const columns = card.flat ? FLAT_COLUMNS : FOLDED_COLUMNS;
  const fold = card.flat ? 0 : LEAF_FOLD;
  const first = builder.vertexCount;
  for (const v of [0, 1]) {
    const curl = scale(pose.face, -LEAF_CURL * pose.length * v);
    const row = add(add(pivot, scale(pose.direction, pose.length * v)), curl);
    const tone = v === 1 ? TIP_TINT : BASE_TINT;
    const style: VertexStyle = { color: () => scale(tone, value), flutter: 1 };
    for (const u of columns) {
      const side = (u - 0.5) * 2;
      const lift = scale(pose.face, Math.abs(side) * fold * half);
      const position = add(add(row, scale(across, side * half)), lift);
      const blade = normalize(add(pose.face, scale(across, -side * fold)));
      const radial = normalize(subtract(position, crown));
      const normal = normalize(add(add(scale(blade, 1 - CROWN_NORMAL), scale(radial, CROWN_NORMAL)),
        [0, NORMAL_LIFT, 0]));
      const uv = toCellUv(card.leaf, u, v);
      builder.addVertex(position, normal, style, uv, { flutter: v, path: path + v * pose.length * 0.6 });
    }
  }
  const row = columns.length;
  for (let column = 0; column < row - 1; column += 1) {
    const low = first + column;
    builder.addTriangle(low, low + 1, low + row + 1);
    builder.addTriangle(low, low + row + 1, low + row);
  }
  return first;
};

const leafyStems = (graph: ShrubGraph): [Stem, number][] => [
  ...graph.twigs.map((stem): [Stem, number] => [stem, LEAFY_FROM.twig]),
  ...graph.secondaries.map((stem): [Stem, number] => [stem, LEAFY_FROM.secondary]),
  ...graph.primaries.map((stem): [Stem, number] => [stem, LEAFY_FROM.primary])
];

/** Leaf sites of one stem: `slots` jittered height slots plus the terminal leaf, golden-angle turns. */
const getStemSites = (stem: Stem, from: number, slots: number, random: Random): LeafSite[] => {
  let turn = random() * Math.PI * 2;
  const sites: LeafSite[] = [];
  for (let slot = 0; slot <= slots; slot += 1) {
    const along = slot === slots ? 1 : (slot + 0.15 + random() * 0.7) / (slots + 0.5);
    const fraction = from + (1 - from) * along;
    turn += GOLDEN_ANGLE + (random() - 0.5) * 2 * ANGLE_JITTER;
    sites.push({ along, attach: attachAlong(stem, fraction), heading: getHeading(stem, fraction), turn });
  }
  return sites;
};

const addSiteLeaf = (builder: MeshBuilder, site: LeafSite, crown: Crown, leafing: ShrubLeafing,
  random: Random): LeafRecord => {
  const outside = Math.min(1, Math.hypot(...subtract(site.attach.position, crown.centre)) / crown.reach);
  const pose = getLeafPose(site, outside, leafing.length, leafing.leaf.posture, random);
  const jitter = 1 + (random() - 0.5) * 2 * LEAF_VALUE.jitter;
  const value = (LEAF_VALUE.inside + LEAF_VALUE.lift * outside) * jitter;
  const card = { flat: leafing.flat ?? false, leaf: leafing.leaf };
  const petiole = card.flat ? undefined : card.leaf.petiole;
  const base = addPetiole(builder, site.attach.position, pose.direction, pose.length, site.attach.path, petiole);
  const first = addLeaf(builder, base, pose, crown.centre, value, site.attach.path, card);
  const id = Math.floor(random() * 256);
  const pivot = card.flat ? first : first + 1;
  return { depth: 1 - outside, first, id, last: builder.vertexCount, pivot, twig: site.along };
};

/**
 * How many leaves a shrub level carries, the largest (mid-stem) leaf length in world units, its
 * species leaf and whether the cards are flat (light level).
 */
export interface ShrubLeafing {
  count: number;
  flat?: boolean;
  leaf: ShrubLeaf;
  length: number;
}

/** Crown frame: the foliage points' centre and reach, or the leafy stem ends' without foliage points. */
const getCrown = (graph: ShrubGraph, stems: [Stem, number][]): Crown => {
  const points = graph.foliage.length > 0
    ? graph.foliage.map((point) => point.position)
    : stems.map(([stem]) => stem.points[stem.points.length - 1]!);
  const centre = scale(points.reduce<Vec3>((sum, point) => add(sum, point), [0, 0, 0]), 1 / points.length);
  const reach = Math.max(0.05, ...points.map((point) => Math.hypot(...subtract(point, centre))));
  return { centre, reach };
};

/**
 * Leaves along the leafy stem parts, about `count` in all, spread evenly over their length;
 * returns where each leaf sits for the per-leaf data.
 */
export const addShrubLeaves = (builder: MeshBuilder, graph: ShrubGraph, leafing: ShrubLeafing,
  random: Random) => {
  const stems = leafyStems(graph);
  const crown = getCrown(graph, stems);
  const total = stems.reduce((sum, [stem, from]) => sum + stemLength(stem) * (1 - from), 0);
  const spacing = total / Math.max(1, leafing.count - stems.length);
  const records: LeafRecord[] = [];
  for (const [stem, from] of stems) {
    const slots = Math.max(0, Math.round((stemLength(stem) * (1 - from)) / spacing));
    for (const site of getStemSites(stem, from, slots, random)) {
      records.push(addSiteLeaf(builder, site, crown, leafing, random));
    }
  }
  return records;
};

/**
 * Season data of a leaf in one float, exact in float32 (24 bits): LEAF_DATA_BASE + leaf id (0-254,
 * a stable random) x 65536 + place along its stem (0 base .. 255 tip) x 256 + crown depth (0
 * outside .. 255 inside).
 */
const packLeafData = (record: LeafRecord) =>
  LEAF_DATA_BASE + (record.id % 255) * 65536 + Math.round(record.twig * 255) * 256 +
  Math.round(Math.min(1, Math.max(0, record.depth)) * 255);

/** The per-leaf attribute (PropMesh.leaves) from the finished, shaped mesh. */
export const createLeafAttribute = (mesh: PropMesh, records: LeafRecord[]) => {
  const vertices = mesh.positions.length / 3;
  const leaves = new Float32Array(vertices * 4);
  for (let vertex = 0; vertex < vertices; vertex += 1) leaves.set(NO_LEAF, vertex * 4);
  for (const record of records) {
    const pivot = mesh.positions.subarray(record.pivot * 3, record.pivot * 3 + 3);
    const data = packLeafData(record);
    for (let vertex = record.first; vertex < record.last; vertex += 1) {
      leaves.set([pivot[0]!, pivot[1]!, pivot[2]!, data], vertex * 4);
    }
  }
  return leaves;
};
