import { hasCliffCells, isCliffBoulderCell, measureCliffDistance } from "../../shared/world/cliff-relief";
import { type GridSize,sampleBilinear } from "../../shared/world/grid-geometry";
import {
  type BufferSoil,
  GREEN_GROUNDS,
  shiftGreenToBuffer} from "../../shared/world/ground-buffer";
import { createFbm, smoothstep } from "../../shared/world/noise";
import { deriveSeed } from "../../shared/world/rng";
import { MATERIAL, MATERIAL_COUNT, type WorldData } from "../../shared/world/world-data";
import { createClearFog, getIslandRocks } from "./island-rock-instances";
import { createMeadowStones } from "./meadow-stones";
import { getFootprintGround } from "./rock-bedding";
import type { RockInstance } from "./rock-instances";
import { getRenderedSkinWeight } from "./rock-skin";
import { createWorldRockTerrain, isInRockArea, type RockTerrain } from "./rock-terrain";

/** Contact samples per cell (the render mesh vertex spacing). */
const CONTACT_RESOLUTION = 2;
/** Width (cells) of the contact band (pebble core, soil rim), jittered by noise between these. */
const BAND_WIDTH: [number, number] = [0.8, 1.4];
/** Smallest footprint radius (cells): small rubble still reaches the half cell contact samples. */
const MIN_FOOTPRINT = 0.6;
/** Rockness above which a sample counts as inside the rock (its band is spread by neighbours). */
const INSIDE_ROCK = 0.95;
/** Contact ranges of the band's pebble core and of its soil rim (the ground chain). */
const GRAVEL_CONTACT: [number, number] = [0.55, 0.85];
const SOIL_CONTACT: [number, number] = [0.02, 0.22];
/** Strength of the uphill soil of a meadow boulder, and the ground slope over which it grows to it. */
const UPHILL_SOIL_STRENGTH = 0.6;
const UPHILL_SOIL_SLOPE: [number, number] = [0.08, 0.35];
/** Mine gravel share of a vertex over which the band is mine gravel itself (mountain apron). */
const MINE_BAND: [number, number] = [0.2, 0.45];

/**
 * Where rock meets the ground, renderer independent: rockness (rock ground, mountain skin, rock
 * footprints) and a pebble band around it (1 at the rock's edge, 0 outside the band).
 */
export interface RockContact {
  /** 1 on a boulder-style Cliff brush wall .. 0 from BOULDER_WALL_REACH cells away (its natural foot). */
  boulderWall: (x: number, z: number) => number;
  contact: (x: number, z: number) => number;
  mountain: (x: number, z: number) => number;
  rockness: (x: number, z: number) => number;
}

const getRockGround = (world: WorldData) =>
  Float32Array.from(
    { length: world.splat.length / MATERIAL_COUNT },
    (_, vertex) => world.splat[vertex * MATERIAL_COUNT + MATERIAL.rock]! / 255
  );

/** Rock ground and the visible mountain skin per contact sample. */
const markRockSurfaces = (world: WorldData, terrain: RockTerrain, grid: GridSize) => {
  const rockGround = getRockGround(world);
  const rockness = new Float32Array((grid.cellsX + 1) * (grid.cellsZ + 1));
  rockness.forEach((_, index) => {
    const x = (index % (grid.cellsX + 1)) / CONTACT_RESOLUTION;
    const z = Math.floor(index / (grid.cellsX + 1)) / CONTACT_RESOLUTION;
    if (!isInRockArea(terrain, x, z)) return;
    const ground = smoothstep(0.35, 0.7, sampleBilinear(world, rockGround, x, z));
    const hasSkin = terrain.mountain(x, z) > 0;
    const skin = hasSkin ? smoothstep(0.2, 0.45, getRenderedSkinWeight(terrain, x, z)) : 0;
    rockness[index] = Math.max(ground, skin);
  });
  return rockness;
};

/** A disc of rockness: where a rock (or the soil banked against it) meets the ground. */
interface Footprint {
  radius: number;
  strength: number;
  x: number;
  z: number;
}

/** Footprint discs into the rockness (each keeps the stronger value). */
const markFootprints = (grid: GridSize, rockness: Float32Array, footprints: Footprint[]) => {
  for (const { radius, strength, x: centreX, z: centreZ } of footprints) {
    const reach = Math.ceil(radius * CONTACT_RESOLUTION);
    const column = Math.round(centreX * CONTACT_RESOLUTION);
    const row = Math.round(centreZ * CONTACT_RESOLUTION);
    for (let z = Math.max(0, row - reach); z <= Math.min(grid.cellsZ, row + reach); z += 1) {
      for (
        let x = Math.max(0, column - reach);
        x <= Math.min(grid.cellsX, column + reach);
        x += 1
      ) {
        const distance = Math.hypot(x / CONTACT_RESOLUTION - centreX, z / CONTACT_RESOLUTION - centreZ);
        const index = z * (grid.cellsX + 1) + x;
        rockness[index] = Math.max(rockness[index]!, strength * smoothstep(radius, radius * 0.6, distance));
      }
    }
  }
};

