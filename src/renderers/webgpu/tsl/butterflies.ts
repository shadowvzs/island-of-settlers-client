import { abs, attribute, clamp, cos, cross, dFdx, dFdy, Discard, dot, float, Fn, frontFacing, length, max, mix,
  normalize, sin, smoothstep, sqrt, varying, vec3, vec4 } from "three/tsl";
import { type Material, MeshBasicNodeMaterial, type Texture } from "three/webgpu";

import { HIND_LAG, HIND_RANGE, HIND_START } from "../../../render-common/butterflies/butterfly-mesh";
import { CARD_Z_MAX } from "../../../render-common/butterflies/butterfly-wing-shape";
import { BUTTERFLY_VARIANT_U } from "../../../render-common/flyers/flyer-atlas-layout";
import { MIN_WINGSPAN_PIXELS } from "../../three/three-butterflies";
import { clipOrHidden, createFaunaScene, isDitheredOut, sampleFlyerAtlas } from "./flyer-common";
import { sharpenCoverage } from "./prop-surface";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { bindVector, syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

const WING_TRANSLUCENCY = 0.85;

/** BUTTERFLY_WING_GLSL `deformButterflyPoint`: the wing turns about the body, the tip lags. */
const deformButterflyPoint = (p: TslNode, side: TslNode, angle: TslNode, bend: TslNode): TslNode => {
  const reach = p.z.mul(side) as TslNode;
  const tip = reach.div(CARD_Z_MAX) as TslNode;
  const hind = clamp(float(HIND_START).sub(p.x).div(HIND_RANGE), 0, 1) as TslNode;
  const turn = angle.add(bend.mul(tip).mul(tip.add(hind.mul(HIND_LAG)))) as TslNode;
  const c = cos(turn);
  const s = sin(turn);
  const turned = vec3(p.x, p.y.mul(c).add(reach.mul(s)), side.mul(reach.mul(c).sub(p.y.mul(s)))) as TslNode;
  return side.equal(0).select(p, turned) as TslNode;
};

/**
 * TSL twin of the butterflies (three-butterflies.ts): wing beat and bend, heading, far-LOD
 * enlargement, alpha-cut wings (alpha to coverage on the MSAA target), light through the wings,
 * fog of war and colour tail. `depth` is the sun-shadow caster (alpha-tested wing).
 */
export const createTslButterflyMaterial = (sourceMaterial: Material, depth: boolean): Material | null => {
  const fauna = createFaunaScene(depth ? "butterfly-depth" : "butterfly", sourceMaterial);
  const atlas = fauna?.uniforms.uFlyerAtlas?.value as Texture | undefined;
  if (!fauna || !atlas || !fauna.uniforms.uButterflyLod) return null;
  const lod = bindVector(fauna.bindings, "uButterflyLod", 4) as TslNode;
  const eye = bindVector(fauna.bindings, "uButterflyCamera", 3) as TslNode;
  const side = attribute("aSide", "float") as TslNode;
  const aUv = attribute("aUv", "vec4") as TslNode;
  const placement = attribute("iPosition", "vec4") as TslNode;
  const pose = attribute("iPose", "vec4") as TslNode;
  const look = attribute("iLook", "vec4") as TslNode;
  const distance = mix(1, length(eye.sub(placement.xyz)), lod.y) as TslNode;
  const enlarge = clamp(float(MIN_WINGSPAN_PIXELS).div(max(placement.w.mul(lod.x).div(distance), 0.01)), 1, 2);
  const p = deformButterflyPoint(attribute("position", "vec3"), side, pose.y, look.y) as TslNode;
  const local = vec3(p.x.mul(cos(pose.x)).sub(p.z.mul(sin(pose.x))), p.y,
    p.x.mul(sin(pose.x)).add(p.z.mul(cos(pose.x)))) as TslNode;
  const worldPosition = placement.xyz.add(local.mul(placement.w).mul(enlarge)) as TslNode;
  const world = varying(worldPosition, "vButterflyWorld") as TslNode;
  const variant = aUv.x.lessThan(0).select(0, look.z.mul(BUTTERFLY_VARIANT_U)) as TslNode;
  const uv = varying(aUv.add(vec4(variant, 0, variant, 0)), "vButterflyUv") as TslNode;
  const fade = float(1).sub(smoothstep(lod.z, lod.w, distance).mul(lod.y)) as TslNode;
  const fogFadeWing = varying(vec3(pose.w, fade, abs(side)), "vButterflyFogFadeWing") as TslNode;
  const hidden = fauna.scene.hidden(fogFadeWing.x, world.xz) as TslNode;
  const material = new MeshBasicNodeMaterial({ alphaToCoverage: true, side: sourceMaterial.side });
  material.vertexNode = clipOrHidden(worldPosition, abs(attribute("aSpecies", "float").sub(pose.z)).greaterThan(0.5));
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(fauna.bindings);
  if (depth) {
    material.name = "wg6:butterfly-depth";
    material.alphaToCoverage = false;
    material.colorWrite = false;
    material.colorNode = Fn(() => {
      Discard(hidden.or(fogFadeWing.y.lessThan(0.5)).or(sampleFlyerAtlas(atlas, uv.xy).a.lessThan(0.5)));
      return vec3(0);
    })();
    return material;
  }
  const front = sampleFlyerAtlas(atlas, frontFacing.select(uv.xy, uv.zw)) as TslNode;
  const coverage = sharpenCoverage(front.a) as TslNode;
  const back = sampleFlyerAtlas(atlas, frontFacing.select(uv.zw, uv.xy)).rgb as TslNode;
  const normal = normalize(cross(dFdx(world) as TslNode, dFdy(world) as TslNode) as TslNode) as TslNode;
  const color = varying(attribute("color", "vec3").mul(look.x), "vButterflyColor") as TslNode;
  const albedo = color.mul(front.rgb) as TslNode;
  const through = max(dot(normal.negate(), fauna.scene.sun), 0).mul(fogFadeWing.z) as TslNode;
  const transmitted = albedo.mul(sqrt(back.mul(color))) as TslNode;
  const lit = fauna.lightProp(albedo, normal, float(1), world.xz).add(transmitted.mul(fauna.scene.sunColor)
    .mul(through).mul(WING_TRANSLUCENCY).mul(fauna.backLightWeight)) as TslNode;
  const fogged = fauna.applyFogOfWar(lit, fogFadeWing.x, world.xz);
  const finish = createSurfaceColorTail(fauna.bindings);
  const air = createSurfaceAir(fauna.bindings);
  material.name = "wg6:butterfly";
  material.colorNode = Fn(() => {
    Discard(hidden.or(isDitheredOut(fogFadeWing.y)).or(coverage.lessThan(0.02)));
    return finish(fogged, air.toward(world));
  })();
  material.opacityNode = coverage;
  return material;
};
