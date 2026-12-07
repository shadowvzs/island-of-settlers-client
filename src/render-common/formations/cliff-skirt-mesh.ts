import { isCliffFaceCell, isRampRockCell } from "../../shared/world/cliff-relief";
import { toGroundVariantTile } from "../../shared/world/ground-variants";
import { isRampPoint, isRampSurfacePoint } from "../../shared/world/ramps";
import { MATERIAL, MATERIAL_COUNT, type WorldData } from "../../shared/world/world-data";
import { toByte } from "../color";
import { createDrawnTerrainTop } from "../rocks/drawn-terrain-top";
import { packTintByte, type RockMeshData } from "../rocks/rock-mesh";
import { getWetness, type RockTerrain } from "../rocks/rock-terrain";
import { getOverhang, getUpward, getWeathering } from "../rocks/rock-zones";
import { type CliffSkirtField, createCliffSkirtField, LIP_OFFSET, SKIRT_SINK } from "./cliff-skirt-field";
import type { SkirtRect } from "./cliff-skirt-grid";
import { sdfOcclusion, simplifyTo } from "./formation-mesh";
import type { SdfBounds, SignedDistance } from "./sdf-field";
import { clamp, smoothstep } from "./sdf-math";
import { meshSignedDistance, type SdfMesh } from "./sdf-mesher";

/**
 * The cliff wall skirt of one terrain chunk as rock-layer mesh data (terrain tiers plan v2, 3.5): the skirt field
 * meshed on a world-aligned lattice, cut to the chunk (identical vertices on both sides of a chunk join, locked
 * through simplification), parts under the ground dropped, baked masks (bare rock: the ground draws its own tiles
 * up to the lip and at the foot; a little soil at the foot, SDF occlusion, joints) and three index sets on one vertex
 * buffer: High near, High far and
 * the lite set Minimal draws (Q4: the same silhouette, coarser).
 */

/** Lattice cell and triangles per cliff-face cell (2.2 units of rise) of each index set. */
export const CLIFF_SKIRT_DETAIL = Object.freeze({
  cell: 0.25,
  errors: { far: 0.18, full: 0.05, lite: 0.18 },
  trianglesPerCell: { far: 75, full: 150, lite: 20 }
} as const);
/** Space (cells) the field is meshed in beyond the chunk, so the cut never meets the lattice's sealed shell. */
const CHUNK_OVERLAP = 1.2;
/** Facets are fitted only this far over the ground (the face; the hidden shell keeps the cheap centroids). */
const SHARP_CLEARANCE = 0.1;
/** A triangle wholly this far under the ground is never seen. */
const HIDDEN_DEPTH = 0.02;
/** Vertices this close to a chunk join keep their place in every index set (both chunks share them). */
const JOIN_LOCK = 0.45;
/** Rise (height units) of the reference wall the per-cell budgets are set for. */
const BUDGET_RISE = 2.2;

const vertexOf = (positions: Float32Array, vertex: number) =>
  [positions[vertex * 3]!, positions[vertex * 3 + 1]!, positions[vertex * 3 + 2]!] as const;

/**
 * Bounds on the world lattice (multiples of four cells, the mesher's coarse block): chunks agree where they overlap.
 */
const alignBounds = (bounds: SdfBounds, cell: number): SdfBounds => {
  const block = cell * 4;
  const down = (value: number) => Math.floor(value / block) * block;
  const up = (value: number) => Math.ceil(value / block) * block;
  return {
    max: [up(bounds.max[0]), up(bounds.max[1]), up(bounds.max[2])],
    min: [down(bounds.min[0]), down(bounds.min[1]), down(bounds.min[2])]
  };
};

