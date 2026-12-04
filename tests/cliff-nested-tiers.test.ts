import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import { type CliffSkirtField, createCliffSkirtField } from "../src/render-common/formations/cliff-skirt-field";
import { sampleSkirtGrid } from "../src/render-common/formations/cliff-skirt-grid";
import { formationMeshReady } from "../src/render-common/formations/formation-mesh";
import { ISO_PITCH } from "../src/render-common/iso-projection";
import { createGrassRingGroundSampler } from "../src/render-common/grass/grass-ring-ground";
import { GRASS_RING_SAMPLE_SPACING } from "../src/render-common/grass/grass-ring-layout";
import {
  type CliffCellTest, isAnyCliffWallCell, isRampRockCell, measureCliffDistance
} from "../src/shared/world/cliff-relief";
import { isInLevelWindow } from "../src/shared/world/editing/cliffs/cliff-ledges";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { sampleSmooth } from "../src/shared/world/grid-geometry";
import { isRampCell } from "../src/shared/world/ramps";
import { deriveSeed } from "../src/shared/world/rng";
import type { WorldData } from "../src/shared/world/world-data";
import { collectSkirts, collectTerrain } from "./helpers/cliff-scene";
import {
  brushStroke, flatWorld, rampedTierWorld, REVIEW_RAMP_SPOT, reviewRampWorld, SHEER, SWITCHBACK_SPOT, switchbackWorld,
  TURN_LEFT_SPOT, turnLeftWorld
} from "./helpers/cliff-world";
import {
  castRay, mergeScenes, sceneOf, showsHole, upwardOf, type Vec3, VIEW_DIRECTIONS
} from "./helpers/ray-scene";

const WHOLE = { maxX: 64, maxZ: 64, minX: 0, minZ: 0 };

/** Owner 2026-12-02 (review spot terrace-3): a wide +5, a +3 off its centre, a +4 half on each. */
const terraceWorld = () => {
  const world = flatWorld(), state = createTerrainEditState();
  brushStroke(world, state, { ...SHEER, levels: 5, radius: 7 }, [{ x: 32, z: 32 }]);
  brushStroke(world, state, { ...SHEER, levels: 3, radius: 4 }, [{ x: 29.5, z: 32 }]);
  brushStroke(world, state, { ...SHEER, levels: 4, radius: 3.5 }, [{ x: 35, z: 32 }]);
  return world;
};

/** The review island's world seed (the editor derives the Cliff brush's seed from it). */
const REVIEW_WORLD_SEED = 123;

const TERRACE_FIXTURE_URL = new URL("./fixtures/terrace-3-ground.json", import.meta.url);
const TERRACE_FIXTURE = JSON.parse(readFileSync(TERRACE_FIXTURE_URL, "utf8")) as
  { heights: number[][]; origin: [number, number]; spot: [number, number] };

/** The review spot's centre (world cells). */
const REAL_SPOT = TERRACE_FIXTURE.spot;

/** The 64-cell test world's centre. */
const TEST_CENTRE = [32, 32] as const;

/**
 * Terrace-3 replayed exactly as reviewed: the review spot's own ground (tests/fixtures/terrace-3-ground.json: a level
 * room that rolls down past its south foot) at its own place on a 128-cell world, the editor's brush seed and strokes.
 */
const realTerraceWorld = () => {
  const { heights, origin, spot } = TERRACE_FIXTURE;
  const world = flatWorld(128), state = createTerrainEditState(), stride = world.cellsX + 1;
  // the heights as reviewed (the Sheer brush snaps to whole cliff levels): the room's level all round the fixture
  world.heights.fill(heights[spot[1] - origin[1]]![spot[0] - origin[0]]!);
  heights.forEach((row, dz) => row.forEach((height, dx) => {
    world.heights[(origin[1] + dz) * stride + origin[0] + dx] = height;
  }));
  world.seed = REVIEW_WORLD_SEED;
  // the review island's sea level: its south foot runs down to the shore (no wall on the beach)
  world.seaLevel = 0;
  world.waterSurface.fill(0);
  const brush = { ...SHEER, seed: deriveSeed(REVIEW_WORLD_SEED, "cliff-brush") }, [x, z] = spot;
  brushStroke(world, state, { ...brush, levels: 5, radius: 7 }, [{ x, z }]);
  brushStroke(world, state, { ...brush, levels: 3, radius: 4 }, [{ x: x - 2.5, z }]);
  brushStroke(world, state, { ...brush, levels: 4, radius: 3.5 }, [{ x: x + 3, z }]);
  return world;
};

