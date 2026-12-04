import { RAMP_LIMITS } from "../../../shared/world/ramps";
import type { EditorStore } from "../editor-store";
import { rampFieldText as text } from "../field-texts";
import { MAP_EDITOR_MESSAGES as M } from "../messages";
import type { RampEditor } from "../ramp-editor";
import { RAMP_LAYOUT_OPTIONS, RAMP_PROFILE_OPTIONS, RAMP_TILE_OPTIONS } from "../ramp-helpers";
import {
  ActionButton, ActionRow, AuthoringControls, ChoiceField, EditorSection, ListSelect, NumberField
} from "./fields";
import { useRampSection } from "./use-ramp-section";

const { landing, width } = RAMP_LIMITS;

interface RampActionsProps {
  editor: RampEditor;
}
/** Apply the fields to the selected ramp, or delete it. */
const RampActions = ({ editor }: RampActionsProps) => (
  <ActionRow>
    <ActionButton caption={M.ramps.captions.apply} label={M.ramps.actions.apply} onClick={editor.apply} />
    <ActionButton caption={M.ramps.captions.remove} label={M.ramps.actions.remove} onClick={editor.remove} />
  </ActionRow>
);

interface RampSectionProps {
  editor: RampEditor;
  store: EditorStore;
}
/**
 * Ramps (terrain tiers plan v2, A2): lay or draw a ramp, its layout, width, landing and profile; select, change
 * or delete one.
 */
export const RampSection = ({ editor, store }: RampSectionProps) => {
  const { drawPressed, field, hasSelection, options, selected } = useRampSection(editor, store);
  return (
    <EditorSection info={M.ramps.help} title={M.ramps.section}>
      <ActionRow>
        <ActionButton caption={M.ramps.captions.draw} label={M.ramps.actions.draw}
          pressed={drawPressed} onClick={editor.pick} />
      </ActionRow>
      <AuthoringControls>
        <ChoiceField {...field("layout")} {...text("layout")} options={RAMP_LAYOUT_OPTIONS} />
        <NumberField {...field("width")} {...text("width")} max={width.max} min={width.min} required step="1" />
        <NumberField {...field("landing")} {...text("landing")} max={landing.max} min={landing.min} required
          step=".5" />
        <ChoiceField {...field("profile")} {...text("profile")} options={RAMP_PROFILE_OPTIONS} />
        <ChoiceField {...field("tile")} {...text("tile")} options={RAMP_TILE_OPTIONS} />
        <ListSelect label={M.ramps.fields.placed} options={options} value={selected} onChange={editor.select} />
        {hasSelection && <RampActions editor={editor} />}
      </AuthoringControls>
    </EditorSection>
  );
};
