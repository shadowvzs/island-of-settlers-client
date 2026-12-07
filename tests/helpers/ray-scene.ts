/**
 * A tiny ray caster over triangle soups (tests only): triangles bucketed by their x/z bounds on a one-cell grid, the
 * nearest hit along a ray and whether it faces the ray (front) or shows its back (an open edge, a hole).
 */

export type Vec3 = readonly [number, number, number];

export interface RayScene {
  buckets: Map<number, number[]>;
  /** Flat x, y, z triples, three corners per triangle. */
  corners: number[];
  minY: number;
}

const BUCKET_KEY = 4096;

const bucketKey = (x: number, z: number) =>
  (Math.floor(z) + BUCKET_KEY / 2) * BUCKET_KEY + Math.floor(x) + BUCKET_KEY / 2;

/** A scene of indexed triangles (positions as x, y, z triples). */
export const sceneOf = (meshes: readonly { indices: ArrayLike<number>; positions: ArrayLike<number> }[]) => {
  const corners: number[] = [];
  for (const { indices, positions } of meshes) {
    for (let slot = 0; slot < indices.length; slot += 1) {
      const vertex = indices[slot]!;
      corners.push(positions[vertex * 3]!, positions[vertex * 3 + 1]!, positions[vertex * 3 + 2]!);
    }
  }
  return indexScene(corners);
};

const indexScene = (corners: number[]): RayScene => {
  const buckets = new Map<number, number[]>();
  let minY = Infinity;
  for (let triangle = 0; triangle < corners.length / 9; triangle += 1) {
    const xs = [0, 1, 2].map(corner => corners[triangle * 9 + corner * 3]!);
    const zs = [0, 1, 2].map(corner => corners[triangle * 9 + corner * 3 + 2]!);
    for (let corner = 0; corner < 3; corner += 1) minY = Math.min(minY, corners[triangle * 9 + corner * 3 + 1]!);
    for (let z = Math.floor(Math.min(...zs)); z <= Math.max(...zs); z += 1) {
      for (let x = Math.floor(Math.min(...xs)); x <= Math.max(...xs); x += 1) {
        const key = bucketKey(x, z);
        const list = buckets.get(key) ?? [];
        list.push(triangle);
        buckets.set(key, list);
      }
    }
  }
  return { buckets, corners, minY };
};

export const mergeScenes = (first: RayScene, second: RayScene) => indexScene([...first.corners, ...second.corners]);

/** |normal y| of a scene triangle (1 level, 0 upright). */
export const upwardOf = (scene: RayScene, triangle: number) => {
  const c = scene.corners, base = triangle * 9;
  const ux = c[base + 3]! - c[base]!, uy = c[base + 4]! - c[base + 1]!, uz = c[base + 5]! - c[base + 2]!;
  const vx = c[base + 6]! - c[base]!, vy = c[base + 7]! - c[base + 1]!, vz = c[base + 8]! - c[base + 2]!;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  return Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
};

/** View directions (unit, pointing down) at every 30° of yaw and three tilts: grazing, gameplay and steep. */
export const VIEW_DIRECTIONS: readonly Vec3[] = [25, 45, 70].flatMap(elevation =>
  Array.from({ length: 12 }, (_, step): Vec3 => {
    const yaw = (step * 30 * Math.PI) / 180, pitch = (elevation * Math.PI) / 180;
    return [Math.cos(pitch) * Math.cos(yaw), -Math.sin(pitch), Math.cos(pitch) * Math.sin(yaw)];
  }));