/** Twelve view directions 45 degrees down. */
const DOWN_VIEWS: readonly Vec3[] = Array.from({ length: 12 }, (_, step) => {
  const angle = (step / 12) * Math.PI * 2;
  return [Math.cos(angle) * Math.SQRT1_2, -Math.SQRT1_2, Math.sin(angle) * Math.SQRT1_2] as const;
});

/** View rays (45 degrees down, from over the highest top) that first meet a steep drawn terrain triangle. */
const countSteepTerrain = (world: WorldData, set: "full" | "lite") => {
  const terrain = sceneOf(collectTerrain(world));
  const scene = mergeScenes(terrain, sceneOf(collectSkirts(world)[set]));
  const terrainTriangles = terrain.corners.length / 9, top = Math.max(...world.heights) + 1;
  let steep = 0;
  for (const [dx, dy, dz] of DOWN_VIEWS) for (let x = 20; x <= 44; x += 0.4) for (let z = 20; z <= 44; z += 0.4) {
    // aimed at the point (x, z) at the top's level, from 12 units back along the ray
    const origin: Vec3 = [x - dx * 12, top - dy * 12, z - dz * 12];
    const { drawn } = castRay(scene, origin, [dx, dy, dz]);
    if (drawn && drawn.triangle < terrainTriangles) steep += Number(upwardOf(scene, drawn.triangle) < 0.7);
  }
  return steep;
};

/** A tall stacked wall with a very rough outline (review spot rough-30): inner steps where the outlines differ. */
const roughStackWorld = () => {
  const world = flatWorld(), state = createTerrainEditState();
  for (const levels of [8, 8, 8, 3]) {
    brushStroke(world, state, { ...SHEER, levels, radius: 8, roughness: 0.9 }, [{ x: 32, z: 32 }]);
  }
  return world;
};

/** Whether a cell stands rock: a cliff wall or a ramp's rock retaining step. */
const isWallOrRampRock: CliffCellTest = (world, cell) => isAnyCliffWallCell(world, cell) || isRampRockCell(world, cell);

/** Distance (cells) from a wall or ramp rock cell within which grass roots are checked (the skirt grid's search). */
const CLIFF_BAND = 3;

const isOnRamp = (world: WorldData, x: number, z: number) =>
  isRampCell(world, Math.floor(z) * world.cellsX + Math.floor(x));

/**
 * Grass blade roots (the ring's samples blended bilinearly, as the blade shader does) that do not stand on the drawn
 * level ground under them: hanging down a face, floating over a notch or rooted in the rock.
 */
