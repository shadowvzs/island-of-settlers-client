import type { RampPoint } from "../../shared/world/ramps";

/** Where a world point is on screen (the renderer's projectToViewport). */
export type ProjectPoint = (x: number, y: number, z: number) => { x: number; y: number };

/** What straightening a drag reads from the world: ground height and wall cells. */
export interface DragGround {
  heightAt: (x: number, z: number) => number;
  /** Whether a point lies on a cliff wall cell (a pick there hit the rock face, not the ground). */
  isWall: (x: number, z: number) => boolean;
}

/** World units of the finite steps the local projection is measured over. */
const PROBE = 1;

/**
 * The ground point under the same screen point at another height: the projection is linear over a few cells, so
 * one 2x2 solve of its local x/z steps against the height step moves the point along its view ray.
 */
const moveAlongViewRay = (project: ProjectPoint, point: RampPoint, from: number, to: number): RampPoint => {
  const base = project(point.x, from, point.z);
  const alongX = project(point.x + PROBE, from, point.z), alongZ = project(point.x, from, point.z + PROBE);
  const up = project(point.x, from + PROBE, point.z);
  const ax = alongX.x - base.x, ay = alongX.y - base.y, bx = alongZ.x - base.x, by = alongZ.y - base.y;
  const determinant = ax * by - bx * ay;
  if (Math.abs(determinant) < 1e-9) return point;
  // the screen shift of the height change, undone by a ground shift
  const rise = (to - from) / PROBE, shiftX = -(up.x - base.x) * rise, shiftY = -(up.y - base.y) * rise;
  return {
    x: point.x + ((shiftX * by - bx * shiftY) / determinant) * PROBE,
    z: point.z + ((ax * shiftY - shiftX * ay) / determinant) * PROBE
  };
};

/** Each point's share of the drag's screen length (0 at the press, 1 at the release). */
const getScreenShares = (screen: readonly { x: number; y: number }[]) => {
  const lengths = screen.map((point, index) =>
    (index === 0 ? 0 : Math.hypot(point.x - screen[index - 1]!.x, point.y - screen[index - 1]!.y)));
  const total = lengths.reduce((sum, length) => sum + length, 0) || 1;
  let reached = 0;
  return lengths.map(length => (reached += length) / total);
};

/**
 * A freehand drag laid on the ramp's own plane (plan R10: a straight drag across a tall wall gives a straight ramp):
 * picks on a wall's rock face are dropped, and every other pick moves along its view ray from the ground it hit to
 * the height running evenly from the press's ground to the release's. Seen from the camera nothing moves; in the
 * world the picks on the top and on the foot no longer sit a wall's height apart sideways.
 */
export const layDragOnRampPlane = (points: readonly RampPoint[], ground: DragGround,
  project: ProjectPoint): RampPoint[] => {
  if (points.length < 3) return [...points];
  const last = points.length - 1;
  const kept = points.filter((point, index) => index === 0 || index === last || !ground.isWall(point.x, point.z));
  const heights = kept.map(point => ground.heightAt(point.x, point.z));
  const screen = kept.map((point, index) => project(point.x, heights[index]!, point.z));
  const shares = getScreenShares(screen);
  const start = heights[0]!, end = heights[heights.length - 1]!;
  return kept.map((point, index) =>
    moveAlongViewRay(project, point, heights[index]!, start + (end - start) * shares[index]!));
};
