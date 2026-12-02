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
 * Two-point arch placement (owner idea 2026-12-02): the first click marks the arch's end A, the second end B; its
 * centre, passage direction and half width follow from them (rock-arch-span.ts). The map shows a live line and
 * end rings between the clicks; Escape or right click drops end A.
 */
export const createArchSpanPlacer = ({ place, store }: ArchSpanPlacerOptions) => {
  let endA: GroundPoint | null = null;
  const isArmed = () => store.getState().tool?.kind === ARCH_SPAN_TOOL;

  /** Picking the tool arms it; picking it again puts it away. Either way no end is pending. */
  const pick = () => {
    endA = null;
    store.toggleTool(ARCH_SPAN_TOOL);
    if (isArmed()) store.setHint(M.rocks.hints.archFirstEnd);
  };

  const click = (point: GroundPoint) => {
    if (!endA) {
      endA = toFormationPoint(point);
      store.setHint(M.rocks.hints.archSecondEnd);
      return;
    }
    const span = toArchSpan(endA, point);
    endA = null;
    place(span);
  };

  /** Escape: drops a pending end A (true when there was one, so the key is consumed). */
  const cancel = () => {
    const pending = endA !== null && isArmed();
    endA = null;
    if (pending) store.setHint(M.rocks.hints.archFirstEnd);
    return pending;
  };

  /** The span under the cursor while end A waits, else null (a dropped tool forgets its end). */
  const getPreview = (hover: GroundPoint | null): ArchSpan | null => {
    if (!isArmed()) endA = null;
    if (!endA || !hover) return null;
    return toArchSpan(endA, hover);
  };

  return { cancel, click, getPreview, pick };
};

export type ArchSpanPlacer = ReturnType<typeof createArchSpanPlacer>;
