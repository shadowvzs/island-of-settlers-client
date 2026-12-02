import { describe, expect, it } from "vitest";

import { NO_UV, type PropMesh } from "../src/render-common/props/mesh-builder";
import { isPackPlantKind, withoutPackTexture } from "../src/render-common/props/pack-plant-kinds";
import { getVariantCount } from "../src/render-common/props/prop-mesh-layout";
import { createPropMesh } from "../src/render-common/props/prop-meshes";
import { PROP } from "../src/shared/world/world-data";

const SEED = 7;
const triangles = (indices: Uint16Array | undefined) => (indices?.length ?? 0) / 3;
const isUntextured = (mesh: PropMesh, indices: Uint16Array) =>
  [...indices].every((index) => mesh.uvs[index * 2] === NO_UV[0]);
const isTextured = (mesh: PropMesh, indices: Uint16Array) =>
  [...indices].every((index) => mesh.uvs[index * 2]! >= 0 && mesh.uvs[index * 2]! <= 1);
const variantsOf = (kind: number) =>
  Array.from({ length: getVariantCount(kind) }, (_, variant) => createPropMesh(SEED, kind, variant));

describe("pack plant detail levels", () => {
  it("draws textured pack ferns on High and the procedural fern without the atlas", () => {
    expect(isPackPlantKind(PROP.fern)).toBe(true);
    for (const fern of variantsOf(PROP.fern)) {
      expect(isTextured(fern, fern.indices)).toBe(true);
      expect(triangles(fern.indices)).toBeLessThanOrEqual(300);
      expect(isUntextured(fern, fern.untexturedIndices!)).toBe(true);
      expect(withoutPackTexture(fern).indices).toBe(fern.untexturedIndices);
    }
  });

  it("gives taro a textured High level and an untextured Minimal / far level", () => {
    for (const taro of variantsOf(PROP.taro)) {
      expect(triangles(taro.indices)).toBeGreaterThanOrEqual(800);
      expect(triangles(taro.indices)).toBeLessThanOrEqual(1500);
      expect(triangles(taro.lodMinimalIndices)).toBeGreaterThanOrEqual(150);
      expect(triangles(taro.lodMinimalIndices)).toBeLessThanOrEqual(250);
      expect(isTextured(taro, taro.indices)).toBe(true);
      expect(isUntextured(taro, taro.lodMinimalIndices!)).toBe(true);
      const minimal = withoutPackTexture(taro);
      expect(minimal.indices).toBe(taro.lodMinimalIndices);
      expect(minimal.lodMinimalIndices).toBeUndefined();
    }
  });

  it("leaves the other kinds untouched without the atlas", () => {
    const bush = createPropMesh(SEED, PROP.bush, 0);
    expect(isPackPlantKind(PROP.bush)).toBe(false);
    expect(withoutPackTexture(bush)).toBe(bush);
  });
});
