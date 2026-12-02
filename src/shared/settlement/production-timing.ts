import { MATERIAL_TIER_WORK_TIME, RESOURCE_TIERS } from "@shared/catalog/balance";

import { PRODUCTION_SPEED_FACTOR } from "../balance/economy";

const MATERIAL_TIER_BY_WARE: ReadonlyMap<string, number> = new Map(RESOURCE_TIERS.flatMap(entry =>
  [entry.logs, entry.planks, entry.stone].map(ware => [ware, entry.tier] as const)));

/**
 * Building-material tier of a production cycle: the tier of its logs/planks/stone output
 * (RESOURCE_TIERS; a material producer's tier choice is its logs or stone), else 0.
 */
export const productionMaterialTier = (output?: string) =>
  (output === undefined ? undefined : MATERIAL_TIER_BY_WARE.get(output)) ?? 0;

/**
 * Real time per authored rule second: halved production times, times the material tier's work time (balance
 * `materials.tiers[].workTime`; higher tiers plant, cut and quarry slower). The tier comes from `output` alone;
 * `typeId` stays in the signature for its many callers.
 */
export const productionTimeScale = (_typeId: number, output?: string) =>
  MATERIAL_TIER_WORK_TIME[productionMaterialTier(output)]! / PRODUCTION_SPEED_FACTOR;

/** Real seconds of a cycle authored as `seconds` (before upgrades and talents). */
export const effectiveProductionSeconds = (seconds: number, typeId: number, output?: string) =>
  seconds * productionTimeScale(typeId, output);
