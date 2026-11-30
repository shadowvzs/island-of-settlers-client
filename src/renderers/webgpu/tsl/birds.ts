import { abs, attribute, clamp, cos, Discard, dot, faceDirection, float, Fn, length, max, min, mix, normalize, sign,
  sin, smoothstep, step, varying, vec2, vec3 } from "three/tsl";
import { type Material, MeshBasicNodeMaterial, type Texture } from "three/webgpu";

import { FOLD_SPAN, FOLD_SWEEP, OUTER_ANGLE_GAIN } from "../../../render-common/birds/bird-mesh";
import { MIN_WINGSPAN_PIXELS } from "../../three/three-birds";
import { clipOrHidden, createFaunaScene, isDitheredOut, sampleFlyerAtlas } from "./flyer-common";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { bindVector, syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** Seen from below (banking, cinematic camera) the plumage turns paler. */
const UNDERSIDE_TINT = vec3(0.42, 0.4, 0.36);

/** BIRD_WING_GLSL `getBirdBend`: the outer wing bends further than the inner. */
const birdBend = (along: TslNode, angle: TslNode): TslNode =>
  angle.mul(along.mul(OUTER_ANGLE_GAIN).add(1 - OUTER_ANGLE_GAIN * 0.5)) as TslNode;

const deformBirdPoint = (p: TslNode, span: TslNode, angle: TslNode, fold: TslNode): TslNode => {
  const along = abs(span) as TslNode;
  const reach = abs(p.z).mul(float(1).sub(fold.mul(along).mul(FOLD_SPAN))) as TslNode;
  const bend = birdBend(along, angle);
  const bent = vec3(p.x.sub(fold.mul(along).mul(FOLD_SWEEP)), p.y.add(reach.mul(sin(bend))),
    (sign(p.z) as TslNode).mul(reach).mul(cos(bend))) as TslNode;
  return along.lessThanEqual(0).select(p, bent) as TslNode;
};

const deformBirdNormal = (n: TslNode, span: TslNode, z: TslNode, angle: TslNode): TslNode => {
  const along = abs(span) as TslNode;
  const turn = sign(z).negate().mul(birdBend(along, angle)) as TslNode;
  const c = cos(turn);
  const s = sin(turn);
  const turned = vec3(n.x, n.y.mul(c).sub(n.z.mul(s)), n.y.mul(s).add(n.z.mul(c))) as TslNode;
  return along.lessThanEqual(0).select(n, turned) as TslNode;
};

/** Bank (x), pitch (z), then heading (y) of the bird (three-birds.ts `orientBird`). */
const orientBird = (p: TslNode, pose: TslNode): TslNode => {
  const banked = vec3(p.x, p.y.mul(cos(pose.y)).sub(p.z.mul(sin(pose.y))),
    p.y.mul(sin(pose.y)).add(p.z.mul(cos(pose.y)))) as TslNode;
  const pitched = vec3(banked.x.mul(cos(pose.z)).sub(banked.y.mul(sin(pose.z))),
    banked.x.mul(sin(pose.z)).add(banked.y.mul(cos(pose.z))), banked.z) as TslNode;
  return vec3(pitched.x.mul(cos(pose.x)).sub(pitched.z.mul(sin(pose.x))), pitched.y,
    pitched.x.mul(sin(pose.x)).add(pitched.z.mul(cos(pose.x)))) as TslNode;
};

/**
 * TSL twin of the birds (three-birds.ts): the wing flap and fold, bank, pitch and heading, the
 * far-LOD enlargement, the screen-door fade, the paler underside and the prop light. `depth` is
 * the sun-shadow caster with the same vertices and fades.
 */
export const createTslBirdMaterial = (sourceMaterial: Material, depth: boolean): Material | null => {
  const fauna = createFaunaScene(depth ? "bird-depth" : "bird", sourceMaterial);
  const atlas = fauna?.uniforms.uFlyerAtlas?.value as Texture | undefined;
  if (!fauna || !fauna.uniforms.uBirdLod || (!depth && !atlas)) return null;
  const lod = bindVector(fauna.bindings, "uBirdLod", 4) as TslNode;
  const eye = bindVector(fauna.bindings, "uBirdCamera", 3) as TslNode;
  const position = attribute("position", "vec3") as TslNode;
  const span = attribute("aSpan", "float") as TslNode;
  const placement = attribute("iPosition", "vec4") as TslNode;
  const pose = attribute("iPose", "vec4") as TslNode;
  const wing = attribute("iWing", "vec4") as TslNode;
  const distance = mix(1, length(eye.sub(placement.xyz)), lod.y) as TslNode;
  const pixels = placement.w.mul(lod.x).div(distance) as TslNode;
  const enlarge = mix(clamp(float(MIN_WINGSPAN_PIXELS).div(max(pixels, 0.01)), 1, 2.5), 1, step(1.7, wing.y));
  const local = orientBird(deformBirdPoint(position, span, wing.x, wing.y), pose) as TslNode;
  const worldPosition = placement.xyz.add(local.mul(placement.w).mul(enlarge)) as TslNode;
  const world = varying(worldPosition, "vBirdWorld") as TslNode;
  const lodFade = float(1).sub(smoothstep(lod.z, lod.w, distance).mul(lod.y)) as TslNode;
  const fogFade = varying(vec2(pose.w, lodFade) as TslNode,
    "vBirdFogFade") as TslNode;
  const visibility = fauna.liveFog(fogFade.x, world.xz) as TslNode;
  const fogFadeShare = min(fauna.fogVisibilityFade(visibility), fauna.mapInterior(world.xz)) as TslNode;
  const material = new MeshBasicNodeMaterial({ side: sourceMaterial.side });
  material.vertexNode = clipOrHidden(worldPosition, abs(attribute("aSpecies", "float").sub(wing.z)).greaterThan(0.5));
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(fauna.bindings);
  if (depth) {
    material.name = "wg6:bird-depth";
    material.colorWrite = false;
    material.colorNode = Fn(() => {
      Discard(fogFade.y.lessThan(0.5).or(isDitheredOut(fogFadeShare)));
      return vec3(0);
    })();
    return material;
  }
  const bentNormal = deformBirdNormal(attribute("normal", "vec3"), span, position.z, wing.x) as TslNode;
  const normal = normalize(varying(orientBird(bentNormal, pose), "vBirdNormal")).mul(faceDirection) as TslNode;
  const up = varying(orientBird(vec3(0, 1, 0), pose), "vBirdUp") as TslNode;
  const color = varying(attribute("color", "vec3").mul(wing.w), "vBirdColor") as TslNode;
  const uv = varying(attribute("aUv", "vec2"), "vBirdUv") as TslNode;
  const underside = float(1).sub(smoothstep(-0.25, 0.05, dot(normal, normalize(up)))) as TslNode;
  const plumage = color.mul(sampleFlyerAtlas(atlas!, uv).rgb) as TslNode;
  const albedo = mix(plumage, plumage.mul(0.55).add(UNDERSIDE_TINT), underside.mul(0.55)) as TslNode;
  const lit = fauna.applyFogOfWar(fauna.lightProp(albedo, normal, float(1), world.xz), visibility, world.xz);
  const finish = createSurfaceColorTail(fauna.bindings);
  const air = createSurfaceAir(fauna.bindings);
  material.name = "wg6:bird";
  material.colorNode = Fn(() => {
    Discard(isDitheredOut(min(fogFade.y, fogFadeShare)));
    return finish(lit, air.toward(world));
  })();
  return material;
};

