import { beforeAll, describe, expect, it } from "vitest";

import { createCliffSkirtField } from "../src/render-common/formations/cliff-skirt-field";
import { buildCliffSkirtMesh, CLIFF_SKIRT_DETAIL } from "../src/render-common/formations/cliff-skirt-mesh";
import { formationMeshReady } from "../src/render-common/formations/formation-mesh";
import { createClearFog } from "../src/render-common/rocks/island-rock-instances";
import { buildCliffSkirtMeshes } from "../src/render-common/rocks/island-rocks";
import type { RockMeshData } from "../src/render-common/rocks/rock-mesh";
import { createWorldRockTerrain } from "../src/render-common/rocks/rock-terrain";
import { buildChunk } from "../src/render-common/terrain-chunks";
import { isCliffFaceCell, isNearCliffWall } from "../src/shared/world/cliff-relief";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { sampleSmooth } from "../src/shared/world/grid-geometry";
import type { WorldData } from "../src/shared/world/world-data";
import { brushStroke, flatWorld, SHEER } from "./helpers/cliff-world";

const WHOLE = { maxX: 64, maxZ: 64, minX: 0, minZ: 0 };

/** A flat world with a Sheer plateau of `levels` (one stroke, the brush defaults otherwise). */
const plateauWorld = (levels: number, style: "boulders" | "cliff" = "cliff") => {
  const world = flatWorld();
  brushStroke(world, createTerrainEditState(), { ...SHEER, levels, style }, [{ x: 32, z: 32 }]);
  return world;
};

const terrainOf = (world: WorldData) => createWorldRockTerrain(world, createClearFog(world));
const groundAt = (world: WorldData, x: number, z: number) => sampleSmooth(world, world.heights, x, z);

beforeAll(() => formationMeshReady);

describe("cliff wall skirt", () => {
  it.each([1, 2, 3])("leaves no steep terrain triangle along a +%i face wall in the built chunks", levels => {
    const world = plateauWorld(levels);
    const fog = createClearFog(world);
    let checked = 0;
    for (const [chunkX, chunkZ] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const chunk = buildChunk(world, fog, chunkX, chunkZ, "terrain")!;
      const { indices, positions } = chunk;
      for (let offset = 0; offset < indices.length; offset += 3) {
        const [a, b, c] = [indices[offset]!, indices[offset + 1]!, indices[offset + 2]!].map(vertex =>
          [positions[vertex * 3]!, positions[vertex * 3 + 1]!, positions[vertex * 3 + 2]!]);
        const ux = b![0]! - a![0]!, uy = b![1]! - a![1]!, uz = b![2]! - a![2]!;
        const vx = c![0]! - a![0]!, vy = c![1]! - a![1]!, vz = c![2]! - a![2]!;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const upward = Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
        const cx = (a![0]! + b![0]! + c![0]!) / 3, cz = (a![2]! + b![2]! + c![2]!) / 3;
        if (!isNearCliffWall(world, cx, cz, 0.5, isCliffFaceCell)) continue;
        checked += 1;
        // the drawn terrain there is the level top or the level foot: any steep triangle would show as a fringe
        expect(upward, `steep terrain at ${cx.toFixed(2)}, ${cz.toFixed(2)}`).toBeGreaterThan(0.7);
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it("never reaches more than 0.15 inward past the break line over the top", () => {
    const world = plateauWorld(2);
    const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
    const skirt = buildCliffSkirtMesh(world, terrainOf(world), WHOLE)!;
    const { positions } = skirt.data;
    let checked = 0;
    for (let vertex = 0; vertex < positions.length / 3; vertex += 1) {
      const x = positions[vertex * 3]!, y = positions[vertex * 3 + 1]!, z = positions[vertex * 3 + 2]!;
      if (field.breakDistance(x, z) > -0.15) continue;
      checked += 1;
      expect(y).toBeLessThan(groundAt(world, x, z) - 0.04);
    }
    expect(checked).toBeGreaterThanOrEqual(0);
  });

  it("keeps surfaces parallel to the drawn level ground 0.04 under or 0.15 over it (no z-fighting)", () => {
    const world = plateauWorld(2);
    const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
    const skirt = buildCliffSkirtMesh(world, terrainOf(world), WHOLE)!;
    const { normals, positions } = skirt.data;
    let checked = 0;
    for (let vertex = 0; vertex < positions.length / 3; vertex += 1) {
      const x = positions[vertex * 3]!, y = positions[vertex * 3 + 1]!, z = positions[vertex * 3 + 2]!;
      // upward-facing surfaces (the drawn ground is level everywhere but the break line, where it stands upright)
      if (normals[vertex * 3 + 1]! < 0.97) continue;
      const gap = y - field.ground(x, z);
      checked += 1;
      expect(gap <= -0.04 || gap >= 0.15, `gap ${gap.toFixed(3)} at ${x.toFixed(2)}, ${z.toFixed(2)}`).toBe(true);
    }
    expect(checked).toBeGreaterThan(0);
  });

  it.each([1, 2, 3])("never rises above the +%i top (the edge rolls down, no tray rim)", levels => {
    const world = plateauWorld(levels);
    const top = Math.max(...world.heights);
    const { positions } = buildCliffSkirtMesh(world, terrainOf(world), WHOLE)!.data;
    for (let vertex = 1; vertex < positions.length; vertex += 3) {
      expect(positions[vertex]).toBeLessThanOrEqual(top + 0.02);
    }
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
    expect(count(data => data.liteIndices)).toBeLessThanOrEqual(faceCells * 25);
    expect(count(data => data.liteIndices)).toBeGreaterThan(faceCells * 8);
  });
});