/** Möller-Trumbore: the distance along the ray to one triangle, its facing and index, or null. */
const hitTriangle = (scene: RayScene, triangle: number, origin: Vec3, direction: Vec3) => {
  const c = scene.corners, base = triangle * 9;
  const e1 = [c[base + 3]! - c[base]!, c[base + 4]! - c[base + 1]!, c[base + 5]! - c[base + 2]!];
  const e2 = [c[base + 6]! - c[base]!, c[base + 7]! - c[base + 1]!, c[base + 8]! - c[base + 2]!];
  const p = [direction[1] * e2[2]! - direction[2] * e2[1]!, direction[2] * e2[0]! - direction[0] * e2[2]!,
    direction[0] * e2[1]! - direction[1] * e2[0]!];
  const determinant = e1[0]! * p[0]! + e1[1]! * p[1]! + e1[2]! * p[2]!;
  if (Math.abs(determinant) < 1e-12) return null;
  const s = [origin[0] - c[base]!, origin[1] - c[base + 1]!, origin[2] - c[base + 2]!];
  const u = (s[0]! * p[0]! + s[1]! * p[1]! + s[2]! * p[2]!) / determinant;
  if (u < -1e-6 || u > 1 + 1e-6) return null;
  const q = [s[1]! * e1[2]! - s[2]! * e1[1]!, s[2]! * e1[0]! - s[0]! * e1[2]!, s[0]! * e1[1]! - s[1]! * e1[0]!];
  const v = (direction[0] * q[0]! + direction[1] * q[1]! + direction[2] * q[2]!) / determinant;
  if (v < -1e-6 || u + v > 1 + 1e-6) return null;
  const distance = (e2[0]! * q[0]! + e2[1]! * q[1]! + e2[2]! * q[2]!) / determinant;
  // counter-clockwise from the front (the terrain's winding): a positive determinant faces the ray
  return distance > 1e-6 ? { distance, front: determinant > 0, triangle } : null;
};

interface RayHit {
  distance: number;
  front: boolean;
  triangle: number;
}

/**
 * The nearest triangle the ray hits (null when it passes every one: a hole to the background) and the nearest one
 * facing it (what a renderer that culls back faces draws).
 */
export const castRay = (scene: RayScene, origin: Vec3, direction: Vec3) => {
  const length = (origin[1] - scene.minY + 0.1) / -direction[1];
  const seen = new Set<number>();
  // asserted: assigned in the walk's callback, which narrowing does not follow
  let nearest = null as RayHit | null, drawn = null as RayHit | null;
  walkCells([origin[0], origin[2]], [origin[0] + direction[0] * length, origin[2] + direction[2] * length],
    (x, z) => {
      for (const triangle of scene.buckets.get(bucketKey(x, z)) ?? []) {
        if (seen.has(triangle)) continue;
        seen.add(triangle);
        const hit = hitTriangle(scene, triangle, origin, direction);
        if (!hit) continue;
        if (!nearest || hit.distance < nearest.distance) nearest = hit;
        if (hit.front && (!drawn || hit.distance < drawn.distance)) drawn = hit;
      }
    });
  return { drawn, nearest };
};

/**
 * Every unit cell the ray's ground track crosses, from its start to its end (a grid walk: a long slanted camera ray
 * visits its own cells, not its bounding rectangle's); through a cell corner it visits both side cells too.
 */
const walkCells = ([startX, startZ]: readonly [number, number], [endX, endZ]: readonly [number, number],
  visit: (x: number, z: number) => void) => {
  let x = Math.floor(startX), z = Math.floor(startZ);
  const lastX = Math.floor(endX), lastZ = Math.floor(endZ);
  const stepX = Math.sign(endX - startX), stepZ = Math.sign(endZ - startZ);
  const spanX = Math.abs(endX - startX), spanZ = Math.abs(endZ - startZ);
  const deltaX = spanX > 0 ? 1 / spanX : Infinity, deltaZ = spanZ > 0 ? 1 / spanZ : Infinity;
  let nextX = spanX > 0 ? (stepX > 0 ? x + 1 - startX : startX - x) * deltaX : Infinity;
  let nextZ = spanZ > 0 ? (stepZ > 0 ? z + 1 - startZ : startZ - z) * deltaZ : Infinity;
  for (let steps = Math.abs(lastX - x) + Math.abs(lastZ - z) + 1; steps > 0; steps -= 1) {
    visit(x, z);
    if (x === lastX && z === lastZ) return;
    if (nextX === nextZ) {
      visit(x + stepX, z);
      visit(x, z + stepZ);
    }
    const crossesX = nextX <= nextZ, crossesZ = nextZ <= nextX;
    if (crossesX) {
      x += stepX;
      nextX += deltaX;
    }
    if (crossesZ) {
      z += stepZ;
      nextZ += deltaZ;
    }
  }
};

