import { abs, attribute, Discard, float, Fn, length, mix, pow, smoothstep, varying, vec3 } from "three/tsl";
import { type Material, MeshBasicNodeMaterial } from "three/webgpu";

import { createFaunaScene } from "./flyer-common";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** RIPPLE_RING_GLSL `FOAM`. */
export const RIPPLE_FOAM = vec3(0.86, 0.91, 0.95);

const ring = (distance: TslNode, radius: TslNode, width: TslNode): TslNode =>
  float(1).sub(smoothstep(0, width, abs(distance.sub(radius)))) as TslNode;

/** RIPPLE_RING_GLSL `rippleAlpha`: an outer and an inner ring spreading and fading with age. */
export const rippleAlpha = (age: TslNode, distance: TslNode): TslNode => {
  const left = float(1).sub(age) as TslNode;
  const grown = float(1).sub(left.mul(left)) as TslNode;
  const width = mix(0.09, 0.035, age) as TslNode;
  const rings = ring(distance, grown, width).add(ring(distance, grown.mul(0.62), width.mul(0.8)).mul(0.45));
  return rings.mul(pow(left, 1.4)).mul(0.7) as TslNode;
};

/** RIPPLES: the ring material is a RawShaderMaterial tagged for the presenter. */
export const isRippleMaterial = (material: Material) =>
  (material as { userData?: { wgRipples?: boolean } }).userData?.wgRipples === true;

/** TSL twin of the water ripple rings (three-ripples.ts): lit foam rings, fog of war, colour tail. */
export const createTslRippleMaterial = (sourceMaterial: Material): Material | null => {
  const fauna = createFaunaScene("ripples", sourceMaterial);
  if (!fauna) return null;
  const position = attribute("position", "vec3") as TslNode;
  const ripple = attribute("iRipple", "vec4") as TslNode;
  const ground = ripple.xz.add(position.xz.mul(ripple.w)) as TslNode;
  const worldPosition = vec3(ground.x, ripple.y.add(0.01), ground.y) as TslNode;
  const world = varying(worldPosition, "vRippleWorld") as TslNode;
  const local = varying(position.xz, "vRippleLocal") as TslNode;
  const ageFog = varying(attribute("iAge", "vec4").xy, "vRippleAgeFog") as TslNode;
  const alpha = rippleAlpha(ageFog.x, length(local)) as TslNode;
  const lit = fauna.scene.lighting.lightSurface(RIPPLE_FOAM, vec3(0, 1, 0), float(1), float(1), world.xz);
  const fogged = fauna.applyFogOfWar(lit, ageFog.y, world.xz);
  const finish = createSurfaceColorTail(fauna.bindings);
  const air = createSurfaceAir(fauna.bindings);
  const material = new MeshBasicNodeMaterial({ depthWrite: false, side: sourceMaterial.side, transparent: true });
  material.name = "wg6:ripples";
  material.positionNode = worldPosition;
  material.colorNode = Fn(() => {
    Discard(fauna.scene.hidden(ageFog.y, world.xz).or(alpha.lessThan(0.01)));
    return finish(fogged, air.toward(world));
  })();
  material.opacityNode = alpha;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  material.userData.syncUniforms = () => syncUniformBindings(fauna.bindings);
  return material;
};