/** Triangles this chunk owns (centroid inside the rect) that rise above the ground somewhere. */
const keepOwnedVisible = (mesh: SdfMesh, field: CliffSkirtField, rect: SkirtRect) => {
  const kept: number[] = [];
  const { index, position } = mesh;
  for (let triangle = 0; triangle < index.length; triangle += 3) {
    const corners = [index[triangle]!, index[triangle + 1]!, index[triangle + 2]!];
    const points = corners.map((vertex) => vertexOf(position, vertex));
    const cx = (points[0]![0] + points[1]![0] + points[2]![0]) / 3;
    const cz = (points[0]![2] + points[1]![2] + points[2]![2]) / 3;
    if (cx < rect.minX || cx >= rect.maxX || cz < rect.minZ || cz >= rect.maxZ) continue;
    const hidden = points.every(([x, y, z]) => y < field.ground(x, z) - HIDDEN_DEPTH);
    if (!hidden) kept.push(...corners);
  }
  return kept;
};

/** The kept triangles with only their own vertices (a compact buffer). */
const compactMesh = (mesh: SdfMesh, kept: readonly number[]): SdfMesh => {
  const remap = new Map<number, number>();
  const index = new Uint32Array(kept.length);
  kept.forEach((vertex, slot) => {
    let next = remap.get(vertex);
    if (next === undefined) {
      next = remap.size;
      remap.set(vertex, next);
    }
    index[slot] = next;
  });
  const position = new Float32Array(remap.size * 3), normal = new Float32Array(remap.size * 3);
  remap.forEach((next, vertex) => {
    position.set(mesh.position.subarray(vertex * 3, vertex * 3 + 3), next * 3);
    normal.set(mesh.normal.subarray(vertex * 3, vertex * 3 + 3), next * 3);
  });
  return { evaluations: mesh.evaluations, index, normal, position };
};

/** Vertices near a chunk join (locked so both chunks keep the identical seam). */
const lockJoins = (position: Float32Array, rect: SkirtRect) => {
  const lock = new Uint8Array(position.length / 3);
  for (let vertex = 0; vertex < lock.length; vertex += 1) {
    const x = position[vertex * 3]!, z = position[vertex * 3 + 2]!;
    const nearest = Math.min(Math.abs(x - rect.minX), Math.abs(x - rect.maxX), Math.abs(z - rect.minZ),
      Math.abs(z - rect.maxZ));
    lock[vertex] = nearest < JOIN_LOCK ? 1 : 0;
  }
  return lock;
};

/** Offsets (cells) from a vertex to the centres of the four cells around it. */
const CELLS_AROUND = [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]] as const;
/** Reach (vertices) searched around a point for a crown tile off a ramp's surface. */
const CROWN_SEARCH = 2;

type GroundLayerWorld = Pick<WorldData,
  "cellsX" | "cellsZ" | "cliffWall" | "groundVariants" | "heights" | "rampCell" | "splat">;

/** Whether a vertex is a corner of a ramp's surface (painted with the ramp's tile). */
const isRampSurfaceCorner = (world: GroundLayerWorld, vertexX: number, vertexZ: number) =>
  CELLS_AROUND.some(([dx, dz]) => isRampSurfacePoint(world, vertexX + dx, vertexZ + dz));

/** Whether ramp-made rock lies within CROWN_SEARCH cells of a vertex (its blunt end's rounding reaches past it). */
const isBesideRampRock = (world: GroundLayerWorld, vertexX: number, vertexZ: number) => {
  const lastX = Math.min(world.cellsX - 1, vertexX + CROWN_SEARCH - 1);
  const lastZ = Math.min(world.cellsZ - 1, vertexZ + CROWN_SEARCH - 1);
  for (let cellZ = Math.max(0, vertexZ - CROWN_SEARCH); cellZ <= lastZ; cellZ += 1) {
    for (let cellX = Math.max(0, vertexX - CROWN_SEARCH); cellX <= lastX; cellX += 1) {
      if (isRampRockCell(world, cellZ * world.cellsX + cellX)) return true;
    }
  }
  return false;
};

/**
 * The vertex whose tile crowns the rock at a point: the nearest, or beside a ramp the nearest one off its surface
 * (a wall's end keeps its own top's tile instead of a stepped patch of the ramp's tile; ramp-made rock takes the
 * ramp's).
 */
