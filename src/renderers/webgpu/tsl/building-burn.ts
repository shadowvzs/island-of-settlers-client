import type { IUniform } from "three";
import {
  cameraPosition, cameraProjectionMatrix, cameraViewMatrix, clamp, cos, cross, Discard, dot, exp, float, floor, fract,
  Fn, frontFacing, instanceIndex, length, Loop, max, min, mix, modelWorldMatrix, normalize, pow, positionLocal,
  screenCoordinate, sin, smoothstep, texture, varying, vec2, vec3, vec4
} from "three/tsl";
import { AdditiveBlending, type Material, type Texture } from "three/webgpu";

import type { BurnKind } from "../../three/buildings/building-burn-shaders";
import { instanceMatrixColumn } from "./prop-instance";
import { PropNodeMaterial } from "./props";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { bindScalar, createUniformBindings, syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

export interface BurnTag { kind: BurnKind; steps?: number }

export const burnTagOf = (material: Material): BurnTag | undefined =>
  (material as { userData?: { wgBurn?: BurnTag } }).userData?.wgBurn;

/** building-burn-shaders.ts NOISE: hashed value noise in 3D. */
const hash = (p: TslNode): TslNode => fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))).mul(43758.5453)) as TslNode;
const noise3 = (p: TslNode): TslNode => {
  const i = floor(p) as TslNode;
  const f = fract(p) as TslNode;
  const u = f.mul(f).mul(f.mul(-2).add(3)) as TslNode;
  const corner = (x: number, y: number, z: number) => hash(i.add(vec3(x, y, z)));
  const bottom = mix(mix(corner(0, 0, 0), corner(1, 0, 0), u.x), mix(corner(0, 1, 0), corner(1, 1, 0), u.x), u.y);
  const top = mix(mix(corner(0, 0, 1), corner(1, 0, 1), u.x), mix(corner(0, 1, 1), corner(1, 1, 1), u.x), u.y);
  return mix(bottom, top, u.z) as TslNode;
};

/** The instance matrix columns and the full local-to-world transform of the drawn instance. */
const instanceFrame = () => {
  const columns = [0, 1, 2, 3].map(index => instanceMatrixColumn(index as 0 | 1 | 2 | 3)) as TslNode[];
  const toParent = (point: TslNode): TslNode => columns[0].xyz.mul(point.x).add(columns[1].xyz.mul(point.y))
    .add(columns[2].xyz.mul(point.z)).add(columns[3].xyz) as TslNode;
  const toWorld = (point: TslNode): TslNode => modelWorldMatrix.mul(vec4(toParent(point), 1)).xyz as TslNode;
  return { columns, toParent, toWorld };
};

/** A point in the frame of an affine transform given by its columns (the inverse, by cofactors). */
const affineInverseApply = (c0: TslNode, c1: TslNode, c2: TslNode, origin: TslNode, point: TslNode): TslNode => {
  const r0 = cross(c1, c2) as TslNode;
  const r1 = cross(c2, c0) as TslNode;
  const r2 = cross(c0, c1) as TslNode;
  const offset = point.sub(origin) as TslNode;
  return vec3(dot(r0, offset), dot(r1, offset), dot(r2, offset)).div(dot(c0, r0)) as TslNode;
};

/** The camera position in the box's own space (GLSL `inverse(modelViewMatrix * instanceMatrix)`). */
const cameraInBox = (columns: TslNode[]): TslNode => {
  const model = [0, 1, 2, 3].map(index => (modelWorldMatrix as TslNode).element(index).xyz) as TslNode[];
  const inParent = affineInverseApply(model[0], model[1], model[2], model[3], cameraPosition);
  return affineInverseApply(columns[0].xyz, columns[1].xyz, columns[2].xyz, columns[3].xyz, inParent);
};

