import { beforeAll, describe, expect, it } from "vitest";

import { createCliffSkirtField } from "../src/render-common/formations/cliff-skirt-field";
import { BREAK_SHARE } from "../src/render-common/formations/cliff-skirt-grid";
import { buildCliffSkirtMesh, CLIFF_SKIRT_DETAIL } from "../src/render-common/formations/cliff-skirt-mesh";
import { formationMeshReady } from "../src/render-common/formations/formation-mesh";
import { createCliffUpright } from "../src/render-common/rocks/cliff-upright";
import { createClearFog } from "../src/render-common/rocks/island-rock-instances";
import { buildCliffSkirtMeshes } from "../src/render-common/rocks/island-rocks";
import type { RockMeshData } from "../src/render-common/rocks/rock-mesh";
import { createWorldRockTerrain } from "../src/render-common/rocks/rock-terrain";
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
  it.each([1, 2, 3])("hides every moved terrain vertex of the +%i wall inside the slab (High and Minimal)", levels => {
    const world = plateauWorld(levels);
    const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
    const upright = createCliffUpright(world, WHOLE)!;
    const offset = new Float32Array(3);
    let moved = 0;
    // the terrain's render vertices (half-cell spacing) around the walls
    for (let z = 20; z <= 44; z += 0.5) for (let x = 20; x <= 44; x += 0.5) {
      const groundY = groundAt(world, x, z);
      upright(x, z, groundY, offset);
      if (offset[0] === 0 && offset[1] === 0 && offset[2] === 0) continue;
      const drawnX = x + offset[0]!, drawnY = groundY - offset[2]! + 0.02, drawnZ = z + offset[1]!;
      // the upright sheet: moved wall vertices above the foot (the stretched foot ground in front and the top ground
      // moved onto the curved edge are meant to show)
      const isTop = field.heightOnWall(x, groundY, z) >= 1 - BREAK_SHARE;
      if (isTop || field.heightOnWall(drawnX, drawnY, drawnZ) < 0.05) continue;
      moved += 1;
      expect(field.distance(drawnX, drawnY, drawnZ), `detailed at ${x}, ${z}`).toBeLessThan(0);
      expect(field.liteSdf(drawnX, drawnY, drawnZ), `lite at ${x}, ${z}`).toBeLessThan(0);
    }
    expect(moved).toBeGreaterThan(20);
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
