import { readFileSync } from "node:fs";

import { createCliffDabSculpt, createCliffWallSculpt } from "../../src/shared/world/editing/cliffs/cliff-sculpts";
import { isLiftedVertex } from "../../src/shared/world/editing/cliffs/cliff-spikes";
import {
  type CliffBrushSettings, createCliffStroke, getCliffDabRegion
} from "../../src/shared/world/editing/cliffs/cliff-stroke";
import { layoutRamp } from "../../src/shared/world/editing/ramps/ramp-layout";
import { createRampSculpt } from "../../src/shared/world/editing/ramps/ramp-sculpt";
import { applyStampChanges } from "../../src/shared/world/editing/terrain/terrain-apply";
import { createTerrainEditState, type TerrainEditState } from "../../src/shared/world/editing/terrain/terrain-edit-state";
import { EMPTY_REGION, unionRegions } from "../../src/shared/world/grid-geometry";
import { DEFAULT_RAMP, type RampParams } from "../../src/shared/world/ramps";
import { deriveSeed } from "../../src/shared/world/rng";
import { MATERIAL, type WorldData } from "../../src/shared/world/world-data";
import { huntingWorld } from "./hunting-world";

/** A Sheer +1 dab of radius 6 (the Cliff brush defaults of the tests). */
export const SHEER: CliffBrushSettings = {
  levels: 1, mode: "sheer", radius: 6, roughness: 0.4, seed: 7, strength: 0.2, style: "cliff"
};

/** A private copy of the flat hunting world (64 cells): dry ground at height 2, sea level -1, no scenario. */
export const flatWorld = (size = 64) => {
  const world = structuredClone(huntingWorld(size));
  world.waterDepth.fill(0);
  world.waterSurface.fill(world.seaLevel);
  world.riverDistance.fill(64);
  world.coastDistance.fill(32);
  world.lakeWater = undefined;
  world.scenario = undefined;
  world.cliffLift = undefined;
  world.cliffWall = undefined;
  world.cliffStyle = undefined;
  world.settlementGroundClearance = undefined;
  return world;
};

/** One stroke's terrain batch jobs, as the editor queues them: the dabs, then the wall mask on release. */
export const planStroke = (world: WorldData, settings: CliffBrushSettings,
  points: readonly { x: number; z: number }[]) => {
  const stroke = createCliffStroke(settings);
  const dabs = points.map(point => createCliffDabSculpt(world, stroke, point));
  const dabCells = points.reduce((cells, point) =>
    unionRegions(cells, getCliffDabRegion(world, settings, point)), EMPTY_REGION);
  return { sculpts: [...dabs, createCliffWallSculpt(world, stroke, dabCells)], stroke };
};

export const brushStroke = (world: WorldData, state: TerrainEditState, settings: CliffBrushSettings,
  points: readonly { x: number; z: number }[]) => {
  const { sculpts, stroke } = planStroke(world, settings, points);
  applyStampChanges(world, state, [], null, [], sculpts);
  return stroke;
};

/**
 * No lifted vertex stands as a spike or a one-vertex sliver: at most two of its axis neighbours are original ground,
 * never two opposite ones. With `near`, only lifted vertices next to one of those vertices count.
 */
export const findLiftedSpikes = (world: WorldData, near?: ReadonlySet<number>) => {
  const stride = world.cellsX + 1;
  const spikes: number[] = [];
  for (let z = 1; z < world.cellsZ; z += 1) {
    for (let x = 1; x < world.cellsX; x += 1) {
      if (!isLiftedVertex(world.cliffLift, z * stride + x)) continue;
      const neighbours = [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]].map(([nx, nz]) => nz! * stride + nx!);
      if (near && !neighbours.some(vertex => near.has(vertex))) continue;
      const flat = neighbours.map(vertex => !isLiftedVertex(world.cliffLift, vertex));
      const sliver = (flat[0] && flat[1]) || (flat[2] && flat[3]);
      if (flat.filter(Boolean).length >= 3 || sliver) spikes.push(z * stride + x);
    }
  }
  return spikes;
};

