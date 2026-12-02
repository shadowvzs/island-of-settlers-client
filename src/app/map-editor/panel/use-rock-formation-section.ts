import { useMemo } from "react";

import type { EditorState, EditorStore } from "../editor-store";
import type { RockFormationEditor } from "../rock-formation-editor";
import { getKindFieldVisibility, toFormationKindRows } from "../rock-formation-helpers";
import { useEditorState } from "./use-editor-store";
import { useSection } from "./use-section";

const selectTool = (state: EditorState) => state.tool;

/** The formation section's fields, its kind palette rows and which kind-specific fields show. */
export const useRockFormationSection = (editor: RockFormationEditor, store: EditorStore) => {
  const { field, view } = useSection(editor.section);
  const tool = useEditorState(store, selectTool);
  const kindRows = useMemo(() => toFormationKindRows(tool), [tool]);
  return { field, kindRows, view, visibility: getKindFieldVisibility(view.kind) };
};
