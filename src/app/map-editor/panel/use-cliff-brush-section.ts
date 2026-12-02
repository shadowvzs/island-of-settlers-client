import { useMemo } from "react";

import type { CliffBrushEditor } from "../cliff-brush-editor";
import { toCliffModeRows } from "../cliff-brush-helpers";
import type { EditorState, EditorStore } from "../editor-store";
import { useEditorState } from "./use-editor-store";
import { useSection } from "./use-section";

const selectTool = (state: EditorState) => state.tool;

/** The Cliff brush section: its mode buttons (pressed while armed) and the bound fields. */
export const useCliffBrushSection = (editor: CliffBrushEditor, store: EditorStore) => {
  const { field } = useSection(editor.section);
  const tool = useEditorState(store, selectTool);
  const modeRows = useMemo(() => toCliffModeRows(tool), [tool]);
  return { field, modeRows };
};
