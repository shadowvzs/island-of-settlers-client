import { describe, expect, it } from "vitest";

import type { AppParams } from "../src/app/app-params";
import { prepareMapDestination, prepareNewDestination } from "../src/app/island-destination";
import type { IslandBuilders } from "../src/app/pool-builders";
import { loadStartMap } from "../src/app/startup-game";
import { QUALITY_PRESETS } from "../src/render-common/quality";
import { createGameSave, type LoadedGameSave, readGameSave } from "../src/shared/settlement/game-save";
import type { SettlementSaveV1 } from "../src/shared/settlement/settlement-save-state";
import { createMapScenario } from "../src/shared/world/map-scenario";
import { readMapFile } from "../src/shared/world/save/map-reader";
import { type MapSaveInput, writeMapFile } from "../src/shared/world/save/map-writer";
import { FOG, PROP_REMOVED, type WorldData } from "../src/shared/world/world-data";
import { SMALL_EDITOR_WORLD } from "./editor-spots";
import { cachedWorld, preloadWorlds } from "./helpers/cached-worlds";

preloadWorlds(SMALL_EDITOR_WORLD);

const INPUT: MapSaveInput = { animals: [], name: "Baseline island", savedAt: 1_700_000_000_000, source: "test" };
/** `loadStartMap` only reads these two when a starter is passed. */
const PARAMS = { map: null, seedFromUrl: false } as AppParams;

/** A genuine loaded map whose ore (and every other layer) the runtime can mutate. */
const loadedStart = async () => {
  const authored = cachedWorld(SMALL_EDITOR_WORLD);
  authored.oreAmount[0] = 9;
  authored.scenario = createMapScenario();
  authored.authoredDecorations = [{
    id: 1, item: "roadDecoration:roman-rusticated-arch:marble", x: 10, yaw: 0, z: 10
  }];
  authored.nextAuthoredObjectId = 2;
  authored.restoreBaselineName = "Original ground";
  authored.restoreBaselineHeights = authored.heights.slice();
  authored.restoreBaselineWater = authored.waterSurface.slice();
  authored.restoreBaselineLake = new Uint8Array(authored.heights.length);
  const loaded = await readMapFile(await writeMapFile(authored, INPUT));
  const start = await loadStartMap(null, PARAMS, { error: "", loaded }, { keepSource: true });
  if (!start?.loaded || !start.sourceWorld) throw new Error("the starter map has no pristine source");
  return { runtime: start.loaded.world, source: start.sourceWorld, start };
};

const mutateRuntime = (runtime: Awaited<ReturnType<typeof loadedStart>>["runtime"]) => {
  const height = runtime.heights[0]! + 2.5;
  runtime.heights[0] = height;
  runtime.props.types[0] = PROP_REMOVED;
  runtime.oreAmount[0] = 1;
  runtime.fog.fill(FOG.visible);
  return height;
};

