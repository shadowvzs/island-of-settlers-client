import { isCliffFaceCell } from "../../shared/world/cliff-relief";
import type { WorldData } from "../../shared/world/world-data";
import { toByte } from "../color";
import { packTintByte, type RockMeshData } from "../rocks/rock-mesh";
import { getWetness, type RockTerrain } from "../rocks/rock-terrain";
import { getOverhang, getUpward, getWeathering } from "../rocks/rock-zones";
import { type CliffSkirtField, createCliffSkirtField } from "./cliff-skirt-field";
import type { SkirtRect } from "./cliff-skirt-grid";
import { sdfOcclusion, simplifyTo } from "./formation-mesh";
import type { SdfBounds } from "./sdf-field";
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
  /** Lattice cell of Minimal's calmer slab. */
  liteCell: 0.5,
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

/**
 * Per-vertex masks in the rock mesh layout: tint (block tone), no cover (the ground itself draws the lip and the foot,
 * with whatever tile is painted there now), loose soil only right at the foot (mask.b), cavity (SDF occlusion, joints,
 * undersides); extra: no crown tile, fog visibility, weathering, wetness.
 */
const bakeSkirtMasks = (field: CliffSkirtField, mesh: SdfMesh, terrain: RockTerrain) => {
  const count = mesh.position.length / 3;
  const mask = new Uint8Array(count * 4), extra = new Uint8Array(count * 4);
  for (let v = 0; v < count; v++) {
    const [x, y, z] = vertexOf(mesh.position, v);
    const n = vertexOf(mesh.normal, v);
    const upward = getUpward(n[1]);
    const gap = y - field.ground(x, z);
    const foot = 1 - smoothstep(0.3, 0.5, field.heightOnWall(x, y, z));
    const loose = foot * smoothstep(0.25, 0, gap) * 0.35;
    const occlusion = sdfOcclusion(field.distance, x, y, z, n);
    const cavity = Math.max(occlusion, field.edgeAt(x, y, z) * 0.8, getOverhang(n[1]) * 0.6);
    const moisture = terrain.moisture(x, z);
    mask.set([packTintByte(0.35 + 0.4 * field.toneAt(x, y, z), false), 0, toByte(loose),
      toByte(cavity)], v * 4);
    const weathering = getWeathering({ cavity, exposure: 0.6, moisture, upward });
    extra.set([0, toByte(terrain.visibility(x, z)), toByte(weathering),
      toByte(getWetness(terrain, x, z))], v * 4);
  }
  return { extra, mask };
};

/** Face cells of the rect and their budget weight (taller walls have more face). */
const measureFaceBudget = (world: WorldData, rect: SkirtRect) => {
  let weight = 0;
  const stride = world.cellsX + 1;
  for (let z = rect.minZ; z < rect.maxZ; z += 1) for (let x = rect.minX; x < rect.maxX; x += 1) {
    if (!isCliffFaceCell(world, z * world.cellsX + x)) continue;
    const corners = [z * stride + x, z * stride + x + 1, (z + 1) * stride + x, (z + 1) * stride + x + 1]
      .map((vertex) => world.heights[vertex]!);
    weight += clamp((Math.max(...corners) - Math.min(...corners)) / BUDGET_RISE, 0.6, 2);
  }
  return weight;
};

export interface CliffSkirtMesh {
  data: RockMeshData;
  /** Triangles before simplification (receipts and budgets). */
  meshedTriangles: number;
  rockType: CliffSkirtField["rockType"];
}

/** The skirt of the cells in `rect` (a terrain chunk), or null where no visible face wall lies. */
/** One meshed, cut and baked part of a chunk's skirt (the detailed or the lite slab). */
const meshSkirtPart = (field: CliffSkirtField, terrain: RockTerrain, rect: SkirtRect, lite: boolean) => {
  const cell = lite ? CLIFF_SKIRT_DETAIL.liteCell : CLIFF_SKIRT_DETAIL.cell;
  const meshed = meshSignedDistance(lite ? field.liteSdf : field.sdf, alignBounds(field.bounds, cell), cell, {
    // cliff faces are jointed rock in every material (crisp joints and facets, owner 2026-12-02)
    sharpen: !lite, sharpenAt: (x, y, z) => y > field.ground(x, z) + SHARP_CLEARANCE
  });
  const mesh = compactMesh(meshed, keepOwnedVisible(meshed, field, rect));
  return { ...bakeSkirtMasks(field, mesh, terrain), lock: lockJoins(mesh.position, rect), meshed, mesh };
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
  const detailed = meshSkirtPart(field, terrain, rect, false);
  const coarse = meshSkirtPart(field, terrain, rect, true);
  if (detailed.mesh.index.length === 0 || coarse.mesh.index.length === 0) return null;
  const { lock, mesh } = detailed;
  const full = simplifyTo(mesh, Math.round(budget * trianglesPerCell.full), mesh.normal, errors.full, lock);
  const far = simplifyTo({ ...mesh, index: full }, Math.round(budget * trianglesPerCell.far), mesh.normal, errors.far,
    lock);
  const lite = simplifyTo(coarse.mesh, Math.round(budget * trianglesPerCell.lite), coarse.mesh.normal, errors.lite,
    coarse.lock);
  const joined = joinParts(detailed, coarse, lite);
  const data: RockMeshData = {
    ...joined, indices: full, lodIndices: far, triangles: full.length / 3, vertexCount: joined.positions.length / 3
  };
  return { data, meshedTriangles: detailed.meshed.index.length / 3, rockType: field.rockType };
};
