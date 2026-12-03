import type { RampPoint } from "../../shared/world/ramps";

/** Drag length (cells) from which a press draws a freehand path rather than placing a click point. */
const DRAG_LENGTH = 1;
/** Distance (cells) of a click from the last click point that finishes a clicked path. */
const FINISH_REACH = 0.8;

const distanceBetween = (first: RampPoint, second: RampPoint) => Math.hypot(second.x - first.x, second.z - first.z);

const pathLength = (points: readonly RampPoint[]) =>
  points.reduce((length, point, index) => (index === 0 ? 0 : length + distanceBetween(points[index - 1]!, point)), 0);

/**
 * The ramp tool's path input (plan 3.2; touch: tap points): a press and drag draws a freehand path, finished on
 * release; short presses place click points, and a click on the last point again finishes them. `layDrag` turns a
 * drag's raw picks into its path (ramp-drag-plane.ts).
 */
export const createRampPathInput = (layDrag: (points: readonly RampPoint[]) => RampPoint[] = points => [...points]) => {
  let clicks: RampPoint[] = [];
  let drag: RampPoint[] | null = null;

  /** A press (`first`) starts a drag; every drag point extends it. */
  const add = (point: RampPoint, first: boolean) => {
    if (first) drag = [point];
    else drag?.push(point);
  };

  /** The release: a finished path, or null while click points are still being placed. */
  const release = () => {
    const pressed = drag;
    drag = null;
    if (!pressed) return null;
    if (pathLength(pressed) >= DRAG_LENGTH) {
      clicks = [];
      return layDrag(pressed);
    }
    const point = pressed[0]!, last = clicks[clicks.length - 1];
    if (last && clicks.length >= 2 && distanceBetween(last, point) <= FINISH_REACH) {
      const finished = clicks;
      clicks = [];
      return finished;
    }
    clicks.push(point);
    return null;
  };

  /** The path the ghost shows: the drag, else the click points up to the pointer. */
  const getPreview = (hover: RampPoint | null) => {
    if (drag && pathLength(drag) >= DRAG_LENGTH) return layDrag(drag);
    if (clicks.length === 0) return null;
    return hover ? [...clicks, hover] : clicks;
  };

  /** Drops the click points and any drag; whether there was a path in progress (Esc consumed). */
  const cancel = () => {
    const pending = clicks.length > 0 || drag !== null;
    clicks = [];
    drag = null;
    return pending;
  };

  return { add, cancel, getPreview, release };
};
