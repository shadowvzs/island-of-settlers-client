import { describe, expect, it } from "vitest";

import { NO_UV, type PropMesh } from "../src/render-common/props/mesh-builder";
import {
  isLodShrubKind,
  isMinimal3dKind,
  isPackPlantKind,
  LIBRARY_SHRUB_VARIANT_COUNT,
  toPlantSpriteSource,
  WOODY_SHRUB_VARIANT_COUNT,
  withLeanShrubLevel,
  withoutPackTexture
} from "../src/render-common/props/pack-plant-kinds";
import { getLeafCell } from "../src/render-common/props/plants/leaf-library";
import { getMeshId, getVariantCount, usesPlantAtlas } from "../src/render-common/props/prop-mesh-layout";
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
    ["taro", PROP.taro, [2000, 3000], 100, "taroLeaf"],
    ["broadleaf herb", PROP.broadleafHerb, [800, 1100], 80, "herbLeaf"]
  ] as const)("grows %s from library leaves with a textured light level and an untextured stand-in",
    (_, kind, high, lightTriangles, leafCell) => {
      const leaf = getLeafCell(leafCell);
      expect(isPackPlantKind(kind)).toBe(true);
      for (const mesh of variantsOf(kind)) {
        expect(triangles(mesh.indices)).toBeGreaterThanOrEqual(high[0]);
        expect(triangles(mesh.indices)).toBeLessThanOrEqual(high[1]);
        expect(triangles(mesh.lodMinimalIndices)).toBeLessThanOrEqual(lightTriangles);
        const leafIndices = [...mesh.indices].filter((index) => mesh.uvs[index * 2]! >= 0);
        expect(leafIndices.every((index) => mesh.uvs[index * 2]! >= leaf.u0 && mesh.uvs[index * 2]! <= leaf.u1))
          .toBe(true);
        expect(leafIndices.every((index) => mesh.leaves![index * 4 + 3]! >= 0)).toBe(true);
        expect(isTextured(mesh, mesh.lodMinimalIndices!.filter((index) => mesh.leaves![index * 4 + 3]! >= 0)))
          .toBe(true);
        expect(isUntextured(mesh, mesh.untexturedIndices!)).toBe(true);
        expect(withoutPackTexture(mesh).indices).toBe(mesh.untexturedIndices);
        expect(toPlantSpriteSource(mesh, kind).indices).toBe(mesh.indices);
      }
    });

  it.each([
    ["woody shrub", PROP.bush, LIBRARY_SHRUB_VARIANT_COUNT, 130, "glossyDark"],
    ["red-barked shrub", PROP.berryBush, 3, 400, "glossyGreen"],
    ["broadleaf shrub", PROP.broadleafShrub, 3, 130, "glossyDark"],
    ["field shrub", PROP.fieldShrub, 3, 300, "herbLeaf"],
    ["river shrub", PROP.riverShrub, 3, 520, "herbLeaf"],
    ["willow shrub", PROP.willowShrub, 3, 420, "herbLeaf"]
  ] as const)("dresses the previous %s skeleton with individual library leaves, sprites from its light level",
    (_, kind, libraryVariants, lightTriangles, leafCell) => {
      const leaf = getLeafCell(leafCell);
      expect(isPackPlantKind(kind)).toBe(true);
      expect(isLodShrubKind(kind)).toBe(true);
      for (const shrub of variantsOf(kind).slice(0, libraryVariants)) {
        const high = [...shrub.indices];
        const leafIndices = high.filter((index) => shrub.uvs[index * 2]! >= 0);
        expect(triangles(shrub.indices)).toBeLessThanOrEqual(3000);
        expect(high.some((index) => shrub.uvs[index * 2] === NO_UV[0])).toBe(true);
        expect(leafIndices.every((index) => shrub.uvs[index * 2]! >= leaf.u0 && shrub.uvs[index * 2]! <= leaf.u1))
          .toBe(true);
        expect(leafIndices.every((index) => shrub.leaves![index * 4 + 3]! >= 0)).toBe(true);
        expect(triangles(shrub.lodMinimalIndices)).toBeLessThanOrEqual(lightTriangles);
        expect(withoutPackTexture(shrub).indices).toBe(shrub.untexturedIndices);
        const sprite = toPlantSpriteSource(shrub, kind);
        expect(sprite.indices).toBe(shrub.lodMinimalIndices);
        expect(sprite.lodMinimalIndices).toBeUndefined();
      }
    });

  it("keeps the procedural woody shrub as a third of the variants, on the plain atlas", () => {
    expect(getVariantCount(PROP.bush)).toBe(WOODY_SHRUB_VARIANT_COUNT);
    for (let variant = LIBRARY_SHRUB_VARIANT_COUNT; variant < WOODY_SHRUB_VARIANT_COUNT; variant += 1) {
      const shrub = createPropMesh(SEED, PROP.bush, variant);
      expect(usesPlantAtlas(getMeshId(PROP.bush, variant))).toBe(false);
      expect(shrub.untexturedIndices).toBeUndefined();
      expect(triangles(shrub.lodMinimalIndices)).toBeLessThanOrEqual(130);
      expect(toPlantSpriteSource(withoutPackTexture(shrub), PROP.bush).indices).toBe(shrub.lodMinimalIndices);
    }
    expect(usesPlantAtlas(getMeshId(PROP.bush, 0))).toBe(true);
  });

  it("draws only the shrubs in 3D on Minimal", () => {
    expect(isLodShrubKind(PROP.bush)).toBe(true);
    expect(isLodShrubKind(PROP.fern)).toBe(false);
  });

  it.each([PROP.bush, PROP.berryBush, PROP.broadleafShrub, PROP.fieldShrub, PROP.riverShrub, PROP.willowShrub])(
    "gives the LOD shrub %i a lean Minimal level of at most 80 triangles", (kind) => {
      for (const shrub of variantsOf(kind)) {
        expect(triangles(shrub.lodLeanIndices)).toBeGreaterThanOrEqual(30);
        expect(triangles(shrub.lodLeanIndices)).toBeLessThanOrEqual(80);
        expect(withLeanShrubLevel(shrub).lodMinimalIndices).toBe(shrub.lodLeanIndices);
        if (shrub.untexturedIndices) expect(withoutPackTexture(shrub).lodLeanIndices).toBeUndefined();
      }
    });

  it("draws saplings in 3D on Minimal with a lean level of 150-250 triangles, never thinned", () => {
    expect(isMinimal3dKind(PROP.sapling)).toBe(true);
    expect(isLodShrubKind(PROP.sapling)).toBe(false);
    for (const sapling of variantsOf(PROP.sapling)) {
      expect(triangles(sapling.lodMinimalIndices)).toBeGreaterThanOrEqual(150);
      expect(triangles(sapling.lodMinimalIndices)).toBeLessThanOrEqual(250);
    }
  });

  it("plants a sparse untextured herb rosette as jungle cover", () => {
    for (const variant of [4, 5]) {
      const cover = createPropMesh(SEED, COVER.jungleGrass, variant);
      expect(isUntextured(cover, cover.indices)).toBe(true);
      expect(triangles(cover.indices)).toBeLessThanOrEqual(100);
      expect(cover.height).toBeLessThan(0.25);
    }
  });

  it("leaves the other kinds untouched without the atlas", () => {
    const reeds = createPropMesh(SEED, PROP.reeds, 0);
    expect(isPackPlantKind(PROP.reeds)).toBe(false);
    expect(withoutPackTexture(reeds)).toBe(reeds);
  });
});
