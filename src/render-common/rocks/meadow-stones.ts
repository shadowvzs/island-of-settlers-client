import { smoothstep } from "../../shared/world/noise";
import { createCellRandom, deriveSeed, type Random } from "../../shared/world/rng";
import { PROP, type WorldData } from "../../shared/world/world-data";
import type { Vec3 } from "../props/mesh-builder";
import {
  bedRock, createBeddedFrame, getBeddingShape, getBurialShare, getFootprintGround, isSliver
} from "./rock-bedding";
import { ROCK_ROLE, type RockInstance, scaleFrame, tiltFrame } from "./rock-instances";
import { ROCK_FAMILY, ROCK_VARIANTS } from "./rock-shapes";
import { getGradient, type RockTerrain } from "./rock-terrain";

/**
 * Standalone meadow stones (props smallRock / largeRock, editor pebble patches), drawn by the
 * rock layer with the shared rock material and its close-up detail octave. Shapes follow the
 * stone references: low, broad, wide-based boulders and flattened wedges, bedded in the soil (rock-bedding.ts),
 * one bigger stone with smaller ones and chips around it. The props stay in the world (nav colliders, the dirt / pebble rim of
 * the ground chain); their prop meshes are empty.
 */
const FAMILIES = [ROCK_FAMILY.weathered, ROCK_FAMILY.blocky, ROCK_FAMILY.weathered];
const CHIP_FAMILIES = [ROCK_FAMILY.broken, ROCK_FAMILY.blocky];
/** Base radius (world units at prop scale 1), companion stones and soil chips per kind. */
const STONE_KINDS: Record<number, { chips: number; companions: number; radius: number }> = {
  [PROP.smallRock]: { chips: 2, companions: 2, radius: 0.3 },
  [PROP.largeRock]: { chips: 3, companions: 3, radius: 0.55 },
  [PROP.pebbles]: { chips: 0, companions: 6, radius: 0.11 }
};
/**
 * Companion radius (share of the main stone's): least plus a skewed extra, so most are small and few are large.
 * The whole cluster stays within the envelope road-rock-footprints.ts reserves (1.55 x prop scale).
 */
const COMPANION_SIZE: [number, number] = [0.25, 0.35];
const COMPANION_SKEW = 1.8;
/** Chip radius (share of the main stone's): least and extra. */
const CHIP_SIZE: [number, number] = [0.1, 0.08];
/** A rounded stone's side lies inside its box: share of the box reach where the side meets the soil. */
const SIDE_ROUNDING = 0.85;
/** Ground slope over which companions roll downhill and chips gather uphill. */
const CLUSTER_SLOPE: [number, number] = [0.08, 0.35];
/** Angular spread (radians) of the companions below a stone and of the chips above it. */
const DOWNHILL_FAN = 2;
const UPHILL_FAN = 2.2;
const HIGH_DETAIL_WIDTH = 1;
/** How far a meadow stone's flat face follows the ground plane (a little lean of its own on top). */
const SLOPE_FOLLOW = 0.9;
const LEAN = 0.12;

/** Bedded in the soil (rock-bedding.ts): the footprint is kept, only the height settles to the burial depth. */
const bedStone = (stone: RockInstance, terrain: RockTerrain, burial: number) =>
  bedRock(stone, getBeddingShape(stone), terrain, burial);

export interface StoneRequest {
  centre: [number, number];
  radius: number;
  yaw: number;
}

/**
 * One standalone boulder (detailed stone): broad and low, its flat face along the ground, its long axis turned down
 * the fall line, bedded a size and shape dependent share of its height.
 */