describe("pristine map source on start", () => {
  it("clones the loaded world so runtime heights, props, ore and fog cannot change the source", async () => {
    const { runtime, source } = await loadedStart();
    const original = {
      baseline: source.restoreBaselineHeights![0]!,
      decorationX: source.authoredDecorations![0]!.x,
      fog: source.fog[0]!,
      height: source.heights[0]!,
      ore: source.oreAmount[0]!,
      propCount: source.props.count,
      propType: source.props.types[0]!,
      settlers: source.scenario!.settlers
    };
    expect(source.props.count).toBeGreaterThan(0);
    expect(source.heights).not.toBe(runtime.heights);
    expect(source.heights.buffer).not.toBe(runtime.heights.buffer);
    expect(source.props.types.buffer).not.toBe(runtime.props.types.buffer);
    expect(source.authoredDecorations).not.toBe(runtime.authoredDecorations);
    expect(source.scenario).not.toBe(runtime.scenario);

    mutateRuntime(runtime);
    runtime.props.count = 0;
    runtime.authoredDecorations![0]!.x += 5;
    runtime.scenario!.settlers += 1;
    runtime.restoreBaselineHeights![0] = runtime.restoreBaselineHeights![0]! + 3;

    expect(source.heights[0]).toBe(original.height);
    expect(source.props.types[0]).toBe(original.propType);
    expect(source.props.count).toBe(original.propCount);
    expect(source.oreAmount[0]).toBe(original.ore);
    expect(source.fog[0]).toBe(original.fog);
    expect(source.fog).not.toEqual(runtime.fog);
    expect(source.authoredDecorations![0]!.x).toBe(original.decorationX);
    expect(source.scenario!.settlers).toBe(original.settlers);
    expect(source.restoreBaselineHeights![0]).toBe(original.baseline);
  });

  it("writes pristine map content from the source after play and the mutated world from the runtime", async () => {
    const { runtime, source } = await loadedStart();
    const original = {
      height: source.heights[0]!,
      ore: source.oreAmount[0]!,
      propType: source.props.types[0]!
    };

    const mutatedHeight = mutateRuntime(runtime);

    const pristine = await readMapFile(await writeMapFile(source, INPUT));
    expect(pristine.profile).toBe("map");
    expect(pristine.meta.name).toBe(INPUT.name);
    expect(pristine.world.heights[0]).toBe(original.height);
    expect(pristine.world.props.types[0]).toBe(original.propType);
    expect(pristine.world.oreAmount[0]).toBe(original.ore);
    expect(pristine.world.fog).toEqual(source.fog);
    expect(pristine.world.authoredDecorations).toEqual(source.authoredDecorations);
    expect(pristine.world.scenario).toEqual(source.scenario);
    expect(pristine.world.restoreBaselineHeights).toEqual(source.restoreBaselineHeights);

    // The same write from the live world proves the bug this source protects against.
    const live = await readMapFile(await writeMapFile(runtime, INPUT));
    expect(live.world.heights[0]).toBe(mutatedHeight);
    expect(live.world.props.types[0]).toBe(PROP_REMOVED);
    expect(live.world.oreAmount[0]).toBe(1);
  });

  it("keeps writing the mutated live world with profile game for a game save", async () => {
    const { runtime, source } = await loadedStart();
    const originalHeight = source.heights[0]!;
    const mutatedHeight = mutateRuntime(runtime);
    const settlement = {
      world: { cellsX: runtime.cellsX, cellsZ: runtime.cellsZ, seed: runtime.seed }
    } as SettlementSaveV1;

    const saved = await createGameSave(runtime, settlement, INPUT);
    const loaded = await readGameSave(JSON.parse(JSON.stringify(saved)));

    expect(loaded.map.profile).toBe("game");
    expect(loaded.map.world.heights[0]).toBe(mutatedHeight);
    expect(loaded.map.world.props.types[0]).toBe(PROP_REMOVED);
    expect(loaded.map.world.oreAmount[0]).toBe(1);
    expect(source.heights[0]).toBe(originalHeight);
  });

  it("keeps in-page map and generated destination sources pristine through build preparation", async () => {
    const authored = cachedWorld(SMALL_EDITOR_WORLD);
    const originalHeight = authored.heights[0]!;
    const prepareWorld = async (world: WorldData) => {
      world.heights[0] = world.heights[0]! + 4;
      return {} as IslandBuilders;
    };
    const loaded = await readMapFile(await writeMapFile(authored, INPUT));
    const mapDestination = await prepareMapDestination({
      builders: {} as never,
      deps: { prepareWorld, read: async () => ({ error: "", loaded }) },
      fog: false,
      keepMapSource: true,
      nation: "roman",
      params: PARAMS,
      pool: {} as never,
      quality: QUALITY_PRESETS.high,
      revealOre: false,
      slotId: "map-source",
      targetKey: "map:map-source"
    });
    expect(mapDestination.sourceWorld).not.toBe(mapDestination.world);
    expect(mapDestination.sourceWorld?.heights[0]).toBe(originalHeight);
    expect(mapDestination.world.heights[0]).toBe(originalHeight + 4);

    const generated = cachedWorld(SMALL_EDITOR_WORLD);
    const generatedHeight = generated.heights[0]!;
    const newDestination = await prepareNewDestination({
      builders: {} as never,
      deps: { generate: async () => generated, prepareWorld },
      fog: false,
      keepMapSource: true,
      nation: "roman",
      params: PARAMS,
      pool: {} as never,
      quality: QUALITY_PRESETS.high,
      revealOre: false,
      targetKey: "new:map-source",
      worldOptions: { seed: 1 } as never
    });
    expect(newDestination.sourceWorld).not.toBe(newDestination.world);
    expect(newDestination.sourceWorld?.heights[0]).toBe(generatedHeight);
    expect(newDestination.world.heights[0]).toBe(generatedHeight + 4);
  });

  it("keeps no whole-world map copy for a player session", async () => {
    const { start } = await loadedStart();
    const player = await loadStartMap(null, PARAMS, { error: "", loaded: start.loaded });
    expect(player?.loaded).toBe(start.loaded);
    expect(player?.sourceWorld).toBeUndefined();
  });

  it("does not keep a map source for a restored game save", async () => {
    const { start } = await loadedStart();
    const restored = { map: start.loaded } as unknown as LoadedGameSave;

    const loaded = await loadStartMap(restored, PARAMS, start);

    expect(loaded?.loaded).toBe(start.loaded);
    expect(loaded?.sourceWorld).toBeUndefined();
  });
});
