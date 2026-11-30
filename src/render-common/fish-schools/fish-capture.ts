/**
 * How fish travel through the seabed refraction capture (FISH-SCHOOLS), shared by the WebGL and
 * WebGPU water and fish shaders. A fish texel's alpha is `depthAlpha[0] + depthAlpha[1] * share`,
 * its depth as a share of the water column; the seabed and weeds write 1. The water reads texels
 * whose alpha falls below `fishAlpha[1]` (fully fish by `fishAlpha[0]`) as fish: they keep only
 * `wobble` of the wave shift and are seen through `waterShare` of the water above them (a little
 * clearer than nature). A bed pixel never borrows a displaced texel whose alpha is below `bedAlpha`.
 */
export const FISH_CAPTURE = {
  bedAlpha: 0.995,
  depthAlpha: [0.25, 0.4],
  fishAlpha: [0.68, 0.97],
  waterShare: 0.85,
  wobble: 0.12
} as const;
