import { abs, attribute, cameraPosition, cameraViewMatrix, clamp, cos, Discard, dot, float, Fn, length, max, mix,
  normalize, pow, sin, smoothstep, step, varying, vec2, vec3 } from "three/tsl";
import { type Material, MeshBasicNodeMaterial } from "three/webgpu";

import { FLAT_CLEARANCE } from "../../three/three-whale-water";
import { createFaunaScene } from "./flyer-common";
import { RIPPLE_FOAM, rippleAlpha } from "./ripples";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { bindScalar, bindVector, syncUniformBindings } from "./uniform-bindings";
import { createWaterMathNodes } from "./water-math";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

const WHALE_SHADOW = vec3(0.004, 0.03, 0.045);
const FLIPPER_GLOW = vec3(0.12, 0.42, 0.42);

/** WHALE-WATER: the spray/foam layer materials are RawShaderMaterials tagged for the presenter. */
export const whaleWaterLayerOf = (material: Material): "flat" | "billboard" | undefined =>
  (material as { userData?: { wgWhaleWater?: "flat" | "billboard" } }).userData?.wgWhaleWater;

/** GLSL `shadowMask`: the submerged body seen from above (body, flukes, flippers) and the flipper glow. */
const shadowMask = (local: TslNode, species: TslNode) => {
  const along = float(1).sub(local.x).mul(0.5) as TslNode;
  const across = abs(local.y).mul(0.5) as TslNode;
  const halfWidth = pow(sin(clamp(along.div(0.94), 0.02, 1).mul(3.14159)), 0.7).mul(0.105) as TslNode;
  const body = float(1).sub(smoothstep(halfWidth.mul(0.5), halfWidth.mul(1.35).add(0.001), across)) as TslNode;
  const humpback = species.lessThan(0.5) as TslNode;
  const flukeSpan = humpback.select(0.17, 0.13).mul(smoothstep(0.84, 0.95, along))
    .mul(float(1).sub(smoothstep(0.96, 1, along))) as TslNode;
  const flukes = float(1).sub(smoothstep(0.6, 1.1, across.div(max(flukeSpan, 0.001)))).mul(step(0.001, flukeSpan));
  const flipperReach = humpback.select(0.33, 0.17) as TslNode;
  const flipperAlong = across.sub(0.07).mul(0.3).add(0.27) as TslNode;
  const flipper = float(1).sub(smoothstep(0, 0.05, abs(along.sub(flipperAlong)))).mul(0.7)
    .mul(float(1).sub(smoothstep(flipperReach.mul(0.85), flipperReach, across))).mul(smoothstep(0.04, 0.08, across));
  return { glow: humpback.select(flipper, 0) as TslNode, mask: max(max(body, flukes), flipper) as TslNode };
};

/** The vertex: the flat layer on the swell (top-view footprint), else a camera-facing quad. */
const createWhaleWaterVertex = (flat: boolean, swellAt: (xz: TslNode) => TslNode,
  interior: (xz: TslNode) => TslNode) => {
  const corner = (attribute("position", "vec3") as TslNode).xz as TslNode;
  const place = attribute("iPlace", "vec4") as TslNode;
  const look = attribute("iLook", "vec4") as TslNode;
  if (!flat) {
    const view = cameraViewMatrix as TslNode;
    const right = vec3(view.element(0).x, view.element(1).x, view.element(2).x) as TslNode;
    const up = vec3(view.element(0).y, view.element(1).y, view.element(2).y) as TslNode;
    return { corner, look, world: place.xyz.add(right.mul(corner.x).add(up.mul(corner.y)).mul(place.w)) as TslNode };
  }
  const forward = vec2(cos(look.x), sin(look.x).negate()) as TslNode;
  const side = vec2(forward.y.negate(), forward.x) as TslNode;
  const offset = forward.mul(corner.x).add(side.mul(corner.y)).mul(place.w).mul(0.5) as TslNode;
  const isShadow = look.y.lessThan(3.5).and(look.y.greaterThan(2.5)) as TslNode;
  const footprint = isShadow.select(vec3(place.x.add(offset.x), place.y, place.z.add(offset.y)),
    place.xyz.add(vec3(corner.x, 0, corner.y).mul(place.w))) as TslNode;
  const lift = swellAt(footprint.xz).mul(interior(footprint.xz)).add(FLAT_CLEARANCE) as TslNode;
  return { corner, look, world: footprint.add(vec3(0, lift, 0)) as TslNode };
};