const pickCrownVertex = (world: GroundLayerWorld, x: number, z: number) => {
  const vertexX = Math.round(clamp(x, 0, world.cellsX)), vertexZ = Math.round(clamp(z, 0, world.cellsZ));
  const stride = world.cellsX + 1;
  if (!world.rampCell || !isRampSurfaceCorner(world, vertexX, vertexZ)) return vertexZ * stride + vertexX;
  // ramp-made rock is crowned by the ramp's ground (ramp-paint.ts paints its top)
  if (isBesideRampRock(world, vertexX, vertexZ)) return vertexZ * stride + vertexX;
  let picked = vertexZ * stride + vertexX, nearest = Infinity;
  for (let nextZ = vertexZ - CROWN_SEARCH; nextZ <= vertexZ + CROWN_SEARCH; nextZ += 1) {
    for (let nextX = vertexX - CROWN_SEARCH; nextX <= vertexX + CROWN_SEARCH; nextX += 1) {
      const outside = nextX < 0 || nextZ < 0 || nextX > world.cellsX || nextZ > world.cellsZ;
      if (outside || isRampSurfaceCorner(world, nextX, nextZ)) continue;
      const distance = Math.hypot(nextX - x, nextZ - z);
      if (distance >= nearest) continue;
      nearest = distance;
      picked = nextZ * stride + nextX;
    }
  }
  return picked;
};

/**
 * Ground texture layer (the crown tile array: splat materials, then the painted variants) that dominates at a point;
 * -1 where that is rock (bare rock).
 */
const createGroundLayerSampler = (world: GroundLayerWorld) =>
  (x: number, z: number) => {
    const vertex = pickCrownVertex(world, x, z);
    let layer = 0, weight = -1;
    for (let material = 0; material < MATERIAL_COUNT; material += 1) {
      const value = world.splat[vertex * MATERIAL_COUNT + material]!;
      if (value > weight) { layer = material; weight = value; }
    }
    const variants = world.groundVariants;
    const count = variants ? variants.length / ((world.cellsX + 1) * (world.cellsZ + 1)) : 0;
    for (let variant = 0; variant < count; variant += 1) {
      const value = variants![vertex * count + variant]!;
      if (value > weight) { layer = toGroundVariantTile(variant); weight = value; }
    }
    return layer === MATERIAL.rock ? -1 : layer;
  };

type GroundLayerAt = ReturnType<typeof createGroundLayerSampler>;

/**
 * Baked occlusion of the skirt: short probes (a seam or overhang shades its own recess softly, not a wide band down
 * the face).
 */
const SKIRT_OCCLUSION = Object.freeze({ gain: 1.4, probe: 0.1 });
/**
 * Cavity (shade, weathering) of the rounded shoulder: its top tile (one plain tile lookup, no turf shading) settles to
 * the terrain's turf instead of a lighter band along the lip.
 */
const SHOULDER_SHADE = 0.6;
/**
 * Minimal's shoulder: shaded deeper, so its one-lookup top tile settles to the terrain's turf (no lighter rim) and the
 * bare bend reads as a crisp dark lip.
 */
const LITE_SHOULDER_SHADE = 0.85;
/** Cavity shade of a wall's foot (both sets) and the heights over the ground (world units) over which it fades. */
const FOOT_SHADE = Object.freeze({ amount: 0.65, height: [0.1, 0.8] as const });
/**
 * The lip's roll-over under the top tile: shaded earth where the turf turns down into the rock (a bare pale roll read
 * as a light line around the top from behind). Soil share (mask.b), cavity, and the depth (world units) it fades over.
 */
const LIP_ROLL = Object.freeze({ depth: [0.1, 0.3] as const, shade: 0.5, soil: 0.75 });

/** 1 on the lip's rounded roll (near the top, turned off the vertical-up) .. 0 on the level top and down the face. */
const getLipRoll = (depthUnderTop: number, normalY: number) =>
  (1 - smoothstep(LIP_ROLL.depth[0], LIP_ROLL.depth[1], depthUnderTop)) * (1 - smoothstep(0.55, 0.85, normalY));

/** Depth (world units) under the top over which the rounded shoulder keeps the top tile, thinning into rock. */
const SHOULDER_TILE_DEPTH: readonly [number, number] = [0.04, 0.16];

