import { isCliffWallCell } from "../../shared/world/cliff-relief";
import { countUnreachableBuildable } from "../../shared/world/editing/cliffs/cliff-reachability";
import { toStoredRampPath } from "../../shared/world/editing/ramps/ramp-path";
import { checkRampChange, createRampSculpt } from "../../shared/world/editing/ramps/ramp-sculpt";
import { getRampRegion } from "../../shared/world/editing/ramps/ramp-window";
import { sampleSmooth } from "../../shared/world/grid-geometry";
import { listRamps, RAMP_LIMITS, type RampParams, type RampPoint } from "../../shared/world/ramps";
import type { WorldData } from "../../shared/world/world-data";
import { withClearedNotice } from "./cleared-notice";
import { REFUSAL_HINTS } from "./editor-catalog";
import type { EditorHistory } from "./editor-history";
import { type EditorStore, isSameTool } from "./editor-store";
import { editorMessage, type EditorText, MAP_EDITOR_MESSAGES as M } from "./messages";
import { layDragOnRampPlane, type ProjectPoint } from "./ramp-drag-plane";
import { type RampGhost, toPlacedGhost, toPlanGhost } from "./ramp-ghost";
import {
  createDefaultRampFields, getRampReadout, nextRampId, type RampSettings, toRampFields, toRampOptions,
  toRampSettings
} from "./ramp-helpers";
import { createRampPathInput } from "./ramp-path-input";
import { createSectionStore, keepOption } from "./section-store";
import type { TerrainTool } from "./terrain-tool";

/** The ramp tool's id in the editor store (one mode: draw). */
export const RAMP_TOOL = "ramp";

/**
 * The Ramp tool of the Cliffs & Rocks tab (terrain tiers plan v2, A2): a path dragged or clicked from a
 * cliff top down to the ground becomes a ramp with the fields' width, landing and profile; a placed ramp is
 * selected from the list to change or delete it. Every change is one job of the terrain tool's batch
 * (history, refresh and chunk rebuild are the Cliff brush's own); a refused change never reaches the world.
 */
