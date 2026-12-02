import { BUILDING_MENU } from "../../render-common/buildings/building-menu";
import type { WorldData } from "../world/world-data";

/** The usable occupations, the same on every island (the material producers work the island's own tier). */
export const scenarioSpaceStages = () => {
  const stages = [
    { name: "Construction supply", mandatory: true, required: [17, 33, 19, 20] },
    { name: "Renewable food", mandatory: true, required: [35, 37, 31, 32, 18] },
    { name: "Tools and recruitment", mandatory: false, required: [27, 12, 26, 25, 24, 40, 1] }
  ];
  const assigned = new Set([0, 39, ...stages.flatMap(stage => stage.required)]);
  const remaining = BUILDING_MENU.flatMap(group => group.buildings).filter(definition =>
    !assigned.has(definition.id));
  stages.push({ name: "Optional remaining economy and military plots", mandatory: false, required: remaining.map(definition => definition.id) });
  return stages;
};

/** Bounded ring enumeration avoids allocating/sorting an entry for every cell of a 512² map. */
export const scenarioSpaceCandidates = (world: Pick<WorldData, "cellsX" | "cellsZ">,
  home: { x: number; z: number }, owned: Uint8Array, limit = 8192) => {
  const points: Array<{ x: number; z: number }> = [];
  const cx = Math.floor(home.x), cz = Math.floor(home.z);
  const add = (x: number, z: number) => {
    if (points.length < limit && x >= 0 && z >= 0 && x < world.cellsX && z < world.cellsZ && owned[z * world.cellsX + x] === 1)
      points.push({ x, z });
  };
  for (let radius = 0; radius <= Math.max(world.cellsX, world.cellsZ) && points.length < limit; radius++) {
    if (!radius) { add(cx, cz); continue; }
    for (let dx = -radius; dx <= radius; dx++) { add(cx + dx, cz - radius); add(cx + dx, cz + radius); }
    for (let dz = -radius + 1; dz < radius; dz++) { add(cx - radius, cz + dz); add(cx + radius, cz + dz); }
  }
  return points;
};
