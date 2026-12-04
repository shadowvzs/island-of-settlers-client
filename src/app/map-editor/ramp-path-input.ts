import type { RampPoint } from "../../shared/world/ramps";

/** Drag length (cells) from which a press draws a freehand path rather than placing a click point. */
const DRAG_LENGTH = 1;
/** Distance (cells) of a click from the last click point that finishes a clicked path. */
const FINISH_REACH = 0.8;

const distanceBetween = (first: RampPoint, second: RampPoint) => Math.hypot(second.x - first.x, second.z - first.z);

const pathLength = (points: readonly RampPoint[]) =>
  points.reduce((length, point, index) => (index === 0 ? 0 : length + distanceBetween(points[index - 1]!, point)), 0);

/** The ramp path input's options: how a drag becomes a path, and whether two points (start, aim) finish it. */
export interface RampPathInputOptions {
  /** Whether the path is a smart layout's start and aim (owner Q21) rather than a freehand path. */
  isTwoPoint?: () => boolean;
  /** Turns a freehand drag's raw picks into its path (ramp-drag-plane.ts). */
  layDrag?: (points: readonly RampPoint[]) => RampPoint[];
}

/** A drag's start and end (a smart layout's start and aim). */
const toEnds = (points: readonly RampPoint[]) => [points[0]!, points[points.length - 1]!];

/**
 * The ramp tool's path input (plan 3.2; touch: tap points): a press and drag draws a freehand path, finished on
 * release; short presses place click points, and a click on the last point again finishes them. For a smart
 * layout the drag's ends, or two clicks, are the start and the aim.
 */
export const createRampPathInput = ({
  isTwoPoint = () => false, layDrag = points => [...points]
}: RampPathInputOptions = {}) => {
  let clicks: RampPoint[] = [];
  let drag: RampPoint[] | null = null;

  const toDragPath = (points: readonly RampPoint[]) => (isTwoPoint() ? toEnds(points) : layDrag(points));

  /** Whether a click finishes the click points: the aim of a layout, or the last freehand point again. */
  const isFinishingClick = (point: RampPoint) => {
    const last = clicks[clicks.length - 1];
    if (isTwoPoint()) return clicks.length === 1;
    return last !== undefined && clicks.length >= 2 && distanceBetween(last, point) <= FINISH_REACH;
  };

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
      return toDragPath(pressed);
    }
    const point = pressed[0]!;
    if (isFinishingClick(point)) {
      const finished = isTwoPoint() ? [clicks[0]!, point] : clicks;
      clicks = [];
      return finished;
    }
    clicks.push(point);
    return null;
  };

  /** The path the ghost shows: the drag, else the click points up to the pointer. */
  const getPreview = (hover: RampPoint | null) => {
    if (drag && pathLength(drag) >= DRAG_LENGTH) return toDragPath(drag);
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