export const createStone = (
  terrain: RockTerrain,
  tint: (x: number, z: number) => number,
  random: Random,
  { centre: [x, z], radius, yaw }: StoneRequest
): RockInstance => {
  const dims: Vec3 = [
    radius * (2.2 + random() * 0.6),
    radius * (0.75 + random() * 0.35),
    radius * (1.7 + random() * 0.5)
  ];
  const bedded = createBeddedFrame(terrain, { follow: SLOPE_FOLLOW, reach: dims[0] * 0.5, x, yaw, z });
  const frame = tiltFrame(bedded, (random() - 0.5) * LEAN, (random() - 0.5) * LEAN);
  const family = FAMILIES[Math.floor(random() * FAMILIES.length)]!;
  const burial = getBurialShare(family, dims[1], random());
  return bedStone({
    axes: scaleFrame(frame, dims),
    centre: [x, terrain.height(x, z), z],
    detailed: true,
    exposure: 0.15,
    family,
    high: dims[0] >= HIGH_DETAIL_WIDTH,
    moss: 0.3 + 0.5 * terrain.moisture(x, z),
    role: ROCK_ROLE.outcrop,
    slab: -1,
    tint: tint(x, z) * 0.6 + 0.25,
    variant: Math.floor(random() * ROCK_VARIANTS)
  }, terrain, burial);
};

/** A chip of the main stone lying in the soil at its base (low shape, in the cluster's own mesh: no extra draw). */
const createChip = (
  terrain: RockTerrain,
  tint: (x: number, z: number) => number,
  random: Random,
  { centre: [x, z], radius }: Omit<StoneRequest, "yaw">
): RockInstance => {
  const dims: Vec3 = [radius * (1.1 + random() * 0.4), radius * (0.5 + random() * 0.3), radius];
  const frame = createBeddedFrame(terrain, { follow: 1, reach: dims[0] * 0.5, x, yaw: random() * 6.3, z });
  const family = CHIP_FAMILIES[Math.floor(random() * CHIP_FAMILIES.length)]!;
  return bedStone({
    axes: scaleFrame(frame, dims),
    centre: [x, terrain.height(x, z), z],
    exposure: 0,
    family,
    high: false,
    moss: 0.4 * terrain.moisture(x, z),
    role: ROCK_ROLE.outcrop,
    slab: -1,
    tint: tint(x, z) * 0.6 + 0.25 + (random() - 0.5) * 0.2,
    variant: Math.floor(random() * ROCK_VARIANTS)
  }, terrain, 0.3 + random() * 0.15);
};

/** Steep mountain ground: rock props there are not drawn (no stones perched on the face). */
const isOnSteepMountain = (terrain: RockTerrain, x: number, z: number) =>
  terrain.mountain(x, z) > 0.1 && Math.hypot(...getGradient(terrain, x, z)) > 0.8;

/** Where a meadow rock prop stands: its position, scale and yaw. */
export interface StonePlace {
  scale: number;
  x: number;
  yaw: number;
  z: number;
}

/** Horizontal reach of a stone's box from its centre along a unit direction (where its side meets the soil). */
const getSideReach = (stone: RockInstance, [dx, dz]: [number, number]) =>
  stone.axes.reduce((sum, axis) => sum + Math.abs(axis[0] * dx + axis[2] * dz), 0) * 0.5 * SIDE_ROUNDING;

/** A spot nestled against the main stone's side, `size` the radius of the stone placed there. */
const nestle = (main: RockInstance, angle: number, size: number, overlap: number): [number, number] => {
  const direction: [number, number] = [Math.cos(angle), Math.sin(angle)];
  const reach = getSideReach(main, direction) + size * overlap;
  return [main.centre[0] + direction[0] * reach, main.centre[2] + direction[1] * reach];
};

/**
 * Where the companions of a cluster lie: around the main stone on level ground, rolled down the fall line on a
 * slope (`downhill` the angle, `turn` 0 level .. 1 slope).
 */
const getCompanionAngle = (spread: number, downhill: number, turn: number, roll: number) =>
  spread + (downhill + (roll - 0.5) * DOWNHILL_FAN - spread) * turn;

/**
 * The stones of one meadow rock prop, a natural cluster: the main stone, smaller companions (sizes falling off
 * like a natural size distribution, nestled against it and rolled downhill on a slope) and chips gathered in the
 * soil at its uphill side.
 */