export const createRampEditor = (world: WorldData, store: EditorStore, history: EditorHistory,
  terrain: TerrainTool, project: ProjectPoint, onEdit: () => boolean | void) => {
  const section = createSectionStore(createDefaultRampFields());
  const ground = {
    heightAt: (x: number, z: number) => sampleSmooth(world, world.heights, x, z),
    isWall: (x: number, z: number) => isCliffWallCell(world, Math.floor(x), Math.floor(z))
  };
  const path = createRampPathInput(points => layDragOnRampPlane(points, ground, project));
  let preview: { key: string; ghost: RampGhost } | null = null;

  const isArmed = () => isSameTool(store.getState().tool, RAMP_TOOL, 0);
  const getSelected = () => listRamps(world).find(ramp => String(ramp.id) === section.get().selected) ?? null;

  /** The list and the selection follow the world (an undo, a load); the fields show the selected ramp. */
  const render = () => {
    const options = toRampOptions(listRamps(world));
    const selected = keepOption(options, section.get().selected);
    const ramp = listRamps(world).find(candidate => String(candidate.id) === selected);
    section.update({ options, selected, ...(ramp ? toRampFields(ramp) : {}) });
  };

  const refuse = (hint: EditorText) => {
    store.setHint(hint, true);
    return false;
  };

  /** A new ramp along a drawn path with the fields' settings, and its check against the placed ramps. */
  const checkNewRamp = (points: readonly RampPoint[], settings: RampSettings) => {
    const ramps = listRamps(world);
    const ramp: RampParams = { ...settings, id: nextRampId(ramps), path: toStoredRampPath(points) };
    return { ramp, ...checkRampChange(world, ramps, [...ramps, ramp]) };
  };

  /**
   * Applies a ramp list change as one undo step, then reports what it cleared off its ground and land the
   * starts still cannot reach.
 */
  const write = (after: RampParams[], doneHint: EditorText, checked = false) => {
    const before = listRamps(world);
    const refusal = checked ? null : checkRampChange(world, before, after).refusal;
    if (refusal) return refuse(REFUSAL_HINTS[refusal]);
    if (onEdit() === false) return false;
    history.begin(undefined, { deferLayers: true });
    const sculpt = createRampSculpt(world, before, after);
    terrain.sculpt(sculpt);
    terrain.flush();
    history.endStroke();
    render();
    const count = countUnreachableBuildable(world);
    const done = count === 0 ? doneHint : editorMessage(M.ramps.hints.unreachable, { count });
    store.setHint(withClearedNotice(done, sculpt.getCleared()));
    return true;
  };

  /** A finished path becomes a new ramp with the fields' settings (selected once placed). */
  const place = (points: readonly RampPoint[]) => {
    const settings = toRampSettings(section.get());
    if (!settings) return refuse(M.ramps.hints.invalid);
    const ramps = listRamps(world);
    if (ramps.length >= RAMP_LIMITS.maxRamps) return refuse(M.ramps.hints.limit);
    const { ramp, refusal } = checkNewRamp(points, settings);
    if (refusal) return refuse(REFUSAL_HINTS[refusal]);
    if (!write([...ramps, ramp], M.ramps.hints.applied, true)) return false;
    section.update({ selected: String(ramp.id) });
    render();
    return true;
  };

  /** The ghost of a candidate ramp (cached per path and fields; the plan never touches the world). */
  const planGhost = (points: readonly RampPoint[]) => {
    const settings = toRampSettings(section.get());
    if (!settings || points.length < 2) return null;
    const key = JSON.stringify([points, settings]);
    if (preview?.key === key) return preview.ghost;
    const { plan, ramp, refusal } = checkNewRamp(points, settings);
    const ghost = { ...toPlanGhost(plan, ramp), refused: refusal !== null };
    preview = { ghost, key };
    const drop = plan.shapes.get(ramp.id)?.drop ?? 0;
    store.setHint(refusal ? REFUSAL_HINTS[refusal] : getRampReadout(ramp.path, drop, settings), refusal !== null);
    return ghost;
  };

  /**
   * What the overlay shows: the path being drawn, else the selected ramp's heat map while the tool is
   * armed.
   */
  const getGhost = (hover: RampPoint | null) => {
    if (!isArmed()) return null;
    const drawing = path.getPreview(hover);
    if (drawing) return planGhost(drawing);
    const selected = getSelected();
    return selected && toPlacedGhost(world, selected, getRampRegion(world, selected));
  };

  const pick = () => {
    store.toggleTool(RAMP_TOOL, 0);
    path.cancel();
    if (isArmed()) store.setHint(M.ramps.hints.click);
  };

  const stamp = (point: RampPoint, first: boolean) => path.add(point, first);

  /** The release: a finished drag or click path is placed. */
  const finish = () => {
    const finished = path.release();
    if (finished) place(finished);
  };

  const select = (value: string) => {
    section.update({ selected: value });
    render();
  };

  /** Writes the fields to the selected ramp (its path stays). */
  const apply = () => {
    const selected = getSelected(), settings = toRampSettings(section.get());
    if (!selected) return;
    if (!settings) {
      refuse(M.ramps.hints.invalid);
      return;
    }
    const edited = { ...selected, ...settings };
    write(listRamps(world).map(ramp => (ramp === selected ? edited : ramp)), M.ramps.hints.applied);
  };

  const remove = () => {
    const selected = getSelected();
    if (selected) write(listRamps(world).filter(ramp => ramp !== selected), M.ramps.hints.removed);
  };

  history.subscribe(render);
  render();

  return { apply, cancel: path.cancel, finish, getGhost, pick, remove, section, select, stamp };
};

export type RampEditor = ReturnType<typeof createRampEditor>;
