import { MAP_EDITOR_MESSAGES as M } from "../messages";
import type { RockFormationEditor } from "../rock-formation-editor";
import { ActionButton, IconImage, TextValue, ToolButton } from "./fields";
import { TOOL_CLASS } from "./tool-grid";
import type { CrownTileView } from "./use-rock-formation-section";

interface CrownTilePickerProps {
  hidden: boolean;
  rows: CrownTileView["rows"];
  onPick: RockFormationEditor["pickCrownTile"];
}
/** Every crown tile as the ground tool's icon button, the current one pressed. */
const CrownTilePicker = ({ hidden, rows, onPick }: CrownTilePickerProps) => (
  <div className="map-editor__tools" hidden={hidden}>
    {rows.map(row => (
      <ToolButton action={row.action} active={row.pressed} className={TOOL_CLASS} key={row.tile}
        pressed={row.pressed} onClick={() => onPick(row.tile)} />
    ))}
  </div>
);

interface CrownTileFieldProps {
  crown: CrownTileView;
  editor: RockFormationEditor;
}
/** The crown tile of the next placed (or, with Apply, the selected) formation: swatch, name and Change. */
export const CrownTileField = ({ crown, editor }: CrownTileFieldProps) => (
  <div aria-disabled={crown.disabled} className="map-editor__wide-field map-editor__crown-tile">
    {crown.icon && <IconImage icon={crown.icon} />}
    <span>
      <TextValue value={M.rocks.fields.crownTile} />: <TextValue value={crown.name} />
    </span>
    <ActionButton caption={M.rocks.captions.changeCrown} disabled={crown.disabled}
      label={M.rocks.actions.changeCrown} pressed={crown.pickerOpen} onClick={editor.toggleCrownPicker} />
    {crown.disabled && <p><TextValue value={M.rocks.fields.crownTileTooSmall} /></p>}
    <CrownTilePicker hidden={crown.pickerHidden} rows={crown.rows} onPick={editor.pickCrownTile} />
  </div>
);
