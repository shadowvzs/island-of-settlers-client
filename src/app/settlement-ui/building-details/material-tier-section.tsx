import { useLingui } from "@lingui/react";

import { WareIcon } from "../../components/ware-icon";
import { SETTLEMENT_MESSAGES as M } from "../messages";
import type { SettlementBuildingSummary } from "../types";
import { getMaterialTierChoices } from "./material-tier-helpers";

interface MaterialTierSectionProps {
  building: SettlementBuildingSummary;
  onSelect?: (ware: string) => boolean | void;
}
/** View-only tier selector (icons, names in tooltips); the simulation command validates the choice. */
export const MaterialTierSection = ({ building, onSelect }: MaterialTierSectionProps) => {
  const { i18n } = useLingui();
  const choices = getMaterialTierChoices(building, i18n);
  if (!choices.length) return null;
  return (
    <section aria-label={i18n._(M.details.materialTier.title)} className="settlement-ui__material-tier">
      <b>{i18n._(M.details.materialTier.title)}</b>
      <div className="settlement-ui__material-tier-choices" role="radiogroup">
        {choices.map(choice => (
          <button aria-checked={choice.selected} aria-label={choice.label}
            className="settlement-ui__material-tier-choice" data-material-tier={choice.ware}
            disabled={!onSelect || choice.disabled} key={choice.ware} role="radio" title={choice.title} type="button"
            onClick={() => onSelect?.(choice.ware)}>
            <WareIcon title={choice.title} ware={choice.ware} />
          </button>
        ))}
      </div>
    </section>
  );
};
