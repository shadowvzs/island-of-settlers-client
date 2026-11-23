import { createFog } from "./generation/sectors";
import type { GridSize } from "./grid-geometry";
import { computeNormals } from "./lighting";

/**
 * Terrain projections derived from map content. They are live typed arrays on the world (never
 * wrapper objects) because renderers, navigation and placement read them in hot loops.
 *
 * The generator and the editor can override a projection (a playable-island foundation, an
 * adventure map without mines, a felled tree), so map files persist these layers as derived
 * projections. They are still not authored content: a game save or a map load may rebuild them,
 * and no player progress belongs in them.
 *
 * `normals`, `tileBuildable` and `tileAccess` are never stored: `deriveWorldLayers` rebuilds normals from the
 * heights and `assignTilePolicies` the catalog tile policy layers from the splat.
 */
export interface DerivedWorld {
  ambientOcclusion: Uint8Array;
  blocking: Uint8Array;
  /**
   * The most the terrain alone allows per cell (BUILD value, build-class.ts); the build class
   * adds the props on top, so a felled tree frees its surroundings again.
   */
  buildCap: Uint8Array;
  buildClass: Uint8Array;
  heightLevels: Uint8Array;
  normals: Float32Array;
  sector: Uint16Array;
  slopeClass: Uint8Array;
  sunShadow: Uint8Array;
  /**
   * Per-cell catalog building policy (TILE_BUILDABLE) of the dominant splat material: 0 none, 1 normal
   * buildings, 2 mine-class buildings. Ground variants inherit their base material's policy.
   */
  tileBuildable?: Uint8Array;
  /** Per-cell catalog access bits (TILE_ACCESS) of the dominant splat material: roads, farm fields. */
  tileAccess?: Uint8Array;
  /** Unit walking cost per cell: 0 impassable, 10 open flat ground, more on slopes, forest. */
  walkCost: Uint8Array;
}

/** The projections a map load rebuilds instead of reading stored derived data. */
export interface DerivedLoadLayers {
  fog: Uint8Array;
  normals: Float32Array;
}

/**
 * Rebuild the derived layers a map file never stores: smooth normals from the saved heights and
 * the starting fog from the saved sector at the start. This is the explicit recompute boundary
 * between map content and derived runtime data.
 */
export const deriveWorldLayers = (
  content: GridSize & { heights: Float32Array; sector: Uint16Array; start: { x: number; z: number } }
): DerivedLoadLayers => {
  const startSector = content.sector[Math.floor(content.start.z) * content.cellsX + Math.floor(content.start.x)] ?? 0;
  return {
    fog: createFog(content, content.sector, startSector),
    normals: computeNormals(content, content.heights)
  };
};
