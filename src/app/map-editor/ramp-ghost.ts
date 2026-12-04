import type { EditRefusal } from "../../shared/world/editing/edit-refusal";
import type { RampPlan } from "../../shared/world/editing/ramps/ramp-apply";
import { RAMP_CELL, RAMP_RISE, type RampParams, type RampPoint } from "../../shared/world/ramps";
import type { WorldData } from "../../shared/world/world-data";

/** Slope classes of the heat map (plan 3.2): buildable (<= 20 deg), road-only (<= 33 deg), refused. */
export type RampHeat = "buildable" | "refused" | "road";

/** One surface cell of the ghost: its corners on the ground it would get and its slope class. */
export interface RampGhostCell {
  /** Corner heights: north west, north east, south east, south west. */
  corners: readonly [number, number, number, number];
  heat: RampHeat;
  x: number;
  z: number;
}

/** What the ramp tool shows while drawing or editing: the path, its heat map and whether it is refused. */
export interface RampGhost {
  cells: readonly RampGhostCell[];
  path: readonly RampPoint[];
  refused: boolean;
}

const toHeat = (rise: number): RampHeat => {
  if (rise <= RAMP_RISE.buildable) return "buildable";
  return rise <= RAMP_RISE.road ? "road" : "refused";
};

/** The heat map cells of one ramp of a plan (on the heights the plan would write). */
const toPlanGhost = (plan: RampPlan, ramp: RampParams): RampGhost => {
  const shape = plan.shapes.get(ramp.id);
  const { heights, region, stride } = plan.window, columns = stride - 1;
  const cells: RampGhostCell[] = [];
  for (const [cell, rise] of shape?.rises ?? []) {
    const x = cell % columns, z = Math.floor(cell / columns), corner = z * stride + x;
    const read = (vertex: number) => shape!.heights.get(vertex) ?? heights[vertex]!;
    cells.push({
      corners: [read(corner), read(corner + 1), read(corner + stride + 1), read(corner + stride)],
      heat: toHeat(rise), x: region.minX + x, z: region.minZ + z
    });
  }
  return { cells, path: ramp.path, refused: plan.refusal !== null };
};

/** A new ramp worked out from the drawn points: its stored path, its plan (null when it does not fit), refusal. */
export interface RampCandidate {
  plan: RampPlan | null;
  ramp: RampParams;
  refusal: EditRefusal | null;
}

/** A candidate's ghost: its heat map, or only its laid out path (red) when the layout does not fit. */
export const toCandidateGhost = ({ plan, ramp, refusal }: RampCandidate): RampGhost => {
  if (!plan) return { cells: [], path: ramp.path, refused: true };
  return { ...toPlanGhost(plan, ramp), refused: refusal !== null };
};

/** The heat map of a placed ramp from the world's layers (its surface cells near its path). */
export const toPlacedGhost = (world: WorldData, ramp: RampParams, region: { maxX: number; maxZ: number;
  minX: number; minZ: number }): RampGhost => {
  const cells: RampGhostCell[] = [], stride = world.cellsX + 1;
  for (let z = region.minZ; z <= region.maxZ; z += 1) {
    for (let x = region.minX; x <= region.maxX; x += 1) {
      if (world.rampCell?.[z * world.cellsX + x] !== RAMP_CELL.surface) continue;
      const corner = z * stride + x;
      const corners = [corner, corner + 1, corner + stride + 1, corner + stride]
        .map(vertex => world.heights[vertex]!) as [number, number, number, number];
      cells.push({ corners, heat: toHeat(Math.max(...corners) - Math.min(...corners)), x, z });
    }
  }
  return { cells, path: ramp.path, refused: false };
};
