import type { I18n } from "@lingui/core";

import type { BuildingAvailability } from
  "../../../../../island-of-settlers-shared/src/game-settings/building-availability";
import { contentDescriptor } from "../../../shared/i18n/content-text";
import { displayWareName } from "../../../shared/i18n/domain";
import { translateMessage } from "../../../shared/i18n/translate";
import { producibleWares } from "../../../shared/settlement/production-choices";
import { type BannedDepositPresence, type DepositKind, depositKinds } from "../../../shared/world/deposit-kinds";
import { resolveAssetUrl } from "../../content/asset-url";
import { MAP_GENERATOR_MESSAGES as G } from "../../map-generator/messages";
import { getWareIconSource } from "../../settlement-ui/inventory";
import { BUILDING_AVAILABILITY_MESSAGES as M } from "./messages";

/**
 * Ware and deposit bans in the editor (owner 2026-12-02): icon toggles beside the building bans. A ware ban hides
 * its choice buttons and rules out buildings whose every product is banned; a deposit ban refuses placing that
 * deposit, and the map's remaining ones are reported (Play and Save refuse them, `validateMapScenario`).
 */
export type BanListField = "bannedDeposits" | "bannedWares";

export interface KeyBanButtonView {
  icon: string | undefined;
  key: string;
  label: string;
  pressed: boolean;
}

/** Toggles one key of a ban list, keeping it unique and a-z. */
export const withKeyBanToggled = (
  rules: BuildingAvailability, field: BanListField, key: string
): BuildingAvailability => {
  const keys = new Set(rules[field] ?? []);
  if (keys.has(key)) keys.delete(key);
  else keys.add(key);
  return { ...rules, [field]: [...keys].sort() };
};

const STONE_NAMES: Readonly<Record<string, typeof G.stone.marble>> = G.stone;

export const depositDisplayName = (kind: DepositKind, i18n?: I18n) => {
  if (kind.stone) return translateMessage(i18n, M.stoneDeposit,
    { stone: translateMessage(i18n, STONE_NAMES[kind.stone] ?? G.stone.stone) });
  return translateMessage(i18n, M.oreDeposit, { ore: translateMessage(i18n, contentDescriptor(kind.entry.text.name)) });
};

const keyBanLabel = (i18n: I18n | undefined, name: string, banned: boolean) =>
  translateMessage(i18n, banned ? M.keyAllow : M.keyBan, { name });

export const wareBanButtons = (rules: BuildingAvailability, i18n?: I18n): KeyBanButtonView[] =>
  producibleWares().map(ware => {
    const pressed = !!rules.bannedWares?.includes(ware);
    return { icon: getWareIconSource(ware), key: ware, label: keyBanLabel(i18n, displayWareName(ware, i18n), pressed),
      pressed };
  });

export const depositBanButtons = (rules: BuildingAvailability, i18n?: I18n): KeyBanButtonView[] =>
  depositKinds().map(kind => {
    const pressed = !!rules.bannedDeposits?.includes(kind.key);
    const icon = kind.entry.icon && resolveAssetUrl(kind.entry.icon, kind.stone ? { form: kind.stone } : {});
    return { icon, key: kind.key, label: keyBanLabel(i18n, depositDisplayName(kind, i18n), pressed), pressed };
  });

/** One error line per banned deposit kind the map still holds. */
export const bannedDepositLines = (present: readonly BannedDepositPresence[], i18n?: I18n) =>
  present.map(({ count, key }) => {
    const kind = depositKinds().find(entry => entry.key === key)!;
    return { key: `deposit:${key}`, severity: "error" as const,
      text: translateMessage(i18n, M.depositPresent, { count, deposit: depositDisplayName(kind, i18n) }) };
  });