/** The ramps applied as the editor queues them (one terrain batch job). */
export const applyRamps = (world: WorldData, state: TerrainEditState, after: RampParams[]) =>
  applyStampChanges(world, state, [], null, [], [createRampSculpt(world, world.ramps ?? [], after)]);

/** Where the ramped tier's ramp starts on its top. */
export const RAMP_TOP = { x: 30, z: 32 } as const;

/** A ramp from inside a centred tier's top east down to the ground (16 cells of path). */
export const createTestRamp = (overrides: Partial<RampParams> = {}): RampParams => ({
  id: 1, landing: 1, path: [RAMP_TOP, { x: 37, z: 32.3 }, { x: 46, z: 32 }], profile: "eased", tile: MATERIAL.dirt,
  width: 6, ...overrides
});

/** A round tier of `levels` (radius 8, smooth outline) at the 64-cell map's centre with the test ramp down it. */
export const rampedTierWorld = (levels = 3) => {
  const world = flatWorld(), state = createTerrainEditState();
  brushStroke(world, state, { ...SHEER, levels, radius: 8, roughness: 0 }, [{ x: 32, z: 32 }]);
  applyRamps(world, state, [createTestRamp()]);
  return world;
};

/** The ramp review's world seed (tools/review/ramp-review.ts) and its +1 spot's plateau centre and ramp. */
const REVIEW_SEED = 123;
export const REVIEW_RAMP_SPOT = [64, 86] as const;
const REVIEW_RAMP_PATH = [{ x: 61, z: 86 }, { x: 64.97, z: 86.31 }, { x: 67.08, z: 86.12 }, { x: 68.77, z: 85.97 }];

/**
 * The ramp review's +1 spot replayed (owner review 2026-12-03, ramp2): a rough +1 Sheer plateau (radius 6) on its
 * level meadow with the review's dragged ramp down its east side, where the wall's end met the ramp with a see-through
 * slit under it.
 */
export const reviewRampWorld = () => {
  const world = flatWorld(128), state = createTerrainEditState();
  world.heights.fill(1.4);
  world.seed = REVIEW_SEED;
  const brush = { ...SHEER, roughness: 0.3, seed: deriveSeed(REVIEW_SEED, "cliff-brush") };
  brushStroke(world, state, brush, [{ x: 58, z: 86 }, { x: 58.05, z: 86 }]);
  applyRamps(world, state, [createTestRamp({ id: 0, path: REVIEW_RAMP_PATH, tile: MATERIAL.dirt })]);
  return world;
};

/** Where the switchback world's legs and their rock retaining walls lie. */
export const SWITCHBACK_SPOT = [52, 56] as const;

/**
 * A width-8 switchback laid by the smart layout down a 4-level Sheer plateau (owner 2026-12-04: rock retaining walls
 * between its legs and along its outer drop).
 */
export const switchbackWorld = () => {
  const world = flatWorld(128), state = createTerrainEditState();
  brushStroke(world, state, { ...SHEER, levels: 4, radius: 10, roughness: 0.3 }, [{ x: 40, z: 64 }]);
  const ramp = { ...DEFAULT_RAMP, id: 1, path: [], width: 8 };
  const layout = layoutRamp(world, [], { aim: { x: 56, z: 64 }, mode: "switchback", ramp, start: { x: 48, z: 64 } });
  if (!layout || layout.refusal) throw new Error(`switchback refused: ${layout?.refusal}`);
  applyRamps(world, state, [{ ...ramp, path: layout.path }]);
  return world;
};

/** The ramp review's left turn (tests/fixtures/turn-left-review.json): its ground, walls and ramp, 160 cells north. */
const TURN_LEFT_FIXTURE_URL = new URL("../fixtures/turn-left-review.json", import.meta.url);
const TURN_LEFT_FIXTURE = JSON.parse(readFileSync(TURN_LEFT_FIXTURE_URL, "utf8")) as {
  cliffLift: number[][]; cliffWall: string[]; heights: number[][]; origin: [number, number];
  ramp: Pick<RampParams, "landing" | "path" | "profile" | "width">;
};
const TURN_LEFT_SHIFT = 160;
/** The ramp review's layout island seed (tools/review/ramp-review.ts RAMP_SET=layout). */
const REVIEW_LAYOUT_SEED = 1234;

