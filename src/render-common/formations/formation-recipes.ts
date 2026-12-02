import type { FormationKind, FormationParams } from "../../shared/world/rock-formations";
import {
  createColumn, insideBounds, padBounds, type ColumnSettings, type FormationSolid, type GroundHeight
} from "./column-recipe";
import { createArch } from "./formation-arch";
import { createHoodoo } from "./formation-hoodoo";
import type { ShelfOptions } from "./rock-features";
import type { SignedDistance } from "./sdf-field";
import { clamp, createRandom, smoothMax, smoothMin, smoothstep, valueNoise2 } from "./sdf-math";

/**
 * Formation kinds built on the shared column recipe (plan v2, section 4.1). Shapes follow the owner-approved
 * prototype (2026-12-01): pillar cluster with terrace, hoodoo with a gradual cap, layered butte with dipping
 * uneven beds, split crag, arch gate through a pillar pair.
 */

/** The carve brush cuts as subtractive spheres (empty space is negative), placed relative to the foot. */
export const carveCutters = (params: FormationParams, ground: GroundHeight): SignedDistance[] => {
  const foot = ground(params.x, params.z);
  return params.cuts.map((cut) => (x: number, y: number, z: number) =>
    Math.hypot(x - params.x - cut.dx, y - foot - cut.dy, z - params.z - cut.dz) - cut.radius);
};

const columnSettings = (params: FormationParams, ground: GroundHeight): ColumnSettings => ({
  angular: params.angular, baseRadius: params.baseRadius, bevel: 0.4,
  blocks: { bedMax: 2.4, bedMin: 1.1, setback: 0.2, spacing: 1.35 }, centerX: params.x, centerZ: params.z,
  crownRadius: params.crownRadius, cutters: carveCutters(params, ground), faceCount: params.faceCount,
  facetAmplitude: params.facetAmplitude, flare: 0.4, ground, height: params.height, jointCount: params.jointCount,
  leanX: params.leanX, leanZ: params.leanZ, middleRadius: params.middleRadius, seed: params.seed,
  summit: params.summit, terraces: []
});

const terraceShelves = (params: FormationParams, foot: number): ShelfOptions[] =>
  params.terraces.map((terrace, index) => ({
    ax: params.x + Math.cos(terrace.angle) * (params.middleRadius - 0.35),
    az: params.z + Math.sin(terrace.angle) * (params.middleRadius - 0.35),
    nx: Math.cos(terrace.angle), nz: Math.sin(terrace.angle), reach: terrace.reach, seed: params.seed + index * 7,
    top: foot + params.height * terrace.heightShare, width: terrace.width
  }));

/** Satellite pillars spread around the main body: smaller, irregular tops, merged at the foot. */
const satelliteSolids = (params: FormationParams, ground: GroundHeight): FormationSolid[] => {
  const random = createRandom(params.seed + 101);
  return Array.from({ length: params.satellites }, (_, index) => {
    const angle = random() * Math.PI * 2;
    const radius = params.middleRadius * (0.35 + 0.2 * random());
    const distance = params.baseRadius + radius * 0.6 + random() * 0.6;
    return createColumn({
      ...columnSettings(params, ground), baseRadius: radius * 1.25, bevel: 0.25,
      blocks: { bedMax: 2.4, bedMin: 1.1, setback: 0.2, spacing: 1 },
      centerX: params.x + Math.cos(angle) * distance, centerZ: params.z + Math.sin(angle) * distance,
      crownRadius: radius * 0.8, faceCount: 5, flare: 0.3, height: params.height * (0.2 + 0.3 * random()),
      jointCount: 2, leanX: 0, leanZ: 0, middleRadius: radius, seed: params.seed + (index + 1) * 17,
      summit: "irregular"
    });
  });
};

