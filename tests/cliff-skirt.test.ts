import { beforeAll, describe, expect, it } from "vitest";

import { type CliffSkirtField, createCliffSkirtField } from "../src/render-common/formations/cliff-skirt-field";
import { buildCliffSkirtMesh, CLIFF_SKIRT_DETAIL } from "../src/render-common/formations/cliff-skirt-mesh";
import { formationMeshReady } from "../src/render-common/formations/formation-mesh";
import { createClearFog } from "../src/render-common/rocks/island-rock-instances";
import { buildCliffSkirtMeshes } from "../src/render-common/rocks/island-rocks";
import type { RockMeshData } from "../src/render-common/rocks/rock-mesh";
import { createWorldRockTerrain } from "../src/render-common/rocks/rock-terrain";
import { buildChunk } from "../src/render-common/terrain-chunks";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { sampleSmooth } from "../src/shared/world/grid-geometry";
import type { WorldData } from "../src/shared/world/world-data";
import { brushStroke, flatWorld, SHEER } from "./helpers/cliff-world";
import {
  castRay, mergeScenes, sceneOf, showsHole, upwardOf, type Vec3, VIEW_DIRECTIONS
} from "./helpers/ray-scene";

const WHOLE = { maxX: 64, maxZ: 64, minX: 0, minZ: 0 };

/** A flat world with a Sheer plateau of `levels` (one stroke, the brush defaults otherwise). */
const plateauWorld = (levels: number, style: "boulders" | "cliff" = "cliff") => {
  const world = flatWorld();
  brushStroke(world, createTerrainEditState(), { ...SHEER, levels, style }, [{ x: 32, z: 32 }]);
  return world;
};

const terrainOf = (world: WorldData) => createWorldRockTerrain(world, createClearFog(world));
const CHUNKS = [[0, 0], [1, 0], [0, 1], [1, 1]] as const;
/** Depth under the top (world units) of the edge joint the hole test watches. */
const EDGE_DEPTH = 0.5;

/**
 * Calls `visit` for every view ray (all VIEW_DIRECTIONS) aimed at a point over the top's level within 0.6 cells of the
 * break line; returns the ray count.
 */
const forEachEdgeRay = (field: CliffSkirtField, top: number, visit: (origin: Vec3, direction: Vec3) => void) => {
  let rays = 0;
  for (const direction of VIEW_DIRECTIONS) for (let x = 20; x <= 44; x += 0.23) for (let z = 20; z <= 44; z += 0.23) {
    if (Math.abs(field.breakDistance(x, z)) > 0.6) continue;
    rays += 1;
    visit([x, top + 0.05, z], direction);
  }
  return rays;
};

/** The world's drawn terrain chunks (the real chunk builder: upright edge, culled wall). */
const collectTerrain = (world: WorldData) => {
  const fog = createClearFog(world);
  return CHUNKS.map(([chunkX, chunkZ]) => buildChunk(world, fog, chunkX, chunkZ, "terrain")!);
};

/** The skirt meshes of every chunk as High (near set) and Minimal (lite set) draw them. */
const collectSkirts = (world: WorldData) => {
  const terrain = terrainOf(world);
  const meshes = CHUNKS.map(([chunkX, chunkZ]) => buildCliffSkirtMesh(world, terrain,
    { maxX: chunkX * 32 + 32, maxZ: chunkZ * 32 + 32, minX: chunkX * 32, minZ: chunkZ * 32 })?.data)
    .filter(data => data !== undefined);
  return {
    full: meshes.map(data => ({ indices: data.indices, positions: data.positions })),
    lite: meshes.map(data => ({ indices: data.liteIndices!, positions: data.positions }))
  };
};

beforeAll(() => formationMeshReady);

