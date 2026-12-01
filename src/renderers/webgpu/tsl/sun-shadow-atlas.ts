import {
  DepthTexture, FloatType, NearestFilter, RedFormat, RenderTarget, type Texture, UnsignedByteType
} from "three/webgpu";

/**
 * C-1: the node renderer's twin of the WebGL sun shadow depth atlas (three-shadows.ts). The WebGL
 * `uShadowMap` texture is the key: the receivers sample its twin and the presenter's sun shadow
 * pass draws into it, so both sides find the same texture whichever is built first. Depth is
 * 32-bit float (the WebGL atlas is a 24-bit unsigned depth).
 */
const targets = new WeakMap<Texture, RenderTarget>();

const sizeOf = (source: Texture) => {
  const image = source.image as { height?: number; width?: number } | undefined;
  return { height: Math.max(1, image?.height ?? 1), width: Math.max(1, image?.width ?? 1) };
};

/**
 * The single-sample target the sun shadow pass draws the atlas into, made together with the atlas: a depth
 * texture without a render target takes the renderer's current sample count when a receiver binds it before
 * the first shadow draw (the 4x MSAA scene pass), and native WebGPU then rejects every receiver's bind group.
 * The colour attachment is never written (casters draw depth only): one byte per texel.
 */
export const sunShadowTargetOf = (source: Texture): RenderTarget => {
  const known = targets.get(source);
  if (known !== undefined) return known;
  const { height, width } = sizeOf(source);
  const atlas = new DepthTexture(width, height, FloatType);
  atlas.magFilter = NearestFilter;
  atlas.minFilter = NearestFilter;
  atlas.name = "wg:sun-shadow-atlas";
  const target = new RenderTarget(width, height, { depthTexture: atlas, format: RedFormat, type: UnsignedByteType });
  target.texture.name = "wg:sun-shadow-colour";
  targets.set(source, target);
  return target;
};

export const sunShadowAtlasOf = (source: Texture): DepthTexture => sunShadowTargetOf(source).depthTexture!;
