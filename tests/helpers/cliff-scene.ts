import { buildCliffSkirtMesh } from "../../src/render-common/formations/cliff-skirt-mesh";
import { createClearFog } from "../../src/render-common/rocks/island-rock-instances";
import { createWorldRockTerrain } from "../../src/render-common/rocks/rock-terrain";
import { buildChunk } from "../../src/render-common/terrain-chunks";
import type { WorldData } from "../../src/shared/world/world-data";

/** Chunk size (cells) of the terrain and the skirt meshes. */
const CHUNK = 32;

/** The four 32-cell chunks around a point: the 64-cell test world's own four around its centre. */
const chunksAround = ([x, z]: readonly [number, number]) => {
  const left = Math.floor((x - CHUNK / 2) / CHUNK), top = Math.floor((z - CHUNK / 2) / CHUNK);
  return [[left, top], [left + 1, top], [left, top + 1], [left + 1, top + 1]] as const;
};

/** The 64-cell test world's centre. */
const WORLD_CENTRE = [32, 32] as const;

export const terrainOf = (world: WorldData) => createWorldRockTerrain(world, createClearFog(world));

/** The world's drawn terrain chunks (the real chunk builder: upright edge, culled wall). */
export const collectTerrain = (world: WorldData, centre: readonly [number, number] = WORLD_CENTRE) => {
  const fog = createClearFog(world);
  return chunksAround(centre).map(([chunkX, chunkZ]) => buildChunk(world, fog, chunkX, chunkZ, "terrain")!);
};

/** The skirt meshes of every chunk as High (near set) and Minimal (lite set) draw them. */
export const collectSkirts = (world: WorldData, centre: readonly [number, number] = WORLD_CENTRE) => {
  const terrain = terrainOf(world);
  const meshes = chunksAround(centre).map(([chunkX, chunkZ]) => buildCliffSkirtMesh(world, terrain, {
    maxX: (chunkX + 1) * CHUNK, maxZ: (chunkZ + 1) * CHUNK, minX: chunkX * CHUNK, minZ: chunkZ * CHUNK
  })?.data)
    .filter(data => data !== undefined);
  return {
    full: meshes.map(data => ({ indices: data.indices, positions: data.positions })),
    lite: meshes.map(data => ({ indices: data.liteIndices!, positions: data.positions }))
  };
};
