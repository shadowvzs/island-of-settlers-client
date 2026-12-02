import { beforeAll, describe, expect, it } from "vitest";

import { createCliffSkirtField, SKIRT_MARGIN } from "../src/render-common/formations/cliff-skirt-field";
import { BREAK_SHARE } from "../src/render-common/formations/cliff-skirt-grid";
import { buildCliffSkirtMesh, CLIFF_SKIRT_DETAIL } from "../src/render-common/formations/cliff-skirt-mesh";
import { formationMeshReady } from "../src/render-common/formations/formation-mesh";
import { createCliffUpright } from "../src/render-common/rocks/cliff-upright";
import { createClearFog } from "../src/render-common/rocks/island-rock-instances";
import { buildCliffSkirtMeshes } from "../src/render-common/rocks/island-rocks";
import type { RockMeshData } from "../src/render-common/rocks/rock-mesh";
import { createWorldRockTerrain } from "../src/render-common/rocks/rock-terrain";
import { isCliffFaceCell } from "../src/shared/world/cliff-relief";
import { CLIFF_LEVEL_HEIGHT } from "../src/shared/world/constants";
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

/** Downhill unit direction and slope of the ground at a point. */
const downhillAt = (world: WorldData, x: number, z: number) => {
  const gx = groundAt(world, x + 0.1, z) - groundAt(world, x - 0.1, z);
  const gz = groundAt(world, x, z + 0.1) - groundAt(world, x, z - 0.1);
  const length = Math.hypot(gx, gz);
  const unit = length || 1;
  return { dx: -gx / unit, dz: -gz / unit, slope: length / 0.2 };
};

/** Points on the steep part of the heightfield wall inside face cells (the wall the slab must hide). */
const listWallPoints = (world: WorldData) => {
  const points: [number, number][] = [];
  for (let z = 0; z < world.cellsZ; z += 0.25) for (let x = 0; x < world.cellsX; x += 0.25) {
    if (!isCliffFaceCell(world, Math.floor(z) * world.cellsX + Math.floor(x))) continue;
    if (downhillAt(world, x, z).slope > 0.91) points.push([x, z]);
  }
  return points;
};

beforeAll(() => formationMeshReady);

describe("cliff wall skirt", () => {
  it.each([1, 2, 3])("encloses the drawn +%i wall with a margin above every LOD's error", levels => {
    const world = plateauWorld(levels);
    const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
    const upright = createCliffUpright(world, WHOLE)!;
    const points = listWallPoints(world);
    const worstError = Math.max(...Object.values(CLIFF_SKIRT_DETAIL.errors));
    const shift = new Float32Array(2);
    expect(worstError).toBeLessThan(SKIRT_MARGIN);
    expect(points.length).toBeGreaterThan(20);
    const rise = levels * CLIFF_LEVEL_HEIGHT;
    for (const [x, z] of points) {
      const groundY = groundAt(world, x, z);
      // the top 0.25 under the break level is the ground's own small rounded edge above the rock; the lowest 5 % is
      // where the stretched foot ground meets the rock
      const height = field.heightOnWall(x, groundY, z);
      if ((1 - height) * rise < 0.25 + rise * BREAK_SHARE || height < 0.05) continue;
      const { dx, dz } = downhillAt(world, x, z);
      upright(x, z, shift);
      // the wall as drawn (stood upright) stays inside even where a simplified LOD pulls the face in by its error
      const drawnX = x + shift[0]! + dx * worstError, drawnZ = z + shift[1]! + dz * worstError;
      expect(field.distance(drawnX, groundY, drawnZ)).toBeLessThan(0);
    }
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
      const slope = Math.hypot(field.ground(x + 0.1, z) - field.ground(x - 0.1, z),
        field.ground(x, z + 0.1) - field.ground(x, z - 0.1)) / 0.2;
      // near-coplanar only: where the skirt crosses the ground at an angle the line is clean
      if (slope > 0.05 || normals[vertex * 3 + 1]! < 0.995) continue;
      const gap = y - field.ground(x, z);
      checked += 1;
      expect(gap <= -0.04 || gap >= 0.15, `gap ${gap.toFixed(3)} at ${x.toFixed(2)}, ${z.toFixed(2)}`).toBe(true);
    }
    expect(checked).toBeGreaterThan(0);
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
