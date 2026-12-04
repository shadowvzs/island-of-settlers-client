import type { ClearedObjects } from "../../shared/world/editing/footprint-clearing";
import { editorMessage, type EditorText, MAP_EDITOR_MESSAGES as M } from "./messages";

/** The kinds in the notice's order. */
const KINDS = ["buildings", "units", "roads", "trees", "stones", "plants", "objects"] as const;

/** The non-empty kinds as one English list ("2 buildings, 1 unit and 14 trees"), or null when nothing went. */
const toClearedList = (cleared: ClearedObjects): EditorText | null => {
  const items = KINDS.filter(kind => cleared[kind] > 0)
    .map(kind => editorMessage(M.cleared.kinds[kind], { count: cleared[kind] }));
  if (items.length === 0) return null;
  return items.slice(1).reduce<EditorText>((list, item, index) =>
    editorMessage(index === items.length - 2 ? M.cleared.last : M.cleared.join, { item, list }), items[0]!);
};

/**
 * The status after a ramp or Cliff brush edit (owner Q22): its own message, followed by what it cleared off its
 * ground when anything went.
 */
export const withClearedNotice = (done: EditorText, cleared: ClearedObjects): EditorText => {
  const list = toClearedList(cleared);
  return list ? editorMessage(M.cleared.notice, { done, list }) : done;
};