/**
 * Per-vertex masks in the rock mesh layout: tint (block tone); cover (mask.g) only on the rounded shoulder under the
 * top, with the top tile actually painted there (extra.r), so the top rolls over the edge and thins into weathered
 * rock (the shader fades it by the upward factor and breaks its edge with noise); loose soil only right at the foot
 * (mask.b); cavity (SDF occlusion, joints, undersides); extra: fog visibility, weathering, wetness.
 */
const bakeSkirtMasks = (field: CliffSkirtField, mesh: SdfMesh, terrain: RockTerrain, layerAt: GroundLayerAt,
  lite: boolean) => {
  const count = mesh.position.length / 3;
  const mask = new Uint8Array(count * 4), extra = new Uint8Array(count * 4);
  for (let v = 0; v < count; v++) {
    const [x, y, z] = vertexOf(mesh.position, v);
    const n = vertexOf(mesh.normal, v);
    const upward = getUpward(n[1]);
    const gap = y - field.ground(x, z);
    const foot = 1 - smoothstep(0.3, 0.5, field.heightOnWall(x, y, z));
    const shoulder = 1 - smoothstep(SHOULDER_TILE_DEPTH[0], SHOULDER_TILE_DEPTH[1], field.depthUnderTop(x, y, z));
    const roll = getLipRoll(field.depthUnderTop(x, y, z), n[1]);
    const loose = Math.max(foot * smoothstep(0.25, 0, gap) * 0.35, roll * LIP_ROLL.soil);
    const occlusion = sdfOcclusion(field.distance, x, y, z, n, SKIRT_OCCLUSION.probe, SKIRT_OCCLUSION.gain);
    // the shoulder is weathered (matte, a little shaded), never a glossy white rim
    const shoulderShade = shoulder * (lite ? LITE_SHOULDER_SHADE : SHOULDER_SHADE);
    // the foot is grounded: a little darker where it meets the ground (never a bright rim over the floor)
    const footShade = FOOT_SHADE.amount * (1 - smoothstep(FOOT_SHADE.height[0], FOOT_SHADE.height[1], gap));
    const cavity = Math.max(occlusion, field.edgeAt(x, y, z) * 0.8, getOverhang(n[1]) * 0.6, shoulderShade,
      roll * LIP_ROLL.shade, footShade);
    const moisture = terrain.moisture(x, z);
    // the top tile runs over the shoulder to the lip (bare, it reads as a rock ring around the top from above)
    mask.set([packTintByte(0.35 + 0.4 * field.toneAt(x, y, z), false), toByte(shoulder * upward), toByte(loose),
      toByte(cavity)], v * 4);
    const weathering = getWeathering({ cavity, exposure: 0.6, moisture, upward });
    extra.set([layerAt(...field.topPoint(x, z)) + 1, toByte(terrain.visibility(x, z)), toByte(weathering),
      toByte(getWetness(terrain, x, z))], v * 4);
  }
  return { extra, mask };
};

/** Face cells of the rect and their budget weight (taller walls have more face). */
const measureRectBudget = (world: WorldData, rect: SkirtRect) => {
  let weight = 0;
  const stride = world.cellsX + 1;
  const minX = Math.max(0, rect.minX), maxX = Math.min(world.cellsX, rect.maxX);
  const minZ = Math.max(0, rect.minZ), maxZ = Math.min(world.cellsZ, rect.maxZ);
  for (let z = minZ; z < maxZ; z += 1) for (let x = minX; x < maxX; x += 1) {
    if (!isCliffFaceCell(world, z * world.cellsX + x)) continue;
    const corners = [z * stride + x, z * stride + x + 1, (z + 1) * stride + x, (z + 1) * stride + x + 1]
      .map((vertex) => world.heights[vertex]!);
    // up to 4 levels linear, then by the square root (a 70-unit wall keeps its triangles near square, in budget)
    const rise = (Math.max(...corners) - Math.min(...corners)) / BUDGET_RISE;
    weight += Math.max(clamp(rise, 0.6, 2), Math.sqrt(rise));
  }
  return weight;
};

/** Cells past its face cells a wall's rock reaches at most (cliff-skirt-field.ts BAND_LIMIT). */
const FACE_SPILL = 3;

