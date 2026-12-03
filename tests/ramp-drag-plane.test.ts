import { describe, expect, it } from "vitest";

import { layDragOnRampPlane, type ProjectPoint } from "../src/app/map-editor/ramp-drag-plane";

/** An isometric-like orthographic camera (screen y grows downward with height falling). */
const project: ProjectPoint = (x, y, z) => ({ x: x - z, y: (x + z) / 2 - y });

/** A top at height 5 west of x = 10, a wall cell column at 10..11, ground at height 2 east of it. */
const TOP = 5, FOOT = 2, LIP = 10;
const ground = {
  heightAt: (x: number) => (x < LIP ? TOP : FOOT),
  isWall: (x: number) => x >= LIP && x < LIP + 1
};

/** Where a screen point picks the ground: the top or the foot where it lands on them, else the wall's face. */
const pick = (screenX: number, screenY: number) => {
  for (const height of [TOP, FOOT]) {
    // x - z = screenX and (x + z) / 2 - height = screenY
    const sum = 2 * (screenY + height), x = (sum + screenX) / 2, z = (sum - screenX) / 2;
    if ((height === TOP) === (x < LIP)) return { x, z };
  }
  return { x: LIP + 0.5, z: LIP + 0.5 - screenX };
};

describe("ramp drag plane", () => {
  it("lays a straight screen drag across a wall as a straight ramp", () => {
    const from = project(5, TOP, 5), to = project(16, FOOT, 5);
    const picks = Array.from({ length: 23 }, (_, index) => {
      const share = index / 22;
      return pick(from.x + (to.x - from.x) * share, from.y + (to.y - from.y) * share);
    });
    // the raw picks jog sideways where the drag leaves the top for the foot
    expect(Math.max(...picks.map(point => Math.abs(point.z - 5)))).toBeGreaterThan(1);
    const laid = layDragOnRampPlane(picks, ground, project);
    for (const point of laid) expect(point.z).toBeCloseTo(5, 5);
    expect(laid[0]).toMatchObject({ x: 5, z: 5 });
    expect(laid[laid.length - 1]!.x).toBeCloseTo(16, 5);
  });

  it("keeps a two-point drag as it is", () => {
    const points = [{ x: 1, z: 1 }, { x: 4, z: 1 }];
    expect(layDragOnRampPlane(points, ground, project)).toEqual(points);
  });
});
