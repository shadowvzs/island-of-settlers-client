import { describe, expect, it } from "vitest";

import { NO_UV, type PropMesh } from "../src/render-common/props/mesh-builder";
import {
  isLodShrubKind,
  isPackPlantKind,
  keepsLodShrub,
  LOD_SHRUB_KEEP,
  toPlantSpriteSource,
  withoutPackTexture
} from "../src/render-common/props/pack-plant-kinds";
import { getLeafCell } from "../src/render-common/props/plants/leaf-library";
import { getVariantCount } from "../src/render-common/props/prop-mesh-layout";
import { COVER, createPropMesh } from "../src/render-common/props/prop-meshes";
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

  it.each([
    ["taro", PROP.taro, [800, 1500]],
    ["broadleaf herb", PROP.broadleafHerb, [500, 1100]]
  ] as const)("gives %s a textured High level and an untextured Minimal / far level", (_, kind, high) => {
    expect(isPackPlantKind(kind)).toBe(true);
    for (const mesh of variantsOf(kind)) {
      expect(triangles(mesh.indices)).toBeGreaterThanOrEqual(high[0]);
      expect(triangles(mesh.indices)).toBeLessThanOrEqual(high[1]);
      expect(triangles(mesh.lodMinimalIndices)).toBeGreaterThanOrEqual(150);
      expect(triangles(mesh.lodMinimalIndices)).toBeLessThanOrEqual(250);
      expect(isTextured(mesh, mesh.indices)).toBe(true);
      expect(isUntextured(mesh, mesh.lodMinimalIndices!)).toBe(true);
      const minimal = withoutPackTexture(mesh);
      expect(minimal.indices).toBe(mesh.lodMinimalIndices);
      expect(minimal.lodMinimalIndices).toBeUndefined();
      expect(toPlantSpriteSource(mesh).indices).toBe(mesh.indices);
    }
  });

  it("dresses the previous woody shrub skeleton with library leaf twigs, the procedural shrub as its stand-in", () => {
    const twig = getLeafCell("glossyCluster");
    expect(isPackPlantKind(PROP.bush)).toBe(true);
    for (const shrub of variantsOf(PROP.bush)) {
      const high = [...shrub.indices];
      expect(triangles(shrub.indices)).toBeLessThanOrEqual(2000);
      expect(high.some((index) => shrub.uvs[index * 2] === NO_UV[0])).toBe(true);
      expect(high.filter((index) => shrub.uvs[index * 2]! >= 0).every((index) =>
        shrub.uvs[index * 2]! >= twig.u0 && shrub.uvs[index * 2]! <= twig.u1)).toBe(true);
      expect(triangles(shrub.lodMinimalIndices)).toBeLessThanOrEqual(130);
      expect(withoutPackTexture(shrub).indices).toBe(shrub.untexturedIndices);
      const sprite = toPlantSpriteSource(shrub);
      expect(sprite.indices).toBe(shrub.indices);
      expect(sprite.lodMinimalIndices).toBeUndefined();
    }
  });

  it("thins Minimal's 3D shrubs deterministically to about their keep share", () => {
    const kept = Array.from({ length: 4000 }, (_, index) => keepsLodShrub(index)).filter(Boolean).length / 4000;
    expect(kept).toBeGreaterThan(LOD_SHRUB_KEEP - 0.03);
    expect(kept).toBeLessThan(LOD_SHRUB_KEEP + 0.03);
    expect(keepsLodShrub(1234)).toBe(keepsLodShrub(1234));
    expect(isLodShrubKind(PROP.bush)).toBe(true);
    expect(isLodShrubKind(PROP.fern)).toBe(false);
  });

  it("plants the herb's untextured Minimal level as jungle cover", () => {
    for (const variant of [4, 5]) {
      const cover = createPropMesh(SEED, COVER.jungleGrass, variant);
      expect(isUntextured(cover, cover.indices)).toBe(true);
      expect(triangles(cover.indices)).toBeLessThanOrEqual(150);
      expect(cover.height).toBeLessThan(0.25);
    }
  });

  it("leaves the other kinds untouched without the atlas", () => {
    const berryBush = createPropMesh(SEED, PROP.berryBush, 0);
    expect(isPackPlantKind(PROP.berryBush)).toBe(false);
    expect(withoutPackTexture(berryBush)).toBe(berryBush);
  });
});
