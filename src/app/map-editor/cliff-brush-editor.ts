import { countUnreachableBuildable } from "../../shared/world/editing/cliffs/cliff-reachability";
import { createCliffDabSculpt, createCliffWallSculpt } from "../../shared/world/editing/cliffs/cliff-sculpts";
import {
  type CliffStroke, createCliffStroke, getCliffDabRegion
} from "../../shared/world/editing/cliffs/cliff-stroke";
import { type CellRegion, EMPTY_REGION, unionRegions } from "../../shared/world/grid-geometry";
import { deriveSeed } from "../../shared/world/rng";
import type { WorldData } from "../../shared/world/world-data";
import { withClearedNotice } from "./cleared-notice";
import {
  createDefaultCliffFields, isCliffRemoverTool, toCliffRingRadius, toCliffSettings
} from "./cliff-brush-helpers";
import { createCliffRemovalEditor } from "./cliff-removal-editor";
import { CLIFF_BRUSH_MODES, type CliffBrushMode } from "./constants";
import { REFUSAL_HINTS } from "./editor-catalog";
import type { EditorStore } from "./editor-store";
import { editorMessage, MAP_EDITOR_MESSAGES as M } from "./messages";
import type { RefreshFormations } from "./rock-formation-editor";
import { rerollFormationSeed } from "./rock-formation-helpers";
import { createSectionStore } from "./section-store";
import type { TerrainTool } from "./terrain-tool";

interface GroundPoint {
  x: number;
  z: number;
}

/** A stroke in progress: its shared stroke state, the dabs' cells and the unreachable land before it. */
interface OpenStroke {
  cells: CellRegion;
  stroke: CliffStroke;
  unreachableBefore: number;
}

/**
 * The Cliff brush of the Cliffs & Rocks tab (terrain tiers plan v2, B-mode, owner Q18): Sheer raises or
 * lowers whole levels at once, Auto cliff sculpts softly and turns steep drops into walls on release. Every
 * dab is a job of the terrain tool's batch (history, stamp baking and chunk refresh are the brushes' own);
 * the release adds the wall mask job, applies the batch at once and reports refusals or land cut off from
 * the starts. The Remove mode shares the size, roughness, seed and wall style fields
 * (cliff-removal-editor.ts).
 */
export const createCliffBrushEditor = (world: WorldData, store: EditorStore, terrain: TerrainTool,
  refreshFormations: RefreshFormations) => {
  const section = createSectionStore(createDefaultCliffFields(deriveSeed(world.seed, "cliff-brush")));
  const remover = createCliffRemovalEditor(world, store, terrain, section.get, refreshFormations);
  let open: OpenStroke | null = null;

  const startStroke = (flip: boolean) => {
    const settings = toCliffSettings(section.get(), store.getState().tool?.value ?? -1, flip);
    if (!settings) {
      store.setHint(M.cliffs.hints.invalid, true);
      return null;
    }
    return { cells: EMPTY_REGION, stroke: createCliffStroke(settings),
      unreachableBefore: countUnreachableBuildable(world) };
  };

  /**
   * A press starts the stroke (Ctrl or the Lower toggle flips its direction); every drag point adds a dab.
   */
  const stamp = (point: GroundPoint, first: boolean, flip: boolean) => {
    if (isCliffRemoverTool(store.getState().tool)) {
      remover.stamp(point, first);
      return;
    }
    if (first) open = startStroke(flip);
    if (!open) return;
    open.cells = unionRegions(open.cells, getCliffDabRegion(world, open.stroke.settings, point));
    terrain.sculpt(createCliffDabSculpt(world, open.stroke, point));
  };

  /**
   * The refusal of the stroke, else what it cleared off its footprint and how much buildable land no start
   * reaches (never changed automatically).
 */
  const report = ({ stroke, unreachableBefore }: OpenStroke) => {
    if (stroke.refusal) {
      store.setHint(REFUSAL_HINTS[stroke.refusal], true);
      return;
    }
    const count = countUnreachableBuildable(world);
    const done = count === 0 ? M.cliffs.hints.applied
      : editorMessage(M.cliffs.hints.unreachable, { added: count - unreachableBefore, count });
    store.setHint(withClearedNotice(done, stroke.cleared));
  };

  /** The release: the wall mask job joins the batch, which applies at once; then the status line. */
  const finish = () => {
    remover.finish();
    const finished = open;
    open = null;
    if (!finished) return;
    terrain.sculpt(createCliffWallSculpt(world, finished.stroke, finished.cells));
    terrain.flush();
    report(finished);
  };

  /** Picking a mode arms the brush; picking it again puts it away. */
  const pick = (mode: CliffBrushMode) => {
    store.toggleTool("cliff", CLIFF_BRUSH_MODES.indexOf(mode));
    const { tool } = store.getState();
    if (!tool) return;
    store.setHint(isCliffRemoverTool(tool) ? M.cliffs.hints.removeClick : M.cliffs.hints.click);
  };

  const newSeed = () => section.update({ seed: String(rerollFormationSeed(section.valueAsNumber("seed"))) });

  return {
    finish,
    getRadius: () => toCliffRingRadius(section.get()),
    newSeed,
    pick,
    section,
    stamp
  };
};

export type CliffBrushEditor = ReturnType<typeof createCliffBrushEditor>;
