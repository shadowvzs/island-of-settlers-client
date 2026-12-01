import { float, floor, mrt, nodeObject, output, vec4 } from "three/tsl";
import {
  HalfFloatType, LinearFilter, type Material, Node, type NodeBuilder, RenderTarget, type Texture
} from "three/webgpu";

type TslNode = any; // TSL's generated types do not model the proxied node methods.

/** MSAA samples of the scene target: WebGL's antialiased canvas and its compositor use 4. */
export const SCENE_TARGET_SAMPLES = 4;

/**
 * Steps of the coarse depth channel: the depth copy stores `1 - depth` as a coarse share on this
 * grid plus the remainder scaled up to 0..1, both exact enough in half float (about 20 bits).
 */
const DEPTH_SPLIT = 1024;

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

/** Layers that write no depth keep the copy below them (zero colour and alpha blend to nothing). */
const NO_DEPTH_COPY = mrt({ [DEPTH_COPY]: vec4(0) });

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
