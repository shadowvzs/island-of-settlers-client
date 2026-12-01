import type { IUniform } from "three";
import {
  attribute, cameraPosition, cos, cross, dot, float, Fn, fract, max, min, mix, normalize, positionLocal, pow,
  reflect, sin, smoothstep, texture, uv, varying, vec2, vec3
} from "three/tsl";
import type { Material, Texture } from "three/webgpu";

import { instanceMatrixColumn } from "./prop-instance";
import { PropNodeMaterial, worldClipPosition } from "./props";
import { createSurfaceAir, createSurfaceColorTail } from "./surface-output";
import { bindScalar, bindVector, createUniformBindings, syncUniformBindings } from "./uniform-bindings";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** Bees and paddy water: ShaderMaterials of the settlement extras, tagged by their WebGL modules. */
export type SettlementExtra = "hive-bees" | "paddy-water";

export const settlementExtraOf = (material: Material): SettlementExtra | undefined =>
  (material as { userData?: { wgSettlementExtra?: SettlementExtra } }).userData?.wgSettlementExtra;

const BEE_SIZE = 1.9;

const createMaterial = (sourceMaterial: Material, name: string) => {
  const material = new PropNodeMaterial({
    depthWrite: sourceMaterial.depthWrite, side: sourceMaterial.side, transparent: sourceMaterial.transparent
  });
  material.name = name;
  material.toneMapped = false;
  material.userData.wg6Ported = true;
  return material;
};

/** TSL twin of the hive bees (three-hive-bees.ts): each bee circles its hive on the GPU clock, wings flap. */
const createBeeMaterial = (sourceMaterial: Material, uniforms: Record<string, IUniform>) => {
  const bindings = createUniformBindings("hive-bees", uniforms);
  const time = bindScalar(bindings, "uTime") as TslNode;
  const hive = attribute("beeHive", "vec4") as TslNode;
  const phase = hive.w as TslNode;
  const speed = fract(phase.mul(3.1)).mul(0.7).add(0.9) as TslNode;
  const angle = time.mul(speed).add(phase.mul(6.2832)) as TslNode;
  const reach = fract(phase.mul(7.13)).mul(0.28).add(0.1) as TslNode;
  const centre = hive.xyz.add(vec3((cos(angle) as TslNode).mul(reach),
    sin(angle.mul(2.3).add(phase.mul(5))).mul(0.05).add(fract(phase.mul(4.7)).mul(0.22)),
    (sin(angle.mul(1.3)) as TslNode).mul(reach).mul(0.8))) as TslNode;
  const towards = vec3((sin(angle) as TslNode).negate(), 0, (cos(angle.mul(1.3)) as TslNode).mul(1.3 * 0.8)) as TslNode;
  const heading = normalize(towards.add(1e-4)) as TslNode;
  const side = normalize(cross(vec3(0, 1, 0), heading)) as TslNode;
  const local = positionLocal.mul(BEE_SIZE) as TslNode;
  const flap = attribute("beePart", "float").mul(sin(time.mul(70).add(phase.mul(40)))).mul(0.012) as TslNode;
  const world = centre.add(heading.mul(local.x)).add(vec3(0, local.y.add(flap), 0)).add(side.mul(local.z)) as TslNode;
  const worldVarying = varying(world, "vBeeWorld") as TslNode;
  const material = createMaterial(sourceMaterial, "wg6:hive-bees");
  material.vertexNode = worldClipPosition(world);
  // The camera air's gates are `If` statements: the colour is built inside an Fn.
  material.colorNode = Fn(() => createSurfaceColorTail(bindings)(varying(attribute("color", "vec3"), "vBeeColor"),
    createSurfaceAir(bindings).toward(worldVarying)))();
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  return material;
};

/** TSL twin of the paddy water sheet (three-paddy-beds.ts): mud at the dikes, sky-tinted open water, glint, ripples. */
const createPaddyWaterMaterial = (sourceMaterial: Material, uniforms: Record<string, IUniform>) => {
  const bindings = createUniformBindings("paddy-water", uniforms);
  const time = bindScalar(bindings, "uTime") as TslNode;
  const sun = bindVector(bindings, "uSunDirection", 3) as TslNode;
  const sunColor = bindVector(bindings, "uSunColor", 3) as TslNode;
  const ambient = bindVector(bindings, "uAmbientSky", 3) as TslNode;
  const highlight = bindScalar(bindings, "uHighlight") as TslNode;
  const columns = [0, 1, 2, 3].map(index => instanceMatrixColumn(index as 0 | 1 | 2 | 3)) as TslNode[];
  const placed = columns[0].xyz.mul(positionLocal.x).add(columns[1].xyz.mul(positionLocal.y))
    .add(columns[2].xyz.mul(positionLocal.z)).add(columns[3].xyz) as TslNode;
  const world = varying(placed, "vPaddyWorld") as TslNode;
  const bed = varying(uv(), "vPaddyBed") as TslNode;
  const normals = (sourceMaterial as { defines?: Record<string, unknown> }).defines?.PADDY_RIPPLES !== undefined
    ? uniforms.uWaterNormals?.value as Texture | undefined : undefined;
  let normal: TslNode = vec3(0, 1, 0);
  if (normals) {
    const a = texture(normals, world.xz.mul(0.9).add(vec2(time.mul(0.012), time.mul(0.007)))).xy.mul(2).sub(1);
    const b = texture(normals, world.xz.mul(1.7).sub(vec2(time.mul(0.009), time.mul(0.013)))).xy.mul(2).sub(1);
    normal = normalize(vec3(a.x.add(b.x).mul(0.06), 1, a.y.add(b.y).mul(0.06)));
  }
  const shore = min(min(bed.x, float(1).sub(bed.x)), min(bed.y, float(1).sub(bed.y))) as TslNode;
  const open = smoothstep(0, 0.22, shore) as TslNode;
  const view = normalize(cameraPosition.sub(world)) as TslNode;
  const fresnel = pow(float(1).sub(max(dot(normal, view), 0)), 3).mul(0.45).add(0.55) as TslNode;
  const sky = ambient.mul(0.25).add(vec3(0.46, 0.6, 0.64)) as TslNode;
  const glint = pow(max(dot(reflect(sun.negate(), normal), view), 0), 120) as TslNode;
  const color = mix(vec3(0.26, 0.24, 0.12), sky, fresnel.mul(mix(0.35, 0.85, open)))
    .add(sunColor.mul(glint).mul(0.6).mul(highlight)) as TslNode;
  const material = createMaterial(sourceMaterial, "wg6:paddy-water");
  material.vertexNode = worldClipPosition(placed);
  material.colorNode = Fn(() => createSurfaceColorTail(bindings)(color, createSurfaceAir(bindings).toward(world)))();
  material.opacityNode = mix(0.95, 0.82, open);
  material.userData.syncUniforms = () => syncUniformBindings(bindings);
  return material;
};

/** The TSL twin of a tagged settlement extra (bees or paddy water), or null when it cannot start. */
export const createTslSettlementExtraMaterial = (sourceMaterial: Material): Material | null => {
  const kind = settlementExtraOf(sourceMaterial);
  const uniforms = (sourceMaterial as { uniforms?: Record<string, IUniform> }).uniforms;
  if (!kind || !uniforms?.uTime) return null;
  return kind === "hive-bees" ? createBeeMaterial(sourceMaterial, uniforms)
    : createPaddyWaterMaterial(sourceMaterial, uniforms);
};
