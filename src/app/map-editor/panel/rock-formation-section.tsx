import type { EditorStore } from "../editor-store";
import { rockFieldText as text } from "../field-texts";
import { MAP_EDITOR_MESSAGES as M } from "../messages";
import type { RockFormationEditor } from "../rock-formation-editor";
import { DEFAULT_MATERIAL_OPTIONS } from "../rock-formation-helpers";
import { CrownTileField } from "./crown-tile-field";
import {
  ActionButton, ActionRow, AuthoringControls, ChoiceField, EditorSection, ListSelect, NumberField
} from "./fields";
import { AdvancedFields, BasicFields, CrownDecorationFields } from "./rock-formation-shape-fields";
import { CarveFields, TerraceFields } from "./rock-formation-shaping-fields";
import { useRockFormationSection } from "./use-rock-formation-section";

interface KindPaletteProps {
  archSpanPressed: boolean;
  rows: ReturnType<typeof useRockFormationSection>["kindRows"];
  onPick: RockFormationEditor["pick"];
  onPickArchSpan: () => void;
}
/** The five formation kinds (picking one arms placement on the map) and the arch by two pillar clicks. */
const KindPalette = ({ archSpanPressed, rows, onPick, onPickArchSpan }: KindPaletteProps) => (
  <ActionRow>
    {rows.map(row => (
      <ActionButton caption={row.caption} icon={row.icon} key={row.kind} label={row.label} pressed={row.pressed}
        onClick={() => onPick(row.kind)} />
    ))}
    <ActionButton caption={M.rocks.captions.archSpan} icon="formation-arch" label={M.rocks.actions.placeArchSpan}
      pressed={archSpanPressed} onClick={onPickArchSpan} />
  </ActionRow>
);

interface FormationActionsProps {
  editor: RockFormationEditor;
}
/** Apply, new seed, move and delete of the selected formation. */
const FormationActions = ({ editor }: FormationActionsProps) => (
  <ActionRow>
    <ActionButton caption={M.rocks.captions.apply} label={M.rocks.actions.apply} onClick={editor.apply} />
    <ActionButton caption={M.rocks.captions.newSeed} label={M.rocks.actions.newSeed} onClick={editor.newSeed} />
    <ActionButton caption={M.rocks.captions.move} label={M.rocks.actions.move} onClick={editor.move} />
    <ActionButton caption={M.rocks.captions.remove} label={M.rocks.actions.remove} onClick={editor.remove} />
  </ActionRow>
);

interface RockFormationSectionProps {
  editor: RockFormationEditor;
  store: EditorStore;
}
/**
 * Rock formations: the kind palette, the map default material, the selected formation's values and terraces,
 * and the carve brush.
 */
export const RockFormationSection = ({ editor, store }: RockFormationSectionProps) => {
  const {
    archSpanPressed, carve, crown, field, kindRows, terraceField, terraceRows, view, visibility
  } = useRockFormationSection(editor, store);
  return (
    <EditorSection info={M.rocks.help} title={M.rocks.section}>
      <KindPalette archSpanPressed={archSpanPressed} rows={kindRows} onPick={editor.pick}
        onPickArchSpan={editor.archSpan.pick} />
      <AuthoringControls>
        <ChoiceField className="map-editor__wide-field" {...text("defaultMaterial")}
          options={DEFAULT_MATERIAL_OPTIONS} value={view.defaultMaterial} onChange={editor.setDefaultMaterial} />
        <ListSelect label={M.rocks.fields.placed} options={view.options} value={view.selected}
          onChange={editor.select} />
        <BasicFields field={field} visibility={visibility} />
        <CrownTileField crown={crown} editor={editor} />
        {crown.decorationVisible && <CrownDecorationFields field={field} />}
        <AdvancedFields field={field} visibility={visibility} />
        <TerraceFields editor={editor} field={terraceField} rows={terraceRows} />
        <NumberField {...field("x")} {...text("x")} max={editor.limits.x} min={1} required step=".01" />
        <NumberField {...field("z")} {...text("z")} max={editor.limits.z} min={1} required step=".01" />
        <FormationActions editor={editor} />
        <CarveFields carve={carve} editor={editor} field={field} />
      </AuthoringControls>
    </EditorSection>
  );
};
