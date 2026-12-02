import { describe, expect, it } from "vitest";

import { createFormationParams, type FormationKind } from "../src/shared/world/rock-formations";
import { TERRACE_INSET } from "../src/render-common/formations/column-recipe";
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

  it("gives a wide mushroom cap a thick caprock rim and leaves a default hoodoo's cap as it was", () => {
    const params = { ...createFormationParams("hoodoo", 0, 0, 4101), baseRadius: 3.5, capRadius: 7.5, height: 11,
      middleRadius: 4 };
    const solid = createFormationSolid(params, flatGround);
    /** Solid height of the cap at a radius toward +x (count of 0.1 steps inside the rock above the neck's top). */
    const solidSpan = (radius: number) => {
      let inside = 0;
      for (let y = solid.foot + 6; y < solid.top + 1; y += 0.1) if (solid.sdf(radius, y, 0.2) < 0) inside++;
      return inside / 10;
    };
    expect(solidSpan(params.capRadius - 1.5)).toBeGreaterThan(1.8);
    const plain = createFormationSolid(createFormationParams("hoodoo", 0, 0, 4101), flatGround);
    expect(plain.sdf(0, plain.top - 0.5, 0)).toBeLessThan(0);
  });

  it("caps a pillar whose crown overhangs its neck with solid caprock, never a thin funnel", () => {
    const params = { ...createFormationParams("pillar", 0, 0, 4101), baseRadius: 3.5, crownRadius: 7.5, leanX: 0,
      leanZ: 0, middleRadius: 2.8, satellites: 0, terraces: [] };
    const solid = createFormationSolid(params, flatGround);
    /** Mean solid height of the cap at a radius over eight directions (0.1 steps above 60 % of the height). */
    const solidSpan = (radius: number) => {
      let inside = 0;
      for (let turn = 0; turn < 8; turn++) {
        const x = Math.cos(turn * Math.PI / 4) * radius, z = Math.sin(turn * Math.PI / 4) * radius;
        for (let y = solid.foot + params.height * 0.6; y < solid.top + 1; y += 0.1) {
          if (solid.sdf(x, y, z) < 0) inside++;
        }
      }
      return inside / 80;
    };
    // a domed underside: a thin rim (0.6-0.9 authored, lumps and drips around it), thicker toward the neck
    const rim = solidSpan(params.crownRadius - 0.6);
    expect(rim).toBeGreaterThan(0.45);
    expect(rim).toBeLessThan(1.3);
    expect(solidSpan(params.crownRadius - 2.5)).toBeGreaterThan(rim + 0.3);
    expect(solidSpan(params.middleRadius + 0.6)).toBeGreaterThan(1.5);
    // the neck below the cap keeps its own radius: open air just outside it
    expect(solid.sdf(params.middleRadius + 1.2, solid.foot + params.height * 0.5, 0)).toBeGreaterThan(0);
  });

  it("makes a bare-tip pillar (crown 0-1) a slim needle, not a cone over the saved base", () => {
    for (const crownRadius of [0, 1]) {
      const params = { ...createFormationParams("pillar", 0, 0, 4101), baseRadius: 3.5, crownRadius, leanX: 0,
        leanZ: 0, middleRadius: 2.8, satellites: 0, terraces: [] };
      const solid = createFormationSolid(params, flatGround);
      const base = Math.max(0.9, crownRadius + 0.8);
      expect(solid.sdf(0, solid.foot + 1.5, 0)).toBeLessThan(0);
      // open air well inside the saved 3.5 base, at the foot and at half height
      expect(solid.sdf(base + 0.9, solid.foot + 1.5, 0)).toBeGreaterThan(0);
      expect(solid.sdf(0, solid.foot + 1.5, base + 0.9)).toBeGreaterThan(0);
      expect(solid.sdf(base + 0.3, solid.foot + params.height * 0.5, 0)).toBeGreaterThan(0);
    }
  });

  it("lays crown cover only on ledges wide enough for it", () => {
    const terrace = (reach: number, width: number) => ({ angle: 0, heightShare: 0.5, reach, width });
    for (const [reach, width, covered] of [[1, 0.6, false], [1.55, 1.7, false], [2.2, 1.5, true]] as const) {
      const params = {
        ...createFormationParams("pillar", 0, 0, 4101), satellites: 0, terraces: [terrace(reach, width)]
      };
      const solid = createFormationSolid(params, flatGround);
      const top = solid.foot + params.height * 0.5;
      const x = params.middleRadius - TERRACE_INSET + reach * 0.5;
      expect(solid.coverAt(x, top, 0, 1) > 0.5, `${reach} x ${width}`).toBe(covered);
    }
  });

  it("is deterministic per seed and differs between seeds", () => {
    const a = createFormationSolid(createFormationParams("pillar", 0, 0, 7), flatGround);
    const b = createFormationSolid(createFormationParams("pillar", 0, 0, 7), flatGround);
    const c = createFormationSolid(createFormationParams("pillar", 0, 0, 8), flatGround);
    const probe = [1.9, 5.3, 0.4] as const;
    expect(a.sdf(...probe)).toBe(b.sdf(...probe));
    expect(a.sdf(...probe)).not.toBe(c.sdf(...probe));
  });

  it("carves the cuts out of the rock (a niche at the foot)", () => {
    const params = createFormationParams("pillar", 0, 0, 4101);
    const solid = createFormationSolid(params, flatGround);
    const probe = [params.baseRadius - 0.6, solid.foot + 1.2, 0] as const;
    expect(solid.sdf(...probe)).toBeLessThan(0);
    const cut = { dx: params.baseRadius, dy: 1.2, dz: 0, radius: 1.4, shape: "sphere" as const };
    const carved = createFormationSolid({ ...params, cuts: [cut] },
      flatGround);
    expect(carved.sdf(...probe)).toBeGreaterThan(0);
  });
});
