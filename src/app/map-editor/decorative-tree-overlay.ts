import { getPropInstanceHeight } from "../../render-common/props/prop-instances";
import type { TerrainRenderer } from "../../render-common/renderer-contract";
import { listDecorativeTrees } from "../../shared/world/editing/decorative-trees";
import type { WorldData } from "../../shared/world/world-data";
import type { EditorStore } from "./editor-store";
import { createOverlayCanvas, fitOverlayCanvas } from "./overlay-canvas";

/** Marker colour of a decorative (never felled) tree. */
const DECORATIVE_COLOUR = "#7fd8ffd8";
/** Marker lift above the trunk foot (world units) and radius (pixels). */
const MARKER_LIFT = 0.3;
const MARKER_RADIUS = 5;

/**
 * Marks the decorative trees at their trunk foot while the decorative tree brush is active. The tree
 * list is rebuilt only when the build revision (every brush stroke and undo bumps it) or the props change.
 */
export const createDecorativeTreeOverlay = (
  world: WorldData, viewport: HTMLElement, renderer: TerrainRenderer, store: EditorStore
) => {
  const canvas = createOverlayCanvas(viewport);
  let trees: number[] = [];
  let stamp = "";
  const refresh = () => {
    const next = `${world.buildRevision ?? 0}:${world.props.count}`;
    if (next === stamp) return;
    stamp = next;
    trees = listDecorativeTrees(world);
  };
  const drawMarkers = (context: CanvasRenderingContext2D) => {
    const { x, z } = world.props;
    const project = (id: number) =>
      renderer.projectToViewport(x[id]!, getPropInstanceHeight(world, id) + MARKER_LIFT, z[id]!);
    context.strokeStyle = DECORATIVE_COLOUR;
    context.lineWidth = 2;
    for (const id of trees) {
      const point = project(id);
      if (point.x < 0 || point.y < 0 || point.x > canvas.width || point.y > canvas.height) continue;
      context.beginPath();
      context.arc(point.x, point.y, MARKER_RADIUS, 0, Math.PI * 2);
      context.stroke();
    }
  };
  return {
    draw: (visible: boolean) => {
      canvas.hidden = !visible || store.getState().tool?.kind !== "decorativeTree";
      if (canvas.hidden) return;
      refresh();
      const context = fitOverlayCanvas(canvas, viewport);
      if (context && trees.length > 0) drawMarkers(context);
    },
    dispose: () => canvas.remove()
  };
};