/** `flameFragment(steps)`: the animated flame density integrated through the box from the eye. */
const flameColor = (age: TslNode, fade: TslNode, local: TslNode, cameraLocal: TslNode, seed: TslNode,
  steps: number) => {
  const density = (p: TslNode): TslNode => {
    const height = p.y as TslNode;
    const swayX = sin(height.mul(8).add(age.mul(2)).add(seed).add(p.z.mul(5))) as TslNode;
    const swayZ = cos(height.mul(6).sub(age.mul(1.7)).add(seed).add(p.x.mul(5))) as TslNode;
    const wind = vec3(swayX.mul(height).mul(0.12), 0, swayZ.mul(height).mul(0.1)) as TslNode;
    const flowing = p.sub(wind).mul(vec3(7, 4, 7)).sub(vec3(0, age.mul(2.5), 0)) as TslNode;
    let turbulence = noise3(flowing.add(seed)).mul(0.65).add(noise3(flowing.mul(2.1).sub(age.mul(1.2))).mul(0.35));
    if (steps > 12) turbulence = turbulence.mul(0.85).add(noise3(flowing.mul(4.3).add(seed)).mul(0.15));
    const radius = float(1).sub(height.mul(0.66)).mul(0.43) as TslNode;
    const reach = length(p.sub(wind).xz).div(radius).add(turbulence.sub(0.5).mul(0.8)) as TslNode;
    const edge = float(1).sub(smoothstep(0.45, 1, reach)) as TslNode;
    const tongues = smoothstep(0.24, 0.68, turbulence.sub(height.mul(0.28))) as TslNode;
    return edge.mul(tongues).mul(smoothstep(0, 0.08, height)).mul(float(1).sub(smoothstep(0.65, 1, height))) as TslNode;
  };
  const direction = normalize(local.sub(cameraLocal)) as TslNode;
  const safe = direction.add(0.000001) as TslNode;
  const nearPlane = vec3(-0.5, 0, -0.5).sub(cameraLocal).div(safe) as TslNode;
  const farPlane = vec3(0.5, 1, 0.5).sub(cameraLocal).div(safe) as TslNode;
  const nearDistances = min(nearPlane, farPlane) as TslNode;
  const farDistances = max(nearPlane, farPlane) as TslNode;
  const entry = max(0, max(nearDistances.x, max(nearDistances.y, nearDistances.z))).toVar() as TslNode;
  const exit = min(farDistances.x, min(farDistances.y, farDistances.z)).toVar() as TslNode;
  const stepSize = exit.sub(entry).div(steps).toVar() as TslNode;
  const jitter = hash(vec3(screenCoordinate.xy, seed)).toVar() as TslNode;
  const accumulated = vec4(0).toVar() as TslNode;
  Loop(steps, ({ i }: { i: TslNode }) => {
    const p = cameraLocal.add(direction.mul(entry.add(float(i).add(jitter).mul(stepSize)))) as TslNode;
    const value = density(p);
    const opacity = float(1).sub(exp(value.mul(stepSize).mul(-7))) as TslNode;
    const heat = clamp(value.mul(0.85).add(float(1).sub(p.y).mul(0.35)), 0, 1) as TslNode;
    const warm = mix(vec3(0.95, 0.09, 0.008), vec3(1, 0.61, 0.035), smoothstep(0.1, 0.7, heat)) as TslNode;
    const color = mix(warm, vec3(1, 0.94, 0.65), smoothstep(0.7, 1, heat)) as TslNode;
    const contribution = float(1).sub(accumulated.a).mul(opacity) as TslNode;
    accumulated.assign(vec4(accumulated.rgb.add(color.mul(contribution)), accumulated.a.add(contribution)));
  });
  return {
    alpha: accumulated.a.mul(fade) as TslNode,
    culled: frontFacing.not().or(exit.lessThanEqual(entry)) as TslNode,
    rgb: accumulated.rgb.div(max(accumulated.a, 0.001)) as TslNode
  };
};

/**
 * TSL twin of the building fire (building-burn-shaders.ts and the siege fire's billboard flame and
 * glow): ray-marched flame boxes, smoke billboards, embers, the Minimal flame cards and the additive
 * firelight glow, each with the camera air of `connectCustomAtmosphere` (the glow only attenuated).
 */