const findStrayGrassRoots = (world: WorldData, [centreX, centreZ]: readonly [number, number]) => {
  const scene = mergeScenes(sceneOf(collectTerrain(world, [centreX, centreZ])),
    sceneOf(collectSkirts(world, [centreX, centreZ]).full));
  const sample = createGrassRingGroundSampler(world), spacing = GRASS_RING_SAMPLE_SPACING;
  const samples = new Map<string, Float32Array>();
  const sampleAt = (column: number, row: number) => {
    const key = `${column},${row}`;
    let values = samples.get(key);
    if (!values) {
      values = new Float32Array(4);
      sample(column * spacing, row * spacing, values, 0);
      samples.set(key, values);
    }
    return values;
  };
  const stray: string[] = [];
  let roots = 0;
  for (let z = centreZ - 12; z <= centreZ + 12; z += 0.21) for (let x = centreX - 12; x <= centreX + 12; x += 0.21) {
    // the rock's band only: the real ground's own steep knolls (no cliff) are not the skirt's ground
    if (measureCliffDistance(world, x, z, CLIFF_BAND, isWallOrRampRock) >= CLIFF_BAND) continue;
    const column = Math.floor(x / spacing), row = Math.floor(z / spacing);
    const fx = x / spacing - column, fz = z / spacing - row;
    const corners = [sampleAt(column, row), sampleAt(column + 1, row), sampleAt(column, row + 1),
      sampleAt(column + 1, row + 1)];
    const weights = [(1 - fx) * (1 - fz), fx * (1 - fz), (1 - fx) * fz, fx * fz];
    const blend = (slot: number) => corners.reduce((sum, values, corner) => sum + values[slot]! * weights[corner]!, 0);
    if (blend(3) <= 0) continue;
    roots += 1;
    const { drawn } = castRay(scene, [x, blend(0) + 3, z], [0, -1, 0]);
    const groundY = drawn ? blend(0) + 3 - drawn.distance : -Infinity;
    // a ramp's earth shoulder is a slope of its own (no wall's ground): its blades only stand on it
    const level = drawn !== null && (isOnRamp(world, x, z) || upwardOf(scene, drawn.triangle) >= 0.7);
    if (!level || Math.abs(groundY - blend(0)) > 0.15) stray.push(`${x.toFixed(2)},${z.toFixed(2)}`);
  }
  return { roots, stray };
};

/** Distance (cells) from a wall cell within which ground is checked for rock hanging over it. */
const OVERHANG_REACH = 1.5;
/**
 * Height (world units) over the ground of the ray's start: the rock's extent at its foot (where it meets the ground)
 * bounds it at every height, a groove over the foot (a bedding joint) is no overhang.
 */
const FOOT_CLEARANCE = 0.05;
/** Spacing (cells) of the ground samples checked for an overhang. */
const OVERHANG_SPACING = 0.2;
/** Least distance (field units) from the ground sample to the rock: a sample this far out stands in the open. */
const OVERHANG_DEPTH = 0.08;

/**
 * Ground samples next to the walls or ramp rock (drawn level terrain, open to the sky or not) over which a ray straight up meets
 * the face of rock first though the rock's foot stands clear of it: a wall's face curving out over its own foot or a
 * lower tier (an arch with a void under it, an upper wall's sheet standing over a strip without its own foot). Ground
 * the rock covers (the ray starts inside it and leaves through the rock's top) is no overhang.
 */
const findOverhangs = (world: WorldData, set: "full" | "lite", [centreX, centreZ]: readonly [number, number]) => {
  const terrainScene = sceneOf(collectTerrain(world, [centreX, centreZ]));
  const scene = mergeScenes(terrainScene, sceneOf(collectSkirts(world, [centreX, centreZ])[set]));
  const terrainTriangles = terrainScene.corners.length / 9;
  const field = createCliffSkirtField(world, { overlap: 1.2, rect: {
    maxX: centreX + 16, maxZ: centreZ + 16, minX: centreX - 16, minZ: centreZ - 16
  } })!;
  const sdf = set === "lite" ? field.liteSdf : field.sdf;
  const overhangs: string[] = [];
  let samples = 0;
  for (let z = centreZ - 12; z <= centreZ + 12; z += OVERHANG_SPACING) {
    for (let x = centreX - 12; x <= centreX + 12; x += OVERHANG_SPACING) {
      if (measureCliffDistance(world, x, z, OVERHANG_REACH, isWallOrRampRock) >= OVERHANG_REACH) continue;
      const { drawn: ground } = castRay(terrainScene, [x, 40, z], [0, -1, 0]);
      if (!ground || upwardOf(terrainScene, ground.triangle) < 0.7) continue;
      samples += 1;
      const groundY = 40 - ground.distance;
      const { drawn, nearest } = castRay(scene, [x, groundY + FOOT_CLEARANCE, z], [0, 1, 0]);
      // a back face first: the sample lies in the rock (covered ground), not under it
      if (!drawn || nearest!.triangle !== drawn.triangle || drawn.triangle < terrainTriangles) continue;
      if (sdf(x, groundY + FOOT_CLEARANCE, z) < OVERHANG_DEPTH) continue;
      overhangs.push(`${x.toFixed(2)},${groundY.toFixed(2)},${z.toFixed(2)}+${drawn.distance.toFixed(2)}`);
    }
  }
  return { overhangs, samples };
};

