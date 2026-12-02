import { useMemo } from "react";

import type { EditorState, EditorStore } from "../editor-store";
import type { RockFormationEditor } from "../rock-formation-editor";
import {
  getCrownTileButton, getKindFieldVisibility, hasCrownDecoration, toCrownTileRows, toFormationKindRows
} from "../rock-formation-helpers";
import { getActionIcon } from "./action-icons";
import { useEditorState } from "./use-editor-store";
import { useSection } from "./use-section";

const selectTool = (state: EditorState) => state.tool;

/**
 * The crown tile field: the current tile's swatch and name, the picker's rows and visibility, and whether the
 * plants and trees fields show (a bare rocky crown carries none).
 */
const toCrownTileView = (crownTile: string, pickerOpen: boolean) => {
  const { action } = getCrownTileButton(crownTile);
  return {
    decorationVisible: hasCrownDecoration(crownTile),
    icon: getActionIcon(action.icon),
    name: action.message ?? action.label,
    pickerHidden: !pickerOpen,
    pickerOpen,
    rows: toCrownTileRows(crownTile)
  };
};

export type CrownTileView = ReturnType<typeof toCrownTileView>;

/** The formation section's fields, its kind palette rows, the crown tile field and which kind fields show. */
export const useRockFormationSection = (editor: RockFormationEditor, store: EditorStore) => {
  const { field, view } = useSection(editor.section);
  const tool = useEditorState(store, selectTool);
  const kindRows = useMemo(() => toFormationKindRows(tool), [tool]);
  const crown = useMemo(() => toCrownTileView(view.crownTile, view.crownPickerOpen),
    [view.crownPickerOpen, view.crownTile]);
  return { crown, field, kindRows, view, visibility: getKindFieldVisibility(view.kind) };
};
