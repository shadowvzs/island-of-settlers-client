import { isCliffFaceCell } from "../../shared/world/cliff-relief";
import { toGroundVariantTile } from "../../shared/world/ground-variants";
import { MATERIAL, MATERIAL_COUNT, type WorldData } from "../../shared/world/world-data";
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
 * through simplification), parts under the ground dropped, baked masks (ground tile on the lip and at the foot, a
 * little soil at the foot, SDF occlusion, joints) and three index sets on one vertex buffer: High near, High far and
 * the lite set Minimal draws (Q4: the same silhouette, coarser).
 */

/** Lattice cell and triangles per cliff-face cell (2.2 units of rise) of each index set. */
export const CLIFF_SKIRT_DETAIL = Object.freeze({
  cell: 0.25,
  errors: { far: 0.2, full: 0.03, lite: 0.3 },
  trianglesPerCell: { far: 44, full: 150, lite: 20 }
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
 * Ground texture layer (the crown tile array: splat materials, then the painted variants) that dominates at a
 * point: the skirt's lip and foot carry the ground actually painted there. -1 where that is rock (bare rock).
 */
export const createGroundLayerSampler = (world: Pick<WorldData, "cellsX" | "cellsZ" | "groundVariants" | "splat">) =>
  (x: number, z: number) => {
    const vertex = Math.round(clamp(z, 0, world.cellsZ)) * (world.cellsX + 1) + Math.round(clamp(x, 0, world.cellsX));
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
 * Per-vertex masks in the rock mesh layout: tint (block tone), cover (mask.g: the ground tile on top-facing lip and
 * foot surfaces), loose soil only right at the foot (mask.b), cavity (SDF occlusion, joints, undersides); extra:
 * ground layer + 1, fog visibility, weathering, wetness.
 */
const bakeSkirtMasks = (field: CliffSkirtField, mesh: SdfMesh, terrain: RockTerrain, layerAt: GroundLayerAt) => {
  const count = mesh.position.length / 3;
  const mask = new Uint8Array(count * 4), extra = new Uint8Array(count * 4);
  for (let v = 0; v < count; v++) {
    const [x, y, z] = vertexOf(mesh.position, v);
    const n = vertexOf(mesh.normal, v);
    const upward = getUpward(n[1]);
    const gap = y - field.ground(x, z);
    const lip = smoothstep(0.7, 0.92, field.heightOnWall(x, y, z));
    // the ground tile only on surfaces facing well up (it is projected from above: no smear down the lip)
    const cover = smoothstep(0.72, 0.9, n[1]) * Math.max(smoothstep(0.45, 0.02, gap), lip);
    const loose = (1 - lip) * smoothstep(0.3, 0, gap) * 0.45;
    const occlusion = sdfOcclusion(field.distance, x, y, z, n);
    const cavity = Math.max(occlusion, field.edgeAt(x, y, z) * 0.8, getOverhang(n[1]) * 0.6);
    const moisture = terrain.moisture(x, z);
    mask.set([packTintByte(0.35 + 0.4 * field.toneAt(x, y, z), false), toByte(cover), toByte(loose),
      toByte(cavity)], v * 4);
    const weathering = getWeathering({ cavity, exposure: 0.6, moisture, upward });
    extra.set([layerAt(...field.tilePoint(x, y, z)) + 1, toByte(terrain.visibility(x, z)), toByte(weathering),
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
export const buildCliffSkirtMesh = (world: WorldData, terrain: RockTerrain, rect: SkirtRect,
  layerAt: GroundLayerAt = createGroundLayerSampler(world)): CliffSkirtMesh | null => {
  const budget = measureFaceBudget(world, rect);
  if (budget === 0) return null;
  const field = createCliffSkirtField(world, { overlap: CHUNK_OVERLAP, rect });
  if (!field) return null;
  const { cell, errors, trianglesPerCell } = CLIFF_SKIRT_DETAIL;
  const meshed = meshSignedDistance(field.sdf, alignBounds(field.bounds, cell), cell, {
    sharpen: field.sharp, sharpenAt: (x, y, z) => y > field.ground(x, z) + SHARP_CLEARANCE
  });
  const mesh = compactMesh(meshed, keepOwnedVisible(meshed, field, rect));
  if (mesh.index.length === 0) return null;
  const { extra, mask } = bakeSkirtMasks(field, mesh, terrain, layerAt);
  const lock = lockJoins(mesh.position, rect);
  const full = simplifyTo(mesh, Math.round(budget * trianglesPerCell.full), mesh.normal, errors.full, lock);
  const far = simplifyTo({ ...mesh, index: full }, Math.round(budget * trianglesPerCell.far), mesh.normal, errors.far,
    lock);
  const lite = simplifyTo({ ...mesh, index: far }, Math.round(budget * trianglesPerCell.lite), mesh.normal,
    errors.lite, lock);
  const data: RockMeshData = {
    extra, indices: full, liteIndices: lite, lodIndices: far, mask, normals: mesh.normal, positions: mesh.position,
    triangles: full.length / 3, vertexCount: mesh.position.length / 3
  };
  return { data, meshedTriangles: meshed.index.length / 3, rockType: field.rockType };
};
