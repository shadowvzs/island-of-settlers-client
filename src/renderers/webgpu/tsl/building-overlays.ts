import {
  abs, attribute, cameraProjectionMatrix, cameraViewMatrix, clamp, float, fwidth, length, max, min, mix, modelWorldMatrix,
  normalLocal, positionLocal, smoothstep, varying, vec2, vec3, vec4
} from "three/tsl";
import { type Material, MeshBasicNodeMaterial } from "three/webgpu";

import { colorSrgbDecode } from "./color-output";
import { instanceMatrixColumn } from "./prop-instance";
import { PropNodeMaterial } from "./props";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** BUILDING-BARS: the health and upgrade bar materials, tagged by their WebGL modules. */
export type BuildingBarKind = "health" | "upgrade";

export const buildingBarKindOf = (material: Material): BuildingBarKind | undefined =>
  (material as { userData?: { wgBuildingBar?: BuildingBarKind } }).userData?.wgBuildingBar;

/** The bar's world size (building-health-bars.ts / building-upgrade-bars.ts BAR_WIDTH, BAR_HEIGHT). */
const BAR_SIZE = [2.4, 0.18] as const;
const FILL_ATTRIBUTE: Record<BuildingBarKind, string> = { health: "health", upgrade: "progress" };

/** The fill colour: red to amber to green by health, or the warm gold upgrade gradient. */
const fillColor = (kind: BuildingBarKind, fill: TslNode, local: TslNode): TslNode => {
  if (kind === "upgrade") {
    const upgrade = mix(vec3(0.52, 0.32, 0.08), vec3(0.98, 0.76, 0.22), local.y) as TslNode;
    return mix(upgrade.mul(0.66), mix(upgrade, vec3(1, 0.92, 0.68), 0.28), local.y) as TslNode;
  }
  const warm = mix(vec3(0.82, 0.15, 0.055), vec3(0.95, 0.72, 0.13), smoothstep(0.15, 0.5, fill)) as TslNode;
  const health = mix(warm, vec3(0.26, 0.72, 0.24), smoothstep(0.5, 0.85, fill)) as TslNode;
  return mix(health.mul(0.62), mix(health, vec3(1, 0.91, 0.72), 0.28), local.y) as TslNode;
};

/**
 * TSL twin of the camera-facing building bars (health and upgrade progress): a rounded frame and
 * a shaded fill in one instanced draw, display colours that skip the tone map.
 */
export const createTslBuildingBarMaterial = (sourceMaterial: Material): Material | null => {
  const kind = buildingBarKindOf(sourceMaterial);
  if (!kind) return null;
  const centre = cameraViewMatrix.mul(modelWorldMatrix).mul(instanceMatrixColumn(3)) as TslNode;
  const corner = positionLocal.xy as TslNode;
  const offset = corner.mul(vec2(...BAR_SIZE)) as TslNode;
  const local = varying(corner.add(0.5), "vBarLocal") as TslNode;
  const fill = varying(attribute(FILL_ATTRIBUTE[kind], "float"), "vBarFill") as TslNode;
  const size = vec2(...BAR_SIZE) as TslNode;
  const point = abs(local.sub(0.5).mul(size)).sub(size.mul(0.5).sub(0.035)) as TslNode;
  const edge = length(max(point, vec2(0))).add(min(max(point.x, point.y), 0)).sub(0.035) as TslNode;
  const aa = max(fwidth(edge), 0.0001) as TslNode;
  const outline = float(1).sub(smoothstep(aa.negate(), aa, edge)) as TslNode;
  const inside = float(1).sub(smoothstep(aa.negate(), aa, edge.add(0.012))) as TslNode;
  const innerX = local.x.mul(BAR_SIZE[0]).sub(0.012).div(BAR_SIZE[0] - 0.024) as TslNode;
  const filled = float(1).sub(smoothstep(fill.sub(fwidth(innerX)), fill.add(fwidth(innerX)), innerX)) as TslNode;
  const shaded = fillColor(kind, fill, local).mul(clamp(innerX.div(max(fill, 0.001)), 0, 1).mul(0.1).add(0.9));
  const background = mix(vec3(0.07, 0.065, 0.055), vec3(0.15, 0.135, 0.11), local.y) as TslNode;
  const color = mix(vec3(0.19, 0.16, 0.12), mix(background, shaded, filled), inside) as TslNode;
  // The bar reads its instance matrix itself (prop-instance.ts); Three's instancing transform stays off.
  const material = new PropNodeMaterial({ depthWrite: false, transparent: true });
  material.name = `wg6:building-${kind}-bar`;
  material.vertexNode = cameraProjectionMatrix.mul(vec4(centre.xy.add(offset), centre.z, centre.w)) as TslNode;
  material.colorNode = colorSrgbDecode(color);
  material.opacityNode = outline.mul(mix(0.65, 0.9, inside)) as TslNode;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  return material;
};

/** BUILDING-HOVER: the hull material carries its inflation (`wgHoverHull`, world units). */
export const hoverHullInflationOf = (material: Material): number | undefined =>
  (material as { userData?: { wgHoverHull?: number } }).userData?.wgHoverHull;

/** TSL twin of the hover hull (building-hover.ts): the back faces pushed out along the normal, warm gold. */
export const createTslHoverHullMaterial = (sourceMaterial: Material): Material | null => {
  const inflation = hoverHullInflationOf(sourceMaterial);
  if (inflation === undefined) return null;
  const material = new MeshBasicNodeMaterial({ depthWrite: false, side: sourceMaterial.side, transparent: true });
  material.name = "wg6:building-hover";
  material.positionNode = positionLocal.add(normalLocal.mul(inflation));
  material.colorNode = colorSrgbDecode(vec3(0.95, 0.78, 0.35));
  material.opacityNode = float(0.55);
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  return material;
};
