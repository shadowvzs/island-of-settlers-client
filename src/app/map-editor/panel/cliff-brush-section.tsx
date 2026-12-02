import { CLIFF_BRUSH_LIMITS } from "../../../shared/world/editing/cliffs/constants";
import type { CliffBrushEditor } from "../cliff-brush-editor";
import { CLIFF_ROUGHNESS_PERCENT, CLIFF_STYLE_OPTIONS } from "../constants";
import type { EditorStore } from "../editor-store";
import { MAP_EDITOR_MESSAGES as M } from "../messages";
import { ActionButton, ActionRow, AuthoringControls, ChoiceField, EditorSection, NumberField } from "./fields";
import { useCliffBrushSection } from "./use-cliff-brush-section";

const { levels, radius, strength } = CLIFF_BRUSH_LIMITS;

interface ModeButtonsProps {
  rows: ReturnType<typeof useCliffBrushSection>["modeRows"];
  onPick: CliffBrushEditor["pick"];
}
/** Sheer and Auto cliff: picking one arms the brush. */
const ModeButtons = ({ rows, onPick }: ModeButtonsProps) => (
  <ActionRow>
    {rows.map(row => (
      <ActionButton caption={row.caption} icon={row.icon} key={row.mode} label={row.label} pressed={row.pressed}
        onClick={() => onPick(row.mode)} />
    ))}
  </ActionRow>
);

interface CliffBrushSectionProps {
  editor: CliffBrushEditor;
  store: EditorStore;
}
/** The Cliff brush (owner Q18): mode, wall style, size, level step, Auto strength, edge roughness and seed. */
export const CliffBrushSection = ({ editor, store }: CliffBrushSectionProps) => {
  const { field, modeRows } = useCliffBrushSection(editor, store);
  return (
    <EditorSection info={M.cliffs.help} title={M.cliffs.section}>
      <ModeButtons rows={modeRows} onPick={editor.pick} />
      <AuthoringControls>
        <ChoiceField {...field("style")} label={M.cliffs.fields.style} options={CLIFF_STYLE_OPTIONS} />
        <NumberField {...field("radius")} label={M.cliffs.fields.radius} max={radius.max} min={radius.min} required
          step="1" />
        <NumberField {...field("levels")} label={M.cliffs.fields.levels} max={levels.max} min={levels.min} required
          step="1" />
        <NumberField {...field("strength")} label={M.cliffs.fields.strength} max={strength.max} min={strength.min}
          required step=".05" />
        <NumberField {...field("roughness")} label={M.cliffs.fields.roughness} max={CLIFF_ROUGHNESS_PERCENT} min={0}
          required step="5" />
        <NumberField {...field("seed")} label={M.cliffs.fields.seed} max={4294967295} min={0} required size="long"
          step="1" />
      </AuthoringControls>
      <ActionRow>
        <ActionButton caption={M.cliffs.captions.newSeed} label={M.cliffs.actions.newSeed} onClick={editor.newSeed} />
      </ActionRow>
    </EditorSection>
  );
};