/** The game camera's four turns (yaw, radians: the iso view from each diagonal) at its pitch. */
const CAMERA_YAWS = [0, Math.PI / 2, Math.PI, Math.PI * 1.5];
/** Spacing (world units) of the camera's parallel rays across the view, and the view's half extent. */
const CAMERA_RAY_SPACING = 0.1;
const CAMERA_VIEW_REACH = 11;
/** Depth (world units) past the first rock face from which a ray sees through the rock (not into a fold). */
const SEE_THROUGH_DEPTH = 1;

/** Least height (world units) over the ground of a skirt vertex that stands on the wall (not its plinth). */
const STANDING_HEIGHT = 0.5;
/** Cells around a rock vertex searched for ground at its height, and the farthest a wall's rock stands out of it. */
const STANDING_SEARCH = 3;
const STANDING_REACH = 2.5;
/** Height (world units) under a rock vertex at which ground counts as reaching it. */
const STANDING_TOLERANCE = 0.3;

/** Distance (cells) from a point to the nearest terrain corner at least `height` high (STANDING_SEARCH at most). */
const measureGroundReach = (world: WorldData, x: number, z: number, height: number) => {
  const stride = world.cellsX + 1;
  let best = STANDING_SEARCH;
  for (let cornerZ = Math.floor(z - STANDING_SEARCH); cornerZ <= Math.ceil(z + STANDING_SEARCH); cornerZ += 1) {
    for (let cornerX = Math.floor(x - STANDING_SEARCH); cornerX <= Math.ceil(x + STANDING_SEARCH); cornerX += 1) {
      if (world.heights[cornerZ * stride + cornerX]! < height) continue;
      best = Math.min(best, Math.hypot(cornerX - x, cornerZ - z));
    }
  }
  return best;
};

/**
 * Skirt vertices up a wall (over its plinth) farther than STANDING_REACH from any ground as high: rock standing out
 * on the level ground as a pillar (a break line run out past the wall's end, owner review 2026-12-04).
 */
const findStandingRock = (world: WorldData, set: "full" | "lite", [centreX, centreZ]: readonly [number, number]) => {
  const standing: string[] = [];
  for (const { indices, positions } of collectSkirts(world, [centreX, centreZ])[set]) {
    for (const vertex of new Set(Array.from(indices))) {
      const x = positions[vertex * 3]!, y = positions[vertex * 3 + 1]!, z = positions[vertex * 3 + 2]!;
      if (Math.abs(x - centreX) > CAMERA_VIEW_REACH || Math.abs(z - centreZ) > CAMERA_VIEW_REACH) continue;
      if (y < sampleSmooth(world, world.heights, x, z) + STANDING_HEIGHT) continue;
      const reach = measureGroundReach(world, x, z, y - STANDING_TOLERANCE);
      if (reach > STANDING_REACH) standing.push(`${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}:${reach.toFixed(2)}`);
    }
  }
  return standing;
};

/** The iso camera's view direction (toward the scene) turned by a yaw, and its screen axes. */
const createCameraAxes = (yaw: number) => {
  const flat = Math.cos(ISO_PITCH) / Math.SQRT2;
  const towardX = flat * (Math.cos(yaw) + Math.sin(yaw)), towardZ = flat * (Math.cos(yaw) - Math.sin(yaw));
  const view: Vec3 = [-towardX, -Math.sin(ISO_PITCH), -towardZ];
  const across = Math.hypot(towardX, towardZ), right: Vec3 = [towardZ / across, 0, -towardX / across];
  const up: Vec3 = [view[1] * right[2] - view[2] * right[1], view[2] * right[0] - view[0] * right[2],
    view[0] * right[1] - view[1] * right[0]];
  return { right, up, view };
};

