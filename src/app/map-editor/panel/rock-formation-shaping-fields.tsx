import { rockFieldText as text } from "../field-texts";
import { MAP_EDITOR_MESSAGES as M } from "../messages";
import { CARVE_GATE_HEIGHT, CARVE_GATE_WIDTH, CARVE_HEIGHT, CARVE_RADIUS } from "../rock-formation-carve";
import type { RockFormationEditor } from "../rock-formation-editor";
import { CARVE_SHAPE_OPTIONS } from "../rock-formation-helpers";
import {
  ActionButton, ActionRow, AuthoringControls, type BoundFieldProps, ChoiceField, NumberField, TextValue
} from "./fields";
import type { BindTerraceField, useRockFormationSection } from "./use-rock-formation-section";

type SectionView = ReturnType<typeof useRockFormationSection>;

interface TerraceRowProps {
  field: BindTerraceField;
  row: SectionView["terraceRows"][number];
  onRemove: RockFormationEditor["removeTerrace"];
}
/** One terrace: facing, height share, reach, width and Remove. */
const TerraceRow = ({ field, row, onRemove }: TerraceRowProps) => (
  <>
    <p><TextValue value={row.title} /></p>
    <NumberField {...field(row.index, "angle")} {...text("terraceAngle")} max={180} min={-180} required step="1" />
    <NumberField {...field(row.index, "heightShare")} {...text("terraceHeightShare")} max={1} min={0} required
      step=".01" />
    <NumberField {...field(row.index, "reach")} {...text("terraceReach")} max={8} min={0} required step=".05" />
    <NumberField {...field(row.index, "width")} {...text("terraceWidth")} max={8} min={0} required step=".05" />
    <ActionRow>
      <ActionButton caption={M.rocks.captions.removeTerrace} label={M.rocks.actions.removeTerrace}
        onClick={() => onRemove(row.index)} />
    </ActionRow>
  </>
);

interface TerraceFieldsProps {
  editor: RockFormationEditor;
  field: BindTerraceField;
  rows: SectionView["terraceRows"];
}
/** The selected formation's terrace shelves (at most four); Apply writes them. */
export const TerraceFields = ({ editor, field, rows }: TerraceFieldsProps) => (
  <details className="map-editor__wide-field">
    <summary><TextValue value={M.rocks.fields.terraces} /></summary>
    <AuthoringControls>
      {rows.map(row => <TerraceRow field={field} key={row.index} row={row} onRemove={editor.removeTerrace} />)}
      <ActionRow>
        <ActionButton caption={M.rocks.captions.addTerrace} label={M.rocks.actions.addTerrace}
          onClick={editor.addTerrace} />
      </ActionRow>
    </AuthoringControls>
  </details>
);

type CarveFieldName = "carveGateHeight" | "carveGateWidth" | "carveHeight" | "carveRadius" | "carveShape";

interface CarveShapeFieldsProps {
  field: (name: CarveFieldName) => BoundFieldProps;
  gate: boolean;
}
/** The carve shape and its size: a sphere's radius and height, or a gate's width and height. */
const CarveShapeFields = ({ field, gate }: CarveShapeFieldsProps) => (
  <>
    <ChoiceField {...field("carveShape")} {...text("carveShape")} options={CARVE_SHAPE_OPTIONS} />
    {gate && <NumberField {...field("carveGateWidth")} {...text("carveGateWidth")} max={CARVE_GATE_WIDTH.max}
      min={CARVE_GATE_WIDTH.min} required step=".1" />}
    {gate && <NumberField {...field("carveGateHeight")} {...text("carveGateHeight")} max={CARVE_GATE_HEIGHT.max}
      min={CARVE_GATE_HEIGHT.min} required step=".1" />}
    {!gate && <NumberField {...field("carveRadius")} {...text("carveRadius")} max={CARVE_RADIUS.max}
      min={CARVE_RADIUS.min} required step=".1" />}
    {!gate && <NumberField {...field("carveHeight")} {...text("carveHeight")} max={CARVE_HEIGHT.max}
      min={CARVE_HEIGHT.min} required step=".1" />}
  </>
);

interface CarveFieldsProps {
  carve: SectionView["carve"];
  editor: RockFormationEditor;
  field: (name: CarveFieldName) => BoundFieldProps;
}
/** The carve brush: arm it, its shape and size, and Undo last cut / Clear cuts of the selected formation. */
export const CarveFields = ({ carve, editor, field }: CarveFieldsProps) => (
  <details className="map-editor__wide-field">
    <summary><TextValue value={M.rocks.fields.carve} /></summary>
    <AuthoringControls>
      <ActionRow>
        <ActionButton caption={M.rocks.captions.carve} label={M.rocks.actions.carve} pressed={carve.pressed}
          onClick={editor.pickCarve} />
      </ActionRow>
      <CarveShapeFields field={field} gate={carve.gate} />
      <p><TextValue value={carve.cutCount} /></p>
      <ActionRow>
        <ActionButton caption={M.rocks.captions.undoLastCut} label={M.rocks.actions.undoLastCut}
          onClick={editor.undoLastCut} />
        <ActionButton caption={M.rocks.captions.clearCuts} label={M.rocks.actions.clearCuts}
          onClick={editor.clearCuts} />
      </ActionRow>
    </AuthoringControls>
  </details>
);
