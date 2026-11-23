import type { WorldData } from "./world-data";

/**
 * A detached copy of a world for keeping a map's authored content while the live world is played.
 * `structuredClone` copies every typed-array buffer, so terrain, prop, ore, fog and derived layers
 * are independent of the runtime world; authored decorations, scenario and script objects are
 * cloned too. Units, buildings and the settlement are game-save structures, not `WorldData`, so
 * no live player object is duplicated here.
 */
export const cloneWorldData = (world: WorldData): WorldData => structuredClone(world);

/**
 * The pristine map copy for `.island` export. Only development sessions can export a played map, so a
 * player session skips the whole-world copy (tens of MB on a large island) and keeps no source.
 */
export const copyMapSource = (world: WorldData, keepMapSource: boolean) =>
  keepMapSource ? cloneWorldData(world) : undefined;
