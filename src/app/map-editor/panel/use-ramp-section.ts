import type { EditorState, EditorStore } from "../editor-store";
import { isSameTool } from "../editor-store";
import { RAMP_TOOL, type RampEditor } from "../ramp-editor";
import { useEditorState } from "./use-editor-store";
import { useSection } from "./use-section";

const selectDrawPressed = (state: EditorState) => isSameTool(state.tool, RAMP_TOOL, 0);

/** The Ramps section: the draw button (pressed while armed), the bound fields and the placed ramp list. */
export const useRampSection = (editor: RampEditor, store: EditorStore) => {
  const { field, view } = useSection(editor.section);
  const drawPressed = useEditorState(store, selectDrawPressed);
  return { drawPressed, field, hasSelection: view.selected !== "", options: view.options, selected: view.selected };
};