describe("cliff wall skirt", () => {
  it.each([1, 2, 3])("draws almost no steep terrain (a fringe) along a +%i face wall", levels => {
    const world = plateauWorld(levels);
    const terrainScene = sceneOf(collectTerrain(world));
    const scene = mergeScenes(terrainScene, sceneOf(collectSkirts(world).full));
    const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
    const top = Math.max(...world.heights);
    const terrainTriangles = terrainScene.corners.length / 9;
    let steep = 0;
    const rays = forEachEdgeRay(field, top, (origin, direction) => {
      const { drawn } = castRay(scene, origin, direction);
      if (drawn && drawn.triangle < terrainTriangles) steep += Number(upwardOf(scene, drawn.triangle) < 0.7);
    });
    // only the turf's short roll into the shoulder may show steep: the terrain wall itself stays in the rock
    expect(steep / rays).toBeLessThan(0.005);
  }, 30_000);

  it.each([2, 8])("shows no hole along a +%i top's edge from any camera angle (High and Minimal)", levels => {
    const world = plateauWorld(levels);
    const terrain = sceneOf(collectTerrain(world));
    const skirts = collectSkirts(world);
    const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
    const top = Math.max(...world.heights);
    for (const set of ["full", "lite"] as const) {
      const scene = mergeScenes(terrain, sceneOf(skirts[set]));
      const rays = forEachEdgeRay(field, top, (origin, direction) => {
        // what is drawn along the view ray: never the background, and along the edge never a surface behind an
        // open edge or a slit between the top and the rock
        const { nearest } = castRay(scene, origin, direction);
        const nearEdge = !nearest || origin[1] + direction[1] * nearest.distance > top - EDGE_DEPTH;
        const [x, , z] = origin;
        expect(nearEdge && showsHole(scene, origin, direction), `${set} hole at ${x.toFixed(2)}, ${z.toFixed(2)}`)
          .toBe(false);
      });
      expect(rays).toBeGreaterThan(1000);
    }
  }, 30_000);

  it.each([1, 2, 3])("never rises above the +%i top (the edge rolls down, no tray rim)", levels => {
    const world = plateauWorld(levels);
    const top = Math.max(...world.heights);
    const { positions } = buildCliffSkirtMesh(world, terrainOf(world), WHOLE)!.data;
    for (let vertex = 1; vertex < positions.length; vertex += 3) {
      expect(positions[vertex]).toBeLessThanOrEqual(top + 0.02);
    }
  });

  it("stands the face up to the lip of a tall wall (the top cap lets go over the hidden terrain wall)", () => {
    const world = flatWorld();
    const state = createTerrainEditState();
    for (let stroke = 0; stroke < 4; stroke += 1) {
      brushStroke(world, state, { ...SHEER, levels: 8, radius: 3 }, [{ x: 32, z: 32 }]);
    }
    const top = Math.max(...world.heights);
    const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
    for (let x = 24; x <= 40; x += 0.2) for (let z = 24; z <= 40; z += 0.2) {
      const breakDistance = field.breakDistance(x, z);
      if (breakDistance < 0.05 || breakDistance > 0.3) continue;
      expect(field.distance(x, top - 0.3, z), `face at ${x.toFixed(1)}, ${z.toFixed(1)}`).toBeLessThan(0);
    }
  });

  it("never stands over a dished top's own ground: no raised turf rim, no rock teeth along the lip", () => {
    const world = plateauWorld(2);
    const stride = world.cellsX + 1;
    // the top sinks 1.6 toward its middle, from past its edge (an uneven top, settled ground under props)
    for (let z = 0; z <= world.cellsZ; z += 1) for (let x = 0; x <= world.cellsX; x += 1) {
      const vertex = z * stride + x;
      world.heights[vertex] = world.heights[vertex]! - 1.6 * Math.max(0, 1 - Math.hypot(x - 32, z - 32) / 9);
    }
    const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
    /** The highest top ground 1.1 to 2 cells inside the break line, within 0.75 cells along the edge. */
    const innerTop = (x: number, z: number) => {
      const towardX = field.breakDistance(x - 0.25, z) - field.breakDistance(x + 0.25, z);
      const towardZ = field.breakDistance(x, z - 0.25) - field.breakDistance(x, z + 0.25);
      const length = Math.hypot(towardX, towardZ);
      const [inX, inZ] = [towardX / length, towardZ / length];
      const reach = field.breakDistance(x, z) + 1.1;
      let highest = -Infinity;
      for (const along of [-0.75, 0, 0.75]) for (const inward of [0, 0.45, 0.9]) {
        highest = Math.max(highest, sampleSmooth(world, world.heights, x + inX * (reach + inward) - inZ * along,
          z + inZ * (reach + inward) + inX * along));
      }
      return highest;
    };
    const check = (positions: Float32Array | number[], edge: number) => {
      for (let vertex = 0; vertex < positions.length; vertex += 3) {
        const x = positions[vertex]!, y = positions[vertex + 1]!, z = positions[vertex + 2]!;
        const breakDistance = field.breakDistance(x, z);
        if (breakDistance < -1.5 || breakDistance > edge) continue;
        expect(y, `over the top at ${x.toFixed(2)}, ${z.toFixed(2)}`).toBeLessThanOrEqual(innerTop(x, z) + 0.03);
      }
    };
    check(buildCliffSkirtMesh(world, terrainOf(world), WHOLE)!.data.positions, -0.05);
    // the drawn top's moved edge rows run on level with it out to the lip
    for (const chunk of collectTerrain(world)) check(chunk.positions, 0.6);
  });

  it("is deterministic and agrees across a chunk join", () => {
    const world = plateauWorld(2);
    const first = buildCliffSkirtMesh(world, terrainOf(world), WHOLE)!.data;
    const second = buildCliffSkirtMesh(world, terrainOf(world), WHOLE)!.data;
    expect(second.positions).toEqual(first.positions);
    expect(second.indices).toEqual(first.indices);
    expect(second.mask).toEqual(first.mask);
    const west = createCliffSkirtField(world, { overlap: 1.2, rect: { ...WHOLE, maxX: 32 } })!;
    const east = createCliffSkirtField(world, { overlap: 1.2, rect: { ...WHOLE, minX: 32 } })!;
    for (let z = 24; z <= 40; z += 0.37) for (let y = 1.5; y <= 5; y += 0.41) {
      expect(east.distance(32, y, z)).toBe(west.distance(32, y, z));
    }
  });

  it("builds nothing without cliff-face walls (none, or boulder style only)", () => {
    const bare = flatWorld();
    expect(buildCliffSkirtMeshes(bare, terrainOf(bare))).toEqual([]);
    const boulders = plateauWorld(2, "boulders");
    expect(boulders.cliffWall!.some(wall => wall === 1)).toBe(true);
    expect(buildCliffSkirtMeshes(boulders, terrainOf(boulders))).toEqual([]);
  });

  it("keeps each preset's triangles within its budget per face cell", () => {
    const world = plateauWorld(2);
    const faceCells = world.cliffWall!.reduce((sum, wall) => sum + wall, 0);
    const meshes = buildCliffSkirtMeshes(world, terrainOf(world));
    const count = (pick: (data: RockMeshData) => Uint32Array | undefined) =>
      meshes.reduce((sum, mesh) => sum + pick(mesh.data)!.length / 3, 0);
    const { trianglesPerCell } = CLIFF_SKIRT_DETAIL;
    expect(meshes.every(mesh => mesh.group === "cliff")).toBe(true);
    expect(count(data => data.indices)).toBeLessThanOrEqual(faceCells * trianglesPerCell.full * 1.1);
    expect(count(data => data.lodIndices)).toBeLessThanOrEqual(faceCells * trianglesPerCell.far * 1.1);
    // Minimal's locked rim (its edge stays exactly under the top) costs a few triangles over its per-cell budget;
    // the stroke drops its one-vertex teeth, so a smoother outline counts fewer face cells for the same rim
    expect(count(data => data.liteIndices)).toBeLessThanOrEqual(faceCells * 34);
    expect(count(data => data.liteIndices)).toBeGreaterThan(faceCells * 8);
  });
});