/** Where the left turn's bend and the rock retaining wall round its outer corner lie. */
export const TURN_LEFT_SPOT = [62, 52] as const;

/**
 * The ramp review's width-6 left turn down its 5-level Sheer plateau replayed (owner review 2026-12-04,
 * ramp-layout7): the plateau's ground and walls as reviewed, the reviewed ramp laid again. The retaining wall round
 * the bend's outer corner stood a pillar out on the ground there, with arched gaps beside it.
 */
export const turnLeftWorld = () => {
  const { cliffLift, cliffWall, heights, origin, ramp } = TURN_LEFT_FIXTURE;
  const world = flatWorld(128), state = createTerrainEditState(), stride = world.cellsX + 1;
  const [originX, originZ] = [origin[0], origin[1] - TURN_LEFT_SHIFT];
  world.seed = REVIEW_LAYOUT_SEED;
  world.seaLevel = 0;
  world.waterSurface.fill(0);
  world.heights.fill(heights[0]![0]!);
  world.cliffLift = new Float32Array(world.heights.length);
  world.cliffWall = new Uint8Array(world.cellsX * world.cellsZ);
  world.cliffStyle = new Uint8Array(world.cellsX * world.cellsZ);
  heights.forEach((row, dz) => row.forEach((height, dx) => {
    const vertex = (originZ + dz) * stride + originX + dx;
    world.heights[vertex] = height;
    world.cliffLift![vertex] = cliffLift[dz]![dx]!;
  }));
  cliffWall.forEach((row, dz) => [...row].forEach((wall, dx) => {
    world.cliffWall![(originZ + dz) * world.cellsX + originX + dx] = Number(wall);
  }));
  const path = ramp.path.map(({ x, z }) => ({ x, z: z - TURN_LEFT_SHIFT }));
  applyRamps(world, state, [{ ...DEFAULT_RAMP, ...ramp, id: 1, path }]);
  return world;
};

/** A ramp review layout's plateau and ramp (tests/fixtures/ramp-slot-*.json): its lifts, walls and laid ramp. */
export interface SlotFixture {
  cliffLift: number[][];
  cliffStyle: number[][];
  cliffWall: number[][];
  ground: number;
  origin: [number, number];
  ramp: RampParams;
}

export const readSlotFixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8")) as SlotFixture;

/** A fixture's plateau on a flat world of `size` cells (no ramp yet). */
export const createSlotWorld = (fixture: SlotFixture, size = 128) => {
  const world = flatWorld(size), stride = world.cellsX + 1, [originX, originZ] = fixture.origin;
  world.heights.fill(fixture.ground);
  world.cliffLift = new Float32Array(world.heights.length);
  world.cliffWall = new Uint8Array(world.cellsX * world.cellsZ);
  world.cliffStyle = new Uint8Array(world.cellsX * world.cellsZ);
  fixture.cliffLift.forEach((row, dz) => row.forEach((lift, dx) => {
    const vertex = (originZ + dz) * stride + originX + dx;
    world.cliffLift![vertex] = lift;
    world.heights[vertex] = fixture.ground + lift;
  }));
  fixture.cliffWall.forEach((row, dz) => row.forEach((wall, dx) => {
    const cell = (originZ + dz) * world.cellsX + originX + dx;
    world.cliffWall![cell] = wall;
    world.cliffStyle![cell] = fixture.cliffStyle[dz]![dx]!;
  }));
  return world;
};

/** Map size (cells) of the ramp review's layout island. */
const LAYOUT_ISLAND_SIZE = 320;

/**
 * The ramp review's switchback16 layout replayed (switchback16-w24, its seed): the +16 terraced hill and the width-24
 * switchback down it, with its tall rock fills and the narrow slot at its middle hairpin.
 */
export const switchback16World = () => {
  const fixture = readSlotFixture("ramp-slot-switchback16");
  const world = createSlotWorld(fixture, LAYOUT_ISLAND_SIZE);
  world.seed = REVIEW_LAYOUT_SEED;
  applyRamps(world, createTerrainEditState(), [fixture.ramp]);
  return world;
};
