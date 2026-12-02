import { describe, expect, it } from "vitest";

import {
  buildFormationMesh, FORMATION_DETAIL, formationMeshReady
} from "../src/render-common/formations/formation-mesh";
import { createFormationParams, type FormationKind } from "../src/shared/world/rock-formations";
import type { RockTerrain } from "../src/render-common/rocks/rock-terrain";

const flatTerrain: RockTerrain = {
  cellsX: 64, cellsZ: 64, height: () => 2, moisture: () => 0.4, mountain: () => 0, visibility: () => 1
};

describe("formation mesh", () => {
  it.each(["pillar", "hoodoo", "arch"] satisfies FormationKind[])("bakes a %s within the detail budgets", async (kind) => {
    await formationMeshReady;
    const started = performance.now();
    const { data, meshedTriangles } = buildFormationMesh(createFormationParams(kind, 30, 30, 4101),
      flatTerrain, FORMATION_DETAIL.high);
    const milliseconds = performance.now() - started;
    expect(data.triangles).toBeLessThanOrEqual(FORMATION_DETAIL.high.fullTriangles * 1.05);
    expect(data.lodIndices!.length / 3).toBeLessThanOrEqual(FORMATION_DETAIL.high.coarseTriangles * 1.1);
    expect(data.lodIndices!.length).toBeLessThan(data.indices.length);
    expect(data.mask.length).toBe(data.vertexCount * 4);
    expect(Math.max(...data.indices)).toBeLessThan(data.vertexCount);
    // grass/moss on the summit and the foot sealed in soil
    let mossy = 0, soiled = 0;
    for (let v = 0; v < data.vertexCount; v++) {
      if (data.mask[v * 4 + 1]! > 160) mossy++;
      if (data.mask[v * 4 + 2]! > 160) soiled++;
    }
    expect(mossy).toBeGreaterThan(50);
    expect(soiled).toBeGreaterThan(50);
    console.info(`${kind}: meshed ${meshedTriangles}, full ${data.triangles}, far ${data.lodIndices!.length / 3}, ` +
      `${milliseconds.toFixed(0)} ms`);
  });
});
