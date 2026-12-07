import { beforeAll, describe, expect, it } from "vitest";

import { formationMeshReady } from "../src/render-common/formations/formation-mesh";
import { sampleSmooth } from "../src/shared/world/grid-geometry";
import type { WorldData } from "../src/shared/world/world-data";
import { collectSkirts, collectTerrain } from "./helpers/cliff-scene";
import { switchback16World } from "./helpers/cliff-world";
import {
  type ProbeRegion, sceneOf, showsOpenAirHole, showsSteepTerrain, type Vec3, VIEW_DIRECTIONS
} from "./helpers/ray-scene";

/** Half the probed square (cells) round a spot and the step (cells) of its aim points. */
const PROBE_SPAN = 12;
const PROBE_STEP = 0.5;
/** Distance (world units) back along a view ray from its aim point to its origin (over the tallest hill). */
const RAY_BACK = 60;
/** Chunk size (cells) of the meshes collectTerrain and collectSkirts gather round a spot. */
const CHUNK = 32;

/** The four chunks collectTerrain and collectSkirts gather round a spot: their back faces at its edge are no holes. */
const regionAround = ([x, z]: readonly [number, number]): ProbeRegion => {
  const minX = Math.floor((x - CHUNK / 2) / CHUNK) * CHUNK, minZ = Math.floor((z - CHUNK / 2) / CHUNK) * CHUNK;
  return { maxX: minX + 2 * CHUNK, maxZ: minZ + 2 * CHUNK, minX, minZ };
};

/** A view ray's origin RAY_BACK before its aim point. */
const aimFrom = ([x, y, z]: Vec3, direction: Vec3): Vec3 =>
  [x - direction[0] * RAY_BACK, y - direction[1] * RAY_BACK, z - direction[2] * RAY_BACK];

/**
 * Open-air holes (High and Minimal sets) that the view rays of every VIEW_DIRECTIONS tilt and yaw aimed at the ground
 * round a spot show, and the steep terrain shards (High) those aimed through the sea-level plane under it meet first
 * (owner gate methods, 2026-12-07: the plane's rays sweep the walls as well).
 */
const probeSpot = (world: WorldData, spot: readonly [number, number]) => {
  const terrain = collectTerrain(world, spot), skirts = collectSkirts(world, spot);
  const terrainTriangles = sceneOf(terrain).corners.length / 9, region = regionAround(spot);
  const groundAt = (x: number, z: number) => sampleSmooth(world, world.heights, x, z);
  const full = sceneOf([...terrain, ...skirts.full]), lite = sceneOf([...terrain, ...skirts.lite]);
  const counts = { fullHoles: 0, liteHoles: 0, shards: 0 };
  for (const direction of VIEW_DIRECTIONS) {
    for (let dz = -PROBE_SPAN; dz <= PROBE_SPAN; dz += PROBE_STEP) {
      for (let dx = -PROBE_SPAN; dx <= PROBE_SPAN; dx += PROBE_STEP) {
        const x = spot[0] + dx, z = spot[1] + dz;
        const ground = aimFrom([x, groundAt(x, z), z], direction), sea = aimFrom([x, 0, z], direction);
        if (showsOpenAirHole(full, ground, direction, groundAt, region)) counts.fullHoles += 1;
        if (showsOpenAirHole(lite, ground, direction, groundAt, region)) counts.liteHoles += 1;
        if (showsSteepTerrain(full, sea, direction, terrainTriangles)) counts.shards += 1;
      }
    }
  }
  return counts;
};

/**
 * Probed spots of the switchback16 layout with their most holes and shards (measured 2026-12-07 with the tall-fill
 * retaining walls; master 83ac604 before them: slot 24/27 holes and 1180 shards, wall 2/2 and 500, bend 11/7 and
 * 8538, one ray fewer each: the fixture's cut north edge and a lite slit at 186, 107). The shard bounds were raised
 * from 801, 398 and 8254 when a walked lip stopped standing on the smoothing's overshoot past a wall's edge (the
 * captures read better). A change of the cliff skirt or upright must stay at or under them.
 */
const GATES = [
  { fullHoles: 13, liteHoles: 13, name: "hairpin slot", shards: 815, spot: [200, 80] },
  { fullHoles: 0, liteHoles: 0, name: "tall hairpin wall", shards: 408, spot: [200, 60] },
  { fullHoles: 12, liteHoles: 8, name: "diagonal bend", shards: 8256, spot: [174, 105] }
] as const;

describe("ramp view gates (switchback16 layout)", () => {
  beforeAll(() => formationMeshReady);
  const world = switchback16World();
  for (const { name, spot, ...most } of GATES) {
    it(`keeps holes and terrain shards at the ${name} at or under the gate`, () => {
      const counts = probeSpot(world, spot);
      expect(counts.fullHoles).toBeLessThanOrEqual(most.fullHoles);
      expect(counts.liteHoles).toBeLessThanOrEqual(most.liteHoles);
      expect(counts.shards).toBeLessThanOrEqual(most.shards);
    }, 300_000);
  }
});
