import { coverMixEntries, coverPlantEntries } from "@shared/catalog";
import { describe, expect, it } from "vitest";

import { COVER_DOODAD_CHOICES } from "../src/app/map-editor/editor-catalog";
import { createVertexFog } from "../src/render-common/chunk-sampling";
import {
  BIOME_GRASS,
  getBiomeGrassBlend,
  getBiomeGrassWeights,
  pickBiomeGrassKind
} from "../src/render-common/props/biome-grass";
import {
  clearCoverPaintRegion, getPaintedCover, getPaintedCoverDensity, getPaintedCoverOfValue, isCoverSuppressed,
  paintCoverCells, suppressCoverRegion
} from "../src/render-common/props/cover-paint";
import {
  buildFieldCoverInstances,
  createFieldCoverContext,
  getCoverAcceptance,
  getPaintedCoverSamples,
  isPaintedCoverCell
} from "../src/render-common/props/field-cover";
import {
  clearBuildingGroundCoverCells, excludeRoadFieldCover, getFieldCoverExclusions, roadsideCoverWeight,
  setBuildingGroundCoverCells, setFieldCropCoverCells
} from "../src/render-common/props/field-cover-exclusions";
import { createBiomeGrassHeroMesh } from "../src/render-common/props/plants/biome-grass-mesh";
import {
  COVER,
  createPropMesh,
  getMeshId,
  getMeshKind,
  getVariantCount
} from "../src/render-common/props/prop-meshes";
import { applyWorldDiff, createWorldSnapshot } from "../src/shared/world/editing/history/world-diff";
import { applyExpeditionWorldTheme } from "../src/shared/world/generation/expedition-world-themes";
import { DEFAULT_WORLD_OPTIONS } from "../src/shared/world/generation/generate-world";
import { ISLAND_THEMES, THEME_COUNT } from "../src/shared/world/generation/island-themes";
import { sampleBilinear } from "../src/shared/world/grid-geometry";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { writeMapFile } from "../src/shared/world/save/map-writer";
import { MATERIAL, MATERIAL_COUNT, SLOPE, type WorldData } from "../src/shared/world/world-data";
import { cachedWorld } from "./helpers/cached-worlds";

const NEW_KINDS = new Set<number>([COVER.savannaGrass, COVER.jungleGrass, COVER.forestGrass]);

const buildWorld = (theme: "dirt" | "meadow") =>
  cachedWorld({ ...DEFAULT_WORLD_OPTIONS, cellsX: 64, cellsZ: 64, erosionDroplets: 1000, theme });

