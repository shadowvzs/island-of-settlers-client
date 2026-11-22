import type { WorldData } from "./world-data";

/**
 * A detached copy of a world for keeping a map's authored content while the live world is played.
 * `structuredClone` copies every typed-array buffer, so terrain, prop, ore, fog and derived layers
 * are independent of the runtime world; authored decorations, scenario and script objects are
 * cloned too. Units, buildings and the settlement are game-save structures, not `WorldData`, so
 * no live player object is duplicated here.
 */
export const cloneWorldData = (world: WorldData): WorldData => structuredClone(world);
