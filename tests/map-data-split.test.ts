import { describe, expect, it } from "vitest";

import { base64ToBytes } from "../../island-of-settlers-shared/src/save-map-delta";
import { createGameSave, readGameSave } from "../src/shared/settlement/game-save";
import type { SettlementSaveV1 } from "../src/shared/settlement/settlement-save-state";
import { deriveWorldLayers } from "../src/shared/world/derived-world";
import { createMapScenario } from "../src/shared/world/map-scenario";
import { compressBytes, decompressBytes } from "../src/shared/world/save/map-bytes";
import { MAP_PREFIX_BYTES, type MapHeader } from "../src/shared/world/save/map-format";
import { isWorldStateLayerName } from "../src/shared/world/save/map-layers";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { type MapSaveInput, writeMapFile } from "../src/shared/world/save/map-writer";
import { FOG, ORE } from "../src/shared/world/world-data";
import { SMALL_EDITOR_WORLD } from "./editor-spots";
import { cachedWorld, preloadWorlds } from "./helpers/cached-worlds";

preloadWorlds(SMALL_EDITOR_WORLD);

const INPUT: MapSaveInput = { animals: [], name: "Split island", savedAt: 1_700_000_000_000, source: "test" };
const POT = "roadDecoration:roman-rusticated-arch:marble";

/** The content-grouped JSON header of a gzip map file. */
const readHeader = async (file: Uint8Array): Promise<MapHeader> => {
  const payload = await decompressBytes(file.subarray(MAP_PREFIX_BYTES), "gzip");
  const length = new DataView(payload.buffer).getUint32(0, true);
  return JSON.parse(new TextDecoder().decode(payload.subarray(4, 4 + length))) as MapHeader;
};

const rewriteHeader = async (file: Uint8Array, change: (header: Record<string, unknown>) => void) => {
  const payload = await decompressBytes(file.subarray(MAP_PREFIX_BYTES), "gzip");
  const length = new DataView(payload.buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(payload.subarray(4, 4 + length))) as Record<string, unknown>;
  change(header);
  const text = new TextEncoder().encode(JSON.stringify(header));
  const next = new Uint8Array(4 + text.length + payload.length - 4 - length);
  new DataView(next.buffer).setUint32(0, text.length, true);
  next.set(text, 4);
  next.set(payload.subarray(4 + length), 4 + text.length);
  return new Uint8Array([...file.subarray(0, MAP_PREFIX_BYTES), ...(await compressBytes(next, "gzip"))]);
};

const andMineZone = (world: ReturnType<typeof cachedWorld>) => {
  if (!world.mineZones.length) world.mineZones.push({
    cellCount: 0, centreX: 0, centreZ: 0, id: 1, ore: ORE.coal, richness: 1, surveyed: false
  });
  return world.mineZones[0]!;
};

