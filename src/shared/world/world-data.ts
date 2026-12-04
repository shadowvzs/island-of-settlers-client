import type { DerivedWorld } from "./derived-world";
import type { MapContent } from "./map-content";
import type { MapScenario } from "./map-scenario";
import type { WorldRuntime } from "./world-runtime";

/** Ground materials, blended per vertex (splat weights). Small decorations are props instead. */
export const MATERIAL = {
  grass: 0,
  lushGrass: 1,
  forestFloor: 2,
  dirt: 3,
  sand: 4,
  rock: 5,
  snow: 6,
  gravel: 7,
  /** Pale mine gravel of the mine zones (mine-zones.ts). */
  mine: 8
} as const;

export const MATERIAL_COUNT = 9;

export const PROP = {
  broadleafTree: 0,
  coniferTree: 1,
  palmTree: 2,
  bush: 3,
  smallRock: 4,
  largeRock: 5,
  flowers: 6,
  mushrooms: 7,
  reeds: 8,
  cattail: 9,
  riverShrub: 10,
  willowShrub: 11,
  sedge: 12,
  berryBush: 13,
  fern: 14,
  sapling: 15,
  broadleafShrub: 16,
  fieldShrub: 17,
  birchTree: 18,
  /** Floating pads (and flowers) on calm fresh water (generation/water-plants.ts). */
  waterLily: 19,
  /** A patch of loose pebbles (map editor doodad): drawn by the rock layer, blocks nothing. */
  pebbles: 20,
  /** Colony timber; distinct from ordinary oak/birch through save, growth and felling. */
  hardwoodTree: 21,
  cedarTree: 22,
  walnutTree: 23,
  mahoganyTree: 24,
  /** Taro / elephant ear: big-leaved clumps on warm river banks and in wet forest shade. */
  taro: 25,
  /** Broadleaf tropical herb: low clumps of broad lanceolate leaves in warm, wet shade. */
  broadleafHerb: 26
} as const;

export const PROP_TYPE_COUNT = 27;

/**
 * Type of a prop entry that was removed while playing (map editor): the entry keeps its index, so
 * every id held elsewhere (felling, growth, renderer instances) stays valid; nothing draws,
 * blocks or counts it.
 */
export const PROP_REMOVED = 255;

export const SLOPE = { flat: 0, gentle: 1, steep: 2, cliff: 3 } as const;

/**
 * Terrain-only building suitability grade per cell, not building size: `flag` is access/field/mine-approach
 * ground, `small`..`large` are normal foundation grades and `mine` is mine-class ground. A building's actual
 * footprint comes from its geometry (`gridFootprint`), e.g. 5x4 for mines and 9x9 for the monument.
 */
export const BUILD = { none: 0, flag: 1, small: 2, medium: 3, large: 4, mine: 5 } as const;

export const BLOCKING = { free: 0, water: 1, cliff: 2, prop: 3 } as const;

export const FOG = { hidden: 0, discovered: 1, visible: 2 } as const;

/**
 * Ore of a mine zone (one per zone). Granite is the stone the miners break; a barren zone
 * (none) is grey mine ground without ore.
 */
export const ORE = { none: 0, coal: 1, iron: 2, gold: 3, granite: 4 } as const;

export type Ore = (typeof ORE)[keyof typeof ORE];

/** Cell value of `mineZone` outside every zone; zone ids start at 1. */
export const NO_MINE_ZONE = 0;

/** A contiguous mine field at a mountain foot (or on a knoll), see mine-zones.ts. */
export interface MineZone {
  cellCount: number;
  /** Mean cell position (world units). */
  centreX: number;
  centreZ: number;
  id: number;
  ore: Ore;
  /** 0..1: how rich the deposit is (scales `oreAmount`). */
  richness: number;
  /**
   * Player state: a geologist found the ore, so its nonblocking ore signpost shows. The map writer
   * always stores it false; the game save records surveys in its progress section.
   */
  surveyed: boolean;
}

export const NO_SECTOR = 0xffff;

/** Height of one discrete cliff level (gameplay), in world units. */
export const HEIGHT_LEVEL_STEP = 1.1;

/** Struct of arrays: one entry per prop instance, positions in world units. */
export interface PropSet {
  count: number;
  /**
   * Structural form per prop (one byte, 0 for props without forms): trees store their
   * archetype and competition form there (see tree-forms.ts).
   */
  form: Uint8Array;
  phase: Float32Array;
  rotation: Float32Array;
  scale: Float32Array;
  types: Uint8Array;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
}

/**
 * A river fall: the water surface drops from `top` to `bottom` over a short, steep step. (x, z)
 * is the middle of the drop, the direction (normalised) points downstream.
 */
