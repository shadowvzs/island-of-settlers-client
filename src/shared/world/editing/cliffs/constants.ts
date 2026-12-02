import { PROP } from "../../world-data";

/** The Cliff brush's edge modes (terrain tiers plan v2, 2.4 B-mode; owner Q18). */
export const CLIFF_MODES = ["sheer", "auto"] as const;

/**
 * Wall looks a stroke writes into `cliffStyle` (owner 2026-12-02), saved per cell by index: 0 a continuous rock face
 * (the wall skirt), 1 the boulder band. Gameplay is identical: both block.
 */
export const CLIFF_STYLES = ["cliff", "boulders"] as const;

/** CLIFF_STYLES index of the continuous rock face (the wall skirt); maps without the style layer draw faces. */
export const CLIFF_FACE_STYLE = CLIFF_STYLES.indexOf("cliff");

/** The Cliff brush fields: bounds and defaults. */
export const CLIFF_BRUSH_LIMITS = Object.freeze({
  levels: { fallback: 1, max: 8, min: -8 },
  radius: { fallback: 4, max: 16, min: 1 },
  roughness: { fallback: 0.4, max: 1, min: 0 },
  strength: { fallback: 0.2, max: 0.5, min: 0.05 }
} as const);

/** Height the existing raise brush adds per dab at strength 1 (terrain-brush.ts): Auto strength scales it. */
export const RAISE_BRUSH_STEP = 0.2;

/**
 * Seeded outline noise of a Sheer dab: the radius varies by up to `amplitude` x roughness, sampled at world
 * positions (`frequency` per cell) so neighbouring dabs share one coherent, non-circular outline.
 */
export const CLIFF_EDGE_NOISE = Object.freeze({ amplitude: 0.45, frequency: 0.3 } as const);

/**
 * Corner rise (height units) of wall cells: Sheer marks its outline from `sheer` (a +1 step on uneven ground stays one
 * continuous wall), Auto from `auto`; walls stay above `keep`.
 */
export const CLIFF_WALL_RISE = Object.freeze({ auto: 1.2, keep: 0.55, sheer: 0.6 } as const);

/** Least drop (height units) across `reach` cells around a cell that Auto cliff turns into a wall. */
export const CLIFF_MIN_DROP = Object.freeze({ coast: 1.1, inland: 2.2, reach: 2 } as const);

/** Heights above sea level: below `coast` a cell is coastal, below `beach` it is beach (never converted). */
export const CLIFF_SHORE_HEIGHT = Object.freeze({ beach: 0.6, coast: 1 } as const);

/** Cells around a stroke whose wall state is derived again on release. */
export const CLIFF_WALL_MARGIN = 3;

/**
 * A prop closer than this (cells) to a wall cell stands in the wall: the rock face would swallow it, so a stroke's
 * release moves it off (quarry rocks) or removes it (everything else).
 */
export const WALL_PROP_CLEARANCE = 0.35;

/**
 * Upper bound of a rock prop's horizontal reach per unit of scale (main stone, companions and their shells, about
 * 1.4 measured): props farther than this from every wall skip the exact footprint measurement.
 */
export const ROCK_FOOTPRINT_BOUND = 2;

/** Props whose whole stone footprint (not only their centre) must keep clear of a wall and its break line. */
export const ROCK_FOOTPRINT_PROPS: ReadonlySet<number> =
  new Set<number>([PROP.smallRock, PROP.largeRock, PROP.pebbles]);

/**
 * Most a quarry rock's new cell may differ in Cliff brush lift (mean of its corners) from its own cell when the rock
 * only overhangs the break line: a rock on the top moves inward on the top, one at the foot stays at the foot.
 */
export const ROCK_SIDE_LIFT_TOLERANCE = 0.55;

/** How far (cells, square reach) a quarry rock standing in a new wall may move to free ground. */
export const ROCK_MOVE_REACH = CLIFF_WALL_MARGIN;

/** Rank of a cell a quarry rock's footprint does not keep clear (plus its shortfall): after every clear cell. */
export const UNCLEAR_ROCK_CELL_RANK = (2 * ROCK_MOVE_REACH + 1) ** 2;

/**
 * Release passes that give a stuck quarry rock's cell back to its ground: each pass may turn neighbouring cells
 * into walls with rocks of their own, so it repeats until every rock is free or this cap.
 */
export const ROCK_REFUSAL_PASSES = 4;

/**
 * Highest ground (world height) a Cliff brush stroke may raise to, Sheer and Auto alike (owner 2026-12-02: the same
 * cap as a formation's height). Ground picking searches above it with a margin (PICK_HEIGHT_RANGE, ground-pick.ts).
 */
export const MAX_CLIFF_TOP_HEIGHT = 70;

/** Tallest rock formation (world units above its foot): the cliff top cap (owner 2026-12-02). */
export const MAX_FORMATION_HEIGHT = MAX_CLIFF_TOP_HEIGHT;

/** A lowered vertex must stay this far above sea level (Q3: no basins below the sea in v1). */
export const CLIFF_SEA_CLEARANCE = 0.05;

/** Vertices around an authored building or road footprint the Cliff brush keeps. */
export const CLIFF_PROTECTED_HALO = 1;

/** Water depth change (height units) below which a lifted vertex counts as unchanged water. */
export const WATER_DEPTH_EPSILON = 0.00001;

/**
 * Rock props the raised terrain remover takes away (owner 2026-12-02): the decorative small stones and pebble
 * patches. Large rocks stay: quarries cut them as their stone (settlement-resources.ts), so they are a resource.
 */
export const CLIFF_REMOVER_ROCK_PROPS: ReadonlySet<number> = new Set<number>([PROP.smallRock, PROP.pebbles]);

/** A lift smaller than this (height units) counts as no lift: the vertex is original ground. */
export const LIFT_EPSILON = 0.0001;

/** Passes of the remover's spike clean-up (a kept lifted vertex left almost alone by a dab is restored too). */
export const SPIKE_PASSES = 2;

/** Axis neighbours on original ground from which a kept lifted vertex counts as a spike. */
export const SPIKE_FLAT_NEIGHBOURS = 3;
/**
 * Height (world units) under a raised vertex that its 2x2-cell window may still count as its own tier (a Sheer step
 * on lifted ground leaves no tier narrower than that: no pillar, sliver or tooth over a lower top).
 */
export const NARROW_STEP_TOLERANCE = 0.05;
