import { MAX_FORMATION_HEIGHT } from "../../../shared/world/editing/cliffs/constants";
import { ARCH_PASSAGE_HALF_WIDTH } from "../../../shared/world/rock-formations";
import type { EditorStore } from "../editor-store";
import { MAP_EDITOR_MESSAGES as M } from "../messages";
import type { RockFormationEditor } from "../rock-formation-editor";
import {
  DEFAULT_MATERIAL_OPTIONS, FORMATION_KIND_OPTIONS, MAX_CROWN_TREES, ROCK_MATERIAL_OPTIONS, SUMMIT_OPTIONS
} from "../rock-formation-helpers";
import { CrownTileField } from "./crown-tile-field";
import {
  ActionButton, ActionRow, AuthoringControls, type BoundFieldProps, ChoiceField, EditorSection, ListSelect,
  NumberField, TextValue
} from "./fields";
import { CarveFields, TerraceFields } from "./rock-formation-shaping-fields";
import { useRockFormationSection } from "./use-rock-formation-section";

type FieldName = Parameters<ReturnType<typeof useRockFormationSection>["field"]>[0];
type BindField = (name: FieldName) => BoundFieldProps;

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

interface BasicFieldsProps {
  field: BindField;
}
/** Kind, material, height, radii and seed of the selected formation. */
const BasicFields = ({ field }: BasicFieldsProps) => (
  <>
    <ChoiceField {...field("kind")} label={M.rocks.fields.kind} options={FORMATION_KIND_OPTIONS} />
    <ChoiceField {...field("rockType")} label={M.rocks.fields.material} options={ROCK_MATERIAL_OPTIONS} />
    <NumberField {...field("height")} label={M.rocks.fields.height} max={MAX_FORMATION_HEIGHT} min={1} required step=".1" />
    <NumberField {...field("baseRadius")} label={M.rocks.fields.baseRadius} max={12} min={0} required step=".05" />
    <NumberField {...field("middleRadius")} label={M.rocks.fields.middleRadius} max={12} min={0} required
      step=".05" />
    <NumberField {...field("crownRadius")} label={M.rocks.fields.crownRadius} max={12} min={0} required
      step=".05" />
    <NumberField {...field("seed")} label={M.rocks.fields.seed} max={4294967295} min={0} required size="long"
      step="1" />
  </>
);

/** Decorative grass, plants and trees on the crown and terraces (render only, never harvested). */
const CrownDecorationFields = ({ field }: BasicFieldsProps) => (
  <>
    <NumberField {...field("crownPlants")} label={M.rocks.fields.crownPlants} max={1} min={0} required step=".05" />
    <NumberField {...field("crownTrees")} label={M.rocks.fields.crownTrees} max={MAX_CROWN_TREES} min={0} required
      step="1" />
  </>
);

interface AdvancedFieldsProps {
  field: BindField;
  visibility: ReturnType<typeof useRockFormationSection>["visibility"];
}
/** The detailed shape: faces, facets, joints, lean, summit and the kind-specific parts. */
const AdvancedFields = ({ field, visibility }: AdvancedFieldsProps) => (
  <details className="map-editor__wide-field">
    <summary><TextValue value={M.rocks.fields.advanced} /></summary>
    <AuthoringControls>
      {visibility.showCap && <NumberField {...field("capRadius")} label={M.rocks.fields.capRadius} max={12} min={0}
        required step=".05" />}
      {visibility.showSatellites && <NumberField {...field("satellites")} label={M.rocks.fields.satellites} max={6}
        min={0} required step="1" />}
      <NumberField {...field("faceCount")} label={M.rocks.fields.faces} max={12} min={3} required step="1" />
      <NumberField {...field("angular")} label={M.rocks.fields.angular} max={1} min={0} required step=".05" />
      <NumberField {...field("facetAmplitude")} label={M.rocks.fields.facetAmount} max={1} min={0} required
        step=".01" />
      <NumberField {...field("jointCount")} label={M.rocks.fields.joints} max={12} min={0} required step="1" />
      <NumberField {...field("leanX")} label={M.rocks.fields.leanX} max={.5} min={-.5} required step=".01" />
      <NumberField {...field("leanZ")} label={M.rocks.fields.leanZ} max={.5} min={-.5} required step=".01" />
      <ChoiceField {...field("summit")} label={M.rocks.fields.summit} options={SUMMIT_OPTIONS} />
      {visibility.showPassage && <PassageFields field={field} />}
    </AuthoringControls>
  </details>
);

/** The arch's passage: direction, half width and spring height. */
const PassageFields = ({ field }: BasicFieldsProps) => (
  <>
    <NumberField {...field("passageAngle")} label={M.rocks.fields.passageAngle} max={180} min={-180} required
      step="1" />
    <NumberField {...field("passageHalfWidth")} label={M.rocks.fields.passageHalfWidth}
      max={ARCH_PASSAGE_HALF_WIDTH.max} min={ARCH_PASSAGE_HALF_WIDTH.min} required
      step=".05" />
    <NumberField {...field("passageSpring")} label={M.rocks.fields.passageSpring} max={6} min={0} required
      step=".05" />
  </>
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
        <ChoiceField className="map-editor__wide-field" label={M.rocks.fields.defaultMaterial}
          options={DEFAULT_MATERIAL_OPTIONS} value={view.defaultMaterial} onChange={editor.setDefaultMaterial} />
        <ListSelect label={M.rocks.fields.placed} options={view.options} value={view.selected}
          onChange={editor.select} />
        <BasicFields field={field} />
        <CrownTileField crown={crown} editor={editor} />
        {crown.decorationVisible && <CrownDecorationFields field={field} />}
        <AdvancedFields field={field} visibility={visibility} />
        <TerraceFields editor={editor} field={terraceField} rows={terraceRows} />
        <NumberField {...field("x")} label={M.rocks.fields.x} max={editor.limits.x} min={1} required step=".01" />
        <NumberField {...field("z")} label={M.rocks.fields.z} max={editor.limits.z} min={1} required step=".01" />
        <FormationActions editor={editor} />
        <CarveFields carve={carve} editor={editor} field={field} />
      </AuthoringControls>
    </EditorSection>
  );
};