export interface Waterfall {
  bottom: number;
  directionX: number;
  directionZ: number;
  /** Plunge pool below the fall: centre and radius (cells); the bed is widened and deepened. */
  poolRadius: number;
  poolX: number;
  poolZ: number;
  top: number;
  /** Width (cells) of the falling sheet across the flow. */
  width: number;
  x: number;
  z: number;
}

export interface SunDirection {
  /** Horizontal direction towards the sun, normalised (x, z). */
  azimuthX: number;
  azimuthZ: number;
  /** Elevation angle above the horizon, radians. */
  elevation: number;
}

/**
 * The generated island. Vertex layers have (cellsX + 1) * (cellsZ + 1) entries (row major, z rows),
 * cell layers cellsX * cellsZ. One cell is one world unit; y is up.
 */
/**
 * HARBOUR-SPOTS (owner 2026-11-09): a harbour plot the generator validated on the final coast with
 * the native placement rules and pre-levelled. `land`/`water`/`yaw` are its shore workpoint, berth
 * water point and hull heading at generation; runtime re-checks them before trusting the spot.
 */
export interface HarbourSpot {
  x: number;
  z: number;
  rotation: number;
  land: { x: number; z: number };
  water: { x: number; z: number };
  yaw: number;
}

export interface PlayableIslandLayout {
  minimumBuildingArea: { width: number; depth: number };
  channelWidth: number;
  sites: {
    x: number; z: number; radius: number; phase: number; spaceWidth: number; spaceDepth: number;
    buildingCount: number; headquarters: { x: number; z: number };
    harbour: { x: number; z: number; rotation: number };
    /** Stored only when the generator's 'Potential harbour spots' option is on. */
    harbourSpots?: HarbourSpot[];
  }[];
}

/**
 * The live world: a composition of authored map content, terrain projections and runtime/player
 * state. Runtime code keeps reading the flat fields (`world.splat`, `world.buildClass`, ...) because
 * this is an interface composition, not a wrapper: typed arrays stay where they are and worker
 * transfers do not change shape.
 *
 * Ownership:
 * - `MapContent`: authored with the island; a `.island` map stores it.
 * - `DerivedWorld`: projections persisted with a map where the generator/editor can override them;
 *   `normals` and the starting fog are rebuilt on load.
 * - `WorldRuntime`/`PlayerWorldState`: player progress and transient caches; a game save owns them.
 * - `scenario`: authored gameplay setup; map content, not player progress.
 */
export interface WorldData extends MapContent, DerivedWorld, WorldRuntime {
  scenario?: MapScenario;
}

/** Every typed array buffer of the world, for zero copy transfer out of the worker. */
export const getWorldTransferables = (world: WorldData): ArrayBuffer[] => {
  const { props } = world;
  const arrays: ArrayBufferView[] = [
    world.ambientOcclusion,
    world.coastDistance,
    world.flow,
    world.heightLevels,
    world.heights,
    world.normals,
    world.riverDistance,
    world.splat,
    world.sunShadow,
    world.themeWeights,
    world.waterDepth,
    world.waterSurface,
    world.wetRock,
    world.blocking,
    world.buildCap,
    world.buildClass,
    world.fog,
    world.mineZone,
    world.moisture,
    world.oreAmount,
    world.sector,
    world.slopeClass,
    world.walkCost,
    props.form,
    props.phase,
    props.rotation,
    props.scale,
    props.types,
    props.x,
    props.y,
    props.z
  ];
  if (world.clearedStoneGround) arrays.push(world.clearedStoneGround);
  if (world.coverPaint) arrays.push(world.coverPaint);
  if (world.coverDensity) arrays.push(world.coverDensity);
  if (world.tileOverride) arrays.push(world.tileOverride);
  if (world.cliffLift) arrays.push(world.cliffLift);
  if (world.cliffWall) arrays.push(world.cliffWall);
  if (world.cliffStyle) arrays.push(world.cliffStyle);
  if (world.rampDelta) arrays.push(world.rampDelta);
  if (world.rampCell) arrays.push(world.rampCell);
  if (world.rampFill) arrays.push(world.rampFill);
  if (world.settlementGroundClearance) arrays.push(world.settlementGroundClearance);
  if (world.roadGradeBase) arrays.push(world.roadGradeBase);
  if (world.roadGradeApplied) arrays.push(world.roadGradeApplied);
  if (world.tileBuildable) arrays.push(world.tileBuildable);
  if (world.tileAccess) arrays.push(world.tileAccess);
  return arrays.map((array) => array.buffer as ArrayBuffer);
};
