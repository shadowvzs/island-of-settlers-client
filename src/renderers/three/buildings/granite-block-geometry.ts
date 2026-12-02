import { BoxGeometry, Vector3 } from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";

type Plane = readonly [x: number, y: number, z: number, offset: number];

/** Fracture planes of the quarried block (unit box): chipped corners, a split side and a tilted top break. */
const FRACTURES: readonly Plane[] = [
  [1, .8, .6, .62], [-1, .55, .9, .6], [.45, -.2, -1, .47], [-.9, -.3, -.75, .6],
  [.18, 1, -.4, .46], [-1, .05, .12, .465], [.7, .35, -.6, .55], [.95, -.1, .2, .47]
].map(([x, y, z, offset]) => {
  const length = Math.hypot(x!, y!, z!);
  return [x! / length, y! / length, z! / length, offset!] as const;
});
const EDGE_ROUNDING = .06;
/** Break faces meet in crisp ridges; the weathered rounding between them stays soft. */
const FRACTURE_CREASE = Math.PI / 5;

const roundEdges = (point: Vector3) => {
  const inner = point.clone().clampScalar(-.5 + EDGE_ROUNDING, .5 - EDGE_ROUNDING);
  const offset = point.clone().sub(inner), distance = offset.length();
  if (distance > EDGE_ROUNDING) point.copy(inner.add(offset.multiplyScalar(EDGE_ROUNDING / distance)));
};

const fracture = (point: Vector3) => {
  for (const [x, y, z, offset] of FRACTURES) {
    const beyond = point.x * x + point.y * y + point.z * z - offset;
    if (beyond > 0) point.set(point.x - beyond * x, point.y - beyond * y, point.z - beyond * z);
  }
};

/** Uneven top and weathered faces; the bearing face stays flat so the block rests on a bench or a block. */
const weather = (point: Vector3, detailed: boolean) => {
  const lift = point.y + .5;
  point.y += lift * (.045 * Math.sin(point.x * 7 + 1.3) * Math.cos(point.z * 6 - .4) +
    .02 * Math.sin(point.x * 13 - point.z * 11));
  const bulge = 1 + .035 * Math.sin(point.y * 9 + point.x * 5) * lift;
  point.x *= bulge; point.z *= bulge;
  if (!detailed) return;
  const grain = .012 * Math.sin(point.x * 41 + point.y * 37 + point.z * 29);
  point.x += grain * Math.sign(point.x); point.z += grain * Math.sign(point.z);
  if (lift > .02) point.y += grain;
};

/**
 * Quarried granite block (owner 2026-12-02): an irregular, fractured block with faceted break faces, slightly
 * rounded weathered edges and an uneven top, normalised to the unit recipe box. Minimal keeps the silhouette with a
 * coarse grid.
 */
export const createGraniteBlockGeometry = (detailed: boolean) => {
  const segments = detailed ? 6 : 2;
  const geometry = new BoxGeometry(1, 1, 1, segments, segments, segments);
  geometry.clearGroups();
  const positions = geometry.getAttribute("position"), point = new Vector3();
  for (let index = 0; index < positions.count; index++) {
    point.fromBufferAttribute(positions, index);
    roundEdges(point); fracture(point); weather(point, detailed);
    positions.setXYZ(index, point.x, Math.max(-.5, point.y), point.z);
  }
  geometry.computeBoundingBox();
  const size = geometry.boundingBox!.getSize(new Vector3()), center = geometry.boundingBox!.getCenter(new Vector3());
  geometry.translate(-center.x, -center.y, -center.z); geometry.scale(1 / size.x, 1 / size.y, 1 / size.z);
  const creased = toCreasedNormals(geometry, FRACTURE_CREASE);
  geometry.dispose();
  creased.computeBoundingBox(); creased.computeBoundingSphere();
  return creased;
};
