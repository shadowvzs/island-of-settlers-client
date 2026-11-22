import { describe, expect, it } from "vitest";

import type { RockContact } from "../src/render-common/rocks/rock-contact";
import { type PebbleOptions, placeContactPebbles } from "../src/render-common/rocks/rock-pebbles";
import { DEFAULT_WORLD_OPTIONS } from "../src/shared/world/generation/generate-world";
import { getVertexCount } from "../src/shared/world/grid-geometry";
import { MATERIAL, MATERIAL_COUNT, ORE, PROP, type WorldData } from "../src/shared/world/world-data";
import { cachedWorld, preloadWorlds } from "./helpers/cached-worlds";

const OPTIONS = { ...DEFAULT_WORLD_OPTIONS, cellsX: 64, cellsZ: 64, erosionDroplets: 1000, seed: 181082136 };

describe("tile generator policy in world generation", () => {
  preloadWorlds(OPTIONS);

  it("places no decorative gravel and no random meadow stones", () => {
    const world = cachedWorld(OPTIONS);
    let gravel = 0;
    for (let vertex = 0; vertex < getVertexCount(world); vertex += 1) {
      gravel += world.splat[vertex * MATERIAL_COUNT + MATERIAL.gravel]!;
    }
    expect(gravel).toBe(0);
    expect([...world.props.types].filter(type => type === PROP.smallRock)).toEqual([]);
  });

  it("keeps the functional mine zones, ore and mine ground without the barren decorative apron", () => {
    const world = cachedWorld(OPTIONS);
    const oreZones = world.mineZones.filter(zone => zone.ore !== ORE.none);
    expect(oreZones.length).toBeGreaterThan(0);
    expect(world.mineZones.filter(zone => zone.ore === ORE.none)).toEqual([]);
    expect(world.oreAmount.some(amount => amount > 0)).toBe(true);
    let mineGround = 0;
    for (let vertex = 0; vertex < getVertexCount(world); vertex += 1) {
      mineGround += world.splat[vertex * MATERIAL_COUNT + MATERIAL.mine]!;
    }
    expect(mineGround).toBeGreaterThan(0);
  });

  it("places no decorative contact pebbles when the gravel tile opts out", () => {
    expect(placeContactPebbles({} as WorldData, {} as RockContact, {} as PebbleOptions)).toEqual([]);
  });
});