/** Horizontal half reach of a rock's footprint (its widest ground axis). */
const getGroundReach = ({ axes }: RockInstance) =>
  Math.max(Math.hypot(axes[0][0], axes[0][2]), Math.hypot(axes[2][0], axes[2][2])) * 0.5;

/** Rock footprints (slabs, lips, rubble standing on the ground). */
const toRockFootprints = (rocks: RockInstance[]): Footprint[] => rocks.map((rock) => ({
  radius: Math.max(MIN_FOOTPRINT, 0.84 * getGroundReach(rock)), strength: 1, x: rock.centre[0], z: rock.centre[2]
}));

/**
 * Soil banked against the uphill side of meadow boulders on a slope (owner 2026-12-02: soil and a few stones
 * gather above a bedded stone, grass grows up to the rest of it): a weak disc shifted uphill, so the ground chain
 * turns into soil there and the cover thins, while level ground keeps its grass right up to the stone.
 */
const toUphillSoil = (stones: RockInstance[], terrain: RockTerrain): Footprint[] => stones.flatMap((stone) => {
  if (!stone.detailed) return [];
  const reach = getGroundReach(stone);
  const ground = getFootprintGround(terrain, stone.centre[0], stone.centre[2], reach);
  const strength = UPHILL_SOIL_STRENGTH * smoothstep(...UPHILL_SOIL_SLOPE, ground.slope);
  if (strength <= 0) return [];
  return [{
    radius: Math.max(MIN_FOOTPRINT, reach * 0.8), strength,
    x: stone.centre[0] - ground.downhill[0] * reach * 0.7, z: stone.centre[2] - ground.downhill[1] * reach * 0.7
  }];
});

/** Cells around a boulder-style wall that take its natural foot (owner 2026-12-02: no sandy band). */
const BOULDER_WALL_REACH = 1.6;

/** Closeness to boulder-style walls per contact sample (null on maps without them). */
const markBoulderWalls = (world: WorldData, terrain: RockTerrain, grid: GridSize) => {
  if (!hasCliffCells(world, isCliffBoulderCell)) return null;
  const closeness = new Float32Array((grid.cellsX + 1) * (grid.cellsZ + 1));
  closeness.forEach((_, index) => {
    const x = (index % (grid.cellsX + 1)) / CONTACT_RESOLUTION;
    const z = Math.floor(index / (grid.cellsX + 1)) / CONTACT_RESOLUTION;
    if (!isInRockArea(terrain, x, z)) return;
    const distance = measureCliffDistance(world, x, z, BOULDER_WALL_REACH, isCliffBoulderCell);
    closeness[index] = 1 - smoothstep(0, BOULDER_WALL_REACH, distance);
  });
  return closeness;
};

const isInsideRock = (grid: GridSize, rockness: Float32Array, x: number, z: number) => {
  const stride = grid.cellsX + 1;
  const at = (dx: number, dz: number) =>
    rockness[
      Math.min(grid.cellsZ, Math.max(0, z + dz)) * stride +
        Math.min(grid.cellsX, Math.max(0, x + dx))
    ]!;
  return [at(1, 0), at(-1, 0), at(0, 1), at(0, -1)].every((value) => value >= INSIDE_ROCK);
};

/** The band: every rock sample spreads a linear falloff over its noise-jittered band width. */
const spreadContact = (grid: GridSize, rockness: Float32Array, seed: number) => {
  const widthNoise = createFbm(deriveSeed(seed, "rock-contact"), { octaves: 2 });
  const contact = Float32Array.from(rockness);
  const stride = grid.cellsX + 1;
  rockness.forEach((value, index) => {
    const column = index % stride;
    const row = Math.floor(index / stride);
    if (value < 0.05 || isInsideRock(grid, rockness, column, row)) return;
    const jitter = smoothstep(-0.5, 0.5, widthNoise(column * 0.15, row * 0.15));
    const width = BAND_WIDTH[0] + (BAND_WIDTH[1] - BAND_WIDTH[0]) * jitter;
    const reach = Math.ceil(width * CONTACT_RESOLUTION);
    for (let z = Math.max(0, row - reach); z <= Math.min(grid.cellsZ, row + reach); z += 1) {
      for (
        let x = Math.max(0, column - reach);
        x <= Math.min(grid.cellsX, column + reach);
        x += 1
      ) {
        const distance = Math.hypot(x - column, z - row) / CONTACT_RESOLUTION;
        const strength = value * (1 - distance / width);
        if (strength > contact[z * stride + x]!) contact[z * stride + x] = strength;
      }
    }
  });
  return contact;
};

