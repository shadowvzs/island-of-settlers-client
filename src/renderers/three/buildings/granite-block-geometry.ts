import { BoxGeometry, type BufferGeometry, Float32BufferAttribute, Vector3 } from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";

type Chip = readonly [x: number, y: number, z: number, depth: number];

/**
 * Spalls of the quarried block (unit box): shallow flat breaks along the arrises and at a few corners, each `depth`
 * deep at its edge or corner. None reaches far into a face, so the block keeps the stone block's square silhouette.
 */
const CHIPS: readonly Chip[] = [
  [1, 1, 1, .13], [-1, .9, .8, .09], [.9, 1, -1, .08], [.12, 1, 1, .07], [-1, 1, -.18, .065], [.35, 1, -1, .05],
  [1, .08, -1, .08], [-1, -.1, -1, .06], [-1, .12, 1, .05], [.16, -.5, 1, .045], [1, 1, .22, .055], [1, -.4, .3, .04]
];
/** Chip facets meet the quarry faces in crisp arrises; the gentle face relief stays smooth. */
const ARRIS_CREASE = Math.PI / 5;
/** Texture repeats per block side: each face shows about a third of the photo tile, never a repeat. */
const FACE_TILE = .36;
/** Texture axes (u, v) of the faces facing x, y and z. */
const PROJECTION_AXES = [[2, 1], [0, 2], [0, 1]] as const;

interface BlockVariant { chips: readonly Chip[]; phase: number; tilt: readonly number[] }

/** Variants differ subtly: chips turn by quarter turns (mirrored on odd slots), faces lean a little differently. */
const blockVariant = (variant: number): BlockVariant => {
  const quarter = variant % 4, mirror = variant % 2 ? -1 : 1, phase = variant * 1.73;
  const turn = (x: number, z: number) => [[x, z], [-z, x], [-x, -z], [z, -x]][quarter]!;
  const chips = CHIPS.map(([x, y, z, depth], index): Chip => {
    const [turnedX, turnedZ] = turn(x * mirror, z);
    return [turnedX!, y, turnedZ!, depth * (.85 + .3 * Math.abs(Math.sin(phase + index * 2.1)))];
  });
  const tilt = [0, 1, 2, 3].map(axis => .035 * Math.sin(phase * 1.9 + axis * 2.4));
  return { chips, phase, tilt };
};

/** Faces lean slightly out of square; the bearing face stays flat so the block rests on a bench or a block. */
const tiltFaces = (point: Vector3, [sideX, sideZ, topX, topZ]: readonly number[]) => {
  const lift = point.y + .5;
  point.x += point.x * sideX! * point.y * 2;
  point.z += point.z * sideZ! * point.y * 2;
  point.y += lift * (topX! * point.x + topZ! * point.z);
};

/** Projects the point onto every spall plane it lies beyond: flat, freshly split chip facets. */
const chip = (point: Vector3, chips: readonly Chip[]) => {
  for (const [x, y, z, depth] of chips) {
    const length = Math.hypot(x, y, z);
    const offset = .5 * (Math.abs(x) + Math.abs(y) + Math.abs(z)) / length - depth;
    const beyond = (point.x * x + point.y * y + point.z * z) / length - offset;
    if (beyond <= 0) continue;
    point.set(point.x - beyond * x / length, point.y - beyond * y / length, point.z - beyond * z / length);
  }
};

/** High only: slightly irregular arrises and a gentle, natural relief of the split faces. */
const roughen = (point: Vector3, phase: number) => {
  const relief = .008 * Math.sin(point.x * 11 + point.y * 7 + phase) * Math.cos(point.z * 9 - point.y * 5);
  const nearEdges = [point.x, point.y, point.z].filter(value => Math.abs(value) > .44).length;
  const arris = nearEdges > 1 ? .022 * Math.sin(point.x * 41 + point.y * 37 + point.z * 43 + phase) : 0;
  const scale = 1 + relief + arris;
  point.x *= scale; point.z *= scale;
  if (point.y > -.5) point.y *= scale;
};

/** Box projection at a constant texel density: each triangle takes the photo across its dominant axis. */
const projectBoxUv = (geometry: BufferGeometry, phase: number) => {
  const positions = geometry.getAttribute("position"), uv = new Float32Array(positions.count * 2);
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), normal = new Vector3();
  for (let vertex = 0; vertex < positions.count; vertex += 3) {
    a.fromBufferAttribute(positions, vertex); b.fromBufferAttribute(positions, vertex + 1);
    c.fromBufferAttribute(positions, vertex + 2);
    normal.subVectors(c, b).cross(b.clone().sub(a));
    const axis = [Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)]
      .reduce((best, value, index, all) => value > all[best]! ? index : best, 0);
    const shift = (phase * .37 + axis * .29) % 1;
    for (const [corner, point] of [a, b, c].entries()) {
      const [u, v] = PROJECTION_AXES[axis]!;
      uv[(vertex + corner) * 2] = (point.getComponent(u) + shift) * FACE_TILE;
      uv[(vertex + corner) * 2 + 1] = (point.getComponent(v) + shift) * FACE_TILE;
    }
  }
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
};

/**
 * Quarried granite block (owner 2026-12-02): squared like the stone block, with rough split arrises, a few small
 * spalls and gently relieved faces, normalised to the unit recipe box. `variant` moves the chips and leans the faces
 * a little (a row reads as one quarry batch). The photo tile is box projected; Minimal keeps the chipped outline.
 */
export const createGraniteBlockGeometry = (detailed: boolean, variant = 0) => {
  const segments = detailed ? 6 : 2, shape = blockVariant(variant);
  const geometry = new BoxGeometry(1, 1, 1, segments, segments, segments);
  geometry.clearGroups();
  geometry.deleteAttribute("uv");
  const positions = geometry.getAttribute("position"), point = new Vector3();
  for (let index = 0; index < positions.count; index++) {
    point.fromBufferAttribute(positions, index);
    tiltFaces(point, shape.tilt);
    chip(point, shape.chips);
    if (detailed) roughen(point, shape.phase);
    positions.setXYZ(index, point.x, Math.max(-.5, point.y), point.z);
  }
  geometry.computeBoundingBox();
  const size = geometry.boundingBox!.getSize(new Vector3()), center = geometry.boundingBox!.getCenter(new Vector3());
  geometry.translate(-center.x, -center.y, -center.z); geometry.scale(1 / size.x, 1 / size.y, 1 / size.z);
  const creased = toCreasedNormals(geometry, ARRIS_CREASE);
  geometry.dispose();
  projectBoxUv(creased, shape.phase);
  creased.computeBoundingBox(); creased.computeBoundingSphere();
  return creased;
};
