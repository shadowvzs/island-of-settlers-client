import { float, floor, mrt, nodeObject, output, uniform, vec4 } from "three/tsl";
import {
  AddEquation, AdditiveBlending, type BlendingDstFactor, type BlendingSrcFactor, type Camera, CustomBlending,
  HalfFloatType, LinearFilter, type Material, Node, type NodeBuilder, NoBlending, NormalBlending, OneFactor,
  OneMinusSrcAlphaFactor, RenderTarget, SrcAlphaFactor, type Texture, type Vector2, WebGPUCoordinateSystem, ZeroFactor
} from "three/webgpu";

import { colorSrgbEncode } from "../color-output";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** MSAA samples of the scene target: WebGL's antialiased canvas and its compositor use 4. */
export const SCENE_TARGET_SAMPLES = 4;

/**
 * Steps of the coarse depth channel: the depth copy stores `1 - depth` as a coarse share on this
 * grid plus the remainder scaled up to 0..1, both exact enough in half float (about 20 bits).
 */
const DEPTH_SPLIT = 1024;

/**
 * 1 while the frame draws into the scene target: the surfaces then store graded display colour there, as
 * WebGL's rgba8 scene target holds it, so the MSAA resolve and the blending average display values. Stored
 * in linear light, an edge or a partly covered needle pixel resolved far brighter (dark needles over snow:
 * see-through, white winter conifers) and translucent layers blended lighter. 0 for the refraction
 * capture and the canvas, which take linear light.
 */
export const sceneDisplayStorage = uniform(0);

const toSceneStorage = (color: TslNode): TslNode =>
  vec4(sceneDisplayStorage.greaterThan(0.5).select(colorSrgbEncode(color.rgb), color.rgb), color.a);

/**
 * Makes a scene material store display colour while `sceneDisplayStorage` is on: its output is encoded.
 * Scene materials use colour nodes, not a `fragmentNode` (that skips the MRT outputs native WebGPU needs).
 * Idempotent: the swap runs on every traversal.
 */
export const storeSceneDisplay = (material: Material) => {
  if (material.userData.wgSceneDisplay === true) return;
  material.userData.wgSceneDisplay = true;
  const node = material as Material & { outputNode?: TslNode };
  if (node.outputNode == null) node.outputNode = toSceneStorage(output);
};

/** MRT name of the depth copy (texture names pick the attachment). */
export const DEPTH_COPY = "aoDepth";

/**
 * The fragment depth as two half-float channels. The split is linear, so the MSAA resolve's
 * average is the average depth; `1 - depth` makes the cleared (0) attachment read as the far plane.
 */
const encodeSceneDepth = (fragmentDepth: TslNode): TslNode => {
  const distance = float(1).sub(fragmentDepth) as TslNode;
  const coarse = floor(distance.mul(DEPTH_SPLIT)).div(DEPTH_SPLIT) as TslNode;
  return vec4(coarse, distance.sub(coarse).mul(DEPTH_SPLIT), 0, 1) as TslNode;
};

/** The depth-buffer value (0 near .. 1 far) of a resolved depth-copy texel. */
export const decodeSceneDepth = (texel: TslNode): TslNode =>
  float(1).sub(texel.x.add(texel.y.div(DEPTH_SPLIT))) as TslNode;

/**
 * The NDC z of a depth-buffer value is `depth * x + y`: WebGL clip space maps depth 0..1 to -1..1, native
 * WebGPU's is 0..1 already. Sets `target` for `camera`'s coordinate system (each frame: the backend picks it).
 */
export const setDepthToNdc = (target: Vector2, camera: Camera) => {
  const webgpuDepth = camera.coordinateSystem === WebGPUCoordinateSystem;
  target.set(webgpuDepth ? 1 : 2, webgpuDepth ? 0 : -1);
};

/**
 * The rasterised window depth of the fragment (`gl_FragCoord.z`, WGSL `position.z`): the value the depth
 * buffer holds. Three's `depth` node recomputes it from the material's `positionView`, which the ported
 * materials never move (their `vertexNode` places instances and world vertices), so on perspective views
 * the copy read the near plane and the sun shafts and possessed AO saw no surfaces.
 */
class FragmentDepthNode extends Node {
  constructor() {
    super("float");
  }

  generate(builder: NodeBuilder) {
    // Both node builders implement getFragCoord (the GLSL and WGSL fragment coordinate, `.xy`).
    return (builder as NodeBuilder & { getFragCoord: () => string }).getFragCoord().replace(/\.xy$/, ".z");
  }
}

