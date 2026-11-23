import { describe, expect, it } from "vitest";

import { listFitCandidates } from "../src/app/build-overlay/building-fit-spots";
import { createRoadTraversal } from "../src/shared/settlement/road-traversal";
import { foundationCellReason } from "../src/shared/settlement/settlement-placement";
import { BUILDING_FOOTPRINTS, MINE_FOOTPRINT } from "../src/shared/world/building-footprints";
import { fitsFootprint } from "../src/shared/world/building-space";
import { createEditGround, refreshBuildLayers } from "../src/shared/world/editing/build-refresh";
import { paintGround } from "../src/shared/world/editing/ground-paint";
import { DEFAULT_WORLD_OPTIONS } from "../src/shared/world/generation/generate-world";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { writeMapFile } from "../src/shared/world/save/map-writer";
import {
  createTileBuildable, getCellMaterial, TILE_ACCESS, tileAllowsAccess, tileBuildableForMaterial
} from "../src/shared/world/tile-buildable";
import { BLOCKING, BUILD, MATERIAL, SLOPE, type WorldData } from "../src/shared/world/world-data";
import { cachedWorld,preloadWorlds } from "./helpers/cached-worlds";

const OPTIONS = { ...DEFAULT_WORLD_OPTIONS, cellsX: 96, cellsZ: 96, erosionDroplets: 8000, seed: 181082136 };
preloadWorlds(OPTIONS);

/** A flat synthetic site: every cell the same build class and catalog build policy. */
const site = (size: number, buildClass: number, tileBuildable: number) => ({
  buildClass: new Uint8Array(size * size).fill(buildClass),
  cellsX: size,
  cellsZ: size,
  heights: new Float32Array((size + 1) ** 2).fill(1),
  tileBuildable: new Uint8Array(size * size).fill(tileBuildable)
});

describe("tileBuildable layer", () => {
  it("has the catalog policy of the dominant splat material on every generated cell", () => {
    const world = cachedWorld(OPTIONS);
    expect(world.tileBuildable).toBeDefined();
    expect(world.tileBuildable).toHaveLength(world.cellsX * world.cellsZ);
    const counts = new Map<number, number>();
    for (let cell = 0; cell < world.tileBuildable!.length; cell += 1) {
      const material = getCellMaterial(world, cell);
      const policy = world.tileBuildable![cell]!;
      expect(policy).toBe(tileBuildableForMaterial(material));
      if (material === MATERIAL.rock) expect(policy).toBe(0);
      if (material === MATERIAL.mine) expect(policy).toBe(2);
      for (const normal of [MATERIAL.grass, MATERIAL.lushGrass, MATERIAL.forestFloor, MATERIAL.dirt, MATERIAL.sand,
        MATERIAL.snow, MATERIAL.gravel]) if (material === normal) expect(policy).toBe(1);
      counts.set(material, (counts.get(material) ?? 0) + 1);
    }
    expect(counts.get(MATERIAL.rock) ?? 0).toBeGreaterThan(0);
    expect(counts.get(MATERIAL.mine) ?? 0).toBeGreaterThan(0);
  });

  it("is derived again when a map is read, without being a stored layer", async () => {
    const world = cachedWorld(OPTIONS);
    const bytes = await writeMapFile(world, {
      animals: [], name: "tile-buildable", savedAt: 1_700_000_000_000, source: "test"
    });
    const loaded = (await readMapFile(bytes)).world;
    expect(loaded.tileBuildable).toHaveLength(world.cellsX * world.cellsZ);
    expect(loaded.tileBuildable).toEqual(createTileBuildable(loaded));
  });

  it("refreshes the painted cell after a ground edit", () => {
    const world = cachedWorld(OPTIONS);
    const ground = createEditGround(world);
    const paint = paintGround(world, {
      material: MATERIAL.rock, radius: 4, softness: 0.5, strength: 1,
      x: Math.floor(world.start.x) + 1.5, z: Math.floor(world.start.z) + 1.5
    });
    refreshBuildLayers(world, ground, paint.cells);
    let changed = -1;
    for (let cell = paint.cells.minZ * world.cellsX + paint.cells.minX;
      cell <= paint.cells.maxZ * world.cellsX + paint.cells.maxX; cell += 1) {
      if (getCellMaterial(world, cell) === MATERIAL.rock) { changed = cell; break; }
    }
    expect(changed).toBeGreaterThanOrEqual(0);
    expect(world.tileBuildable![changed]).toBe(0);
  });
});

