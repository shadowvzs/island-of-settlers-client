import { SAND_PALETTES, tileEntries, tileEntryByKey, tileMaterialEntries, tileVariantEntries } from "@shared/catalog";
import { describe, expect, it } from "vitest";

import { GROUND_CHOICES } from "../src/app/map-editor/editor-catalog";
import { BIOME_GRASS } from "../src/render-common/props/biome-grass";
import { COVER_GROUNDS, GROUND_TINTS } from "../src/render-common/props/field-cover";
import { GROUND_VARIANT_IDS, TILLED_SOIL_VARIANT } from "../src/shared/world/ground-variants";
import {
  isDecorativeRockPlacementEnabled, isRandomTileKeyPlacementEnabled, isRandomTilePlacementEnabled, SAND_COLOR_TILE_BASE,
  TILE_MATERIAL_CODES, tileMaterialCode, tilePaintValue
} from "../src/shared/world/tile-materials";
import { MATERIAL, MATERIAL_COUNT } from "../src/shared/world/world-data";

const OLD_TINTS = {
  [MATERIAL.grass]: [0.84, 0.89, 0.56],
  [MATERIAL.lushGrass]: [0.68, 0.87, 0.47],
  [MATERIAL.forestFloor]: [0.5, 0.55, 0.36],
  [MATERIAL.dirt]: [0.78, 0.72, 0.48]
};

describe("tile catalog parity with the client enums", () => {
  it("maps every material to its persisted splat byte", () => {
    expect(tileMaterialEntries()).toHaveLength(MATERIAL_COUNT);
    for (const entry of tileMaterialEntries()) {
      expect(tileMaterialCode(entry.tile.material)).toBe(entry.code);
      expect(TILE_MATERIAL_CODES[entry.tile.material]).toBe(entry.code);
    }
    expect(TILE_MATERIAL_CODES.mineGravel).toBe(MATERIAL.mine);
    expect(tilePaintValue(tileEntryByKey("mineGravel")!)).toBe(MATERIAL.mine);
  });

  it("maps every render-only variant to its append-only ground variant channel", () => {
    expect(tileVariantEntries()).toHaveLength(GROUND_VARIANT_IDS.length);
    for (const entry of tileVariantEntries()) {
      expect(GROUND_VARIANT_IDS[entry.tile.channel]).toBe(entry.tile.variant);
      expect(tilePaintValue(entry)).toBe(MATERIAL_COUNT + entry.tile.channel);
    }
    expect(tilePaintValue(tileEntryByKey("tilledSoil")!)).toBe(MATERIAL_COUNT + TILLED_SOIL_VARIANT);
  });

  it("keeps the tile choices in palette order and adds one Sandy shore colour tile per palette", () => {
    expect(GROUND_CHOICES.map(choice => choice.value)).toEqual([
      ...Array.from({ length: 14 }, (_, value) => value),
      ...SAND_PALETTES.map((_, index) => SAND_COLOR_TILE_BASE + index)
    ]);
    expect(GROUND_CHOICES.map(choice => choice.label).slice(0, 14)).toEqual([
      "Grass", "Clover meadow", "Forest floor", "Dirt", "Sandy shore", "Rock", "Snow", "Pebble shore",
      "Mine gravel", "Coarse stones", "Moss", "Swamp mud", "Cracked earth", "Tilled soil"
    ]);
    expect(GROUND_CHOICES.map(choice => choice.icon).slice(0, 14)).toEqual([
      "tile-grass", "tile-lush-grass", "tile-forest-floor", "tile-dirt", "tile-sand", "tile-rock", "tile-snow",
      "tile-gravel", "tile-mine-gravel", "tile-coarse-stones", "tile-moss", "tile-swamp-mud", "tile-cracked-earth",
      "tile-tilled-soil"
    ]);
    expect(GROUND_CHOICES.slice(14).map(choice => choice.icon)).toEqual(
      SAND_PALETTES.map(palette => `tile-sand-${palette}`)
    );
    expect(GROUND_CHOICES.slice(14).map(choice => choice.value)).toEqual(
      SAND_PALETTES.map((_, index) => SAND_COLOR_TILE_BASE + index)
    );
    expect(GROUND_CHOICES[MATERIAL.mine]!.value).toBe(MATERIAL.mine);
  });

  it("derives the field-cover tints and grassable grounds from the catalog", () => {
    expect(GROUND_TINTS).toEqual(OLD_TINTS);
    expect(COVER_GROUNDS).toEqual([MATERIAL.grass, MATERIAL.lushGrass, MATERIAL.forestFloor]);
  });

  it("derives the biome grass tuning from the three plant cover entries", () => {
    expect(BIOME_GRASS.map(parameters => parameters.kind)).toEqual([45, 44, 43]);
    expect(BIOME_GRASS.map(parameters => parameters.name)).toEqual(["Forest grass", "Jungle grass", "Savanna grass"]);
    const savanna = BIOME_GRASS.find(parameters => parameters.kind === 43)!;
    expect([savanna.selection, savanna.tint, savanna.dryTint, savanna.height, savanna.sway, savanna.shadowCasting,
      savanna.variants, savanna.windFlutter]).toEqual([
      0.7, [1.16, 1.0, 0.58], [1.3, 1.04, 0.52], [0.83, 1], 0.72, true, 8, 0.04
    ]);
  });

  it("honours the tile generator flags", () => {
    expect(isRandomTilePlacementEnabled(MATERIAL.gravel)).toBe(false);
    expect(isRandomTilePlacementEnabled(MATERIAL.rock)).toBe(true);
    // Functional ore deposits still paint mine ground; only the decorative barren apron is off.
    expect(isRandomTilePlacementEnabled(MATERIAL.mine)).toBe(false);
    expect(isRandomTileKeyPlacementEnabled("coarseStones")).toBe(true);
    expect(isRandomTileKeyPlacementEnabled("gravel")).toBe(false);
    expect(isRandomTileKeyPlacementEnabled("mineGravel")).toBe(false);
    expect(isRandomTileKeyPlacementEnabled("grass")).toBe(true);
    expect(tileEntries().filter(entry => entry.tile.generator?.randomPlacement === false).map(entry => entry.key))
      .toEqual(["gravel", "mineGravel"]);
    // Rock keeps its structural mountain roles; the catalog turns its loose decorative stones off.
    expect(tileEntryByKey("rock")?.tile.generator?.decorative).toBe(false);
    expect(isDecorativeRockPlacementEnabled()).toBe(false);
  });
});
