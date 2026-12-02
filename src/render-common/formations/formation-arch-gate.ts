import type { FormationParams, GateCut } from "../../shared/world/rock-formations";
import type { GroundHeight } from "./column-recipe";
import { clamp, createRandom, smoothstep, valueNoise2 } from "./sdf-math";

/**
 * The arch gate (owner 2026-12-02): an opening cut through the arch's rock mass, its clear height authored apart
 * from the arch's height. Vertical jambs carry a rounded head (half an ellipse) whose apex leans a little to one
 * side and whose soffit is lumpy above the walking band, so the opening reads as weathered, not drawn with a compass.
 */

/**
 * The walking band the opening always keeps clear: `ceiling` units high (the footprint's top probe is 2.4) for
 * `band` units either side of the passage's centre line.
 */
const WALK = { band: 0.75, ceiling: 2.45 } as const;
/** Least rise of the head (units): even the lowest gate keeps a rounded top. */
const MIN_RISE = 0.35;
/** Sideways lean of the apex, as a share of the half width. */
const APEX_LEAN = 0.12;
/**
 * Roughness of the opening: `fine` only widens it (the walking band stays clear), `lumps` hang into it from the
 * soffit above the walking band (a natural, uneven underside).
 */
const ROUGH = { fine: 0.1, lumps: 0.3 } as const;
/** How far the cutter reaches below the floor (units): no rock skin on uneven ground. */
const FLOOR_DEPTH = 0.6;
/** The floor sits this far under the ground (units): no rock film on the passage floor. */
const FLOOR_DROP = 0.05;
/** A carved gate's roundness and its reach either side of its point (through any formation, units). */
const CARVED_GATE = { reach: 30, roundness: 0.75 } as const;

export interface GateOptions {
  cx: number;
  cz: number;
  /** The gate's floor under (x, z): the ground, so the passage stays walkable on sloping land. */
  floor: GroundHeight;
  /** Half length of the cut along the passage (through the whole mass). */
  halfLength: number;
  halfWidth: number;
  /** Clear height of the apex above the floor. */
  height: number;
  /** Share of the height the rounded head takes (0 flat .. 1 curved down to the floor). */
  roundness: number;
  seed: number;
  ux: number;
  uz: number;
}

type GateShape = Pick<GateOptions, "halfWidth" | "height" | "roundness">;

/**
 * Rise of the gate's rounded head (units): the authored share of the height, lowered only where a low, narrow gate
 * would otherwise dip under the walking ceiling inside the walking band (the apex lean widens that band).
 */
export const getGateRise = (gate: GateShape, lean: number) => {
  const band = Math.min(WALK.band + Math.abs(lean), gate.halfWidth * 0.95);
  const drop = 1 - Math.sqrt(1 - (band / gate.halfWidth) ** 2);
  const walkable = (gate.height - WALK.ceiling) / drop;
  return clamp(Math.min(gate.roundness * gate.height, walkable), MIN_RISE, gate.height);
};

/** The seeded sideways lean of a gate's apex (units). */
const getApexLean = (gate: GateOptions) => (createRandom(gate.seed)() - 0.5) * 2 * APEX_LEAN * gate.halfWidth;

/** SDF of the gate opening (negative inside the opening). */
export const createGateCutter = (gate: GateOptions) => {
  const lean = getApexLean(gate);
  const rise = getGateRise(gate, lean);
  const spring = gate.height - rise;
  const scale = Math.min(gate.halfWidth, rise);
  return (x: number, y: number, z: number): number => {
    const ox = x - gate.cx, oz = z - gate.cz;
    const along = ox * gate.ux + oz * gate.uz;
    const across = -ox * gate.uz + oz * gate.ux;
    const above = y - gate.floor(x, z) - FLOOR_DROP;
    const headY = (above - spring) / rise;
    // sheared head: the jambs meet it at the spring, the apex leans by `lean`
    const sheared = across - lean * clamp(headY, 0, 1);
    const head = Math.max((Math.hypot(sheared / gate.halfWidth, headY) - 1) * scale, -above - FLOOR_DEPTH);
    const jambs = Math.max(Math.abs(across) - gate.halfWidth, -above - FLOOR_DEPTH, above - spring);
    const fine = ROUGH.fine * valueNoise2(along * 0.8 + gate.seed, above * 0.8 + across * 0.3, gate.seed);
    const lumps = ROUGH.lumps * valueNoise2(across * 0.45, along * 0.4, gate.seed + 5) *
      smoothstep(WALK.ceiling + 0.1, WALK.ceiling + 0.6, above);
    return Math.max(Math.min(head, jambs) - fine + lumps, Math.abs(along) - gate.halfLength);
  };
};

/**
 * A carve brush gate (owner 2026-12-02): the arch's gate cutter through a formation, its floor on the ground at the
 * cut point and running both ways along the cut's angle.
 */
export const createCarvedGate = (params: FormationParams, cut: GateCut, ground: GroundHeight, seed: number) =>
  createGateCutter({
    cx: params.x + cut.dx, cz: params.z + cut.dz, floor: ground, halfLength: CARVED_GATE.reach,
    halfWidth: cut.width / 2, height: cut.height, roundness: CARVED_GATE.roundness, seed,
    ux: Math.cos(cut.angle), uz: Math.sin(cut.angle)
  });