/**
 * The rect's face budget; a rect without face cells takes its neighbours' within FACE_SPILL: their rock may reach into
 * it across the chunk join (a wall ending on a chunk's border), and its own chunk must mesh that part (no open edge,
 * no culled terrain left uncovered).
 */
const measureFaceBudget = (world: WorldData, rect: SkirtRect) => {
  const weight = measureRectBudget(world, rect);
  if (weight > 0) return weight;
  return measureRectBudget(world, {
    maxX: rect.maxX + FACE_SPILL, maxZ: rect.maxZ + FACE_SPILL,
    minX: rect.minX - FACE_SPILL, minZ: rect.minZ - FACE_SPILL
  });
};

export interface CliffSkirtMesh {
  data: RockMeshData;
  /** Triangles before simplification (receipts and budgets). */
  meshedTriangles: number;
  rockType: CliffSkirtField["rockType"];
}

/** Depth under the top (world units) within which the slab's lip is meshed smooth (not feature-fitted). */
const LIP_UNFITTED = 0.25;
/**
 * Lip step (world units) from which a tier corner is meshed smooth: the slab's top steps up there within a lattice
 * cell, where fitted vertices fold over (a hole through the corner).
 */
const CORNER_UNFITTED = 1;
/** Depth under the top (world units) within which the slab's rim vertices are locked. */
const RIM_LOCK_DEPTH = 0.2;

/** Width (cells) inside the lip over which the slab's rim is locked (the level top farther in is a plane). */
const RIM_LOCK_REACH = 0.35;

/** Whether a point lies on the slab's rim: near the top level, at the lip (where the drawn top's edge row meets it). */
const isOnRim = (field: CliffSkirtField, x: number, y: number, z: number) =>
  field.depthUnderTop(x, y, z) < RIM_LOCK_DEPTH && field.breakDistance(x, z) > LIP_OFFSET - RIM_LOCK_REACH;

/** Locks the vertices of the slab's rim (simplification keeps the edge at the top level). */
const lockRim = (lock: Uint8Array, position: Float32Array, field: CliffSkirtField) => {
  for (let vertex = 0; vertex < lock.length; vertex += 1) {
    if (isOnRim(field, ...vertexOf(position, vertex))) lock[vertex] = 1;
  }
};

/** Least upward share of a skirt vertex's normal that makes it part of a top (rock under the turf). */
const TOP_FACING = 0.5;
/** Height (world units) over the drawn top within which an up-facing skirt vertex is pressed under it. */
const TOP_CLAMP_REACH = 0.5;

type DrawnTop = ReturnType<typeof createDrawnTerrainTop>;

/**
 * Presses the slab's up-facing vertices over a top under the drawn terrain there (its own render triangles, less the
 * sink): terrain wins on tops, no rock pokes through the turf and no back face shows past it. Faces and the upper
 * walls standing on a ledge keep their shape (they do not face up, or stand far over the ledge).
 */
const pressUnderDrawnTop = (mesh: SdfMesh, field: CliffSkirtField, drawnTop: DrawnTop) => {
  const { normal, position } = mesh;
  for (let vertex = 0; vertex < position.length / 3; vertex += 1) {
    const x = position[vertex * 3]!, y = position[vertex * 3 + 1]!, z = position[vertex * 3 + 2]!;
    if (normal[vertex * 3 + 1]! < TOP_FACING || field.breakDistance(x, z) >= 0) continue;
    const top = drawnTop(x, z);
    if (top === undefined || y <= top - SKIRT_SINK || y > top + TOP_CLAMP_REACH) continue;
    position[vertex * 3 + 1] = top - SKIRT_SINK;
  }
};

/**
 * Locks the lite slab's vertices over a ramp's cells (its surface and shoulders): the wall's blunt end block there
 * stands only a little over the shoulder's lowered ground, a wedge Minimal's coarse simplification would fold over
 * (a back face showing past the end).
 */
const lockRampEnds = (lock: Uint8Array, position: Float32Array, world: WorldData) => {
  if (!world.rampCell) return;
  for (let vertex = 0; vertex < lock.length; vertex += 1) {
    if (isRampPoint(world, position[vertex * 3]!, position[vertex * 3 + 2]!)) lock[vertex] = 1;
  }
};

