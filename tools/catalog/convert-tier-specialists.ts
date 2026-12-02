import { readFileSync, writeFileSync } from "node:fs";

import type { MapScenario } from "../../src/shared/world/map-scenario";
import { readMapFile } from "../../src/shared/world/save/map-reader";
import { writeMapFile } from "../../src/shared/world/save/map-writer";

/**
 * One-off map conversion for the merged tier specialists (owner 2026-12-02: no legacy loading, local maps are
 * updated instead). An authored specialist (ids 41-55) becomes its base Forester, Woodcutter or Quarry, which takes
 * the island's tier on its own; map bans and level caps of a specialist are dropped (the tier is now a choice the
 * ware bans govern). Usage: `npx tsx tools/catalog/convert-tier-specialists.ts <file.island> …` (files rewritten).
 */
const SPECIALIST_BASES: ReadonlyMap<number, number> = new Map([41, 45, 49, 53].flatMap(first =>
  [[first, 20], [first + 1, 17], [first + 2, 19]] as const));

const withoutSpecialists = (ids: readonly number[] | undefined) => ids?.filter(id => !SPECIALIST_BASES.has(id));

/** The scenario with every specialist reference converted; the same object when it holds none. */
export const convertTierSpecialists = (scenario: MapScenario): MapScenario => {
  const { availability } = scenario;
  const buildings = scenario.buildings.map(entry =>
    ({ ...entry, type: SPECIALIST_BASES.get(entry.type) ?? entry.type }));
  const next: MapScenario = { ...scenario, buildings,
    ...(scenario.disabledBuildings ? { disabledBuildings: withoutSpecialists(scenario.disabledBuildings) } : {}),
    ...(availability ? { availability: { ...availability,
      ...(availability.banned ? { banned: withoutSpecialists(availability.banned) } : {}),
      ...(availability.levelCaps
        ? { levelCaps: availability.levelCaps.filter(cap => !SPECIALIST_BASES.has(cap.type)) } : {}) } } : {}) };
  return JSON.stringify(next) === JSON.stringify(scenario) ? scenario : next;
};

const convertFile = async (file: string) => {
  const loaded = await readMapFile(new Uint8Array(readFileSync(file)));
  const scenario = loaded.world.scenario;
  if (!scenario || convertTierSpecialists(scenario) === scenario) return console.log(`${file}: unchanged`);
  loaded.world.scenario = convertTierSpecialists(scenario);
  const bytes = await writeMapFile(loaded.world, { ...loaded.meta, animals: loaded.animals, terrain: loaded.terrain },
    loaded.profile ? { profile: loaded.profile } : {});
  writeFileSync(file, bytes);
  console.log(`${file}: converted`);
};

if (process.argv[1]?.endsWith("convert-tier-specialists.ts"))
  for (const file of process.argv.slice(2)) await convertFile(file);
