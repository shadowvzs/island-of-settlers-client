import {
  SAND_PALETTES, TERRAIN_GROUND_MATERIALS, type TerrainGroundMaterial, tileEntries, tileEntryByKey,
  type TileMaterialData, tileMaterialEntries
} from "@shared/catalog";

/**
 * Client ground material byte per tile material vocabulary id: its vocabulary position, which the catalog
 * validator keeps equal to the tile `code` (`mineGravel` is the client's `MATERIAL.mine`). The client
 * `MATERIAL` enum keeps the hot-path names; tile-catalog-parity.test.ts guards the two stay 1:1.
 */
export const TILE_MATERIAL_CODES: Readonly<Record<TerrainGroundMaterial, number>> = Object.fromEntries(
  TERRAIN_GROUND_MATERIALS.map((material, code) => [material, code])
) as Record<TerrainGroundMaterial, number>;

/** Client ground material byte of a catalog material. */
export const tileMaterialCode = (material: TerrainGroundMaterial): number => TILE_MATERIAL_CODES[material];

/** Catalog tile data per client material byte (gameplay policies, cover tint). */
const MATERIAL_DATA: (TileMaterialData | undefined)[] = [];
for (const entry of tileMaterialEntries()) MATERIAL_DATA[tileMaterialCode(entry.tile.material)] = entry.tile;

/** The catalog tile data of a client material byte; undefined for a material outside the catalog. */
export const getTileMaterialData = (material: number): TileMaterialData | undefined => MATERIAL_DATA[material];

/** The client material bytes whose catalog tile passes `test`, in material order. */
export const listTileMaterials = (test: (tile: TileMaterialData) => boolean): readonly number[] =>
  MATERIAL_DATA.flatMap((tile, material) => (tile && test(tile) ? [material] : []));

/** `[material, value]` of every catalog material with a numeric policy (walk cost, share limits). */
export const listTileMaterialValues = (pick: (tile: TileMaterialData) => number | undefined) =>
  MATERIAL_DATA.flatMap((tile, material) => {
    const value = tile && pick(tile);
    return value === undefined ? [] : [[material, value] as const];
  });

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
