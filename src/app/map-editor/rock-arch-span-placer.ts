import { ARCH_SPAN_TOOL } from "./constants";
import type { EditorStore } from "./editor-store";
import { MAP_EDITOR_MESSAGES as M } from "./messages";
import { type ArchSpan, toArchSpan } from "./rock-arch-span";
import { toFormationPoint } from "./rock-formation-helpers";

interface GroundPoint {
  x: number;
  z: number;
}

export interface ArchSpanPlacerOptions {
  /** Writes the arch of the span (one undo step); false when refused. */
  place: (span: ArchSpan) => boolean;
  store: EditorStore;
}

/**
 * Two-point arch placement (owner idea 2026-12-02): the first click marks pillar A, the second pillar B; the arch's
 * centre, passage direction and half width follow from them (rock-arch-span.ts). The map shows a live line and
 * pillar rings between the clicks; Escape or right click drops pillar A.
 */
export const createArchSpanPlacer = ({ place, store }: ArchSpanPlacerOptions) => {
  let pillarA: GroundPoint | null = null;
  const isArmed = () => store.getState().tool?.kind === ARCH_SPAN_TOOL;

  /** Picking the tool arms it; picking it again puts it away. Either way no pillar is pending. */
  const pick = () => {
    pillarA = null;
    store.toggleTool(ARCH_SPAN_TOOL);
    if (isArmed()) store.setHint(M.rocks.hints.archFirstPillar);
  };

  const click = (point: GroundPoint) => {
    if (!pillarA) {
      pillarA = toFormationPoint(point);
      store.setHint(M.rocks.hints.archSecondPillar);
      return;
    }
    const span = toArchSpan(pillarA, point);
    pillarA = null;
    place(span);
  };

  /** Escape: drops a pending pillar A (true when there was one, so the key is consumed). */
  const cancel = () => {
    const pending = pillarA !== null && isArmed();
    pillarA = null;
    if (pending) store.setHint(M.rocks.hints.archFirstPillar);
    return pending;
  };

  /** The span under the cursor while pillar A waits, else null (a dropped tool forgets its pillar). */
  const getPreview = (hover: GroundPoint | null): ArchSpan | null => {
    if (!isArmed()) pillarA = null;
    if (!pillarA || !hover) return null;
    return toArchSpan(pillarA, hover);
  };

  return { cancel, click, getPreview, pick };
};

export type ArchSpanPlacer = ReturnType<typeof createArchSpanPlacer>;
