import { MAX_FORMATION_HEIGHT } from "../../../shared/world/editing/cliffs/constants";
import { ARCH_LIMITS, getMaxGateHeight } from "../../../shared/world/rock-arch";
import { FORMATION_RADIUS } from "../../../shared/world/rock-formations";
import { rockFieldText as text } from "../field-texts";
import { MAP_EDITOR_MESSAGES as M } from "../messages";
import {
  FORMATION_KIND_OPTIONS, MAX_CROWN_TREES, ROCK_MATERIAL_OPTIONS, SUMMIT_OPTIONS
} from "../rock-formation-helpers";
import { AuthoringControls, type BoundFieldProps, ChoiceField, NumberField, TextValue } from "./fields";
import type { useRockFormationSection } from "./use-rock-formation-section";

type SectionView = ReturnType<typeof useRockFormationSection>;
type BindField = (name: Parameters<SectionView["field"]>[0]) => BoundFieldProps;
type Visibility = SectionView["visibility"];

const RADIUS_LIMITS = { max: FORMATION_RADIUS.max, min: FORMATION_RADIUS.min } as const;

interface FieldsProps {
  field: BindField;
}
interface KindFieldsProps extends FieldsProps {
  visibility: Visibility;
}

/** A column's radius profile: base, middle and crown. */
const RadiusFields = ({ field }: FieldsProps) => (
  <>
    <NumberField {...field("baseRadius")} {...text("baseRadius")} {...RADIUS_LIMITS} required step=".05" />
    <NumberField {...field("middleRadius")} {...text("middleRadius")} {...RADIUS_LIMITS} required step=".05" />
    <NumberField {...field("crownRadius")} {...text("crownRadius")} {...RADIUS_LIMITS} required step=".05" />
  </>
);

/** The arch's rock mass (width, thickness) and its gate (width, height, roundness, direction). */
const ArchFields = ({ field }: FieldsProps) => {
  const { gateWidth, thickness, width } = ARCH_LIMITS;
  return (
    <>
      <NumberField {...field("archWidth")} {...text("archWidth")} max={width.max} min={width.min} required step=".1" />
      <NumberField {...field("archThickness")} {...text("archThickness")} max={thickness.max} min={thickness.min}
        required step=".1" />
      <NumberField {...field("gateWidth")} {...text("gateWidth")} max={gateWidth.max} min={gateWidth.min} required
        step=".1" />
      <NumberField {...field("gateHeight")} {...text("gateHeight")} max={getMaxGateHeight(MAX_FORMATION_HEIGHT)}
        min={ARCH_LIMITS.clearance} required step=".1" />
      <NumberField {...field("gateRoundness")} {...text("gateRoundness")} max={1} min={0} required step=".05" />
      <NumberField {...field("passageAngle")} {...text("passageAngle")} max={180} min={-180} required step="1" />
    </>
  );
};

/** Kind, material, height, summit, the kind's own shape (radii or the arch's mass and gate) and seed. */
export const BasicFields = ({ field, visibility }: KindFieldsProps) => (
  <>
    <ChoiceField {...field("kind")} {...text("kind")} options={FORMATION_KIND_OPTIONS} />
    <ChoiceField {...field("rockType")} {...text("material")} options={ROCK_MATERIAL_OPTIONS} />
    <NumberField {...field("height")} {...text("height")} max={MAX_FORMATION_HEIGHT} min={1} required step=".1" />
    <ChoiceField {...field("summit")} {...text("summit")} options={SUMMIT_OPTIONS} />
    {visibility.showRadii && <RadiusFields field={field} />}
    {visibility.showArch && <ArchFields field={field} />}
    <NumberField {...field("seed")} {...text("seed")} max={4294967295} min={0} required size="long" step="1" />
  </>
);

/** Decorative grass, plants and trees on the crown and terraces (render only, never harvested). */
export const CrownDecorationFields = ({ field }: FieldsProps) => (
  <>
    <NumberField {...field("crownPlants")} {...text("crownPlants")} max={1} min={0} required step=".05" />
    <NumberField {...field("crownTrees")} {...text("crownTrees")} max={MAX_CROWN_TREES} min={0} required
      step="1" />
  </>
);

/** The detailed shape: faces, facets, joints, lean and the kind-specific parts. */
export const AdvancedFields = ({ field, visibility }: KindFieldsProps) => (
  <details className="map-editor__wide-field">
    <summary><TextValue value={M.rocks.fields.advanced} /></summary>
    <AuthoringControls>
      {visibility.showCap && <NumberField {...field("capRadius")} {...text("capRadius")} {...RADIUS_LIMITS}
        required step=".05" />}
      {visibility.showSatellites && <NumberField {...field("satellites")} {...text("satellites")} max={6} min={0}
        required step="1" />}
      <NumberField {...field("faceCount")} {...text("faces")} max={12} min={3} required step="1" />
      <NumberField {...field("angular")} {...text("angular")} max={1} min={0} required step=".05" />
      <NumberField {...field("facetAmplitude")} {...text("facetAmount")} max={1} min={0} required step=".01" />
      <NumberField {...field("jointCount")} {...text("joints")} max={12} min={0} required step="1" />
      <NumberField {...field("leanX")} {...text("leanX")} max={.5} min={-.5} required step=".01" />
      <NumberField {...field("leanZ")} {...text("leanZ")} max={.5} min={-.5} required step=".01" />
    </AuthoringControls>
  </details>
);
