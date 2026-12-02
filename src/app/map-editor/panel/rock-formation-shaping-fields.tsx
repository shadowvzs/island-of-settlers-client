import { MAP_EDITOR_MESSAGES as M } from "../messages";
import { CARVE_HEIGHT, CARVE_RADIUS } from "../rock-formation-carve";
import type { RockFormationEditor } from "../rock-formation-editor";
import { ActionButton, ActionRow, AuthoringControls, type BoundFieldProps, NumberField, TextValue } from "./fields";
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
    <NumberField {...field(row.index, "angle")} label={M.rocks.fields.terraceAngle} max={180} min={-180} required
      step="1" />
    <NumberField {...field(row.index, "heightShare")} label={M.rocks.fields.terraceHeightShare} max={1} min={0}
      required step=".01" />
    <NumberField {...field(row.index, "reach")} label={M.rocks.fields.terraceReach} max={8} min={0} required
      step=".05" />
    <NumberField {...field(row.index, "width")} label={M.rocks.fields.terraceWidth} max={8} min={0} required
      step=".05" />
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

interface CarveFieldsProps {
  carve: SectionView["carve"];
  editor: RockFormationEditor;
  field: (name: "carveHeight" | "carveRadius") => BoundFieldProps;
}
/** The carve brush: arm it, its radius and height, and Undo last cut / Clear cuts of the selected formation. */
export const CarveFields = ({ carve, editor, field }: CarveFieldsProps) => (
  <details className="map-editor__wide-field">
    <summary><TextValue value={M.rocks.fields.carve} /></summary>
    <AuthoringControls>
      <ActionRow>
        <ActionButton caption={M.rocks.captions.carve} label={M.rocks.actions.carve} pressed={carve.pressed}
          onClick={editor.pickCarve} />
      </ActionRow>
      <NumberField {...field("carveRadius")} label={M.rocks.fields.carveRadius} max={CARVE_RADIUS.max}
        min={CARVE_RADIUS.min} required step=".1" />
      <NumberField {...field("carveHeight")} label={M.rocks.fields.carveHeight} max={CARVE_HEIGHT.max}
        min={CARVE_HEIGHT.min} required step=".1" />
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