describe("map content / player state split", () => {
  it("writes a content profile: authored content and scenario stay, player world state does not", async () => {
    const world = cachedWorld(SMALL_EDITOR_WORLD);
    const cells = world.cellsX * world.cellsZ;
    world.scenario = { ...createMapScenario(), kind: "adventure", landing: { x: 20, z: 20 } };
    world.authoredDecorations = [{ id: 2, item: POT, x: 30.25, yaw: 1.5, z: 31.75 }];
    world.nextAuthoredObjectId = 3;
    world.fog.fill(FOG.visible);
    world.permanentFog = world.fog.slice();
    world.fogRevision = 9;
    world.exploredRevision = 4;
    world.buildRevision = 7;
    world.terrainRevision = 5;
    world.clearedStoneGround = new Uint8Array(cells);
    world.clearedStoneGround[19] = 1;
    world.roadGradeBase = world.heights.slice();
    world.roadGradeApplied = world.heights.slice();
    world.surveyedBeforeReveal = [[1, true]];
    world.shoreShellMoves = [1, 2, 3];
    const zone = andMineZone(world);
    zone.surveyed = true;
    const expectedFog = deriveWorldLayers(world).fog;

    const file = await writeMapFile(world, INPUT);
    const header = await readHeader(file);
    expect(header.profile).toBe("map");
    expect(header.content.scenario).toEqual(world.scenario);
    expect(header.content.authoredDecorations).toEqual(world.authoredDecorations);
    expect(header.content.nextAuthoredObjectId).toBe(3);
    expect(header.content.mineZones.every(entry => entry.surveyed === false)).toBe(true);
    expect(header.content).not.toHaveProperty("fog");
    expect(header.content).not.toHaveProperty("permanentFog");
    expect(header.content).not.toHaveProperty("clearedStoneGround");
    expect(header.content).not.toHaveProperty("roadGradeApplied");
    expect(header.chunks.filter(chunk => isWorldStateLayerName(chunk.name))).toEqual([]);

    const loaded = await readMapFile(file);
    expect(loaded.profile).toBe("map");
    expect(loaded.world.scenario).toEqual(world.scenario);
    expect(loaded.world.authoredDecorations).toEqual(world.authoredDecorations);
    expect(loaded.world.nextAuthoredObjectId).toBe(3);
    expect(loaded.world.mineZones.every(entry => entry.surveyed === false)).toBe(true);
    // Derived load layers are rebuilt; the writer never stores runtime fog or revisions.
    expect(loaded.world.fog).toEqual(expectedFog);
    expect(loaded.world.normals).toEqual(deriveWorldLayers(world).normals);
    expect(loaded.world.permanentFog).toBeUndefined();
    expect(loaded.world.fogRevision).toBeUndefined();
    expect(loaded.world.exploredRevision).toBeUndefined();
    expect(loaded.world.buildRevision).toBeUndefined();
    expect(loaded.world.terrainRevision).toBeUndefined();
    expect(loaded.world.clearedStoneGround).toBeUndefined();
    expect(loaded.world.roadGradeBase).toBeUndefined();
    expect(loaded.world.roadGradeApplied).toBeUndefined();
    expect(loaded.world.shoreShellMoves).toBeUndefined();
    expect(loaded.world.surveyedBeforeReveal).toBeUndefined();
  });

  it("rejects player world layers planted in a content profile", async () => {
    const file = await writeMapFile(cachedWorld(SMALL_EDITOR_WORLD), INPUT);
    const forged = await rewriteHeader(file, header => {
      (header.content as Record<string, unknown>).fog = "player";
    });
    await expect(readMapFile(forged)).rejects.toThrow(/player state in a map/);
    const layered = await rewriteHeader(file, header => {
      const chunks = header.chunks as { length: number; name: string; type: string }[];
      chunks.push({ length: 1, name: "clearedStoneGround", type: "u8" });
    });
    await expect(readMapFile(layered)).rejects.toThrow(/player world layers in a map/);
  });

  it("keeps player-produced world layers in a game snapshot and restores game progress", async () => {
    const world = cachedWorld(SMALL_EDITOR_WORLD);
    const cells = world.cellsX * world.cellsZ;
    world.fog.fill(FOG.discovered);
    world.permanentFog = world.fog.slice();
    world.clearedStoneGround = new Uint8Array(cells);
    world.clearedStoneGround[19] = 1;
    world.roadGradeBase = world.heights.slice();
    world.roadGradeApplied = world.heights.slice();
    world.roadGradeApplied[42] = world.roadGradeApplied[42]! + 0.5;
    const zone = andMineZone(world);
    zone.surveyed = true;
    const settlement = { world: { cellsX: world.cellsX, cellsZ: world.cellsZ, seed: world.seed } } as
      SettlementSaveV1;

    const saved = await createGameSave(world, settlement, INPUT);
    const header = await readHeader(base64ToBytes(saved.map));
    expect(header.profile).toBe("game");
    expect(header.chunks.map(chunk => chunk.name).some(isWorldStateLayerName)).toBe(true);
    expect(header.content.mineZones[0]!.surveyed).toBe(false);
    // A game save starts from the map's sector fog; saved temporary sight becomes discovered.
    const startingFog = deriveWorldLayers(world).fog;
    const expectedFog = Uint8Array.from(startingFog, value =>
      value === FOG.visible ? FOG.visible : FOG.discovered);

    const loaded = await readGameSave(JSON.parse(JSON.stringify(saved)));
    expect(loaded.map.profile).toBe("game");
    expect(loaded.map.world.clearedStoneGround).toEqual(world.clearedStoneGround);
    expect(loaded.map.world.roadGradeBase).toEqual(world.roadGradeBase);
    expect(loaded.map.world.roadGradeApplied).toEqual(world.roadGradeApplied);
    expect(loaded.map.world.fog).toEqual(expectedFog);
    expect(loaded.map.world.mineZones.find(entry => entry.id === zone.id)?.surveyed).toBe(true);
  });
});
