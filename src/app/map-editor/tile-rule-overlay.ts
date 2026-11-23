import type { TerrainRenderer } from "../../render-common/renderer-contract";
import { TILE_OVERRIDE } from "../../shared/world/tile-buildable";
import type { WorldData } from "../../shared/world/world-data";
import type { EditorStore } from "./editor-store";
import { createOverlayCanvas, drawBoundaryCells, fitOverlayCanvas } from "./overlay-canvas";

/** Marker colour of a cell whose tile rules the author overrode. */
const OVERRIDE_COLOUR = "#ffb020c8";
/** Marker lift above the ground (world units). */
const MARKER_LIFT = 0.15;

/** The cells carrying a tile rule override. */
const listOverriddenCells = (world: WorldData) => {
  const override = world.tileOverride;
  if (!override) return [];
  const cells: number[] = [];
  for (let cell = 0; cell < override.length; cell += 1)
    if (override[cell] !== TILE_OVERRIDE.none) cells.push(cell);
  return cells;
};

/**
 * Marks the cells with an authored tile rule override while the tile rule brush is active. The cell list
 * is rebuilt only when the build revision changes (every rule stroke and undo bumps it).
 */
export const createTileRuleOverlay = (
  world: WorldData, viewport: HTMLElement, renderer: TerrainRenderer, store: EditorStore
) => {
  const canvas = createOverlayCanvas(viewport);
  let cells: number[] = [];
  let revision = -1;
  let layer: Uint8Array | undefined;
  const refresh = () => {
    if (revision === world.buildRevision && layer === world.tileOverride) return;
    revision = world.buildRevision ?? 0;
    layer = world.tileOverride;
    cells = listOverriddenCells(world);
  };
  return {
    draw: (visible: boolean) => {
      canvas.hidden = !visible || store.getState().tool?.kind !== "tileRule";
      if (canvas.hidden) return;
      refresh();
      const context = fitOverlayCanvas(canvas, viewport);
      if (context && cells.length > 0)
        drawBoundaryCells(context, canvas, renderer, world, cells, MARKER_LIFT, OVERRIDE_COLOUR);
    },
    dispose: () => canvas.remove()
  };
};
