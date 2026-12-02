import { buildCliffSkirtMesh } from "../../src/render-common/formations/cliff-skirt-mesh";
import { createClearFog } from "../../src/render-common/rocks/island-rock-instances";
import { createWorldRockTerrain } from "../../src/render-common/rocks/rock-terrain";
import { buildChunk } from "../../src/render-common/terrain-chunks";
import type { WorldData } from "../../src/shared/world/world-data";

/** The four 32-cell chunks of the 64-cell test world. */
const CHUNKS = [[0, 0], [1, 0], [0, 1], [1, 1]] as const;

export const terrainOf = (world: WorldData) => createWorldRockTerrain(world, createClearFog(world));

/** The world's drawn terrain chunks (the real chunk builder: upright edge, culled wall). */
export const collectTerrain = (world: WorldData) => {
  const fog = createClearFog(world);
  return CHUNKS.map(([chunkX, chunkZ]) => buildChunk(world, fog, chunkX, chunkZ, "terrain")!);
};

/** The skirt meshes of every chunk as High (near set) and Minimal (lite set) draw them. */
export const collectSkirts = (world: WorldData) => {
  const terrain = terrainOf(world);
  const meshes = CHUNKS.map(([chunkX, chunkZ]) => buildCliffSkirtMesh(world, terrain,
    { maxX: chunkX * 32 + 32, maxZ: chunkZ * 32 + 32, minX: chunkX * 32, minZ: chunkZ * 32 })?.data)
    .filter(data => data !== undefined);
  return {
    full: meshes.map(data => ({ indices: data.indices, positions: data.positions })),
    lite: meshes.map(data => ({ indices: data.liteIndices!, positions: data.positions }))
  };
};
