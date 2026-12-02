import { BoxGeometry, Float32BufferAttribute, Vector3 } from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";

type Plane = readonly [x: number, y: number, z: number, offset: number];

/**
 * Fracture planes of the quarried block (unit box): two deep oblique splits on opposite sides, chipped corners and a
 * tilted top break. Each variant turns and mirrors them, so neighbouring stock blocks never share a silhouette.
 */
const FRACTURES: readonly Plane[] = [
  [-1, .28, .42, .36], [.32, .18, 1, .38], [1, .8, .6, .6], [-.9, -.3, -.75, .58],
  [.18, 1, -.4, .45], [.7, .35, -.6, .52], [.95, -.1, -.25, .46], [-.35, .9, .55, .5]
].map(([x, y, z, offset]) => {
  const length = Math.hypot(x!, y!, z!);
  return [x! / length, y! / length, z! / length, offset!] as const;
});
const EDGE_ROUNDING = .06;
/** Break faces meet in crisp ridges; the weathered rounding between them stays soft. */
const FRACTURE_CREASE = Math.PI / 5;
/** Break faces are fresher and slightly lighter than the weathered quarry faces. */
const WORN_BREAK_TONE = 1.1;

interface BlockVariant { cosine: number; mirror: number; phase: number; sine: number }

const blockVariant = (variant: number): BlockVariant => {
  const turn = variant * 2.39996;
  return { cosine: Math.cos(turn), mirror: variant % 2 ? -1 : 1, phase: variant * 1.73, sine: Math.sin(turn) };
};

const turnedPlane = ([x, y, z, offset]: Plane, { cosine, mirror, sine }: BlockVariant): Plane =>
  [(x * cosine - z * sine) * mirror, y, x * sine + z * cosine, offset];

const roundEdges = (point: Vector3) => {
  const inner = point.clone().clampScalar(-.5 + EDGE_ROUNDING, .5 - EDGE_ROUNDING);
  const offset = point.clone().sub(inner), distance = offset.length();
  if (distance > EDGE_ROUNDING) point.copy(inner.add(offset.multiplyScalar(EDGE_ROUNDING / distance)));
};

/** Projects the point onto every plane it lies beyond, with a conchoidal ripple; returns whether it broke. */
const fracture = (point: Vector3, planes: readonly Plane[], phase: number, detailed: boolean) => {
  let broken = false;
  for (const [x, y, z, offset] of planes) {
    const beyond = point.x * x + point.y * y + point.z * z - offset;
    if (beyond <= 0) continue;
    const ripple = detailed ? .018 * Math.sin(point.x * 23 + point.z * 19 + point.y * 17 + phase) : 0;
    const depth = beyond + ripple;
    point.set(point.x - depth * x, point.y - depth * y, point.z - depth * z);
    broken = true;
  }
  return broken;
};

/** Uneven top and weathered faces; the bearing face stays flat so the block rests on a bench or a block. */
const weather = (point: Vector3, detailed: boolean, phase: number) => {
  const lift = point.y + .5;
  point.y += lift * (.045 * Math.sin(point.x * 7 + 1.3 + phase) * Math.cos(point.z * 6 - .4) +
    .02 * Math.sin(point.x * 13 - point.z * 11 + phase));
  const bulge = 1 + .035 * Math.sin(point.y * 9 + point.x * 5 + phase) * lift;
  point.x *= bulge; point.z *= bulge;
  if (!detailed) return;
  const grain = .012 * Math.sin(point.x * 41 + point.y * 37 + point.z * 29 + phase);
  point.x += grain * Math.sign(point.x); point.z += grain * Math.sign(point.z);
  if (lift > .02) point.y += grain;
};

/**
 * Quarried granite block (owner 2026-12-02): an irregular, fractured block with deep faceted break faces, slightly
 * rounded weathered edges and an uneven top, normalised to the unit recipe box. `variant` turns and mirrors the
 * breaks (stock slots differ); the lighter break faces are a vertex tone. Minimal keeps the silhouette coarsely.
 */
export const createGraniteBlockGeometry = (detailed: boolean, variant = 0) => {
  const segments = detailed ? 6 : 2, shape = blockVariant(variant);
  const planes = FRACTURES.map(plane => turnedPlane(plane, shape));
  const geometry = new BoxGeometry(1, 1, 1, segments, segments, segments);
  geometry.clearGroups();
  const positions = geometry.getAttribute("position"), point = new Vector3();
  const tones = new Float32Array(positions.count * 3);
  for (let index = 0; index < positions.count; index++) {
    point.fromBufferAttribute(positions, index);
    roundEdges(point);
    const tone = fracture(point, planes, shape.phase, detailed) ? WORN_BREAK_TONE : 1;
    weather(point, detailed, shape.phase);
    positions.setXYZ(index, point.x, Math.max(-.5, point.y), point.z);
    tones.fill(tone, index * 3, index * 3 + 3);
  }
  geometry.setAttribute("color", new Float32BufferAttribute(tones, 3));
  geometry.computeBoundingBox();
  const size = geometry.boundingBox!.getSize(new Vector3()), center = geometry.boundingBox!.getCenter(new Vector3());
  geometry.translate(-center.x, -center.y, -center.z); geometry.scale(1 / size.x, 1 / size.y, 1 / size.z);
  const creased = toCreasedNormals(geometry, FRACTURE_CREASE);
  geometry.dispose();
  creased.computeBoundingBox(); creased.computeBoundingSphere();
  return creased;
};
