import { createCellRandom, deriveSeed } from "../../shared/world/rng";
import type { WorldData } from "../../shared/world/world-data";
import { createClearFog, getIslandRocks } from "./island-rock-instances";
import { getFootprintGround } from "./rock-bedding";
import { ROCK_ROLE, type RockInstance, type RockRole } from "./rock-instances";
import { createWorldRockTerrain, isInWater, type RockTerrain } from "./rock-terrain";

/**
 * Grass growing against the base of loose stones (owner 2026-12-02: a stone bedded in a meadow has tufts up
 * against its downhill and side bases, so it reads as sitting in the ground rather than placed on it). Spots
 * along the footprint rim of each placed stone, skipping its uphill side on a slope (soil banks up there).
 * Renderer independent and deterministic per stone; the field cover turns them into tufts on grass ground.
 */
export interface RockBaseTuftSpot {
  /** Outward direction (unit, horizontal) from the stone at this spot. */
  outX: number;
  outZ: number;
  x: number;
  z: number;
}

/** Stones that bed in the ground (pebbles and mountain masses carry their own ground). */
const TUFTED_ROLES: ReadonlySet<RockRole> = new Set([
  ROCK_ROLE.slab, ROCK_ROLE.plate, ROCK_ROLE.lip, ROCK_ROLE.rubble, ROCK_ROLE.outcrop
]);
/** Share of the footprint's horizontal shadow at which the base meets the ground (it is buried partly). */
const BASE_SHARE = 0.86;
/** Rim spacing between tufts (world units), the most per stone and the jitter of each along and across it. */
const SPACING = 0.28;
const MAX_PER_STONE = 26;
const ANGLE_JITTER = 0.45;
const RADIAL_JITTER: [number, number] = [-0.04, 0.12];
/** Share of rim spots that stay empty (an uneven fringe, not a ring). */
const GAP_CHANCE = 0.3;
/** Ground slope from which the uphill side keeps its banked soil, and how far round that side reaches. */
const UPHILL_SLOPE = 0.08;
const UPHILL_FACING = 0.35;

/** Half axes of the stone's horizontal shadow ellipse: [major x, major z, major length, minor length]. */
const getShadowEllipse = ({ axes }: RockInstance) => {
  let xx = 0;
  let xz = 0;
  let zz = 0;
  for (const axis of axes) {
    xx += axis[0] * axis[0] * 0.25;
    xz += axis[0] * axis[2] * 0.25;
    zz += axis[2] * axis[2] * 0.25;
  }
  const mean = (xx + zz) / 2;
  const spread = Math.hypot((xx - zz) / 2, xz);
  const angle = 0.5 * Math.atan2(2 * xz, xx - zz);
  return {
    major: Math.sqrt(mean + spread),
    minor: Math.sqrt(Math.max(0, mean - spread)),
    x: Math.cos(angle),
    z: Math.sin(angle)
  };
};

const listStoneSpots = (rock: RockInstance, terrain: RockTerrain, seed: number, index: number) => {
  const ellipse = getShadowEllipse(rock);
  const reach = ellipse.major;
  const ground = getFootprintGround(terrain, rock.centre[0], rock.centre[2], reach);
  const random = createCellRandom(seed, index);
  const rim = 2 * Math.PI * Math.sqrt((ellipse.major ** 2 + ellipse.minor ** 2) / 2) * BASE_SHARE;
  const count = Math.min(MAX_PER_STONE, Math.round(rim / SPACING));
  const spots: RockBaseTuftSpot[] = [];
  for (let step = 0; step < count; step += 1) {
    const angle = ((step + (random() - 0.5) * ANGLE_JITTER) / count) * Math.PI * 2;
    const radial = BASE_SHARE + RADIAL_JITTER[0] + random() * (RADIAL_JITTER[1] - RADIAL_JITTER[0]);
    if (random() < GAP_CHANCE) continue;
    const along = Math.cos(angle) * ellipse.major * radial;
    const across = Math.sin(angle) * ellipse.minor * radial;
    const dx = along * ellipse.x - across * ellipse.z;
    const dz = along * ellipse.z + across * ellipse.x;
    const length = Math.hypot(dx, dz) || 1;
    const outX = dx / length;
    const outZ = dz / length;
    const uphill = -(outX * ground.downhill[0] + outZ * ground.downhill[1]);
    if (ground.slope > UPHILL_SLOPE && uphill > UPHILL_FACING) continue;
    spots.push({ outX, outZ, x: rock.centre[0] + dx, z: rock.centre[2] + dz });
  }
  return spots;
};

const spotsByRocks = new WeakMap<RockInstance[], RockBaseTuftSpot[]>();

/** Rim spots of the island's placed stones (cached per placed rock list: rock edits place a new list). */
export const getRockBaseTuftSpots = (world: WorldData) => {
  const rocks = getIslandRocks(world);
  const known = spotsByRocks.get(rocks);
  if (known) return known;
  const terrain = createWorldRockTerrain(world, createClearFog(world));
  const seed = deriveSeed(world.seed, "rock-base-tufts");
  const spots = rocks.flatMap((rock, index) => {
    if (!TUFTED_ROLES.has(rock.role) || isInWater(terrain, rock.centre[0], rock.centre[2])) return [];
    return listStoneSpots(rock, terrain, seed, index);
  });
  spotsByRocks.set(rocks, spots);
  return spots;
};
