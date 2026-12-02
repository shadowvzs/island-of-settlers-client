import { beforeAll, describe, expect, it } from "vitest";

import { createCliffSkirtField } from "../src/render-common/formations/cliff-skirt-field";
import { formationMeshReady } from "../src/render-common/formations/formation-mesh";
import { createGrassRingGroundSampler } from "../src/render-common/grass/grass-ring-ground";
import { buildFieldCoverInstances } from "../src/render-common/props/field-cover";
import { createClearFog } from "../src/render-common/rocks/island-rock-instances";
import { createTerrainEditState } from "../src/shared/world/editing/terrain/terrain-edit-state";
import { brushStroke, flatWorld, SHEER } from "./helpers/cliff-world";

const WHOLE = { maxX: 64, maxZ: 64, minX: 0, minZ: 0 };
/** Break distance (cells) of the drawn top's outermost moved row (cliff-upright.ts TOP_OFFSET). */
const TOP_EDGE = 0.44;

const plateauWorld = () => {
  const world = flatWorld();
  brushStroke(world, createTerrainEditState(), { ...SHEER, levels: 2 }, [{ x: 32, z: 32 }]);
  return world;
};

beforeAll(() => formationMeshReady);

describe("cliff drawn ground", () => {
  it("roots the grass ring on the drawn top up to the lip and keeps it off the face", () => {
    const world = plateauWorld();
    const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
    const sample = createGrassRingGroundSampler(world);
    const top = Math.max(...world.heights), foot = Math.min(...world.heights);
    const target = new Float32Array(4);
    let edgeSamples = 0;
    for (let x = 20; x <= 44; x += 0.5) for (let z = 20; z <= 44; z += 0.5) {
      const breakDistance = field.breakDistance(x, z);
      if (breakDistance < -0.9 || breakDistance > 1.5) continue;
      sample(x, z, target, 0);
      // the top's level along the edge; over the hidden skirt the top's or the foot's (a growing neighbour's), so
      // blades fading toward a hidden sample stay on their own ground (never rising up the face from the foot)
      const offLevel = Math.min(Math.abs(target[0]! - top), Math.abs(target[0]! - foot));
      expect(offLevel, `height at ${x}, ${z}`).toBeLessThan(0.2);
      if (breakDistance <= TOP_EDGE) {
        expect(Math.abs(target[0]! - top), `top height at ${x}, ${z}`).toBeLessThan(0.2);
        expect(target[3], `keep at ${x}, ${z}`).toBeGreaterThan(0);
        edgeSamples += Number(breakDistance > 0);
      } else {
        expect(target[3], `keep at ${x}, ${z}`).toBeLessThan(0);
      }
    }
    expect(edgeSamples).toBeGreaterThan(10);
  });

  it("grows tufts on the top's edge band at the top's level, none on the face or its foot under the skirt", () => {
    const world = plateauWorld();
    const field = createCliffSkirtField(world, { overlap: 1.2, rect: WHOLE })!;
    const top = Math.max(...world.heights);
    const cover = buildFieldCoverInstances(world, createClearFog(world), 24);
    let edge = 0;
    for (let index = 0; index < cover.x.length; index += 1) {
      const x = cover.x[index]!, z = cover.z[index]!;
      const breakDistance = field.breakDistance(x, z);
      if (breakDistance < -0.9 || breakDistance > 1.5) continue;
      expect(breakDistance, `tuft at ${x.toFixed(2)}, ${z.toFixed(2)}`).toBeLessThanOrEqual(TOP_EDGE);
      expect(cover.y[index]).toBeGreaterThan(top - 0.2);
      edge += Number(breakDistance > 0);
    }
    expect(edge).toBeGreaterThan(5);
  });
});
