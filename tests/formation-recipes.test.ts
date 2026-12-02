import { describe, expect, it } from "vitest";

import { createFormationParams, type FormationKind } from "../src/render-common/formations/formation-params";
import { createFormationSolid } from "../src/render-common/formations/formation-recipes";
import { meshSignedDistance } from "../src/render-common/formations/sdf-mesher";

const flatGround = () => 2;
const KINDS: readonly FormationKind[] = ["arch", "butte", "crag", "hoodoo", "pillar"];

describe("formation recipes", () => {
  it.each(KINDS)("builds a closed %s sealed into the ground", (kind) => {
    const solid = createFormationSolid(createFormationParams(kind, 0, 0, 4101), flatGround);
    expect(solid.sdf(0, solid.foot + 1, 0) < 0 || kind === "arch").toBe(true);
    expect(solid.sdf(0, solid.top + 3, 0)).toBeGreaterThan(0);
    const started = performance.now();
    const mesh = meshSignedDistance(solid.sdf, solid.bounds, 0.25, { sharpen: kind !== "butte" });
    const milliseconds = performance.now() - started;
    expect(mesh.index.length / 3).toBeGreaterThan(2000);
    const edges = new Map<string, number>();
    for (let t = 0; t < mesh.index.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const key = `${mesh.index[t + e]}:${mesh.index[t + (e + 1) % 3]}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    }
    let open = 0, shared = 0;
    for (const [key, count] of edges) {
      const [a, b] = key.split(":");
      if (!edges.has(`${b}:${a}`)) open++;
      if (count > 1) shared++;
    }
    // watertight (no hole edges); surface nets may join two close sheets in one cell (rare, harmless)
    expect(open).toBe(0);
    expect(shared / edges.size).toBeLessThan(0.01);
    console.info(`${kind}: ${mesh.index.length / 3} triangles, ${milliseconds.toFixed(0)} ms, shared ${shared}`);
  });

  it("keeps the arch passage open at walking height", () => {
    const params = createFormationParams("arch", 0, 0, 9001);
    const solid = createFormationSolid(params, flatGround);
    for (const y of [solid.foot + 0.3, solid.foot + 1.5, solid.foot + 2.4]) {
      expect(solid.sdf(0, y, 0)).toBeGreaterThan(0);
    }
    expect(solid.sdf(0, solid.foot + params.height - 1, 0)).toBeLessThan(0);
  });

  it("is deterministic per seed and differs between seeds", () => {
    const a = createFormationSolid(createFormationParams("pillar", 0, 0, 7), flatGround);
    const b = createFormationSolid(createFormationParams("pillar", 0, 0, 7), flatGround);
    const c = createFormationSolid(createFormationParams("pillar", 0, 0, 8), flatGround);
    const probe = [1.9, 5.3, 0.4] as const;
    expect(a.sdf(...probe)).toBe(b.sdf(...probe));
    expect(a.sdf(...probe)).not.toBe(c.sdf(...probe));
  });
});
