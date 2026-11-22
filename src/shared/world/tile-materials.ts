import {
  SAND_PALETTES, type TerrainGroundMaterial, TILE_MATERIAL_COUNT, tileEntries, type TileEntry, tileEntryByKey
} from "@shared/catalog";

import { MATERIAL } from "./world-data";

/**
 * Client ground material byte per tile material vocabulary id. The catalog keeps the vocabulary stable; the client
 * `MATERIAL` enum keeps the hot-path numbers. `mineGravel` is the one key the two names differ (`MATERIAL.mine`).
 */
export const TILE_MATERIAL_CODES: Readonly<Record<TerrainGroundMaterial, number>> = {
  dirt: MATERIAL.dirt,
  forestFloor: MATERIAL.forestFloor,
  grass: MATERIAL.grass,
  gravel: MATERIAL.gravel,
  lushGrass: MATERIAL.lushGrass,
  mineGravel: MATERIAL.mine,
  rock: MATERIAL.rock,
  sand: MATERIAL.sand,
  snow: MATERIAL.snow
};

/** Client ground material byte of a catalog material. */
export const tileMaterialCode = (material: TerrainGroundMaterial): number => TILE_MATERIAL_CODES[material];

/** The map editor's paint value of a tile: the material byte, or the material count plus the variant channel. */
export const tilePaintValue = (entry: TileEntry): number => entry.tile.type === "variant"
  ? TILE_MATERIAL_COUNT + entry.tile.channel
  : tileMaterialCode(entry.tile.material);

/**
 * Client-only Sandy shore colour tiles. They paint sand and switch the island's sand palette so
 * the separate colour choices live in the Tiles palette itself. Values stay above the shared
 * material/variant paint range, so saved maps still store only the sand material byte.
 */
export const SAND_COLOR_TILE_BASE = 100;
export const getSandColorOfTile = (value: number) => {
  const index = value - SAND_COLOR_TILE_BASE;
  return index >= 0 && index < SAND_PALETTES.length ? index : -1;
};

const RANDOM_PLACEMENT = new Map<number, boolean>();
for (const entry of tileEntries()) {
  if (entry.tile.type === "material") {
    RANDOM_PLACEMENT.set(tileMaterialCode(entry.tile.material), entry.tile.generator?.randomPlacement !== false);
  }
}

/** Whether the world generator may randomly scatter a ground material. Structural rules and editor paint are separate. */
export const isRandomTilePlacementEnabled = (material: number): boolean =>
  RANDOM_PLACEMENT.get(material) !== false;

/** Whether the generator may randomly use a tile entry by key (materials and render-only variants). */
export const isRandomTileKeyPlacementEnabled = (key: string): boolean =>
  tileEntryByKey(key)?.tile.generator?.randomPlacement !== false;

/**
 * Whether the rock layer may add loose decorative stones (rubble, outcrop boulders, talus and contact pebbles).
 * `tile:rock`'s generator policy owns this; the structural mountain rock (slabs, plates, lips, masses) and the
 * rock terrain/material itself are never removed by it.
 */
export const isDecorativeRockPlacementEnabled = (): boolean =>
  tileEntryByKey("rock")?.tile.generator?.decorative !== false;