/**
 * The game camera's parallel rays (every turn) over the terrace that meet a back face first and see the ground or
 * the sky past it: a see-through gap in the rock (a thin spur turned inside out shows the grass behind the wall).
 */
const findSeeThrough = (world: WorldData, set: "full" | "lite", [centreX, centreZ]: readonly [number, number]) => {
  const scene = mergeScenes(sceneOf(collectTerrain(world, [centreX, centreZ])),
    sceneOf(collectSkirts(world, [centreX, centreZ])[set]));
  const gaps: string[] = [];
  for (const yaw of CAMERA_YAWS) {
    const { right, up, view } = createCameraAxes(yaw);
    for (let u = -CAMERA_VIEW_REACH; u <= CAMERA_VIEW_REACH; u += CAMERA_RAY_SPACING) {
      for (let v = -CAMERA_VIEW_REACH; v <= CAMERA_VIEW_REACH; v += CAMERA_RAY_SPACING) {
        const along = (axis: 0 | 1 | 2, centre: number) => centre + right[axis] * u + up[axis] * v - view[axis] * 40;
        const origin: Vec3 = [along(0, centreX), along(1, 5), along(2, centreZ)];
        const { drawn, nearest } = castRay(scene, origin, view);
        if (!nearest || (drawn && drawn.distance <= nearest.distance + SEE_THROUGH_DEPTH)) continue;
        const at = [0, 1, 2].map(axis => (origin[axis]! + view[axis]! * nearest.distance).toFixed(2));
        gaps.push(`${yaw.toFixed(2)}: ${at.join(",")}`);
      }
    }
  }
  return gaps;
};

/** The highest drawn lip of any step at a point (the top a skirt vertex there may reach). */
const highestLip = (field: CliffSkirtField, x: number, z: number) =>
  Math.max(...field.grids.map(grid => sampleSkirtGrid(grid, grid.lip, x, z)));

/** Spacing (world units) of the points aimed at on the walls' faces: across the cells and up the faces. */
const FACE_STEP = 0.5;
const FACE_RISE = 0.6;

/** Points up one wall cell's face (between the cell's lowest and highest corner). */
const addCellFacePoints = (world: WorldData, cellX: number, cellZ: number, points: Vec3[]) => {
  const stride = world.cellsX + 1, corner = cellZ * stride + cellX;
  const heights = [corner, corner + 1, corner + stride, corner + stride + 1].map(vertex => world.heights[vertex]!);
  const low = Math.min(...heights), high = Math.max(...heights);
  if (high - low < 1) return;
  for (let dz = FACE_STEP / 2; dz < 1; dz += FACE_STEP) for (let dx = FACE_STEP / 2; dx < 1; dx += FACE_STEP) {
    for (let y = low + FACE_RISE / 2; y < high; y += FACE_RISE) points.push([cellX + dx, y, cellZ + dz]);
  }
};

/** Points up the faces of the terrace's wall cells, within ten cells of its centre. */
const listFacePoints = (world: WorldData, [centreX, centreZ]: readonly [number, number]) => {
  const points: Vec3[] = [];
  for (let cellZ = centreZ - 10; cellZ < centreZ + 10; cellZ += 1) {
    for (let cellX = centreX - 10; cellX < centreX + 10; cellX += 1) addCellFacePoints(world, cellX, cellZ, points);
  }
  return points;
};

/** Depth (field units) inside the rock from which a face point is one the rock must cover. */
const SOLID_DEPTH = 0.04;

/**
 * View rays (every VIEW_DIRECTIONS tilt and yaw, from 30 units back) aimed at the ground around the terrace's stack
 * and up its walls' faces that show the background or an interior (a ledge's foot, a slit along a seam between
 * steps, a wall's end, a see-through notch in a face's relief).
 */
