import { useMemo } from "react";

import { MAX_FORMATION_CUTS } from "../../../shared/world/rock-formations";
import { ARCH_SPAN_TOOL } from "../constants";
import { type EditorState, type EditorStore, isSameTool } from "../editor-store";
import { editorMessage, MAP_EDITOR_MESSAGES as M } from "../messages";
import type { RockFormationEditor } from "../rock-formation-editor";
import {
  getCrownTileButton, getKindFieldVisibility, hasCrownDecoration, type TerraceFieldName, toCrownTileRows,
  toFormationKindRows, toTerraceRows
} from "../rock-formation-helpers";
import { getActionIcon } from "./action-icons";
import type { BoundFieldProps } from "./fields";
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

/** A terrace row's field bound to the section (no input ref: the shared validation checks it on Apply). */
export type BindTerraceField = (index: number, name: TerraceFieldName) => BoundFieldProps;

/**
 * The formation section's fields, its kind palette rows, the crown tile field, which kind fields show, the
 * terrace rows and the carve brush state.
 */
export const useRockFormationSection = (editor: RockFormationEditor, store: EditorStore) => {
  const { field, view } = useSection(editor.section);
  const tool = useEditorState(store, selectTool);
  const kindRows = useMemo(() => toFormationKindRows(tool), [tool]);
  const crown = useMemo(() => toCrownTileView(view.crownTile, view.crownPickerOpen),
    [view.crownPickerOpen, view.crownTile]);
  const terraceRows = useMemo(() => toTerraceRows(view.terraces), [view.terraces]);
  const terraceField: BindTerraceField = (index, name) => ({
    value: view.terraces[index]?.[name] ?? "",
    onChange: value => editor.setTerraceField(index, name, value)
  });
  const archSpanPressed = isSameTool(tool, ARCH_SPAN_TOOL, 0);
  const carve = {
    cutCount: editorMessage(M.rocks.fields.cutCount, { count: view.cutCount, max: MAX_FORMATION_CUTS }),
    pressed: isSameTool(tool, "rockCarve", 0)
  };
  return {
    archSpanPressed, carve, crown, field, kindRows, terraceField, terraceRows, view,
    visibility: getKindFieldVisibility(view.kind)
  };
};
