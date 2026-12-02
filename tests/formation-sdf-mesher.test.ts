import { describe, expect, it } from "vitest";

import type { SignedDistance } from "../src/render-common/formations/sdf-field";
import { meshSignedDistance, type SdfMesh } from "../src/render-common/formations/sdf-mesher";

const sphere: SignedDistance = (x, y, z) => Math.hypot(x, y, z) - 1.5;
const box: SignedDistance = (x, y, z) => {
  const qx = Math.abs(x) - 1, qy = Math.abs(y) - 1, qz = Math.abs(z) - 1;
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
  return outside + Math.min(Math.max(qx, qy, qz), 0);
};
const bounds = { max: [2.2, 2.2, 2.2], min: [-2.2, -2.2, -2.2] } as const;

/** Every undirected edge must be used by exactly two triangles, once in each direction (closed, oriented). */
const expectClosedOrientedMesh = (mesh: SdfMesh) => {
  const directed = new Map<string, number>();
  for (let t = 0; t < mesh.index.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const key = `${mesh.index[t + e]}:${mesh.index[t + (e + 1) % 3]}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  for (const [key, count] of directed) {
    const [a, b] = key.split(":");
    expect(count).toBe(1);
    expect(directed.get(`${b}:${a}`)).toBe(1);
  }
};

/** Triangle winding agrees with the outward surface normal. */
const outwardShare = (mesh: SdfMesh): number => {
  const p = mesh.position;
  let outward = 0;
  for (let t = 0; t < mesh.index.length; t += 3) {
    const [a, b, c] = [mesh.index[t]! * 3, mesh.index[t + 1]! * 3, mesh.index[t + 2]! * 3];
    const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
    const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * mesh.normal[a]! + ny * mesh.normal[a + 1]! + nz * mesh.normal[a + 2]! > 0) outward++;
  }
  return outward / (mesh.index.length / 3);
};

describe("formation SDF mesher", () => {
  it("builds a closed, outward-facing sphere on the surface", () => {
    const mesh = meshSignedDistance(sphere, bounds, 0.2, { sharpen: false });
    expectClosedOrientedMesh(mesh);
    expect(outwardShare(mesh)).toBeGreaterThan(0.99);
    for (let v = 0; v < mesh.position.length; v += 3) {
      const radius = Math.hypot(mesh.position[v]!, mesh.position[v + 1]!, mesh.position[v + 2]!);
      expect(Math.abs(radius - 1.5)).toBeLessThan(0.06);
    }
  });

  it("evaluates the recipe only near the surface", () => {
    const wide = { max: [4, 4, 4], min: [-4, -4, -4] } as const;
    const mesh = meshSignedDistance(sphere, wide, 0.1, { sharpen: false });
    const lattice = 81 ** 3;
    expect(mesh.evaluations).toBeLessThan(lattice * 0.35);
    expectClosedOrientedMesh(mesh);
  });

  it("keeps box corners sharp when sharpening", () => {
    const sharp = meshSignedDistance(box, bounds, 0.25, { sharpen: true });
    const soft = meshSignedDistance(box, bounds, 0.25, { sharpen: false });
    const farthest = (mesh: SdfMesh) => {
      let best = 0;
      for (let v = 0; v < mesh.position.length; v += 3) {
        best = Math.max(best, Math.hypot(mesh.position[v]!, mesh.position[v + 1]!, mesh.position[v + 2]!));
      }
      return best;
    };
    expectClosedOrientedMesh(sharp);
    expect(farthest(sharp)).toBeGreaterThan(Math.sqrt(3) * 0.97);
    expect(farthest(sharp)).toBeGreaterThan(farthest(soft));
  });

  it("is deterministic", () => {
    const a = meshSignedDistance(box, bounds, 0.25, { sharpen: true });
    const b = meshSignedDistance(box, bounds, 0.25, { sharpen: true });
    expect(a.position).toEqual(b.position);
    expect(a.index).toEqual(b.index);
  });
});
