import {
  type CliffRemovalStroke, createCliffRemovalStroke, getCliffRemovalDabRegion
} from "../../shared/world/editing/cliffs/cliff-removal";
import {
  createCliffRemovalDabSculpt, createCliffRemovalWallSculpt
} from "../../shared/world/editing/cliffs/cliff-removal-walls";
import type { TerrainSculpt } from "../../shared/world/editing/terrain/terrain-apply";
import { type CellRegion, EMPTY_REGION, unionRegions } from "../../shared/world/grid-geometry";
import type { WorldData } from "../../shared/world/world-data";
import { withClearedNotice } from "./cleared-notice";
import { type CliffBrushFields, toCliffRemovalSettings } from "./cliff-brush-helpers";
import { REFUSAL_HINTS } from "./editor-catalog";
import type { EditorStore } from "./editor-store";
import { editorMessage, MAP_EDITOR_MESSAGES as M } from "./messages";
import type { RefreshFormations } from "./rock-formation-editor";
import type { TerrainTool } from "./terrain-tool";

interface GroundPoint {
  x: number;
  z: number;
}

/** A stroke in progress: its shared stroke state and the dabs' cells. */
interface OpenStroke {
  cells: CellRegion;
  stroke: CliffRemovalStroke;
}

/** The status line after a stroke: its refusal, what it removed, or that nothing raised was there. */
const toRemovalHint = ({ changed, cleared, formations, props, refusal }: CliffRemovalStroke) => {
  if (refusal) return { hint: REFUSAL_HINTS[refusal], refused: true };
  if (changed.size + formations.length + props.length === 0) return { hint: M.cliffs.hints.removeNothing };
  const done = editorMessage(M.cliffs.hints.removed, { formations: formations.length, rocks: props.length });
  return { hint: withClearedNotice(done, cleared) };
};

/**
 * The Cliff brush's Remove raised terrain mode (owner 2026-12-02): each dab is a job of the terrain tool's batch
 * (history, stamp baking and chunk refresh are the brushes' own) that returns tiers to their ground and takes the
 * touching formations and rock props away; the formations' chunks and gameplay footprint rebuild with the batch.
 * The release adds the wall job, applies the batch at once and reports.
 */
export const createCliffRemovalEditor = (world: WorldData, store: EditorStore, terrain: TerrainTool,
  readFields: () => CliffBrushFields, refreshFormations: RefreshFormations) => {
  let open: OpenStroke | null = null;

  const startStroke = (): OpenStroke | null => {
    const settings = toCliffRemovalSettings(readFields());
    if (!settings) {
      store.setHint(M.cliffs.hints.invalid, true);
      return null;
    }
    return { cells: EMPTY_REGION, stroke: createCliffRemovalStroke(settings) };
  };

  /** The dab job; formations it removed rebuild their chunks and footprint before the batch derives the cells. */
  const createDab = (stroke: CliffRemovalStroke, point: GroundPoint): TerrainSculpt => {
    const dab = createCliffRemovalDabSculpt(world, stroke, point);
    return {
      apply: (target, state) => {
        const known = stroke.formations.length;
        const result = dab.apply(target, state);
        const removed = stroke.formations.slice(known);
        if (removed.length > 0) refreshFormations(removed);
        return result;
      },
      cells: dab.cells
    };
  };

  /** A press starts the stroke; every drag point adds a dab. */
  const stamp = (point: GroundPoint, first: boolean) => {
    if (first) open = startStroke();
    if (!open) return;
    open.cells = unionRegions(open.cells, getCliffRemovalDabRegion(world, open.stroke.settings, point));
    terrain.sculpt(createDab(open.stroke, point));
  };

  /** The release: the wall job joins the batch, which applies at once; then the status line. */
  const finish = () => {
    const finished = open;
    open = null;
    if (!finished) return;
    terrain.sculpt(createCliffRemovalWallSculpt(world, finished.stroke, finished.cells));
    terrain.flush();
    const { hint, refused } = toRemovalHint(finished.stroke);
    store.setHint(hint, refused);
  };

  return { finish, stamp };
};