/**
 * Locks the detailed slab's up-facing vertices over a ramp's cells (the rock top under its shoulders): High's
 * simplification runs over the whole chunk, so without them a change anywhere in it re-cuts the top there, and a
 * stretched triangle carries the meadow's layer across the shoulder's soil.
 */
const lockRampTops = (lock: Uint8Array, mesh: SdfMesh, world: WorldData) => {
  if (!world.rampCell) return;
  const { normal, position } = mesh;
  for (let vertex = 0; vertex < lock.length; vertex += 1) {
    if (normal[vertex * 3 + 1]! < TOP_FACING) continue;
    if (isRampPoint(world, position[vertex * 3]!, position[vertex * 3 + 2]!)) lock[vertex] = 1;
  }
};

/** One meshed, cut and baked part of a chunk's skirt (the detailed or the lite slab). */
const meshSkirtPart = (field: CliffSkirtField, terrain: RockTerrain, rect: SkirtRect, lite: boolean,
  layerAt: GroundLayerAt, drawnTop: DrawnTop) => {
  const { cell } = CLIFF_SKIRT_DETAIL;
  // cliff faces are jointed rock in every material (crisp joints and facets, owner 2026-12-02); the lip is not fitted:
  // its thin rounding lies under a lattice cell, where a fitted edge zigzags into teeth along the top
  const sharpenAt = lite ? () => false
    : (x: number, y: number, z: number) => y > field.ground(x, z) + SHARP_CLEARANCE &&
      field.depthUnderTop(x, y, z) > LIP_UNFITTED && field.lipStep(x, z) < CORNER_UNFITTED;
  const meshed = meshSignedDistance(lite ? field.liteSdf : field.sdf, alignBounds(field.bounds, cell), cell, {
    sharpen: true, sharpenAt
  });
  const mesh = compactMesh(meshed, keepOwnedVisible(meshed, field, rect));
  pressUnderDrawnTop(mesh, field, drawnTop);
  const lock = lockJoins(mesh.position, rect);
  // the rim stays exact (simplification may not lift the level top through the drawn top or notch the lip)
  lockRim(lock, mesh.position, field);
  return { ...bakeSkirtMasks(field, mesh, terrain, layerAt, lite), lock, meshed, mesh };
};

/** How strongly (cosine) a folded triangle faces against each of its vertex normals. */
const FOLD_COSINE = -0.5;

/** Field distance within which a triangle's centre lies on the surface (one spanning a thin spur does not). */
const ON_SURFACE = 0.01;
/** Step (world units) of the central differences of the field's gradient at a triangle. */
const GRADIENT_STEP = 0.05;

/** The facing of a triangle (unnormalised cross product of its edges). */
const getFacing = (mesh: SdfMesh, a: number, b: number, c: number) => {
  const [ax, ay, az] = vertexOf(mesh.position, a), [bx, by, bz] = vertexOf(mesh.position, b);
  const [cx, cy, cz] = vertexOf(mesh.position, c);
  const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx] as const;
};

/** Whether a triangle faces against all three of its vertex normals (the field's gradient at its corners). */
const facesAgainstNormals = (mesh: SdfMesh, facing: readonly number[], corners: readonly number[]) => {
  const length = Math.hypot(facing[0]!, facing[1]!, facing[2]!);
  if (length === 0) return false;
  return corners.every(vertex => (facing[0]! * mesh.normal[vertex * 3]! + facing[1]! * mesh.normal[vertex * 3 + 1]! +
    facing[2]! * mesh.normal[vertex * 3 + 2]!) / length < FOLD_COSINE);
};

/**
 * Whether a triangle faces against the field's gradient at its centre too: in a thin spur both sides' surfaces lie
 * within a corner's reach, so its vertex normals may point through the rock while the triangle faces out correctly.
 */
