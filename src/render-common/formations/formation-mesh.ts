import { MeshoptSimplifier, type SimplifierFlags } from "meshoptimizer";

import rockMaterials from "../../../assets/textures/rocks/rock-materials.json";
import { crownTileLayer, type FormationParams, hasCrownTile } from "../../shared/world/rock-formations";
import { toByte } from "../color";
import { packTintByte, type RockMeshData } from "../rocks/rock-mesh";
import { getWetness, type RockTerrain } from "../rocks/rock-terrain";
import { getLooseCover, getOverhang, getUpward, getWeathering } from "../rocks/rock-zones";
import type { FormationSolid } from "./column-recipe";
import { createFormationSolid } from "./formation-recipes";
import type { SignedDistance } from "./sdf-field";
import { clamp, smoothstep } from "./sdf-math";
import { meshSignedDistance, type SdfMesh } from "./sdf-mesher";

/**
 * A formation as rock-layer mesh data (plan v2, sections 4 and 6): the SDF solid meshed in a worker, baked
 * per-vertex masks in the rock mesh layout (tint, moss/grass cover, loose soil at the foot, cavity from real
 * SDF occlusion, weathering, wetness) and a far level of detail on the same vertex buffer, so it renders through
 * the existing rock material on every preset and renderer (WebGL + the WebGPU TSL twin).
 */

export interface FormationDetail {
  /** Lattice cell (world units): finer cells keep joints and facets. */
  cell: number;
  /** Triangle targets of the full and far index sets. */
  coarseTriangles: number;
  fullTriangles: number;
}

/** High keeps close-up detail; Minimal meshes coarser and simplifies harder (phones, plan 3.5 budgets). */
export const FORMATION_DETAIL = {
  high: { cell: 0.2, coarseTriangles: 2500, fullTriangles: 9000 },
  minimal: { cell: 0.35, coarseTriangles: 700, fullTriangles: 2500 }
} as const satisfies Record<string, FormationDetail>;

/**
 * meshoptimizer's WASM: workers await this before rock builds (world-worker PRELOADS) so formation meshes always
 * get their LODs; a main-thread build before it resolves keeps the unsimplified mesh (editor fallback).
 */
export const formationMeshReady = MeshoptSimplifier.ready;
let simplifierReady = false;
void formationMeshReady.then(() => {
  simplifierReady = true;
});

/** Largest simplification error (world units): close views keep 5 cm, the far set may move 30 cm. */
const FULL_ERROR = 0.05;
const FAR_ERROR = 0.3;

/** Sharp facets for jointed rock, rounded weathering for sandstone (plan 2.2), per material manifest. */
const isSharpRock = (params: FormationParams) =>
  rockMaterials.materials.find((material) => material.id === params.rockType)?.sharp ?? true;

/**
 * SDF ambient occlusion along the normal (baked: free at runtime, real crevice shading). Short probes, as on the
 * wall skirt: a joint or overhang shades its own recess softly instead of a dark band down the face (a 0.3 probe
 * filled every joint groove the lattice resolves as pits with black).
 */
export const sdfOcclusion = (sdf: SignedDistance, x: number, y: number, z: number, n: readonly number[],
  probe = 0.1, gain = 1.4) => {
  let occlusion = 0;
  let weight = 1;
  for (let step = 1; step <= 5; step++) {
    const h = probe * step;
    occlusion += weight * Math.max(0, h - sdf(x + n[0]! * h, y + n[1]! * h, z + n[2]! * h));
    weight *= 0.6;
  }
  return clamp(occlusion * gain, 0, 1);
};

/**
 * extra.r of formation vertices: the crown tile's ground texture layer + 1 (0 = rocky crown); the photo shader
 * lays that tile where the cover mask (mask.g) is set.
 */