const findHoles = (world: WorldData, set: "full" | "lite", centre: readonly [number, number]) => {
  const scene = mergeScenes(sceneOf(collectTerrain(world, centre)), sceneOf(collectSkirts(world, centre)[set]));
  const [centreX, centreZ] = centre;
  const field = createCliffSkirtField(world, { overlap: 1.2, rect: {
    maxX: centreX + 16, maxZ: centreZ + 16, minX: centreX - 16, minZ: centreZ - 16
  } })!;
  // only face points the rock covers (a point past a face's relief is open air: it may show the sky)
  const sdf = set === "lite" ? field.liteSdf : field.sdf;
  const targets: Vec3[] = listFacePoints(world, centre).filter(([x, y, z]) => sdf(x, y, z) < -SOLID_DEPTH);
  for (let x = centreX - 10; x <= centreX + 10; x += 0.23) for (let z = centreZ - 10; z <= centreZ + 10; z += 0.23) {
    targets.push([x, sampleSmooth(world, world.heights, x, z), z]);
  }
  const holes: string[] = [];
  let rays = 0;
  for (const direction of VIEW_DIRECTIONS) for (const [x, y, z] of targets) {
    rays += 1;
    const origin: Vec3 = [x - direction[0] * 30, y - direction[1] * 30, z - direction[2] * 30];
    if (showsHole(scene, origin, direction)) holes.push(`${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`);
  }
  return { holes, rays };
};

/**
 * Share of view rays the detailed set may still show a hole on: a fold of its fitted relief at a one-vertex jog of a
 * wall's outline or where a one-cell sliver of a lower step stands against an upper wall's corner (a pixel or two;
 * Minimal shows none).
 */
const FULL_HOLE_SHARE = 1e-4;

beforeAll(() => formationMeshReady);

/** Raised vertices standing over a lower top without a 2x2-cell window of their own level around them. */
const findNarrowSteps = (world: WorldData) => {
  const stride = world.cellsX + 1, narrow: number[] = [];
  const isLevelWindow = (left: number, top: number, floor: number) => {
    for (let dz = 0; dz <= 2; dz += 1) for (let dx = 0; dx <= 2; dx += 1) {
      if (world.heights[(top + dz) * stride + left + dx]! < floor) return false;
    }
    return true;
  };
  for (let z = 2; z < world.cellsZ - 2; z += 1) for (let x = 2; x < world.cellsX - 2; x += 1) {
    const vertex = z * stride + x, floor = world.heights[vertex]! - 0.05;
    const overLowerTop = [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dx, dz]) => {
      const neighbour = (z + dz!) * stride + x + dx!;
      return world.heights[neighbour]! < floor && world.cliffLift![neighbour]! > 0;
    });
    if (!overLowerTop) continue;
    let wide = false;
    for (let top = z - 2; top <= z && !wide; top += 1) for (let left = x - 2; left <= x; left += 1) {
      wide ||= isLevelWindow(left, top, floor);
    }
    if (!wide) narrow.push(vertex);
  }
  return narrow;
};

/**
 * Lower tiers' top vertices next to an upper tier (within a vertex) with their own lip under two cells away and no
 * 2x2-cell window at their level: a ledge too narrow to draw, or a corner where two walls touch at one vertex.
 */
/** Height difference from which two vertices stand on different tiers (half a cliff level: tiers follow the ground). */
const TIER_STEP = 0.55;

const findNarrowLedges = (world: WorldData) => {
  const stride = world.cellsX + 1, narrow: string[] = [];
  const heightOf = (vertex: number) => world.heights[vertex]!;
  const hasNear = (x: number, z: number, reach: number, test: (height: number) => boolean) => {
    for (let dz = -reach; dz <= reach; dz += 1) for (let dx = -reach; dx <= reach; dx += 1) {
      if (test(world.heights[(z + dz) * stride + x + dx]!)) return true;
    }
    return false;
  };
  for (let z = 3; z < world.cellsZ - 3; z += 1) for (let x = 3; x < world.cellsX - 3; x += 1) {
    const vertex = z * stride + x, level = world.heights[vertex]!;
    if (!(world.cliffLift![vertex]! > 0.01)) continue;
    const underWall = hasNear(x, z, 1, height => height > level + TIER_STEP);
    if (!underWall || !hasNear(x, z, 2, height => height < level - TIER_STEP)) {
      continue;
    }
    if (!isInLevelWindow(world, heightOf, x, z, level)) narrow.push(`${x},${z}`);
  }
  return narrow;
};