const facesAgainstField = (mesh: SdfMesh, sdf: SignedDistance, facing: readonly number[],
  corners: readonly number[]) => {
  const centre = [0, 1, 2].map(axis =>
    corners.reduce((sum, vertex) => sum + mesh.position[vertex * 3 + axis]!, 0) / 3) as [number, number, number];
  const [x, y, z] = centre, h = GRADIENT_STEP;
  if (Math.abs(sdf(x, y, z)) > ON_SURFACE) return false;
  const gradient = [sdf(x + h, y, z) - sdf(x - h, y, z), sdf(x, y + h, z) - sdf(x, y - h, z),
    sdf(x, y, z + h) - sdf(x, y, z - h)];
  return facing[0]! * gradient[0]! + facing[1]! * gradient[1]! + facing[2]! * gradient[2]! < 0;
};

/** The unit facing of every triangle of an index set (three numbers each; zero for a degenerate one). */
const getFacings = (mesh: SdfMesh, index: Uint32Array) => {
  const facings = new Float64Array(index.length);
  for (let triangle = 0; triangle < index.length; triangle += 3) {
    const facing = getFacing(mesh, index[triangle]!, index[triangle + 1]!, index[triangle + 2]!);
    const length = Math.hypot(facing[0], facing[1], facing[2]) || 1;
    for (let axis = 0; axis < 3; axis += 1) facings[triangle + axis] = facing[axis]! / length;
  }
  return facings;
};

/** The triangles (first index of each) beside every edge of an index set, keyed by its two vertices. */
const getEdgeTriangles = (index: Uint32Array, vertexCount: number) => {
  const edges = new Map<number, number[]>();
  for (let triangle = 0; triangle < index.length; triangle += 3) {
    for (let corner = 0; corner < 3; corner += 1) {
      const key = edgeKey(index[triangle + corner]!, index[triangle + (corner + 1) % 3]!, vertexCount);
      const beside = edges.get(key);
      if (beside) beside.push(triangle);
      else edges.set(key, [triangle]);
    }
  }
  return edges;
};

const edgeKey = (first: number, second: number, vertexCount: number) =>
  Math.min(first, second) * vertexCount + Math.max(first, second);

/**
 * The least and the most a triangle agrees (cosine of the facings) with the triangles across its three edges, or
 * null at an open edge: against all of them it is a sliver folded over inside a wrinkle of the face, whose corners'
 * normals may lean with it; with all of them it lies in the face, however its corners' normals lean.
 */
const getNeighbourAgreement = (index: Uint32Array, triangle: number, facings: Float64Array,
  edges: Map<number, number[]>, vertexCount: number) => {
  let least = 1, most = -1;
  for (let corner = 0; corner < 3; corner += 1) {
    const key = edgeKey(index[triangle + corner]!, index[triangle + (corner + 1) % 3]!, vertexCount);
    const neighbour = edges.get(key)?.find(beside => beside !== triangle);
    if (neighbour === undefined) return null;
    const agreement = facings[triangle]! * facings[neighbour]! + facings[triangle + 1]! * facings[neighbour + 1]! +
      facings[triangle + 2]! * facings[neighbour + 2]!;
    least = Math.min(least, agreement);
    most = Math.max(most, agreement);
  }
  return { least, most };
};

/** Whether a triangle is folded over: against all its neighbours, or (unless with all of them) against the field. */
const isFolded = (mesh: SdfMesh, sdf: SignedDistance, corners: readonly number[],
  agreement: ReturnType<typeof getNeighbourAgreement>) => {
  if (agreement && agreement.most < FOLD_COSINE) return true;
  if (agreement && agreement.least > -FOLD_COSINE) return false;
  const facing = getFacing(mesh, corners[0]!, corners[1]!, corners[2]!);
  return facesAgainstNormals(mesh, facing, corners) && facesAgainstField(mesh, sdf, facing, corners);
};

/**
 * The index set with triangles turned inside out faced outward again: a simplifier collapse or a feature fit in a
 * tight joint can fold a triangle over, which back-face culling would show as a hole through the face (dropping it
 * opened the same hole: its edges are shared with no other triangle). A triangle turns when it faces against all its
 * neighbours, or (unless it faces with all of them) when its centre lies on the surface and it faces against its
 * vertex normals and the field's gradient there alike (never a correct face of a thin spur or a crease, whose corners'
 * normals may point through the rock).
 */
