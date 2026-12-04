import { describe, expect, it } from "vitest";

import {
  buildEditedRegion, mergeRegionRebuilds, type RegionRebuild, splitRegionRebuild
} from "../src/render-common/map-edit/region-rebuild";
import { listRegionChunks } from "../src/render-common/terrain-chunks";
import { rampedTierWorld } from "./helpers/cliff-world";

const summarize = (rebuild: RegionRebuild) => ({
  chunks: rebuild.chunks.map(({ data, key, mode }) => `${mode} ${key.chunkX},${key.chunkZ} ${data?.positions.length}`)
    .sort(),
  placed: rebuild.placed.length,
  rocks: rebuild.rocks.map(rock => `${rock.chunk} ${rock.data.positions.length}`).sort()
});

describe("split map editor rebuild", () => {
  it("meshes in shares exactly what one whole rebuild meshes", () => {
    const world = rampedTierWorld();
    const cells = { maxX: world.cellsX - 1, maxZ: world.cellsZ - 1, minX: 0, minZ: 0 };
    const request = {
      cells, chunks: listRegionChunks(world, cells), modes: ["terrain" as const], placed: [], waterField: false
    };
    const shares = splitRegionRebuild(world, request, 2);
    expect(shares).toHaveLength(2);
    expect(shares.flatMap(share => share.meshChunks!)).toHaveLength(request.chunks.length);
    const whole = buildEditedRegion(world, request);
    const merged = mergeRegionRebuilds(shares.map(share => buildEditedRegion(world, share)));
    expect(summarize(merged)).toEqual(summarize(whole));
  }, 120_000);
});
