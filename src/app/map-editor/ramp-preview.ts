import type { TerrainRenderer } from "../../render-common/renderer-contract";
import { sampleSmooth } from "../../shared/world/grid-geometry";
import type { RampPoint } from "../../shared/world/ramps";
import type { WorldData } from "../../shared/world/world-data";
import { createOverlayCanvas, fitCanvasToViewport } from "../helpers";
import { RAMP_GUIDE as GUIDE } from "./constants";
import type { RampGhost, RampGhostCell } from "./ramp-ghost";

interface RampPreviewOptions {
  renderer: Pick<TerrainRenderer, "projectToViewport">;
  viewport: HTMLElement;
  world: WorldData;
}

/** Corner offsets of a cell in the ghost's corner order (north west, north east, south east, south west). */
const CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;

/**
 * The ramp tool's live ghost (screen space, every camera): the slope heat map of the ramp's surface cells on the
 * heights it would get (green buildable, yellow road-only, red refused) and its drawn path.
 */
export const createRampPreview = ({ renderer, viewport, world }: RampPreviewOptions) => {
  const canvas = createOverlayCanvas(viewport, "ramp-preview");
  const context = canvas.getContext("2d")!;
  let shown = false;

  const fillCell = (cell: RampGhostCell) => {
    context.beginPath();
    CORNERS.forEach(([dx, dz], index) => {
      const point = renderer.projectToViewport(cell.x + dx, cell.corners[index]!, cell.z + dz);
      if (index === 0) context.moveTo(point.x, point.y);
      else context.lineTo(point.x, point.y);
    });
    context.closePath();
    context.fillStyle = GUIDE.heat[cell.heat];
    context.fill();
  };

  const project = (point: RampPoint) =>
    renderer.projectToViewport(point.x, sampleSmooth(world, world.heights, point.x, point.z), point.z);

  /** The path's end on the lower ground (where a laid out ramp arrives). */
  const markEnd = (ghost: RampGhost) => {
    const end = project(ghost.path[ghost.path.length - 1]!);
    context.beginPath();
    context.arc(end.x, end.y, GUIDE.endRadius, 0, Math.PI * 2);
    context.fillStyle = ghost.refused ? GUIDE.refusedColour : GUIDE.pathColour;
    context.fill();
    context.lineWidth = GUIDE.lineWidth;
    context.strokeStyle = GUIDE.outlineColour;
    context.stroke();
  };

  const strokePath = (ghost: RampGhost) => {
    context.beginPath();
    ghost.path.forEach((point, index) => {
      const projected = project(point);
      if (index === 0) context.moveTo(projected.x, projected.y);
      else context.lineTo(projected.x, projected.y);
    });
    context.lineWidth = GUIDE.lineWidth + 2;
    context.strokeStyle = GUIDE.outlineColour;
    context.stroke();
    context.lineWidth = GUIDE.lineWidth;
    context.strokeStyle = ghost.refused ? GUIDE.refusedColour : GUIDE.pathColour;
    context.stroke();
  };

  const draw = (ghost: RampGhost | null) => {
    if (!ghost && !shown) return;
    const ratio = fitCanvasToViewport(canvas, viewport);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    shown = ghost !== null;
    if (!ghost) return;
    for (const cell of ghost.cells) fillCell(cell);
    strokePath(ghost);
    if (ghost.path.length > 0) markEnd(ghost);
  };

  return { dispose: () => canvas.remove(), draw };
};