const countNewKinds = (world: WorldData) => {
  const cover = buildFieldCoverInstances(world, createVertexFog(world), 6);
  const counts = new Map<number, number>();
  for (let index = 0; index < cover.count; index += 1) {
    const kind = getMeshKind(cover.meshIds[index]!);
    if (!NEW_KINDS.has(kind)) continue;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return { counts, cover };
};

/** The catalog paint byte of a cover plant kind. */
const paintValueOf = (kind: number) => coverPlantEntries().find(entry => entry.code === kind)!.prop.cover.paintValue;

describe("biome grass registry", () => {
  it("offers every catalog cover kind with a paint code", () => {
    expect(COVER_DOODAD_CHOICES.length).toBeGreaterThanOrEqual(13);
    for (const choice of COVER_DOODAD_CHOICES)
      expect(getPaintedCoverOfValue(choice.value), choice.label).toBeDefined();
  });

  it("registers three kinds with eight variants; authored models keep distinct high/min LODs", () => {
    expect(BIOME_GRASS).toHaveLength(3);
    for (const parameters of BIOME_GRASS) {
      expect(getVariantCount(parameters.kind)).toBe(8);
      for (let variant = 0; variant < 8; variant += 1) {
        const mesh = createPropMesh(7, parameters.kind, variant);
        if (parameters.kind === COVER.savannaGrass) {
          // Procedural stalks: two blades per root are the LOD core, the third blade and the head detail.
          expect(mesh.coreIndexCount! / 3).toBeLessThanOrEqual(56);
          expect(mesh.height).toBeGreaterThan(0.5);
          expect(mesh.height).toBeLessThanOrEqual(1);
          expect(mesh.castsShadow).toBe(true);
          expect(mesh.uvs.every(value => value < 0)).toBe(true);
        } else if (variant < 4) {
          expect(mesh.lodMinimalIndices).toBeDefined();
          expect(mesh.lodMinimalIndices!.length / 3).toBeLessThan(mesh.indices.length / 3);
          expect(mesh.height).toBeGreaterThanOrEqual(parameters.height[0]);
          expect(mesh.height).toBeLessThanOrEqual(parameters.height[1]);
          expect(Boolean(mesh.castsShadow)).toBe(parameters.shadowCasting);
          expect(mesh.uvs.every(value => value < 0)).toBe(true);
        } else {
          // Understory variants add ferns, broadleaf shrubs and field shrubs to the grass mix; the grass
          // density plants them, so each stays near the authored grass budget.
          expect(mesh.positions.length).toBeGreaterThan(0);
          expect(mesh.indices.length / 3).toBeGreaterThan(0);
          expect(mesh.indices.length / 3).toBeLessThanOrEqual(240);
        }
      }
    }
    const hero = createBiomeGrassHeroMesh(COVER.savannaGrass, 0);
    expect(hero.indices.length / 3).toBeGreaterThan(createPropMesh(7, COVER.savannaGrass, 0).indices.length / 3);
  });

  it("keeps the model set deterministic and stable across calls", () => {
    const first = createPropMesh(7, COVER.savannaGrass, 3);
    const second = createPropMesh(7, COVER.savannaGrass, 3);
    expect(Array.from(second.positions)).toEqual(Array.from(first.positions));
    expect(Array.from(second.wind)).toEqual(Array.from(first.wind));
    expect(getMeshId(COVER.savannaGrass, 3)).toBeLessThan(getMeshId(COVER.jungleGrass, 0));
  });
});

describe("biome grass selection", () => {
  it("grows savanna grass on dry open ground and never on bare or excluded cells", () => {
    const world = buildWorld("dirt");
    const { counts, cover } = countNewKinds(world);
    expect(counts.get(COVER.savannaGrass) ?? 0).toBeGreaterThan(0);
    const exclusions = getFieldCoverExclusions(world);
    for (let index = 0; index < cover.count; index += 1) {
      if (!NEW_KINDS.has(getMeshKind(cover.meshIds[index]!))) continue;
      const x = cover.x[index]!, z = cover.z[index]!;
      expect(sampleBilinear(world, world.waterDepth, x, z)).toBe(0);
      expect(roadsideCoverWeight(world, x, z)).not.toBeNull();
      expect(exclusions?.[Math.floor(z) * world.cellsX + Math.floor(x)] ?? 0).toBe(0);
    }
  });

  it("switches to jungle grass on a tropical island and forest grass under temperate canopy", () => {
    const tropical = buildWorld("meadow");
    applyExpeditionWorldTheme(tropical, "tropical", "adventure");
    const jungle = countNewKinds(tropical).counts;
    expect(jungle.get(COVER.jungleGrass) ?? 0).toBeGreaterThan(0);

    const meadow = buildWorld("meadow");
    const forest = countNewKinds(meadow).counts;
    expect(forest.get(COVER.forestGrass) ?? 0).toBeGreaterThan(0);
    expect(forest.get(COVER.savannaGrass) ?? 0).toBe(0);
    expect(forest.get(COVER.jungleGrass) ?? 0).toBe(0);
  });

  it("blends at a theme border by probability instead of a hard switch", () => {
    const world = buildWorld("dirt");
    const ground = { dry: 0.6, lush: 0, moisture: 0.2, shaded: 0, trodden: 0 };
    const desertChannel = ISLAND_THEMES.indexOf("desert");
    const setDesertShare = (share: number) => {
      for (let vertex = 0; vertex < world.themeWeights.length / THEME_COUNT; vertex += 1) {
        const base = vertex * THEME_COUNT;
        world.themeWeights.fill(0, base, base + THEME_COUNT);
        world.themeWeights[base + desertChannel] = Math.round(255 * share);
      }
    };
    setDesertShare(1);
    const dry = getBiomeGrassWeights(world, 8.5, 8.5, ground);
    setDesertShare(0.5);
    const border = getBiomeGrassWeights(world, 8.5, 8.5, ground);
    expect(border.savanna).toBeGreaterThan(0);
    expect(border.savanna).toBeLessThan(dry.savanna);
    expect(pickBiomeGrassKind(border, 0.001)).toBe(COVER.savannaGrass);
    expect(getBiomeGrassBlend(border).heightScale).toBeGreaterThan(1);
  });
});

describe("painted grass and map data", () => {
  it("paints only accepted cells, regrows that kind and clears with the doodad eraser", () => {
    const world = buildWorld("meadow");
    const context = createFieldCoverContext(world, {
      maxX: world.cellsX - 1, maxZ: world.cellsZ - 1, minX: 0, minZ: 0
    });
    let accepted = -1;
    for (let cell = 0; cell < world.cellsX * world.cellsZ && accepted < 0; cell += 1) {
      const x = (cell % world.cellsX) + 0.5, z = Math.floor(cell / world.cellsX) + 0.5;
      if (getCoverAcceptance(context, x, z) > 0.2) accepted = cell;
    }
    expect(accepted).toBeGreaterThanOrEqual(0);
    const kind = COVER.savannaGrass;
    expect(paintCoverCells(world, [accepted], paintValueOf(kind))).toBe(1);
    expect(world.coverPaint![accepted]).toBe(paintValueOf(kind));
    const { cover } = countNewKinds(world);
    const painted = Array.from({ length: cover.count }, (_, index) => index)
      .filter(index => getMeshKind(cover.meshIds[index]!) === kind &&
        Math.floor(cover.z[index]!) * world.cellsX + Math.floor(cover.x[index]!) === accepted);
    // The savanna mesh itself carries eight separated stalks; density controls how many models.
    expect(painted.length).toBeGreaterThan(0);
    // Savanna is reduced by 33% from its authored field size.
    for (const index of painted) expect(cover.scale[index]!).toBeLessThan(0.9);
    const region = { maxX: accepted % world.cellsX, maxZ: Math.floor(accepted / world.cellsX),
      minX: accepted % world.cellsX, minZ: Math.floor(accepted / world.cellsX) };
    expect(clearCoverPaintRegion(world, region)).toBe(1);
    expect(world.coverPaint![accepted]).toBe(0);
  });

  it("turns each painted biome grass sample by a fresh random yaw", () => {
    const world = buildWorld("meadow");
    const context = createFieldCoverContext(world, {
      maxX: world.cellsX - 1, maxZ: world.cellsZ - 1, minX: 0, minZ: 0
    });
    let cell = -1;
    for (let z = 1; z < world.cellsZ - 1 && cell < 0; z += 1) {
      for (let x = 1; x < world.cellsX - 1; x += 1) {
        if (getCoverAcceptance(context, x + 0.5, z + 0.5) > 0.2) { cell = z * world.cellsX + x; break; }
      }
    }
    expect(cell).toBeGreaterThanOrEqual(0);
    expect(paintCoverCells(world, [cell], paintValueOf(COVER.jungleGrass), 8)).toBe(1);
    const cover = buildFieldCoverInstances(world, createVertexFog(world), 6);
    const rotations = Array.from({ length: cover.count }, (_, index) => index)
      .filter(index => getMeshKind(cover.meshIds[index]!) === COVER.jungleGrass &&
        Math.floor(cover.z[index]!) * world.cellsX + Math.floor(cover.x[index]!) === cell)
      .map(index => cover.rotation[index]!);
    expect(rotations.length).toBeGreaterThan(2);
    expect(new Set(rotations.map(value => value.toFixed(4))).size).toBeGreaterThan(1);
    expect(Math.max(...rotations) - Math.min(...rotations)).toBeGreaterThan(1);
  });

  it("lets the author paint dense grass on a desert cell", () => {
    const world = cachedWorld({ ...DEFAULT_WORLD_OPTIONS, cellsX: 64, cellsZ: 64, erosionDroplets: 1000,
      theme: "desert" });
    const context = createFieldCoverContext(world, {
      maxX: world.cellsX - 1, maxZ: world.cellsZ - 1, minX: 0, minZ: 0
    });
    const stride = world.cellsX + 1;
    let cell = -1;
    for (let z = 1; z < world.cellsZ - 1 && cell < 0; z += 1) {
      for (let x = 1; x < world.cellsX - 1; x += 1) {
        const vertex = z * stride + x;
        if (world.splat[(vertex * MATERIAL_COUNT) + MATERIAL.sand]! < 200) continue;
        if (!isPaintedCoverCell(context, x + 0.5, z + 0.5)) continue;
        cell = z * world.cellsX + x;
        break;
      }
    }
    expect(cell).toBeGreaterThanOrEqual(0);
    expect(paintCoverCells(world, [cell], paintValueOf(COVER.shortGrass), 6)).toBe(1);
    expect(getPaintedCover(world, cell)?.kinds[0]).toBe(COVER.shortGrass);
    expect(getPaintedCoverDensity(world, cell)).toBe(6);
    const cover = buildFieldCoverInstances(world, createVertexFog(world), 6);
    const painted = Array.from({ length: cover.count }, (_, index) => index).filter(index =>
      getMeshKind(cover.meshIds[index]!) === COVER.shortGrass &&
      Math.floor(cover.z[index]!) * world.cellsX + Math.floor(cover.x[index]!) === cell);
    expect(painted.length).toBeGreaterThan(0);
    // Sand has no coverTint of its own; painted grass must use the theme tint instead of black.
    for (const index of painted) {
      expect(cover.tint[index * 3]! + cover.tint[index * 3 + 1]! + cover.tint[index * 3 + 2]!)
        .toBeGreaterThan(0);
      // Painted short grass is matched to the visible normal meadow grass, not stubble.
      expect(cover.scale[index]!).toBeGreaterThan(0.85);
    }
  });

  it("stores the catalog paint byte and the density in its own layer", () => {
    const world = buildWorld("meadow");
    const cell = Math.floor(world.cellsX * world.cellsZ / 2);
    expect(paintCoverCells(world, [cell], paintValueOf(COVER.shortGrass))).toBe(1);
    expect(world.coverPaint![cell]).toBe(paintValueOf(COVER.shortGrass));
    expect(getPaintedCoverDensity(world, cell)).toBe(3);
    expect(paintCoverCells(world, [cell], paintValueOf(COVER.shortGrass), 8)).toBe(1);
    expect(world.coverPaint![cell]).toBe(paintValueOf(COVER.shortGrass));
    expect(world.coverDensity![cell]).toBe(8);
    expect(getPaintedCover(world, cell)?.kinds[0]).toBe(COVER.shortGrass);
    expect(getPaintedCoverDensity(world, cell)).toBe(8);
  });

  it("paints a cover mix whose tufts pick catalog members by weight", () => {
    // Dry grassland: savanna and dry tufts, which the natural meadow of this world never grows itself.
    const meadow = coverMixEntries().find(entry => entry.key === "dryGrassland")!;
    const cover = getPaintedCoverOfValue(meadow.coverMix.paintValue)!;
    expect(cover.kinds).toContain(COVER.savannaGrass);
    expect(cover.cumulative.at(-1)).toBeCloseTo(1);
    const world = buildWorld("meadow");
    const full = { maxX: world.cellsX - 1, maxZ: world.cellsZ - 1, minX: 0, minZ: 0 };
    const context = createFieldCoverContext(world, full);
    const cells: number[] = [];
    for (let z = 1; z < world.cellsZ - 1 && cells.length < 40; z += 1)
      for (let x = 1; x < world.cellsX - 1 && cells.length < 40; x += 1)
        if (isPaintedCoverCell(context, x + 0.5, z + 0.5)) cells.push(z * world.cellsX + x);
    expect(paintCoverCells(world, cells, meadow.coverMix.paintValue, 20)).toBe(cells.length);
    const instances = buildFieldCoverInstances(world, createVertexFog(world), 14);
    const kinds = new Set(Array.from(instances.meshIds.subarray(0, instances.count), getMeshKind));
    expect(kinds.has(COVER.savannaGrass)).toBe(true);
    expect(kinds.has(COVER.dryTuft)).toBe(true);
  });

  it("makes every catalog cover plant paintable with its own byte", () => {
    const values = COVER_DOODAD_CHOICES.map(choice => choice.value);
    expect(values.every(value => value > 0 && value < 255)).toBe(true);
    expect(new Set(values).size).toBe(values.length);
    const savanna = COVER_DOODAD_CHOICES.find(choice => choice.value === paintValueOf(COVER.savannaGrass))!;
    expect(savanna.recommendedTiles?.map(tile => tile.message)).toEqual(["Dirt", "Grass"]);
  });

  it("scales painted density with the preset's grass samples and clamps damaged bytes", () => {
    expect(getPaintedCoverSamples(getPaintedCoverOfValue(paintValueOf(COVER.jungleGrass))!, 50, 14)).toBe(50);
    expect(getPaintedCoverSamples(getPaintedCoverOfValue(paintValueOf(COVER.jungleGrass))!, 50, 2)).toBe(7);
    expect(getPaintedCoverSamples(getPaintedCoverOfValue(paintValueOf(COVER.jungleGrass))!, 1, 2)).toBe(1);
    expect(getPaintedCoverSamples(getPaintedCoverOfValue(paintValueOf(COVER.savannaGrass))!, 50, 14)).toBe(30);
    const world = buildWorld("meadow");
    const cell = Math.floor(world.cellsX * world.cellsZ / 2);
    paintCoverCells(world, [cell], paintValueOf(COVER.shortGrass), 20);
    world.coverDensity![cell] = 255;
    expect(getPaintedCoverDensity(world, cell)).toBe(50);
  });

  it("keeps painted grass out of water, cliffs, roads, plots and buildings", () => {
    const world = buildWorld("meadow");
    const full = { maxX: world.cellsX - 1, maxZ: world.cellsZ - 1, minX: 0, minZ: 0 };
    let cell = -1;
    const context = createFieldCoverContext(world, full);
    for (let z = 1; z < world.cellsZ - 1 && cell < 0; z += 1) {
      for (let x = 1; x < world.cellsX - 1; x += 1) {
        if (isPaintedCoverCell(context, x + 0.5, z + 0.5)) {
          cell = z * world.cellsX + x;
          break;
        }
      }
    }
    expect(cell).toBeGreaterThanOrEqual(0);
    const x = cell % world.cellsX, z = Math.floor(cell / world.cellsX);
    const point = { x: x + 0.5, z: z + 0.5 };
    const stride = world.cellsX + 1;
    const vertices = [z * stride + x, z * stride + x + 1, (z + 1) * stride + x, (z + 1) * stride + x + 1];
    const savedDepth = vertices.map(index => world.waterDepth[index]!);
    for (const index of vertices) world.waterDepth[index] = 255;
    expect(isPaintedCoverCell(createFieldCoverContext(world, full), point.x, point.z)).toBe(false);
    vertices.forEach((index, saved) => { world.waterDepth[index] = savedDepth[saved]!; });
    const savedSlope = world.slopeClass[cell]!;
    world.slopeClass[cell] = SLOPE.steep;
    expect(isPaintedCoverCell(createFieldCoverContext(world, full), point.x, point.z)).toBe(false);
    world.slopeClass[cell] = savedSlope;
    excludeRoadFieldCover(world, [{ end: { x: x + 1.5, z: point.z }, start: { x: x - 0.5, z: point.z },
      tier: "dirt" }]);
    expect(isPaintedCoverCell(createFieldCoverContext(world, full), point.x, point.z)).toBe(false);
    excludeRoadFieldCover(world, []);
    setFieldCropCoverCells(world, new Set([cell]));
    expect(isPaintedCoverCell(createFieldCoverContext(world, full), point.x, point.z)).toBe(false);
    setFieldCropCoverCells(world, new Set());
    setBuildingGroundCoverCells(world, 1, [cell]);
    expect(isPaintedCoverCell(createFieldCoverContext(world, full), point.x, point.z)).toBe(false);
    clearBuildingGroundCoverCells(world, 1);
    expect(isPaintedCoverCell(createFieldCoverContext(world, full), point.x, point.z)).toBe(true);
  });

  it("removes natural and painted grass in a brush area until grass is painted again", () => {
    const world = buildWorld("meadow");
    const fog = createVertexFog(world);
    const before = buildFieldCoverInstances(world, fog, 6);
    const shells = new Set([COVER.openShell, COVER.seaSnailShell, COVER.seaStar, COVER.seashell, COVER.snailShell]);
    let index = -1;
    for (let at = 0; at < before.count; at += 1)
      if (!shells.has(getMeshKind(before.meshIds[at]!))) { index = at; break; }
    expect(index).toBeGreaterThanOrEqual(0);
    const x = Math.floor(before.x[index]!), z = Math.floor(before.z[index]!);
    const cell = z * world.cellsX + x;
    const cellOf = (cover: ReturnType<typeof buildFieldCoverInstances>, at: number) =>
      Math.floor(cover.z[at]!) * world.cellsX + Math.floor(cover.x[at]!);
    expect(Array.from({ length: before.count }, (_, at) => at).some(at => cellOf(before, at) === cell))
      .toBe(true);
    expect(suppressCoverRegion(world, { maxX: x, maxZ: z, minX: x, minZ: z })).toBe(1);
    expect(isCoverSuppressed(world, cell)).toBe(true);
    const removed = buildFieldCoverInstances(world, fog, 6);
    expect(Array.from({ length: removed.count }, (_, at) => at).some(at => cellOf(removed, at) === cell))
      .toBe(false);
    expect(paintCoverCells(world, [cell], paintValueOf(COVER.shortGrass), 3)).toBe(1);
    expect(isCoverSuppressed(world, cell)).toBe(false);
    const restored = buildFieldCoverInstances(world, fog, 6);
    expect(Array.from({ length: restored.count }, (_, at) => at).some(at => cellOf(restored, at) === cell))
      .toBe(true);
  });

  it("round-trips painted grass and its full density through a saved map", async () => {
    const world = buildWorld("meadow");
    const cell = Math.floor(world.cellsX * world.cellsZ / 2);
    expect(paintCoverCells(world, [cell], paintValueOf(COVER.jungleGrass), 37)).toBe(1);
    expect(world.coverDensity?.[cell]).toBe(37);
    const bytes = await writeMapFile(world, { animals: [], name: "biome-grass", savedAt: 1, source: "test" });
    const loaded = await readMapFile(bytes);
    expect(loaded.world.coverPaint?.[cell]).toBe(paintValueOf(COVER.jungleGrass));
    expect(loaded.world.coverDensity?.[cell]).toBe(37);
    expect(getPaintedCoverDensity(loaded.world, cell)).toBe(37);
  });

  it("keeps painted grass in the editor undo history", () => {
    const world = buildWorld("meadow");
    const cell = Math.floor(world.cellsX * world.cellsZ / 2);
    const snapshot = createWorldSnapshot(world, null);
    snapshot.capture();
    paintCoverCells(world, [cell], paintValueOf(COVER.savannaGrass));
    const diff = snapshot.diff();
    expect(diff).not.toBeNull();
    applyWorldDiff(world, null, diff!, "before");
    expect(world.coverPaint?.[cell] ?? 0).toBe(0);
    applyWorldDiff(world, null, diff!, "after");
    expect(world.coverPaint?.[cell]).toBe(paintValueOf(COVER.savannaGrass));
  });
});
