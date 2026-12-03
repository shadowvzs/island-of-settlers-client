import { attribute, Fn, referenceAttribute } from "three/tsl";
import { type BufferAttribute, type BufferGeometry, InterleavedBuffer, InterleavedBufferAttribute, type Material,
  type NodeBuilder } from "three/webgpu";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/**
 * The drawn InstancedMesh's instance matrix, resolved per object when it is bound (Three's own
 * instancing reads it the same way). Three r187 shares one node build between instanced meshes, so a
 * node holding one mesh's buffer would draw every mesh with it; a reference attribute also follows a
 * mesh that swaps its `instanceMatrix`, and Three uploads the matrix's own update ranges.
 */
const INSTANCE_MATRIX = referenceAttribute("instanceMatrix", "mat4") as TslNode;

/**
 * Column `index` of the drawn InstancedMesh's instance matrix (GLSL `instanceMatrix[index]`). The prop
 * material replaces Three's own instancing transform (see props.ts), so the matrix is read once.
 */
export const instanceMatrixColumn = (index: 0 | 1 | 2 | 3): TslNode => INSTANCE_MATRIX.element(index);

/** The prop vertex attributes and their sizes, packed in this order into one interleaved buffer. */
const PROP_VERTEX_LAYOUT = [
  ["position", 3], ["normal", 3], ["color", 3], ["wind", 2], ["uv", 2], ["leafData", 4]
] as const;
export type PropVertexAttribute = (typeof PROP_VERTEX_LAYOUT)[number][0];
const PROP_VERTEX_STRIDE = PROP_VERTEX_LAYOUT.reduce((sum, [, size]) => sum + size, 0);
const VECTOR_TYPES = { 2: "vec2", 3: "vec3", 4: "vec4" } as const;
const PROP_SIZES = Object.fromEntries(PROP_VERTEX_LAYOUT) as Record<PropVertexAttribute, 2 | 3 | 4>;

/** Per-leaf data of a vertex outside any library leaf. */
const NO_LEAF = [0, 0, 0, -1] as const;

/** Name of the packed copy of a prop vertex attribute on its geometry. */
const packedNameOf = (name: PropVertexAttribute) => `wgProp_${name}`;

/**
 * Copies the static prop attributes of `geometry` into one interleaved vertex buffer, set on the
 * geometry under their packed names (once); a geometry without per-leaf data packs 0, 0, 0, -1 (no
 * leaf, PropMesh.leaves). Named attributes bind per drawn object, so geometries
 * that share a node build (Three r187) each draw their own packed copy.
 */
export const packPropGeometry = (geometry: BufferGeometry) => {
  if (geometry.getAttribute(packedNameOf("position")) !== undefined) return;
  const count = geometry.attributes.position!.count;
  const packed = new Float32Array(count * PROP_VERTEX_STRIDE);
  const buffer = new InterleavedBuffer(packed, PROP_VERTEX_STRIDE);
  let offset = 0;
  for (const [name, size] of PROP_VERTEX_LAYOUT) {
    const source = geometry.attributes[name] as BufferAttribute | undefined;
    for (let vertex = 0; vertex < count; vertex++)
      for (let component = 0; component < size; component++)
        packed[vertex * PROP_VERTEX_STRIDE + offset + component] = source
          ? source.getComponent(vertex, component) : NO_LEAF[component]!;
    geometry.setAttribute(packedNameOf(name), new InterleavedBufferAttribute(buffer, size, offset));
    offset += size;
  }
};

/** A material whose build reads packed prop attributes: every geometry it draws needs packing first. */
export const readsPackedProps = (material: Material) => material.userData.wgPackedProps === true;

/**
 * A prop vertex attribute read from the packed copy of the drawn geometry. WebGPU allows eight
 * vertex buffers; the prop draw needs six per-vertex attributes, the matrix and up to three
 * per-instance attributes, so the static per-vertex data shares one buffer. The build packs its own
 * geometry; the presenter's draw hook packs every later geometry of the material (readsPackedProps).
 */
export const propVertexAttribute = (name: PropVertexAttribute): TslNode =>
  Fn((_inputs: unknown, builder: NodeBuilder) => {
    packPropGeometry(builder.geometry as BufferGeometry);
    (builder.material as Material).userData.wgPackedProps = true;
    return attribute(packedNameOf(name), VECTOR_TYPES[PROP_SIZES[name]]);
  })();
