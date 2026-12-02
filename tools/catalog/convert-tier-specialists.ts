import { readFileSync, writeFileSync } from "node:fs";

import { buildingByKey, catalogEntries } from "@shared/catalog";
import { RESOURCE_TIERS } from "@shared/catalog/balance";

import type { MapScenario } from "../../src/shared/world/map-scenario";
import { readMapFile } from "../../src/shared/world/save/map-reader";
import { writeMapFile } from "../../src/shared/world/save/map-writer";

/**
 * One-off map conversion for the merged tier specialists (owner 2026-12-02: no legacy loading, local maps are
 * updated instead). Usage: `npx tsx tools/catalog/convert-tier-specialists.ts <file.island> …` (files rewritten).
 * - An authored specialist becomes its base Forester, Woodcutter or Quarry. The scenario format holds no production
 *   choice, so its tier cannot be stored: a player building takes the island's pair on its own, a computer one
 *   keeps the base tier; each conversion is reported.
 * - A banned specialist woodcutter or quarry becomes a ban of its tier's logs or stone (`bannedWares`); a banned
 *   forester alone, a level cap and a campaign blacklist entry have no ware equivalent and are dropped and reported.
 */
interface Specialist { base: number; ware?: string }

const PRODUCTION_FAMILY = "building.production.";

/** The tier ware a specialist key names (`marbleQuarry` → marble, `cedarWoodcutter` → cedarLogs). */
const tierWare = (key: string, baseKey: string) => {
  if (baseKey === "quarry") return RESOURCE_TIERS.find(tier => key === `${tier.stone}Quarry`)?.stone;
  if (baseKey === "woodcutter") return RESOURCE_TIERS.find(tier => key === `${tier.wood}Woodcutter`)?.logs;
  return undefined;
};

/** Every retired specialist by code, from the catalog families (`building.production.<base key>`). */
const specialists = (): ReadonlyMap<number, Specialist> => new Map(catalogEntries().flatMap(entry => {
  if (entry.kind !== "building" || !entry.retired || !entry.family.startsWith(PRODUCTION_FAMILY)) return [];
  const baseKey = entry.family.slice(PRODUCTION_FAMILY.length);
  const base = buildingByKey(baseKey);
  if (!base || base.retired || entry.code === undefined || !["forester", "quarry", "woodcutter"].includes(baseKey))
    return [];
  const ware = tierWare(entry.key, baseKey);
  return [[entry.code, { base: base.code!, ...(ware ? { ware } : {}) }] as const];
}));

export interface TierSpecialistConversion {
  notes: string[];
  scenario: MapScenario;
}

const convertAvailability = (scenario: MapScenario, map: ReadonlyMap<number, Specialist>, notes: string[]) => {
  const { availability } = scenario;
  if (!availability) return {};
  const wares = new Set(availability.bannedWares ?? []);
  for (const id of availability.banned ?? []) {
    const specialist = map.get(id);
    if (specialist?.ware) wares.add(specialist.ware);
    else if (specialist) notes.push(`ban of specialist ${id} dropped (no ware equivalent)`);
  }
  for (const cap of availability.levelCaps ?? [])
    if (map.has(cap.type)) notes.push(`level cap ${cap.level} of specialist ${cap.type} dropped`);
  const banned = availability.banned?.filter(id => !map.has(id));
  const levelCaps = availability.levelCaps?.filter(cap => !map.has(cap.type));
  return { availability: { ...availability, ...(banned ? { banned } : {}), ...(levelCaps ? { levelCaps } : {}),
    ...(wares.size ? { bannedWares: [...wares].sort() } : {}) } };
};

/** The scenario with every specialist reference converted, and what could not keep its meaning. */
export const convertTierSpecialists = (scenario: MapScenario): TierSpecialistConversion => {
  const map = specialists(), notes: string[] = [];
  const buildings = scenario.buildings.map(entry => {
    const specialist = map.get(entry.type);
    if (!specialist) return entry;
    notes.push(`building ${entry.id}: specialist ${entry.type} → ${specialist.base} (tier not storable)`);
    return { ...entry, type: specialist.base };
  });
  const disabled = scenario.disabledBuildings?.filter(id => !map.has(id));
  if (disabled && disabled.length !== scenario.disabledBuildings!.length)
    notes.push("campaign blacklist entries of specialists dropped");
  const next: MapScenario = { ...scenario, buildings, ...convertAvailability(scenario, map, notes),
    ...(disabled ? { disabledBuildings: disabled } : {}) };
  return { notes, scenario: JSON.stringify(next) === JSON.stringify(scenario) ? scenario : next };
};

const convertFile = async (file: string) => {
  const loaded = await readMapFile(new Uint8Array(readFileSync(file)));
  const scenario = loaded.world.scenario;
  const converted = scenario && convertTierSpecialists(scenario);
  if (!converted || converted.scenario === scenario) return console.log(`${file}: unchanged`);
  loaded.world.scenario = converted.scenario;
  const bytes = await writeMapFile(loaded.world, { ...loaded.meta, animals: loaded.animals, terrain: loaded.terrain },
    loaded.profile ? { profile: loaded.profile } : {});
  writeFileSync(file, bytes);
  console.log(`${file}: converted`);
  for (const note of converted.notes) console.warn(`  ${note}`);
};

if (process.argv[1]?.endsWith("convert-tier-specialists.ts"))
  for (const file of process.argv.slice(2)) await convertFile(file);