export const createTslBurnMaterial = (sourceMaterial: Material): Material | null => {
  const tag = burnTagOf(sourceMaterial);
  const uniforms = (sourceMaterial as { uniforms?: Record<string, IUniform> }).uniforms;
  if (!tag || !uniforms?.age) return null;
  const bindings = createUniformBindings(`burn-${tag.kind}`, uniforms);
  const age = bindScalar(bindings, "age") as TslNode;
  const fade = bindScalar(bindings, "fade") as TslNode;
  const frame = instanceFrame();
  const seed = varying(float(instanceIndex).mul(1.713), "vBurnSeed") as TslNode;
  const local = varying(positionLocal, "vBurnLocal") as TslNode;
  const billboard = tag.kind === "smoke" || tag.kind === "billboard-flame" || tag.kind === "glow";
  const centreView = cameraViewMatrix.mul(modelWorldMatrix).mul(frame.columns[3]) as TslNode;
  const viewPoint = vec4(centreView.xy.add(positionLocal.xy.mul(vec2(length(frame.columns[0].xyz),
    length(frame.columns[1].xyz)))), centreView.z, centreView.w) as TslNode;
  const view = cameraViewMatrix as TslNode;
  // GLSL `inverse(viewMatrix) * center`: the view is rigid, so its inverse is the transposed rotation.
  const billboardWorld = view.transpose().mul(vec4(viewPoint.xyz.sub(view.element(3).xyz), 0)).xyz as TslNode;
  const world = varying(billboard ? billboardWorld : frame.toWorld(positionLocal), "vBurnWorld") as TslNode;
  const finish = createSurfaceColorTail(bindings);
  const air = createSurfaceAir(bindings);
  const material = new PropNodeMaterial({ depthWrite: false, side: sourceMaterial.side, transparent: true });
  material.name = `wg6:burn-${tag.kind}`;
  material.vertexNode = billboard ? cameraProjectionMatrix.mul(viewPoint)
    : cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(frame.toWorld(positionLocal), 1));
  if (tag.kind === "glow") material.blending = AdditiveBlending;
  const flameMap = uniforms.flameMap?.value as Texture | undefined;
  if (tag.kind === "billboard-flame" && !flameMap) return null;
  const cameraLocal = tag.kind === "flame" ? varying(cameraInBox(frame.columns), "vBurnCamera") as TslNode : null;
  /** The straight colour, its alpha and the discard of the kind (built inside the colour Fn). */
  const shade = (): { alpha: TslNode; culled: TslNode; rgb: TslNode } => {
    if (tag.kind === "flame") {
      const flame = flameColor(age, fade, local, cameraLocal, seed, tag.steps ?? 12);
      return { ...flame, culled: flame.culled.or(flame.alpha.lessThan(0.015)) };
    }
    if (tag.kind === "smoke") {
      const grain = noise3(vec3(local.xy.mul(7).add(seed), age.mul(0.35))) as TslNode;
      const edge = float(1).sub(smoothstep(0.14, 0.5, length(local.xy).add(grain.sub(0.5).mul(0.1)))) as TslNode;
      const alpha = edge.mul(fade).mul(bindScalar(bindings, "density")) as TslNode;
      return { alpha, culled: alpha.lessThan(0.01), rgb: vec3(bindScalar(bindings, "shade").add(grain.mul(0.12))) };
    }
    if (tag.kind === "ember") {
      const heat = sin(age.mul(9).add(seed)).mul(0.5).add(0.5) as TslNode;
      return { alpha: fade.mul(0.85), culled: float(0).greaterThan(1),
        rgb: mix(vec3(1, 0.18, 0.008), vec3(1, 0.82, 0.34), heat) };
    }
    if (tag.kind === "billboard-flame") {
      const uv = local.xy.add(0.5) as TslNode;
      const lick = sin(age.mul(9).add(seed.mul(2))).mul(0.12).add(0.88) as TslNode;
      const at = vec2(uv.x.add(sin(uv.y.mul(7).add(age.mul(6)).add(seed)).mul(0.05).mul(uv.y)), uv.y.div(lick));
      const flame = texture(flameMap!, at) as TslNode;
      const alpha = flame.a.mul(fade) as TslNode;
      return { alpha, culled: (at as TslNode).y.greaterThan(1).or(alpha.lessThan(0.02)), rgb: flame.rgb };
    }
    const falloff = pow(max(float(1).sub(length(local.xy).mul(2)), 0), 2) as TslNode;
    const flicker = sin(age.mul(13).add(seed.mul(3.1))).mul(0.16).add(sin(age.mul(23).add(seed.mul(7))).mul(0.12))
      .add(0.72) as TslNode;
    return {
      alpha: falloff.mul(flicker).mul(fade).mul(0.85), culled: float(0).greaterThan(1), rgb: vec3(1, 0.5, 0.15)
    };
  };
  material.colorNode = Fn(() => {
    const { alpha, culled, rgb } = shade();
    Discard(culled);
    const thinned = (linear: TslNode) => linear.mul(exp(air.surfaceTau(world).negate()));
    return vec4(finish(rgb, tag.kind === "glow" ? thinned : air.toward(world)), alpha);
  })();
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  return material;
};