/** The scene target's outputs: the colour and the depth copy the ambient occlusion reads. */
export const SCENE_MRT = mrt({ [DEPTH_COPY]: encodeSceneDepth(nodeObject(new FragmentDepthNode())), output });

/**
 * Layers that write no depth keep the copy below them (zero colour and alpha blend to nothing). The colour output
 * stays listed: in a single-target pass (the seabed capture) an MRT with only the copy left the fragment output
 * struct empty, which native WebGPU rejects.
 */
const NO_DEPTH_COPY = mrt({ [DEPTH_COPY]: vec4(0), output });

/**
 * The single scene target of a WebGPU frame: 4x MSAA half-float colour plus a depth copy, as a
 * second colour attachment, for the ambient occlusion. Native WebGPU cannot resolve or sample a
 * multisampled depth buffer, so the depth stays an attachment-only buffer and every material
 * also writes its depth into the copy, which resolves like colour.
 */
export interface TslSceneTarget {
  /** The resolved depth copy (decode with `decodeSceneDepth`). */
  depthCopy: Texture;
  dispose: () => void;
  /** The outputs to bind while drawing into the target. */
  mrt: TslNode;
  resize: (width: number, height: number) => void;
  target: RenderTarget;
}

/**
 * A layer that writes no depth must leave the depth copy untouched (blending, overlays). GL writes no
 * depth while the depth test is off either, so an overlay with `depthTest: false` keeps the copy too:
 * as a colour attachment the copy would otherwise take the overlay's own (near) depth.
 */
export const keepSceneDepthCopy = (material: Material) => {
  const node = material as Material & { mrtNode?: TslNode };
  const writesDepth = material.depthWrite !== false && material.depthTest !== false;
  if (!writesDepth && node.mrtNode == null) node.mrtNode = NO_DEPTH_COPY;
};

/** The colour factors Three's pipeline gives a material's preset blending (WebGPUPipelineUtils `_getBlending`). */
const colourFactorsOf = (material: Material): readonly [BlendingSrcFactor, BlendingDstFactor] | null => {
  const blends = material.blending !== NoBlending && (material.blending !== NormalBlending || material.transparent);
  if (!blends) return [OneFactor, ZeroFactor];
  const source = material.premultipliedAlpha ? OneFactor : SrcAlphaFactor;
  if (material.blending === NormalBlending) return [source, OneMinusSrcAlphaFactor];
  if (material.blending === AdditiveBlending) return [source, OneFactor];
  return null;
};

/**
 * WebGL excludeFromAmbientOcclusion (water, impostor cards, far tree views, paddy beds): the scene alpha is
 * the AO mask, so the surface's pixels leave it at 0. Only the alpha factors change; the colour blends as
 * before and the shader alpha still drives alpha-to-coverage. A nearer surface drawn later writes its own
 * alpha (1) again, and one drawn earlier fails the depth test here, so no draw order is needed (the WebGL
 * stencil mark needs aoExcludedLastOpaqueSort).
 */
export const excludeFromSceneAmbientOcclusion = (material: Material) => {
  if (material.blending !== CustomBlending) {
    const colour = colourFactorsOf(material);
    if (colour === null) return;
    material.blending = CustomBlending;
    [material.blendSrc, material.blendDst] = colour;
    material.blendEquation = AddEquation;
  }
  material.blendSrcAlpha = ZeroFactor;
  material.blendDstAlpha = ZeroFactor;
  material.blendEquationAlpha = AddEquation;
};

export const createTslSceneTarget = (width: number, height: number): TslSceneTarget => {
  const target = new RenderTarget(Math.max(1, width), Math.max(1, height), {
    count: 2,
    depthBuffer: true,
    generateMipmaps: false,
    magFilter: LinearFilter,
    minFilter: LinearFilter,
    resolveDepthBuffer: false,
    samples: SCENE_TARGET_SAMPLES,
    type: HalfFloatType
  });
  target.textures[0]!.name = "output";
  target.textures[1]!.name = DEPTH_COPY;
  return {
    depthCopy: target.textures[1]!,
    dispose: () => target.dispose(),
    mrt: SCENE_MRT,
    resize: (nextWidth, nextHeight) => {
      const next = { height: Math.max(1, nextHeight), width: Math.max(1, nextWidth) };
      if (next.width === target.width && next.height === target.height) return;
      target.setSize(next.width, next.height);
    },
    target
  };
};