const pillar = (params: FormationParams, ground: GroundHeight): FormationSolid => {
  const satellites = satelliteSolids(params, ground);
  const foot = ground(params.x, params.z);
  const solid = createColumn({
    ...columnSettings(params, ground),
    extra: (distance, x, y, z) => {
      let union = distance;
      for (const satellite of satellites) {
        // a satellite only matters inside its own bounds (+ blend radius): skip the far ones (meshing time)
        if (!insideBounds(satellite, x, y, z, 0.6)) continue;
        union = smoothMin(union, satellite.sdf(x, y, z), 0.45);
      }
      return union;
    },
    terraces: terraceShelves(params, foot)
  });
  const pad = satellites.length > 0 ? params.middleRadius * 1.6 + 1.6 : 0;
  return { ...solid, bounds: padBounds(solid, pad) };
};

const butte = (params: FormationParams, ground: GroundHeight): FormationSolid => {
  const random = createRandom(params.seed);
  const beds = [0.3 + random() * 0.05, 0.56 + random() * 0.05, 0.8 + random() * 0.04];
  const steps = [0, 0.3, -0.18, 0.08];
  const dipX = (random() - 0.5) * 0.03, dipZ = (random() - 0.5) * 0.03;
  const { baseRadius, crownRadius, middleRadius, seed, x: cx, z: cz } = params;
  return createColumn({
    ...columnSettings(params, ground), bevel: 0.35,
    blocks: { bedMax: 6, bedMin: 5, setback: 0.16, spacing: 1.8 },
    profile: (elevation, x, _y, z) => {
      let radius = elevation <= 0.5
        ? baseRadius + (middleRadius - baseRadius) * smoothstep(0, 0.5, elevation)
        : middleRadius + (crownRadius - middleRadius) * smoothstep(0.5, 1, elevation);
      const bedElevation = elevation + dipX * (x - cx) + dipZ * (z - cz);
      beds.forEach((bed, index) => {
        const gate = smoothstep(0.25, 0.55, valueNoise2(x * 0.35 + index * 4, z * 0.35, seed + index));
        const depth = 0.25 + 0.4 * valueNoise2(x * 0.6 - index * 3, z * 0.6, seed + 20 + index);
        const width = 0.022 + 0.025 * valueNoise2(x * 0.5, z * 0.5 + index * 5, seed + 30 + index);
        radius -= depth * Math.exp(-(((bedElevation - bed + 0.025) / width) ** 2)) * gate;
        radius += smoothstep(bed - 0.02, bed + 0.02, bedElevation) * (steps[index + 1]! - steps[index]!);
      });
      return radius;
    }
  });
};

const crag = (params: FormationParams, ground: GroundHeight): FormationSolid => {
  const solid = createColumn({ ...columnSettings(params, ground), bevel: 0.3,
    blocks: { bedMax: 2.4, bedMin: 1.1, setback: 0.24, spacing: 1.5 } });
  const foot = solid.foot;
  const nx = Math.cos(params.passageAngle + 0.6), nz = Math.sin(params.passageAngle + 0.6);
  const sdf: SignedDistance = (x, y, z) => {
    const elevation = clamp((y - foot) / params.height, 0, 1);
    const plane = (x - params.x) * nx + (z - params.z) * nz + 0.08 * (y - foot);
    const sign = plane >= 0 ? 1 : -1;
    const divide = 0.9 * elevation * elevation * smoothstep(0.25, 0.6, elevation);
    const distance = solid.sdf(x - sign * nx * divide, y, z - sign * nz * divide);
    const width = 0.05 + 0.55 * smoothstep(0.3, 1, elevation) +
      (valueNoise2(y * 0.8, (x - params.x) * 0.4, params.seed) - 0.5) * 0.18;
    const cleft = Math.max(Math.abs(plane) - width, foot + params.height * 0.3 - y);
    return smoothMax(distance, -cleft, 0.18);
  };
  return { ...solid, bounds: padBounds(solid, 1.2), sdf };
};

const arch = (params: FormationParams, ground: GroundHeight): FormationSolid =>
  createArch(params, ground, columnSettings);

const hoodoo = (params: FormationParams, ground: GroundHeight): FormationSolid =>
  createHoodoo(params, ground, columnSettings);

const RECIPES: Readonly<Record<FormationKind, (params: FormationParams, ground: GroundHeight) => FormationSolid>> = {
  arch, butte, crag, hoodoo, pillar
};

export const createFormationSolid = (params: FormationParams, ground: GroundHeight): FormationSolid =>
  RECIPES[params.kind](params, ground);