export const createPropStones = (
  kind: number,
  place: StonePlace,
  ground: { random: Random; terrain: RockTerrain; tint: (x: number, z: number) => number }
) => {
  const { chips, companions, radius: base } = STONE_KINDS[kind]!;
  const { random, terrain, tint } = ground;
  const { scale, x, yaw, z } = place;
  const radius = base * scale;
  const main = createStone(terrain, tint, random, { centre: [x, z], radius, yaw });
  const fall = getFootprintGround(terrain, x, z, radius * 1.4);
  const downhill = Math.atan2(fall.downhill[1], fall.downhill[0]);
  const turn = smoothstep(...CLUSTER_SLOPE, fall.slope);
  const stones = [main];
  for (let companion = 0; companion < companions; companion += 1) {
    const spread = yaw + (companion / companions) * Math.PI * 2 + random() * 0.8;
    const angle = getCompanionAngle(spread, downhill, turn, random());
    const size = radius * (COMPANION_SIZE[0] + COMPANION_SIZE[1] * random() ** COMPANION_SKEW);
    const centre = nestle(main, angle, size, 0.9 + random() * 0.4);
    stones.push(createStone(terrain, tint, random, { centre, radius: size, yaw: random() * 6.3 }));
  }
  for (let chip = 0; chip < chips; chip += 1) {
    const around = random() * Math.PI * 2;
    const angle = around + (downhill + Math.PI + (random() - 0.5) * UPHILL_FAN - around) * turn;
    const size = radius * (CHIP_SIZE[0] + CHIP_SIZE[1] * random());
    stones.push(createChip(terrain, tint, random, { centre: nestle(main, angle, size, 0.4), radius: size }));
  }
  // Companions can cross a nearby cliff although the original prop lies on level ground; a companion or chip that
  // would show only a blade (deep in a slope) is left out.
  return stones.filter((stone, index) => !isOnSteepMountain(terrain, stone.centre[0], stone.centre[2]) &&
    (index === 0 || !isSliver(stone, terrain)));
};

/**
 * The stones of every meadow rock prop (deterministic per world: each prop has its own random
 * stream, so a rebuild of some chunks keeps the other stones). `keep`: only stones whose centre
 * passes (map editor chunk rebuilds).
 */
export const createMeadowStones = (
  world: WorldData,
  terrain: RockTerrain,
  tint: (x: number, z: number) => number,
  keep: (x: number, z: number) => boolean = () => true
): RockInstance[] => {
  const seed = deriveSeed(world.seed, "meadow-stones");
  // These existing prop identities retain collision/depletion; the finite material layer draws their shells.
  const materialProps = new Set((world.scenario?.marbleDeposits ?? world.colonyStoneDeposits ?? [])
    .flatMap(deposit => deposit.sourceProp === undefined ? [] : [deposit.sourceProp]));
  const stones: RockInstance[] = [];
  for (let index = 0; index < world.props.count; index += 1) {
    if (materialProps.has(index)) continue;
    stones.push(...createPropStonesOf(world, { seed, terrain, tint }, index));
  }
  return stones.filter(({ centre }) => keep(centre[0], centre[2]));
};

interface MeadowStoneGround {
  seed: number;
  terrain: RockTerrain;
  tint: (x: number, z: number) => number;
}

/** The stones one rock prop draws (none for other kinds, on steep mountain ground or on a cliff face's lip). */
const createPropStonesOf = (world: WorldData, { seed, terrain, tint }: MeadowStoneGround, index: number) => {
  const { props } = world;
  const kind = props.types[index]!;
  const [x, z] = [props.x[index]!, props.z[index]!];
  // a cliff face's wall and lip are drawn by its rock face: the prop's stones would sit on the rim (plan 3.5)
  if (!STONE_KINDS[kind] || isOnSteepMountain(terrain, x, z) || terrain.isCliffFace?.(x, z)) return [];
  const random = createCellRandom(seed, index);
  const place = { scale: props.scale[index]!, x, yaw: props.rotation[index]!, z };
  return createPropStones(kind, place, { random, terrain, tint });
};

/** The very stones the meadow layer draws for one rock prop (a respawning boulder grows in as them). */
export const createMeadowPropStones = (
  world: WorldData,
  terrain: RockTerrain,
  tint: (x: number, z: number) => number,
  index: number
) => createPropStonesOf(world, { seed: deriveSeed(world.seed, "meadow-stones"), terrain, tint }, index);
