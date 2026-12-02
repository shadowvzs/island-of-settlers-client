import { type DepositEntry, entriesOfKind } from "@shared/catalog";

import type { BuildingAvailability } from
  "../../../../island-of-settlers-shared/src/game-settings/building-availability";
import { COLONY_RESOURCE_TIERS } from "./colony-resource-tiers";
import { getAuthoredDeposits } from "./marble-deposit";
import { ORE, type WorldData } from "./world-data";

/**
 * Deposit kinds a map can ban (owner 2026-12-02): the mine zone ores of the deposit catalog under their catalog
 * key (`ironOre`) and the authored stone deposits as `<stone>Deposit` (`marbleDeposit`). Pure and worker-safe.
 */
export interface DepositKind {
  /** The catalog entry (name and icon; a stone deposit fills its icon's `{form}` token with `stone`). */
  entry: DepositEntry;
  key: string;
  /** The mine zone ore byte of an ore kind. */
  ore?: number;
  /** The stone material of a stone deposit kind. */
  stone?: string;
}

export const stoneDepositKey = (stone: string) => `${stone}Deposit`;

const oreKinds = (entries: readonly DepositEntry[]): DepositKind[] => entries
  .filter(entry => entry.deposit.source === "mineZone" && entry.code !== undefined && entry.code !== ORE.none)
  .map(entry => ({ entry, key: entry.key, ore: entry.code }));

const stoneKinds = (entries: readonly DepositEntry[]): DepositKind[] => {
  const boulder = entries.find(entry => entry.deposit.source === "stoneBoulder");
  if (!boulder) return [];
  return COLONY_RESOURCE_TIERS.map(pair => ({ entry: boulder, key: stoneDepositKey(pair.stone), stone: pair.stone }));
};

let kinds: readonly DepositKind[] | undefined;
/** Every bannable deposit kind: the ores, then the stone deposits (tier order). */
export const depositKinds = (): readonly DepositKind[] => {
  if (kinds) return kinds;
  const entries = entriesOfKind("deposit");
  kinds = Object.freeze([...oreKinds(entries), ...stoneKinds(entries)]);
  return kinds;
};

export const isDepositKindKey = (key: string) => depositKinds().some(kind => kind.key === key);

/** The ban key of a mine zone ore byte; undefined for barren ground and unknown bytes. */
export const oreDepositKey = (ore: number) => depositKinds().find(kind => kind.ore === ore)?.key;

export interface BannedDepositPresence {
  count: number;
  key: string;
}

const countBy = (keys: readonly (string | undefined)[], banned: ReadonlySet<string>) => {
  const counts = new Map<string, number>();
  for (const key of keys) if (key && banned.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
};

/**
 * Banned deposit kinds the map still holds (mine zones per ore, authored stone deposits per material), in
 * `depositKinds` order. The editor reports them and Play/Save validation refuses the map until they are removed.
 */
export const bannedDepositsPresent = (
  world: Pick<WorldData, "colonyStoneDeposits" | "mineZones" | "scenario">, rules: BuildingAvailability | undefined
): BannedDepositPresence[] => {
  if (!rules?.bannedDeposits?.length) return [];
  const banned = new Set(rules.bannedDeposits);
  const keys = [
    ...world.mineZones.map(zone => oreDepositKey(zone.ore)),
    ...getAuthoredDeposits(world).map(deposit => stoneDepositKey(deposit.material ?? "marble"))
  ];
  const counts = countBy(keys, banned);
  return depositKinds().flatMap(kind => {
    const count = counts.get(kind.key);
    return count ? [{ count, key: kind.key }] : [];
  });
};
