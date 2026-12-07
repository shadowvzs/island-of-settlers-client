import { isCliffWallCell } from "../../shared/world/cliff-relief";
import { countUnreachableBuildable } from "../../shared/world/editing/cliffs/cliff-reachability";
import { layoutRamp } from "../../shared/world/editing/ramps/ramp-layout";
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
import { type RampCandidate, type RampGhost, toCandidateGhost, toPlacedGhost } from "./ramp-ghost";
import {
  createDefaultRampFields, getRampReadout, nextRampId, type RampSettings, toRampFields, toRampLayoutMode,
  toRampOptions, toRampSettings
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
  const path = createRampPathInput({
    isTwoPoint: () => toRampLayoutMode(section.get()) !== null,
    layDrag: points => layDragOnRampPlane(points, ground, project)
  });
  let preview: { candidate: RampCandidate | null; ghost: RampGhost | null; key: string } | null = null;
  /** Shift held: a layout keeps the aim's own direction instead of the wall's normal. */
  let freeDirection = false;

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

  /**
   * A new ramp with the fields' settings and its check against the placed ramps: along the drawn path
   * (freehand), or the smart layout from the start and aim (owner Q21; null until the aim points somewhere).
   */
  const planNewRamp = (points: readonly RampPoint[], settings: RampSettings): RampCandidate | null => {
    const ramps = listRamps(world), mode = toRampLayoutMode(section.get());
    const ramp: RampParams = { ...settings, id: nextRampId(ramps), path: toStoredRampPath(points) };
    if (!mode) return { ramp, ...checkRampChange(world, ramps, [...ramps, ramp]) };
    const start = points[0]!, aim = points[points.length - 1]!;
    const layout = layoutRamp(world, ramps, { aim, free: freeDirection, mode, ramp, start });
    return layout && { plan: layout.plan, ramp: { ...ramp, path: layout.path }, refusal: layout.refusal };
  };

  /** The candidate for the drawn points (cached per points and fields: the ghost's, reused on release). */
  const getCandidate = (points: readonly RampPoint[], settings: RampSettings) => {
    const key = JSON.stringify([points, section.get().layout, freeDirection, settings]);
    if (preview?.key === key) return preview;
    const candidate = planNewRamp(points, settings);
    preview = { candidate, ghost: candidate && toCandidateGhost(candidate), key };
    return preview;
  };

  /**
   * Applies a ramp list change as one undo step, then reports what it cleared off its ground, land the starts still
   * cannot reach and a slot it left beside another cliff (filled).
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
    const reached = count === 0 ? doneHint : editorMessage(M.ramps.hints.unreachable, { count });
    const done = sculpt.hasSlots() ? editorMessage(M.ramps.hints.slotFilled, { done: reached }) : reached;
    store.setHint(withClearedNotice(done, sculpt.getCleared()));
    return true;
  };

  /** A finished path becomes a new ramp with the fields' settings (selected once placed). */
  const place = (points: readonly RampPoint[]) => {
    const settings = toRampSettings(section.get());
    if (!settings) return refuse(M.ramps.hints.invalid);
    const ramps = listRamps(world);
    if (ramps.length >= RAMP_LIMITS.maxRamps) return refuse(M.ramps.hints.limit);
    const { candidate } = getCandidate(points, settings);
    if (!candidate) return false;
    const { ramp, refusal } = candidate;
    if (refusal) return refuse(REFUSAL_HINTS[refusal]);
    if (!write([...ramps, ramp], M.ramps.hints.applied, true)) return false;
    section.update({ selected: String(ramp.id) });
    render();
    return true;
  };

  /** The ghost of a candidate ramp (the plan never touches the world); a layout that does not fit shows red. */
  const planGhost = (points: readonly RampPoint[]) => {
    const settings = toRampSettings(section.get());
    if (!settings || points.length < 2) return null;
    const cached = preview;
    const { candidate, ghost } = getCandidate(points, settings);
    if (!candidate || cached === preview) return ghost;
    const { plan, ramp, refusal } = candidate;
    const drop = plan?.shapes.get(ramp.id)?.drop ?? 0;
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
    if (!isArmed()) return;
    store.setHint(toRampLayoutMode(section.get()) ? M.ramps.hints.layoutClick : M.ramps.hints.click);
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

  /** Shift held or let go (the editor input's hover). */
  const setFreeDirection = (free: boolean) => {
    freeDirection = free;
  };

  return { apply, cancel: path.cancel, finish, getGhost, pick, remove, section, select, setFreeDirection, stamp };
};

export type RampEditor = ReturnType<typeof createRampEditor>;