describe("catalog build policy in the building rules", () => {
  it("rejects a normal building on mine gravel and allows a mine there", () => {
    const world = {
      blocking: new Uint8Array(2),
      buildCap: new Uint8Array(2).fill(BUILD.large),
      buildClass: new Uint8Array(2).fill(BUILD.mine),
      slopeClass: new Uint8Array(2).fill(SLOPE.flat),
      tileBuildable: new Uint8Array([2, 1])
    };
    expect(foundationCellReason(world, 0, false)).not.toBeNull();
    expect(foundationCellReason(world, 0, true)).toBeNull();
  });

  it("lets a mine footprint extend over normal ground while a normal building still needs normal ground", () => {
    const world = {
      blocking: new Uint8Array(3),
      buildCap: new Uint8Array(3).fill(BUILD.large),
      buildClass: new Uint8Array(3).fill(BUILD.large),
      slopeClass: new Uint8Array(3).fill(SLOPE.flat),
      tileBuildable: new Uint8Array([2, 1, 0])
    };
    expect(foundationCellReason(world, 1, true)).toBeNull();
    expect(foundationCellReason(world, 1, false)).toBeNull();
    expect(foundationCellReason(world, 2, true)).not.toBeNull();
    expect(foundationCellReason(world, 2, false)).not.toBeNull();
  });

  it("keeps footprint packing working without the optional layer and reads it when present", () => {
    const normal = site(3, BUILD.large, 2);
    expect(fitsFootprint(normal, new Uint8Array(9), 0, 0, BUILDING_FOOTPRINTS.standard)).toBe(false);
    normal.tileBuildable.fill(1);
    expect(fitsFootprint(normal, new Uint8Array(9), 0, 0, BUILDING_FOOTPRINTS.standard)).toBe(true);
    const legacy = { ...site(3, BUILD.large, 1), tileBuildable: undefined };
    expect(fitsFootprint(legacy, new Uint8Array(9), 0, 0, BUILDING_FOOTPRINTS.standard)).toBe(true);

    const mine = site(3, BUILD.mine, 1);
    expect(fitsFootprint(mine, new Uint8Array(9), 0, 0, MINE_FOOTPRINT)).toBe(true);
    mine.tileBuildable.fill(2);
    expect(fitsFootprint(mine, new Uint8Array(9), 0, 0, MINE_FOOTPRINT)).toBe(true);
    mine.tileBuildable.fill(0);
    expect(fitsFootprint(mine, new Uint8Array(9), 0, 0, MINE_FOOTPRINT)).toBe(false);
  });

  it("leaves the access strip on passability, not the material policy", () => {
    const normal = site(3, BUILD.large, 1);
    for (const cell of [2, 5, 6, 7, 8]) {
      normal.buildClass[cell] = BUILD.flag;
      normal.tileBuildable[cell] = 0;
    }
    expect(fitsFootprint(normal, new Uint8Array(9), 0, 0, BUILDING_FOOTPRINTS.standard)).toBe(true);
  });

  it("uses the same policy in the building overlay prefilter", () => {
    const owned = new Uint8Array(9).fill(1);
    const world = {
      blocking: new Uint8Array(9).fill(BLOCKING.free),
      buildCap: new Uint8Array(9).fill(BUILD.large),
      buildClass: new Uint8Array(9).fill(BUILD.large),
      cellsX: 3,
      cellsZ: 3,
      slopeClass: new Uint8Array(9).fill(SLOPE.flat),
      tileBuildable: new Uint8Array(9).fill(2)
    } as unknown as WorldData;
    expect([...listFitCandidates(world, owned, 2, 2, false)]).toEqual([]);
    expect([...listFitCandidates(world, owned, 2, 2, true)]).not.toEqual([]);
    world.tileBuildable!.fill(1);
    expect([...listFitCandidates(world, owned, 2, 2, false)]).not.toEqual([]);
    expect([...listFitCandidates(world, owned, 2, 2, true)]).not.toEqual([]);
  });
});

describe("tileAccess layer", () => {
  it("is derived on generation and load, allows roads and fields on every catalog tile today", () => {
    const world = cachedWorld(OPTIONS);
    expect(world.tileAccess).toHaveLength(world.cellsX * world.cellsZ);
    expect(world.tileAccess!.every(bits => bits === (TILE_ACCESS.road | TILE_ACCESS.field))).toBe(true);
  });

  it("keeps roads off a cell whose catalog tile refuses them", () => {
    const world = cachedWorld(OPTIONS);
    const x = Math.floor(world.start.x), z = Math.floor(world.start.z);
    const cell = z * world.cellsX + x;
    const traversal = createRoadTraversal(world, {});
    expect(traversal.blocked(x + 0.5, z + 0.5)).toBe(world.blocking[cell] !== BLOCKING.free);
    world.tileAccess![cell] = TILE_ACCESS.field;
    expect(tileAllowsAccess(world, cell, TILE_ACCESS.road)).toBe(false);
    expect(tileAllowsAccess(world, cell, TILE_ACCESS.field)).toBe(true);
    expect(createRoadTraversal(world, {}).blocked(x + 0.5, z + 0.5)).toBe(true);
  });
});
