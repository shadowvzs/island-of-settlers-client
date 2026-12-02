import type { I18n } from "@lingui/core";

import { translateMessage } from "../../../shared/i18n/translate";
import { isMaterialProducer } from "../../../shared/settlement/advanced-material-production";
import { choiceUnlockLevel, productionChoices } from "../../../shared/settlement/production-choices";
import { wareDisplayName } from "../../../shared/settlement/ware-names";
import { SETTLEMENT_MESSAGES as M } from "../messages";
import type { SettlementBuildingSummary } from "../types";
import { visibleChoices } from "./production-mode-helpers";

/** One tier button: the tier's logs or stone icon; a locked tier stays visible, disabled, with its level. */
export interface MaterialTierChoiceView {
  disabled: boolean;
  label: string;
  selected: boolean;
  title: string;
  ware: string;
}

/**
 * The material tier buttons of a Forester, Woodcutter or Quarry (owner 2026-12-02): tiers the map or the island
 * refuses are left out, and none show when only one is left (the building simply uses it).
 */
export const getMaterialTierChoices = (
  building: SettlementBuildingSummary, i18n?: I18n
): MaterialTierChoiceView[] => {
  if (!isMaterialProducer(building.type)) return [];
  const choices = productionChoices(building.type);
  const selected = building.selectedOutput ?? choices[0]!.value;
  return visibleChoices(choices, building.hiddenChoices, choice => choice.value).map(choice => {
    const name = wareDisplayName(choice.value), disabled = !!building.lockedChoices?.includes(choice.value);
    const title = disabled
      ? translateMessage(i18n, M.details.materialTier.locked, { level: choiceUnlockLevel(choice), name })
      : name;
    return { disabled, label: translateMessage(i18n, M.details.materialTier.choose, { name }),
      selected: choice.value === selected, title, ware: choice.value };
  });
};
