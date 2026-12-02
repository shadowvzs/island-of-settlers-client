import { MATERIAL } from "../shared/world/world-data";
import { createIconCanvas, fillWithTile, OUTLINE, renderEraserIcon, toPath } from "./relief-icons";

/** Eraser band of the raised terrain remover: cliff rock grey. */
const ROCK_BAND = "rgb(128 126 122)";

/** The remaining half of the tier: rock wall body and its meadow top. */
const TIER_BODY = toPath([[40, 420], [40, 186], [250, 186], [272, 420]]);
const TIER_TOP = toPath([[30, 192], [30, 160], [258, 160], [258, 192]]);
/** The removed half: only its outline is left, dashed. */
const REMOVED_HALF = toPath([[258, 160], [478, 160], [478, 420], [272, 420]]);
const GROUND = toPath([[16, 420], [496, 420], [496, 486], [16, 486]]);

/** Remove raised terrain: half a cliff tier, its other half erased to a dashed outline down to the meadow. */
export const renderCliffRemoveIcon = () => {
  const { canvas, context } = createIconCanvas();
  fillWithTile(context, MATERIAL.grass, GROUND);
  fillWithTile(context, MATERIAL.rock, TIER_BODY);
  fillWithTile(context, MATERIAL.grass, TIER_TOP);
  context.fillStyle = "rgb(18 24 34 / 26%)";
  context.fill(toPath([[200, 192], [250, 192], [272, 420], [214, 420]]));
  context.lineJoin = "round";
  context.lineWidth = 8;
  context.strokeStyle = OUTLINE;
  for (const path of [GROUND, TIER_BODY, TIER_TOP]) context.stroke(path);
  context.fillStyle = "rgb(255 255 255 / 22%)";
  context.fill(REMOVED_HALF);
  context.setLineDash([30, 20]);
  context.lineWidth = 10;
  context.strokeStyle = "rgb(250 250 246 / 92%)";
  context.stroke(REMOVED_HALF);
  context.setLineDash([]);
  context.drawImage(renderEraserIcon(ROCK_BAND), 236, 0, 276, 276);
  return canvas;
};