const bakeMasks = (solid: FormationSolid, mesh: SdfMesh, terrain: RockTerrain, crownLayer: number) => {
  const count = mesh.position.length / 3;
  const mask = new Uint8Array(count * 4);
  const extra = new Uint8Array(count * 4);
  for (let v = 0; v < count; v++) {
    const x = mesh.position[v * 3]!, y = mesh.position[v * 3 + 1]!, z = mesh.position[v * 3 + 2]!;
    const n = [mesh.normal[v * 3]!, mesh.normal[v * 3 + 1]!, mesh.normal[v * 3 + 2]!] as const;
    const upward = getUpward(n[1]);
    const occlusion = sdfOcclusion(solid.sdf, x, y, z, n);
    const contact = smoothstep(0.35, -0.05, y - terrain.height(x, z));
    const edge = solid.edgeAt(x, y, z);
    const cover = crownLayer < 0 ? 0 : solid.coverAt(x, y, z, n[1]);
    const cavity = Math.max(occlusion, edge * 0.8, contact * 0.55, getOverhang(n[1]) * 0.6);
    const moisture = terrain.moisture(x, z);
    // with a crown tile the cover mask lays that tile: only the crown and wide ledges carry it (no patch in a nook)
    const moss = crownLayer < 0 ? clamp(cover + occlusion * upward * 0.35 + moisture * upward * 0.15, 0, 1) : cover;
    const tint = 0.35 + 0.4 * solid.toneAt(x, y, z);
    mask.set([packTintByte(tint, false), toByte(moss), toByte(getLooseCover(contact, upward * 0.35)),
      toByte(cavity)], v * 4);
    const weathering = getWeathering({ cavity, exposure: 0.55, moisture, upward });
    extra.set([crownLayer + 1, toByte(terrain.visibility(x, z)), toByte(weathering),
      toByte(getWetness(terrain, x, z))], v * 4);
  }
  return { extra, mask };
};

/**
 * Simplified index set on the same vertices (meshoptimizer: error-bounded, attribute aware); `lock` keeps marked
 * vertices in place (chunk joins of the cliff skirt); `regular` keeps triangles more even (fewer folding slivers).
 */
export const simplifyTo = (mesh: SdfMesh, triangles: number, attributes: Float32Array, maxError: number,
  lock: Uint8Array | null = null, regular = false): Uint32Array => {
  if (!simplifierReady || mesh.index.length / 3 <= triangles) return mesh.index;
  const flags: SimplifierFlags[] = regular ? ["ErrorAbsolute", "RegularizeLight"] : ["ErrorAbsolute"];
  const [indices] = MeshoptSimplifier.simplifyWithAttributes(mesh.index, mesh.position, 3, attributes, 3,
    [0.5, 0.5, 0.5], lock, triangles * 3, maxError, flags);
  return indices;
};

export interface FormationMesh {
  data: RockMeshData;
  /** Full-detail triangle count before simplification (receipts and the budget meter). */
  meshedTriangles: number;
  solid: FormationSolid;
}

export const buildFormationMesh = (params: FormationParams, terrain: RockTerrain,
  detail: FormationDetail): FormationMesh => {
  const solid = createFormationSolid(params, terrain.height);
  const mesh = meshSignedDistance(solid.sdf, solid.bounds, detail.cell, { sharpen: isSharpRock(params) });
  const crownTile = hasCrownTile(params) ? params.crownTile : "none";
  const { extra, mask } = bakeMasks(solid, mesh, terrain, crownTileLayer(crownTile));
  const full = simplifyTo(mesh, detail.fullTriangles, mesh.normal, FULL_ERROR);
  const coarse = simplifyTo({ ...mesh, index: full }, detail.coarseTriangles, mesh.normal, FAR_ERROR);
  const data: RockMeshData = {
    extra, indices: full, lodIndices: coarse, mask, normals: mesh.normal,
    positions: mesh.position, triangles: full.length / 3, vertexCount: mesh.position.length / 3
  };
  return { data, meshedTriangles: mesh.index.length / 3, solid };
};
