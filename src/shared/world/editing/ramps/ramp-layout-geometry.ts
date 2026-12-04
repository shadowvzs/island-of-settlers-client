import type { RampPoint } from "../../ramps";
import { RAMP_LAYOUT } from "./constants";

/** A unit direction on the ground. */
export interface GroundDirection {
  x: number;
  z: number;
}

/** The direction a quarter turn to the left leads (x east, z south: east turns to north). */
export const turnLeft = (direction: GroundDirection): GroundDirection => ({ x: direction.z, z: -direction.x });

const negate = (direction: GroundDirection): GroundDirection => ({ x: -direction.x, z: -direction.z });

/** A centreline built run by run and turn by turn from a start point and heading. */
const createPathBuilder = (start: RampPoint, heading: GroundDirection) => {
  const points: RampPoint[] = [start];
  let position = start, current = heading;

  const run = (length: number) => {
    if (length <= 0) return;
    position = { x: position.x + current.x * length, z: position.z + current.z * length };
    points.push(position);
  };

  /** A circular turn toward `normal` (a unit direction across the heading) by `sweep` radians. */
  const turn = (normal: GroundDirection, radius: number, sweep: number) => {
    const from = position, along = current;
    const steps = Math.max(2, Math.ceil((radius * sweep) / RAMP_LAYOUT.arcStep));
    for (let step = 1; step <= steps; step += 1) {
      const angle = (sweep * step) / steps, side = radius * (1 - Math.cos(angle)), ahead = radius * Math.sin(angle);
      position = { x: from.x + normal.x * side + along.x * ahead, z: from.z + normal.z * side + along.z * ahead };
      points.push(position);
    }
    const cos = Math.cos(sweep), sin = Math.sin(sweep);
    current = { x: along.x * cos + normal.x * sin, z: along.z * cos + normal.z * sin };
  };

  return { points, run, turn };
};

/** What a turned or switchback layout needs: the start, its direction down over the wall and the turn side. */
export interface LayoutFrame {
  /** The way down over the wall (unit). */
  down: GroundDirection;
  /** The side the layout turns to (unit, across `down`). */
  side: GroundDirection;
  start: RampPoint;
}

/** Radius (cells) of a quarter turn's centreline: its inner edge keeps a little room. */
export const getQuarterRadius = (width: number) => width / 2 + 2;

/** Radius (cells) of a switchback hairpin's centreline: its legs lie one width and the retaining wall apart. */
export const getHairpinRadius = (width: number) => (width + RAMP_LAYOUT.legGap) / 2;

/** A straight ramp: one run down over the wall. */
export const layStraight = (start: RampPoint, down: GroundDirection, length: number) =>
  [start, { x: start.x + down.x * length, z: start.z + down.z * length }];

/** A turned ramp: a run over the wall, a level quarter turn, then a run along the wall's foot. */
export const layTurn = (frame: LayoutFrame, width: number, crossing: number, length: number) => {
  const path = createPathBuilder(frame.start, frame.down);
  path.run(crossing);
  path.turn(frame.side, getQuarterRadius(width), Math.PI / 2);
  path.run(length);
  return path.points;
};

/**
 * A switchback: a run over the wall, a level quarter turn, then `legs` legs of `length` along the wall's foot, each
 * hairpin (level, 180 degrees) one leg farther out from the wall.
 */
export const laySwitchback = (frame: LayoutFrame, width: number, crossing: number, legs: number, length: number) => {
  const path = createPathBuilder(frame.start, frame.down);
  path.run(crossing);
  path.turn(frame.side, getQuarterRadius(width), Math.PI / 2);
  path.run(length);
  for (let leg = 1; leg < legs; leg += 1) {
    path.turn(frame.down, getHairpinRadius(width), Math.PI);
    path.run(length);
  }
  return path.points;
};

/** The side a turn mode leads to across the way down. */
export const getTurnSide = (down: GroundDirection, left: boolean) => (left ? turnLeft(down) : negate(turnLeft(down)));