/** How far (world units) the drawn surface may lie behind the nearest one (a fold covered by its neighbours). */
const FOLD_DEPTH = 0.03;

/** Whether the view ray shows the background or an interior: no drawn surface, or one behind an open edge. */
export const showsHole = (scene: RayScene, origin: Vec3, direction: Vec3) => {
  const { drawn, nearest } = castRay(scene, origin, direction);
  return !drawn || drawn.distance > nearest!.distance + FOLD_DEPTH;
};

/** Where a probed scene's meshes end (cells): their outer open edges are no holes. */
export interface ProbeRegion {
  maxX: number;
  maxZ: number;
  minX: number;
  minZ: number;
}

/** Step (world units) along a view ray at which it is checked to stay above the ground. */
const AIR_STEP = 0.25;
/** Depth (world units) under the ground from which a ray point counts as underground. */
const AIR_SLACK = 0.5;
/** Distance (world units) before the hit from which the ground check stops (the hit's own wall). */
const AIR_STOP = 1.5;
/** Margin (cells) inside a probe region's edge within which a back face is the region's own cut. */
const REGION_MARGIN = 0.75;

/**
 * Hole gate for chunk-limited cliff and ramp scenes (owner gate method, 2026-12-07): like showsHole, but only a hole
 * a real camera can see. A ray that runs underground before its first back face (a long probe ray's start buried in
 * a tall plateau) and a back face at the probed chunks' own outer edge are probe artefacts, not holes: the plain
 * count of showsHole over a tall ramp was almost all of them.
 */
export const showsOpenAirHole = (scene: RayScene, origin: Vec3, direction: Vec3,
  groundAt: (x: number, z: number) => number, region: ProbeRegion) => {
  const { drawn, nearest } = castRay(scene, origin, direction);
  if (!nearest || (drawn && drawn.distance <= nearest.distance + FOLD_DEPTH)) return false;
  const hitX = origin[0] + direction[0] * nearest.distance, hitZ = origin[2] + direction[2] * nearest.distance;
  if (hitX < region.minX + REGION_MARGIN || hitX > region.maxX - REGION_MARGIN) return false;
  if (hitZ < region.minZ + REGION_MARGIN || hitZ > region.maxZ - REGION_MARGIN) return false;
  for (let distance = 0; distance < nearest.distance - AIR_STOP; distance += AIR_STEP) {
    const x = origin[0] + direction[0] * distance, z = origin[2] + direction[2] * distance;
    if (origin[1] + direction[1] * distance < groundAt(x, z) - AIR_SLACK) return false;
  }
  return true;
};

/** Least upward share of a triangle's normal from which it is ground, not a steep slope. */
const STEEP_UPWARD = 0.5;

/**
 * Shard gate (owner gate method, 2026-12-07): whether the first drawn face along a view ray is a steep terrain
 * triangle (indices below `terrainTriangles`), a stretched wall slope showing beside or under the rock. Count these
 * over a cliff's area and view directions; a stretched-terrain fix must bring the count clearly down.
 */
export const showsSteepTerrain = (scene: RayScene, origin: Vec3, direction: Vec3, terrainTriangles: number) => {
  const { drawn } = castRay(scene, origin, direction);
  return drawn !== null && drawn.triangle < terrainTriangles && upwardOf(scene, drawn.triangle) < STEEP_UPWARD;
};
