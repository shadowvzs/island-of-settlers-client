import type { TerrainRenderer } from "../../render-common/renderer-contract";
import { sampleSmooth } from "../../shared/world/grid-geometry";
import { FORMATION_DEFAULTS } from "../../shared/world/rock-formations";
import type { WorldData } from "../../shared/world/world-data";
import { createOverlayCanvas, fitCanvasToViewport } from "../helpers";
import { ARCH_SPAN_GUIDE as GUIDE } from "./constants";
import type { ArchSpan } from "./rock-arch-span";

interface GroundPoint {
  x: number;
  z: number;
}

interface ArchSpanPreviewOptions {
  renderer: Pick<TerrainRenderer, "projectToViewport">;
  viewport: HTMLElement;
  world: WorldData;
}

/**
 * The live guide of the two-point arch tool (screen space, every camera): the pillar A to pillar B line on the
 * ground and a ring at each pillar; red while the span is clamped to the passage limits.
 */
export const createArchSpanPreview = ({ renderer, viewport, world }: ArchSpanPreviewOptions) => {
  const canvas = createOverlayCanvas(viewport, "arch-span-preview");
  const context = canvas.getContext("2d")!;
  let shown = false;

  const lineTo = (point: GroundPoint, first: boolean) => {
    const projected = renderer.projectToViewport(point.x, sampleSmooth(world, world.heights, point.x, point.z),
      point.z);
    if (first) context.moveTo(projected.x, projected.y);
    else context.lineTo(projected.x, projected.y);
  };

  const tracePath = (points: readonly GroundPoint[]) => {
    points.forEach((point, index) => lineTo(point, index === 0));
  };

  const listLine = (from: GroundPoint, to: GroundPoint) =>
    Array.from({ length: GUIDE.lineSegments + 1 }, (_, index) => {
      const share = index / GUIDE.lineSegments;
      return { x: from.x + (to.x - from.x) * share, z: from.z + (to.z - from.z) * share };
    });

  const listRing = (centre: GroundPoint) => Array.from({ length: GUIDE.ringSegments + 1 }, (_, index) => {
    const angle = (index / GUIDE.ringSegments) * Math.PI * 2;
    return { x: centre.x + Math.cos(angle) * FORMATION_DEFAULTS.arch.baseRadius,
      z: centre.z + Math.sin(angle) * FORMATION_DEFAULTS.arch.baseRadius };
  });

  const stroke = (colour: string) => {
    context.lineWidth = GUIDE.lineWidth + 2;
    context.strokeStyle = GUIDE.outlineColour;
    context.stroke();
    context.lineWidth = GUIDE.lineWidth;
    context.strokeStyle = colour;
    context.stroke();
  };

  const draw = (span: ArchSpan | null) => {
    if (!span && !shown) return;
    const ratio = fitCanvasToViewport(canvas, viewport);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    shown = span !== null;
    if (!span) return;
    context.beginPath();
    tracePath(listLine(span.pillarA, span.pillarB));
    tracePath(listRing(span.pillarA));
    tracePath(listRing(span.pillarB));
    stroke(span.clamp ? GUIDE.clampedColour : GUIDE.colour);
  };

  return { dispose: () => canvas.remove(), draw };
};