const turnFolds = (mesh: SdfMesh, index: Uint32Array, sdf: SignedDistance) => {
  const vertexCount = mesh.position.length / 3;
  const facings = getFacings(mesh, index), edges = getEdgeTriangles(index, vertexCount);
  let turned: Uint32Array | null = null;
  for (let triangle = 0; triangle < index.length; triangle += 3) {
    const corners = [index[triangle]!, index[triangle + 1]!, index[triangle + 2]!];
    const agreement = getNeighbourAgreement(index, triangle, facings, edges, vertexCount);
    const folded = isFolded(mesh, sdf, corners, agreement);
    if (!folded) continue;
    turned ??= index.slice();
    turned[triangle + 1] = index[triangle + 2]!;
    turned[triangle + 2] = index[triangle + 1]!;
  }
  return turned ?? index;
};

/** The lite part's vertices appended after the detailed ones (one buffer; its indices shifted). */
const joinParts = (detailed: ReturnType<typeof meshSkirtPart>, lite: ReturnType<typeof meshSkirtPart>,
  liteIndex: Uint32Array) => {
  const join = <T extends Float32Array | Uint8Array>(first: T, second: T): T => {
    const joined = new (first.constructor as new (length: number) => T)(first.length + second.length);
    joined.set(first);
    joined.set(second, first.length);
    return joined;
  };
  const offset = detailed.mesh.position.length / 3;
  return {
    extra: join(detailed.extra, lite.extra), liteIndices: liteIndex.map(vertex => vertex + offset),
    mask: join(detailed.mask, lite.mask), normals: join(detailed.mesh.normal, lite.mesh.normal),
    positions: join(detailed.mesh.position, lite.mesh.position)
  };
};

/**
 * The skirt of the cells in `rect` (a terrain chunk), or null where no visible face wall lies: the detailed slab with
 * its High near and far sets, and a calmer slab meshed coarser for Minimal (the same silhouette; plan Q4).
 */
export const buildCliffSkirtMesh = (world: WorldData, terrain: RockTerrain, rect: SkirtRect)
  : CliffSkirtMesh | null => {
  const budget = measureFaceBudget(world, rect);
  if (budget === 0) return null;
  const field = createCliffSkirtField(world, { overlap: CHUNK_OVERLAP, rect });
  if (!field) return null;
  const { errors, trianglesPerCell } = CLIFF_SKIRT_DETAIL;
  const layerAt = createGroundLayerSampler(world), drawnTop = createDrawnTerrainTop(world, rect, field);
  const detailed = meshSkirtPart(field, terrain, rect, false, layerAt, drawnTop);
  const coarse = meshSkirtPart(field, terrain, rect, true, layerAt, drawnTop);
  lockRampEnds(coarse.lock, coarse.mesh.position, world);
  lockRampTops(detailed.lock, detailed.mesh, world);
  if (detailed.mesh.index.length === 0 || coarse.mesh.index.length === 0) return null;
  const { lock, mesh } = detailed;
  // even triangles: a sliver folded over on the level top would show as a pinhole
  const simplified = simplifyTo(mesh, Math.round(budget * trianglesPerCell.full), mesh.normal, errors.full, lock, true);
  const full = turnFolds(mesh, simplified, field.sdf);
  const far = turnFolds(mesh, simplifyTo({ ...mesh, index: simplified }, Math.round(budget * trianglesPerCell.far),
    mesh.normal, errors.far, lock, true), field.sdf);
  const lite = turnFolds(coarse.mesh, simplifyTo(coarse.mesh, Math.round(budget * trianglesPerCell.lite),
    coarse.mesh.normal, errors.lite, coarse.lock, true), field.liteSdf);
  const joined = joinParts(detailed, coarse, lite);
  const data: RockMeshData = {
    ...joined, indices: full, lodIndices: far, triangles: full.length / 3, vertexCount: joined.positions.length / 3
  };
  return { data, meshedTriangles: detailed.meshed.index.length / 3, rockType: field.rockType };
};