const createRockContact = (
  world: WorldData,
  area?: (x: number, z: number) => boolean
): RockContact => {
  const terrain = { ...createWorldRockTerrain(world, createClearFog(world)), area };
  const grid: GridSize = {
    cellsX: world.cellsX * CONTACT_RESOLUTION,
    cellsZ: world.cellsZ * CONTACT_RESOLUTION
  };
  const rockness = markRockSurfaces(world, terrain, grid);
  markFootprints(grid, rockness, toRockFootprints(getIslandRocks(world, terrain)));
  markFootprints(grid, rockness, toUphillSoil(createMeadowStones(world, terrain, () => 0), terrain));
  const contact = spreadContact(grid, rockness, world.seed);
  const boulderWalls = markBoulderWalls(world, terrain, grid);
  const sample = (values: Float32Array) => (x: number, z: number) =>
    sampleBilinear(grid, values, x * CONTACT_RESOLUTION, z * CONTACT_RESOLUTION);
  return {
    boulderWall: boulderWalls ? sample(boulderWalls) : () => 0,
    contact: sample(contact),
    mountain: (x, z) => terrain.height(x, z) < 6.8 && sampleBilinear(world, world.waterDepth, x, z) <= 0
      ? smoothstep(0.02, 0.15, terrain.mountain(x, z)) : 0,
    rockness: sample(rockness)
  };
};

const contacts = new WeakMap<WorldData, RockContact>();

/** The rocks or heights changed (map editor terrain edits): the contact is built again. */
export const forgetRockContact = (world: WorldData) => {
  contacts.delete(world);
};

/**
 * The rock contact of an area only (map editor rebuilds of an edited area, the area includes a
 * margin for the band): the rest of the island has none, so it is not measured.
 */
export const useAreaRockContact = (world: WorldData, area: (x: number, z: number) => boolean) => {
  contacts.set(world, createRockContact(world, area));
};

/** The island's rock contact (built once per world, shared by ground, cover and pebbles). */
export const getRockContact = (world: WorldData) => {
  const known = contacts.get(world);
  if (known) return known;
  const contact = createRockContact(world);
  contacts.set(world, contact);
  return contact;
};

/** Share of the weights that is mine gravel. */
const getMineShare = (weights: Float32Array) => {
  let total = 0;
  for (const weight of weights) total += weight;
  return total > 0 ? weights[MATERIAL.mine]! / total : 0;
};

/**
 * Feathers the ground chain onto render splat weights (one value per material) around rock the
 * generation splat does not know (mountain skin, rock slabs): green ground turns into pebbles in
 * the band's core and into the theme's soil at its rim, so pebbles never touch grass. On a
 * mountain's apron the band is the mine gravel itself (rock -> mine gravel, no soil between).
 */
const MINE_BUFFER_GROUNDS = [...GREEN_GROUNDS, MATERIAL.dirt, MATERIAL.sand, MATERIAL.gravel];

/**
 * The natural foot of a boulder-style cliff wall (owner 2026-12-02) instead of the pebble and sand band: the
 * surrounding ground keeps most of its tile, with a share of earth (the theme's sand goes to earth too); the scree
 * stones come from the ground's stone variant (see paintBoulderWall in chunk-sampling).
 */
export const shiftToCliffFoot = (weights: Float32Array, contact: number, soil: BufferSoil) => {
  const earth = { dirt: soil.dirt + soil.sand, sand: 0, snow: soil.snow };
  shiftGreenToBuffer(weights, 0, 0.4 * smoothstep(0.05, 0.6, contact), earth);
};

export const shiftToRockBuffer = (
  weights: Float32Array,
  contact: number,
  soil: BufferSoil,
  mountain = 0
) => {
  const band = smoothstep(...SOIL_CONTACT, contact);
  const mine = Math.max(mountain, smoothstep(...MINE_BAND, getMineShare(weights)));
  const share = mine * smoothstep(0.12, 0.55, contact);
  // The old green-only shift left pre-existing brown dirt untouched at actual rock feet.
  // Shift every dry soil here; snow and rock keep their original shares.
  let moved = 0;
  for (const material of MINE_BUFFER_GROUNDS) {
    moved += weights[material]! * share;
    weights[material] = weights[material]! * (1 - share);
  }
  weights[MATERIAL.mine] = weights[MATERIAL.mine]! + moved;
  shiftGreenToBuffer(weights, smoothstep(...GRAVEL_CONTACT, contact), band, soil);
};