/**
 * TSL twin of the whale water layers (three-whale-water.ts): `flat` carries the blow rings, the
 * submerged body shadow and the surfacing foam; `billboard` the mist puffs and spray droplets.
 */
export const createTslWhaleWaterMaterial = (sourceMaterial: Material): Material | null => {
  const layer = whaleWaterLayerOf(sourceMaterial);
  const fauna = createFaunaScene(`whale-water-${layer}`, sourceMaterial);
  if (!layer || !fauna) return null;
  const { scene } = fauna;
  const time = scene.time;
  const math = createWaterMathNodes({ highlight: bindScalar(fauna.bindings, "uHighlight"), time });
  const vertex = createWhaleWaterVertex(layer === "flat", xz => math.swell(xz).x, fauna.mapInterior);
  const world = varying(vertex.world, "vWhaleWaterWorld") as TslNode;
  const local = varying(vertex.corner, "vWhaleWaterLocal") as TslNode;
  const look = varying(vertex.look, "vWhaleWaterLook") as TslNode;
  const distance = length(local) as TslNode;
  const fade = float(1).sub(look.x) as TslNode;
  const finish = createSurfaceColorTail(fauna.bindings);
  const air = createSurfaceAir(fauna.bindings);
  const litFoam = (normal: TslNode) => scene.lighting.lightSurface(RIPPLE_FOAM, normal, float(1), float(1), world.xz);
  let color: TslNode;
  let alpha: TslNode;
  if (layer === "flat") {
    const kind = look.y;
    const ring = rippleAlpha(look.x, distance);
    const mask = shadowMask(local, look.z);
    const ambient = bindVector(fauna.bindings, "uAmbientSky", 3) as TslNode;
    const shadowColor = mix(WHALE_SHADOW, FLIPPER_GLOW.mul(ambient.add(scene.sunColor.mul(0.4))), mask.glow.mul(0.4));
    const lace = smoothstep(0.32, 0.6, scene.fbm3(world.xz.mul(7).add(look.z.mul(40)))) as TslNode;
    const fresh = float(1).sub(smoothstep(0, 0.45, distance)).mul(fade).mul(fade) as TslNode;
    const foam = mix(lace, 1, fresh).mul(float(1).sub(smoothstep(0.4, 1, distance))).mul(pow(fade, 1.5))
      .mul(look.w).mul(0.8) as TslNode;
    const up = vec3(0, 1, 0);
    alpha = kind.greaterThan(3.5).select(ring, kind.greaterThan(2.5).select(mask.mask.mul(look.w).mul(0.38), foam));
    color = kind.greaterThan(3.5).or(kind.lessThanEqual(2.5)).select(litFoam(up), shadowColor);
  } else {
    const seed = vec2(look.z.mul(31), look.z.mul(17)) as TslNode;
    const body = float(1).sub(smoothstep(0.1, 1, distance)) as TslNode;
    const cloud = scene.valueNoise(local.mul(1.6).add(seed)).mul(0.65)
      .add(scene.valueNoise(local.mul(3.7).sub(seed)).mul(0.35)) as TslNode;
    const mist = body.mul(smoothstep(look.x.mul(0.25).add(0.32), 0.75, cloud)).mul(pow(fade, 1.2)).mul(0.32);
    const speckle = smoothstep(0.45, 0.75, scene.valueNoise(local.mul(9).add(seed))) as TslNode;
    const droplets = float(1).sub(smoothstep(0.25, 1, distance)).mul(mix(0.35, 1, speckle)).mul(pow(fade, 0.7))
      .mul(0.85) as TslNode;
    const kindIsMist = look.y.lessThan(0.5) as TslNode;
    alpha = kindIsMist.select(mist, droplets).mul(look.w) as TslNode;
    const toEye = normalize(cameraPosition.sub(world)) as TslNode;
    const forward = pow(max(dot(toEye.negate(), scene.sun), 0), 6) as TslNode;
    color = litFoam(normalize(toEye.add(vec3(0, 1, 0)))).mul(kindIsMist.select(0.82, 0.92));
    // GLSL adds the forward scatter after the colour output: added to the radiance here, scaled by alpha.
    color = color.add(scene.sunColor.mul(forward).mul(0.25).mul(alpha));
  }
  const material = new MeshBasicNodeMaterial({ depthWrite: false, side: sourceMaterial.side, transparent: true });
  material.name = `wg6:whale-water-${layer}`;
  material.positionNode = vertex.world;
  material.colorNode = Fn(() => {
    Discard(alpha.lessThan(0.01));
    return finish(color, air.toward(world));
  })();
  material.opacityNode = alpha;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(fauna.bindings);
  return material;
};