describe("nested cliff tiers (a wall standing on a lower tier's top)", () => {
  it.each([["terrace", terraceWorld], ["real terrace", realTerraceWorld], ["rough stack", roughStackWorld]] as const)(
    "leaves no ledge under two cells and no corner where two walls touch at one vertex (%s)", (_, createWorld) => {
      expect(findNarrowLedges(createWorld())).toEqual([]);
    });

  it("leaves no pillar or sliver narrower than two cells on a lower top (Sheer strokes over lifted ground)", () => {
    expect(findNarrowSteps(terraceWorld())).toEqual([]);
  });

  it("gives every step its own skirt grid", () => {
    const field = createCliffSkirtField(terraceWorld(), { overlap: 1.2, rect: WHOLE })!;
    expect(field.grids.length).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ["terrace", terraceWorld, TEST_CENTRE, 5000], ["real terrace", realTerraceWorld, REAL_SPOT, 5000],
    ["rough stack", roughStackWorld, TEST_CENTRE, 5000], ["ramp", rampedTierWorld, TEST_CENTRE, 3000],
    ["review ramp", reviewRampWorld, REVIEW_RAMP_SPOT, 2500], ["switchback", switchbackWorld, SWITCHBACK_SPOT, 900],
    ["turn left", turnLeftWorld, TURN_LEFT_SPOT, 900]
  ] as const)(
    "roots no grass blade off the drawn level ground (%s: never down a face, over a notch or in the rock)",
    (_, createWorld, centre, leastRoots) => {
      const { roots, stray } = findStrayGrassRoots(createWorld(), centre);
      expect(roots).toBeGreaterThan(leastRoots);
      expect(stray, stray.slice(0, 12).join("  ")).toEqual([]);
    }, 120_000);

  it.each([
    ["terrace", terraceWorld, "full", TEST_CENTRE], ["terrace", terraceWorld, "lite", TEST_CENTRE],
    ["real terrace", realTerraceWorld, "full", REAL_SPOT], ["real terrace", realTerraceWorld, "lite", REAL_SPOT],
    ["ramp", rampedTierWorld, "full", TEST_CENTRE], ["ramp", rampedTierWorld, "lite", TEST_CENTRE],
    ["review ramp", reviewRampWorld, "full", REVIEW_RAMP_SPOT],
    ["review ramp", reviewRampWorld, "lite", REVIEW_RAMP_SPOT],
    ["switchback", switchbackWorld, "full", SWITCHBACK_SPOT], ["switchback", switchbackWorld, "lite", SWITCHBACK_SPOT],
    ["turn left", turnLeftWorld, "full", TURN_LEFT_SPOT], ["turn left", turnLeftWorld, "lite", TURN_LEFT_SPOT]
  ] as const)(
    "shows no hole at a ledge's foot, no slit along a seam between steps and no see-through notch (%s, %s set)",
    (_, createWorld, set, centre) => {
      const { holes, rays } = findHoles(createWorld(), set, centre);
      const allowed = set === "lite" ? 0 : Math.floor(rays * FULL_HOLE_SHARE);
      expect(holes.length, holes.slice(0, 8).join("  ")).toBeLessThanOrEqual(allowed);
    }, 300_000);

  it.each([
    ["terrace", "full", terraceWorld, TEST_CENTRE], ["terrace", "lite", terraceWorld, TEST_CENTRE],
    ["real terrace", "full", realTerraceWorld, REAL_SPOT], ["real terrace", "lite", realTerraceWorld, REAL_SPOT],
    ["rough stack", "full", roughStackWorld, TEST_CENTRE], ["rough stack", "lite", roughStackWorld, TEST_CENTRE],
    ["ramp", "full", rampedTierWorld, TEST_CENTRE], ["ramp", "lite", rampedTierWorld, TEST_CENTRE],
    ["review ramp", "full", reviewRampWorld, REVIEW_RAMP_SPOT],
    ["review ramp", "lite", reviewRampWorld, REVIEW_RAMP_SPOT],
    ["switchback", "full", switchbackWorld, SWITCHBACK_SPOT], ["switchback", "lite", switchbackWorld, SWITCHBACK_SPOT],
    ["turn left", "full", turnLeftWorld, TURN_LEFT_SPOT], ["turn left", "lite", turnLeftWorld, TURN_LEFT_SPOT]
  ] as const)("hangs no rock over the ground beside a wall (%s, %s set: no arch, no sheet without a foot)",
    (_, set, createWorld, centre) => {
      const { overhangs, samples } = findOverhangs(createWorld(), set, centre);
      expect(samples).toBeGreaterThan(1000);
      expect(overhangs.length, overhangs.slice(0, 10).join("  ")).toBe(0);
    }, 300_000);

  it.each([
    ["terrace", "full", terraceWorld, TEST_CENTRE], ["terrace", "lite", terraceWorld, TEST_CENTRE],
    ["real terrace", "full", realTerraceWorld, REAL_SPOT], ["real terrace", "lite", realTerraceWorld, REAL_SPOT],
    ["rough stack", "full", roughStackWorld, TEST_CENTRE], ["rough stack", "lite", roughStackWorld, TEST_CENTRE],
    ["ramp", "full", rampedTierWorld, TEST_CENTRE], ["ramp", "lite", rampedTierWorld, TEST_CENTRE],
    ["review ramp", "full", reviewRampWorld, REVIEW_RAMP_SPOT],
    ["review ramp", "lite", reviewRampWorld, REVIEW_RAMP_SPOT],
    ["switchback", "full", switchbackWorld, SWITCHBACK_SPOT], ["switchback", "lite", switchbackWorld, SWITCHBACK_SPOT],
    ["turn left", "full", turnLeftWorld, TURN_LEFT_SPOT], ["turn left", "lite", turnLeftWorld, TURN_LEFT_SPOT]
  ] as const)("shows the game camera no see-through gap in the rock (%s, %s set, every camera turn)",
    (_, set, createWorld, centre) => {
      const gaps = findSeeThrough(createWorld(), set, centre);
      expect(gaps.length, gaps.slice(0, 8).join("  ")).toBe(0);
    }, 300_000);

  it.each([
    ["switchback", "full", switchbackWorld, SWITCHBACK_SPOT], ["switchback", "lite", switchbackWorld, SWITCHBACK_SPOT],
    ["turn left", "full", turnLeftWorld, TURN_LEFT_SPOT], ["turn left", "lite", turnLeftWorld, TURN_LEFT_SPOT]
  ] as const)("stands no rock pillar out on the level ground past a ramp rock wall's end (%s, %s set)",
    (_, set, createWorld, centre) => {
      const standing = findStandingRock(createWorld(), set, centre);
      expect(standing.length, standing.slice(0, 8).join("  ")).toBe(0);
    }, 300_000);

  it.each([["terrace", terraceWorld], ["rough stack", roughStackWorld]] as const)(
    "never stands a slab edge over the top it bounds (%s, both sets)", (_, createWorld) => {
      const world = createWorld();
      const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
      const skirts = collectSkirts(world);
      for (const { positions } of [...skirts.full, ...skirts.lite]) {
        for (let vertex = 0; vertex < positions.length; vertex += 3) {
          const x = positions[vertex]!, y = positions[vertex + 1]!, z = positions[vertex + 2]!;
          expect(y, `over the top at ${x.toFixed(2)}, ${z.toFixed(2)}`).toBeLessThanOrEqual(highestLip(field, x, z) + 0.02);
        }
      }
    }, 120_000);

  it.each(["full", "lite"] as const)("draws almost no steep terrain wall on the %s set", set => {
    const steep = countSteepTerrain(terraceWorld(), set);
    expect(steep).toBeLessThan(10);
  }, 120_000);
});
