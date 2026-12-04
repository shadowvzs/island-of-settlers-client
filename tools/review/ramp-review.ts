import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, ConsoleMessage, Page } from "playwright-core";

import { ADAPTIVE_PERFORMANCE_KEY } from "../../src/app/render-budget/constants";
import { launchBrowser, startDevServer } from "../bench/browser";
import { openFixturePage, writeFlatIslandGame } from "../bench/flat-island-fixture";
import { HIDE_UI, patchReviewRoutes, pinScene } from "../bench/frozen-frame-review";
import { CAPTURES, PARITY_VIEWPORT, settleFrame } from "../bench/parity-helpers";
import { dumpWorld } from "./world-dump";

/**
 * Review of the editor's Ramp tool (terrain tiers plan v2, A2): on a generated seed island, a +1 and a +3 Sheer
 * plateau painted through the Cliff brush, each with a ramp dragged through the Ramp tool from its top down to the
 * meadow; a road laid up the +3 ramp and a soldier walking up it (live frames), then High and Minimal frozen captures
 * at gameplay distance, close up and oblique, and the editor's heat map ghost. One browser at a time. Run from
 * island-of-settlers-client:
 *
 *   OUTPUT_DIR=<dir> [RAMP_QUALITIES=high,minimal] [RAMP_DUMP=1] npx tsx tools/review/ramp-review.ts
 *
 * RAMP_DUMP writes each quality's world with both ramps (<quality>-world.json: tools/review/world-dump.ts; the
 * layout set's as <quality>-layout-world.json).
 * RAMP_SET=layout instead lays smart layout ramps (owner Q21) on a flat island: a straight width-6 ramp, an Auto
 * width-24 ramp, a width-6 left turn and a width-24 switchback down a 10- and a 16-level cliff, each from a press on the lip dragged the way down; overview, gameplay, close and corner captures
 * (RAMP_ONLY=<names> picks spots, e.g. switchback-w24).
 */
const OUT = resolve(process.env.OUTPUT_DIR ?? join(CAPTURES, "ramps"));
const QUALITIES = (process.env.RAMP_QUALITIES ?? "high,minimal").split(",");
const LAYOUT_SET = process.env.RAMP_SET === "layout";

/** A plateau with one ramp: the path's points are offsets (cells) from the spot, from the top down to the meadow. */
interface Spot {
  levels: number;
  /** The Surface tile field's choice (its label); unset keeps the default. */
  tile?: string;
  name: string;
  path: readonly (readonly [number, number])[];
  radius: number;
}

/** The +3 ramp bends a little on its way down (the stored path is smoothed: no kinks). */
const SPOTS: readonly Spot[] = [
  { levels: 1, name: "ramp-1", tile: "Pebble shore", path: [[0, 0], [4, 0.3], [8, 0]], radius: 6 },
  { levels: 3, name: "ramp-3", path: [[0, 0], [5, 0.6], [10, 2], [17, 2.5]], radius: 7 }
];
const SPOT_ROOM = 14;
const GRASS = 0;
const VIEWS = [["gameplay", 0.8, 0, 0], ["close", 1.35, 0, 0], ["oblique", 1.35, 0.9, 0.35]] as const;
/** Close views of the ramp's upper corners (where the wall ends beside it): the game camera and an oblique. */
const CORNER_VIEWS = [["corner", 2.6, 0, 0], ["corner-oblique", 2.6, 0.9, 0.35]] as const;
/** The upper corners' offsets (cells) across the ramp from its top end at the lip. */
const CORNER_SIDES = [["left", -3], ["right", 3]] as const;

/** Open, level meadows near the island centre, away from the settlement, the given distance apart. */
const findSpots = (page: Page, count: number) => page.evaluate(({ room, total }) => {
  const world = (globalThis as any).__atmosphereLiveDebug.world;
  const buildings: { x: number; z: number }[] = (globalThis as any).__settlement?.simulation.buildings() ?? [];
  const height = (x: number, z: number) => world.heights[z * (world.cellsX + 1) + x];
  const isOpen = (x: number, z: number) => {
    for (let dz = -7; dz <= 7; dz++) for (let dx = -8; dx <= 22; dx++) {
      const blocking = world.blocking[(z + dz) * world.cellsX + x + dx];
      if (blocking === 1 || blocking === 2 || Math.abs(height(x + dx, z + dz) - height(x, z)) > 1.5) return false;
    }
    return buildings.every(building => Math.hypot(building.x - x, building.z - z) > 12);
  };
  const centre = [world.cellsX / 2, world.cellsZ / 2] as const, found: [number, number][] = [];
  for (let z = 12; z < world.cellsZ - 12; z += 2) for (let x = 12; x < world.cellsX - 28; x += 2) {
    if (isOpen(x, z)) found.push([x, z]);
  }
  const fromCentre = (spot: [number, number]) => Math.hypot(spot[0] - centre[0], spot[1] - centre[1]);
  found.sort((a, b) => fromCentre(a) - fromCentre(b));
  const chosen: [number, number][] = [];
  for (const spot of found) {
    if (chosen.every(other => Math.hypot(other[0] - spot[0], other[1] - spot[1]) > room)) chosen.push(spot);
    if (chosen.length === total) return chosen;
  }
  throw new Error(`only ${chosen.length} open spots for ramps`);
}, { room: SPOT_ROOM * 2, total: count });

const openIsland = async (page: Page, url: string, quality: string, view = "") => {
  await page.goto(`${url}?quality=${quality}&cache=0&skipLogin=1&seed=123&size=128&reveal=1&renderer=webgl${view}`);
  await page.waitForFunction(() => (globalThis as any).__islandReady === true, null, { timeout: 300_000 });
  await page.locator("#loading-screen").waitFor({ state: "detached", timeout: 300_000 });
};

const waitForTerrain = async (page: Page, label: string) => {
  await page.waitForTimeout(800);
  await page.waitForFunction(() => (window as any).__terrainStats?.busy === false, null, { timeout: 120_000 });
  const error = await page.evaluate(() => (window as any).__terrainStats?.error as string | undefined);
  if (error) throw new Error(`${label}: map rebuild failed: ${error}`);
};

const openEditor = async (page: Page) => {
  await page.evaluate(() => {
    (window as any).__settlement.simulation.canEditStorageTerrain = () => true;
    (window as any).__settlement.mapEditor.setEnabled(true);
  });
  await page.waitForTimeout(3000);
};

const projectGround = (page: Page, x: number, z: number): Promise<{ x: number; y: number }> =>
  page.evaluate(([px, pz]) => (window as any).__worker.projectGround(px, pz), [x, z]);

const toPanKey = (dx: number, dy: number) => {
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "ArrowRight" : "ArrowLeft";
  return dy > 0 ? "ArrowDown" : "ArrowUp";
};

/** Pans the live camera until the ground point sits right of the editor panel. */
const centreOn = async (page: Page, x: number, z: number) => {
  const target = { x: PARITY_VIEWPORT.width * 0.62, y: PARITY_VIEWPORT.height * 0.5 };
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let attempt = 0; attempt < 12; attempt++) {
    const point = await projectGround(page, x, z);
    const dx = point.x - target.x, dy = point.y - target.y;
    if (Math.abs(dx) < 60 && Math.abs(dy) < 60) return;
    const key = toPanKey(dx, dy);
    await page.keyboard.down(key);
    await page.waitForTimeout(Math.min(900, (Math.max(Math.abs(dx), Math.abs(dy)) / 900) * 1000));
    await page.keyboard.up(key);
    await page.waitForTimeout(300);
  }
  throw new Error(`could not centre the camera on ${x}, ${z}`);
};

/** A mouse drag through screen points. */
const dragOnScreen = async (page: Page, screen: readonly { x: number; y: number }[]) => {
  await page.mouse.move(screen[0]!.x, screen[0]!.y);
  await page.mouse.down();
  for (const point of screen.slice(1)) await page.mouse.move(point.x, point.y, { steps: 12 });
  await page.mouse.up();
};

/**
 * The screen point (fractional pixels) whose ground pick lands on the world point: the projection refined by a few
 * Newton steps on the live pick, so a stroke lands on the same cells whatever the camera's pan (deterministic runs).
 */
const aimGround = (page: Page, x: number, z: number): Promise<{ x: number; y: number }> =>
  page.evaluate(({ gx, gz }) => {
    const worker = (window as any).__worker;
    const pick = (sx: number, sy: number) => worker.pickGround(sx, sy) as { x: number; z: number } | null;
    let screen = worker.projectGround(gx, gz) as { x: number; y: number };
    for (let step = 0; step < 4; step += 1) {
      const hit = pick(screen.x, screen.y), right = pick(screen.x + 1, screen.y), down = pick(screen.x, screen.y + 1);
      if (!hit || !right || !down) break;
      const ax = right.x - hit.x, az = right.z - hit.z, bx = down.x - hit.x, bz = down.z - hit.z;
      const determinant = ax * bz - bx * az, ex = gx - hit.x, ez = gz - hit.z;
      if (Math.abs(determinant) < 1e-9 || Math.hypot(ex, ez) < 1e-3) break;
      screen = { x: screen.x + (ex * bz - bx * ez) / determinant, y: screen.y + (ax * ez - ex * az) / determinant };
    }
    return screen;
  }, { gx: x, gz: z });

/** A mouse drag through ground points (the Flatten brush's rows, the Cliff brush's dabs), aimed exactly. */
const dragThrough = async (page: Page, points: readonly { x: number; z: number }[]) => {
  const screen: { x: number; y: number }[] = [];
  for (const point of points) screen.push(await aimGround(page, point.x, point.z));
  await dragOnScreen(page, screen);
};

/**
 * A ramp drag as a player draws it: through the path's points on the ramp's own plane (the height running evenly
 * along the path from its top's ground to its foot's), so a straight path is a straight line on screen, not a line
 * that jogs up the wall where it crosses the lip.
 */
const dragRampPath = async (page: Page, points: readonly { x: number; z: number }[]) =>
  dragOnScreen(page, await page.evaluate(async path => {
    const world = (globalThis as any).__atmosphereLiveDebug.world;
    const { sampleSmooth } = await import(/* @vite-ignore */ String("/src/shared/world/grid-geometry.ts"));
    const top = sampleSmooth(world, world.heights, path[0]!.x, path[0]!.z);
    const foot = sampleSmooth(world, world.heights, path.at(-1)!.x, path.at(-1)!.z);
    let reached = 0;
    const along = path.map((point, index) =>
      (reached += index === 0 ? 0 : Math.hypot(point.x - path[index - 1]!.x, point.z - path[index - 1]!.z)));
    return path.map((point, index) => (window as any).__worker.projectPoint(point.x,
      top + (foot - top) * along[index]! / reached, point.z));
  }, points));

/**
 * Levels the meadow (the plateau and its ramp run) with the editor's Flatten brush at the spot's height, in two
 * halves (one view cannot show the whole run right of the panel).
 */
const flattenSpot = async (page: Page, x: number, z: number) => {
  const height = await page.evaluate(({ px, pz }) => {
    const world = (globalThis as any).__atmosphereLiveDebug.world;
    return world.heights[pz * (world.cellsX + 1) + px] - world.seaLevel;
  }, { px: x, pz: z });
  const panel = page.locator(".map-editor");
  await page.getByRole("tab", { name: "Relief and water", exact: true }).click();
  await panel.getByRole("button", { name: /^Flatten to target height/ }).click();
  await panel.getByRole("spinbutton", { name: "Target height above sea" }).fill(height.toFixed(2));
  for (const [from, to] of [[-11, 7], [5, 24]] as const) {
    await centreOn(page, x + (from + to) / 2, z);
    for (let dz = -11; dz <= 11; dz += 1.5) {
      await dragThrough(page, [{ x: x + from, z: z + dz }, { x: x + to, z: z + dz }]);
    }
    await waitForTerrain(page, "flatten");
  }
};

/** Paints grass over the spot and its ramp run (review set-up, as the editor's tile paint does). */
const paintGrass = (page: Page, x: number, z: number) => page.evaluate(({ cx, cz, material }) => {
  const debug = (globalThis as any).__atmosphereLiveDebug, world = debug.world;
  const stride = world.cellsX + 1, materials = world.splat.length / (stride * (world.cellsZ + 1));
  const chunks = new Map<string, { chunkX: number; chunkZ: number }>();
  for (let vz = cz - 10; vz <= cz + 10; vz++) for (let vx = cx - 10; vx <= cx + 24; vx++) {
    const vertex = vz * stride + vx;
    for (let channel = 0; channel < materials; channel++) world.splat[vertex * materials + channel] = 0;
    world.splat[vertex * materials + material] = 255;
    chunks.set(`${vx >> 5},${vz >> 5}`, { chunkX: vx >> 5, chunkZ: vz >> 5 });
  }
  debug.api.mapEdit.refreshChunks([...chunks.values()], false);
}, { cx: x, cz: z, material: GRASS });

/** The editor's last hint line (a refusal or a done notice). */
const readHint = (page: Page) =>
  page.locator(".map-editor").evaluate(element => (element as HTMLElement).innerText.split("\n").at(-1));

/** Sheer dabs of the Cliff brush (a press and release at the spot), at most 8 levels each. */
const paintPlateau = async (page: Page, spot: Pick<Spot, "levels" | "name" | "radius">, x: number, z: number) => {
  const panel = page.locator(".map-editor");
  await page.getByRole("tab", { name: "Cliffs, rock formations and rock materials", exact: true }).click();
  const sheer = panel.getByRole("button", { name: /^Sheer:/ });
  if (await sheer.getAttribute("aria-pressed") !== "true") await sheer.click();
  await panel.getByRole("combobox", { name: "Wall style" }).selectOption("cliff");
  await panel.getByRole("spinbutton", { name: "Edge roughness (%)" }).fill("30");
  await panel.getByRole("spinbutton", { name: "Size", exact: true }).fill(String(spot.radius));
  for (let left = spot.levels; left > 0; left -= 8) {
    await panel.getByRole("spinbutton", { name: "Sheer level step (−8 … +8)" }).fill(String(Math.min(8, left)));
    await dragThrough(page, [{ x, z }, { x: x + 0.05, z }]);
    await waitForTerrain(page, spot.name);
    if (LAYOUT_SET) console.log(`${spot.name} +${Math.min(8, left)}: ${await readHint(page)}`);
  }
  await sheer.click();
};

/** Drags the spot's ramp path with the Ramp tool (it starts 3 cells inside the lip); returns the ramp count. */
const drawRamp = async (page: Page, spot: Spot, x: number, z: number) => {
  const panel = page.locator(".map-editor");
  await panel.getByRole("button", { name: /^Lay a ramp/ }).click();
  await panel.getByRole("combobox", { name: "Ramp layout" }).selectOption({ label: "Freehand" });
  await panel.getByRole("spinbutton", { name: "Width (6–24 cells)" }).fill("6");
  await panel.getByRole("combobox", { name: "Surface tile" }).selectOption({ label: spot.tile ?? "Dirt" });
  await dragRampPath(page, spot.path.map(([dx, dz]) => ({ x: x + spot.radius + dx - 3, z: z + dz })));
  await waitForTerrain(page, `${spot.name} ramp`);
  if (process.env.RAMP_DEBUG) {
    console.log(await describeRamp(page, spot, x, z));
    console.log(await page.evaluate(() => JSON.stringify({
      hint: (document.querySelector(".map-editor") as HTMLElement).innerText.split("\n").at(-1),
      ramps: (globalThis as any).__atmosphereLiveDebug.world.ramps
    })));
  }
  return page.evaluate(() => (globalThis as any).__atmosphereLiveDebug.world.ramps?.length ?? 0);
};

/** RAMP_DEBUG: the drawn path's check on the live world (refusal, drop, steepest surface cells with corners). */
const describeRamp = (page: Page, spot: Spot, x: number, z: number) => page.evaluate(async ({ path }) => {
  const world = (globalThis as any).__atmosphereLiveDebug.world;
  const { checkRampChange } = await import(/* @vite-ignore */ String("/src/shared/world/editing/ramps/ramp-sculpt.ts"));
  const debugWorker = (window as any).__worker;
  const picked = path.map(point => {
    const screen = debugWorker.projectGround(point.x, point.z), hit = debugWorker.pickGround(screen.x, screen.y);
    return hit ? { x: +hit.x.toFixed(2), z: +hit.z.toFixed(2) } : null;
  });
  const ramps = world.ramps ?? [], ramp = { id: 99, landing: 1, path, profile: "eased", tile: 3, width: 6 };
  const { plan, refusal } = checkRampChange(world, ramps, [...ramps, ramp]);
  const shape = plan.shapes.get(99), { region, stride } = plan.window;
  const steep = [...(shape?.rises ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([cell, rise]) => {
    const cx = cell % (stride - 1), cz = Math.floor(cell / (stride - 1)), corner = cz * stride + cx;
    const corners = [corner, corner + 1, corner + stride, corner + stride + 1]
      .map(vertex => (shape.heights.get(vertex) ?? plan.window.heights[vertex]).toFixed(2));
    return `${region.minX + cx},${region.minZ + cz} rise ${rise.toFixed(2)} [${corners}]`;
  });
  return JSON.stringify({ drop: shape?.drop, path, picked, refusal, steep });
}, { path: spot.path.map(([dx, dz]) => ({ x: x + spot.radius + dx - 3, z: z + dz })) });

/** The ramp's ends (top, foot) in world cells. */
const rampEnds = (spot: Spot, x: number, z: number) => {
  const [top, foot] = [spot.path[0]!, spot.path[spot.path.length - 1]!];
  const toWorld = ([dx, dz]: readonly [number, number]) => ({ x: x + spot.radius + dx - 3, z: z + dz });
  return { foot: toWorld(foot), top: toWorld(top) };
};

/** Lays a road from the foot up the ramp to the top (the road network's own route). */
const layRoad = (page: Page, ends: ReturnType<typeof rampEnds>) => page.evaluate(({ foot, top }) => {
  const snap = (value: number) => Math.round(value * 2) / 2;
  const roads = (window as any).__settlement.roads;
  return roads.addRoad({ x: snap(foot.x), z: snap(foot.z) }, { x: snap(top.x - 1), z: snap(top.z) });
}, ends);

/** A soldier from below the foot ordered to the top; live frames on the way (the game loop runs). */
const walkUp = async (page: Page, quality: string, ends: ReturnType<typeof rampEnds>) => {
  const ordered = await page.evaluate(({ foot, top }) => {
    const sim = (window as any).__settlement.simulation;
    const id = sim.spawnDebugSoldier({ x: foot.x + 0.5, z: foot.z + 0.5 })?.id;
    return { id, ordered: id === undefined ? false : sim.commandMilitary([id], { x: top.x - 1, z: top.z }, "move") };
  }, ends);
  console.log(`${quality} soldier`, JSON.stringify(ordered));
  const centre = { x: (ends.foot.x + ends.top.x) / 2, z: (ends.foot.z + ends.top.z) / 2 };
  for (const [label, wait] of [["walk-foot", 2500], ["walk-mid", 2500], ["walk-top", 3500]] as const) {
    await page.waitForTimeout(wait);
    await page.evaluate(({ x, z }) => (window as any).__settlement.focusGround(x, z, 1.8), centre);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(OUT, `${quality}-${label}.png`) });
  }
};

/** RAMP_DEBUG: the props (type, offset) within 3 cells of a ramp's upper corner, and the formations near it. */
const describeCorner = (page: Page, x: number, z: number) => page.evaluate(({ cx, cz }) => {
  const world = (globalThis as any).__atmosphereLiveDebug.world, props = world.props, near: string[] = [];
  for (let index = 0; index < props.count; index += 1) {
    const dx = props.x[index] - cx, dz = props.z[index] - cz;
    if (Math.hypot(dx, dz) < 3) near.push(`type ${props.types[index]} at ${dx.toFixed(1)},${dz.toFixed(1)}`);
  }
  const formations = (world.rockFormations ?? []).filter((formation: { x: number; z: number }) =>
    Math.hypot(formation.x - cx, formation.z - cz) < 12).length;
  return JSON.stringify({ formations, near });
}, { cx: x, cz: z });

/** A spot's overview views, then close views of its ramp's two upper corners at the lip. */
const captureSpot = async (page: Page, quality: string, spot: Spot, [x, z]: readonly [number, number]) => {
  for (const [view, zoom, yaw, tilt] of VIEWS) {
    const camera = { centerX: x + spot.radius + 3, centerZ: z, tilt, yaw, zoom };
    await captureView(page, `${quality}-${spot.name}-${view}.png`, camera);
  }
  if (process.env.RAMP_DEBUG) for (const [side, offset] of CORNER_SIDES) {
    console.log(`${quality} ${spot.name} ${side}`, await describeCorner(page, x + spot.radius, z + offset));
  }
  for (const [side, offset] of CORNER_SIDES) for (const [view, zoom, yaw, tilt] of CORNER_VIEWS) {
    const camera = { centerX: x + spot.radius, centerZ: z + offset, tilt, yaw, zoom };
    await captureView(page, `${quality}-${spot.name}-${view}-${side}.png`, camera);
  }
};

const captureView = async (page: Page, file: string, camera: Record<string, number>) => {
  await page.evaluate((frameCamera) => {
    const debug = (globalThis as any).__atmosphereLiveDebug;
    debug.freeze();
    const frame = debug.frozenFrame;
    Object.assign(frame.camera, frameCamera);
    debug.stripDynamic(frame);
    debug.frozenFrame = frame;
    debug.draw();
  }, camera);
  await settleFrame(page);
  await page.screenshot({ path: join(OUT, file) });
};

/** Flattens, paints and raises every spot, draws its ramp and shows the +3 ramp's heat map ghost. */
const buildSpots = async (page: Page, quality: string, spots: readonly [number, number][]) => {
  await openEditor(page);
  for (const [x, z] of spots) await flattenSpot(page, x, z);
  for (const [index, spot] of SPOTS.entries()) {
    const [x, z] = spots[index]!;
    await centreOn(page, x + 6, z);
    await paintGrass(page, x, z);
    await paintPlateau(page, spot, x, z);
    console.log(`${quality} ${spot.name}`, JSON.stringify(await drawRamp(page, spot, x, z)));
    await page.screenshot({ path: join(OUT, `${quality}-${spot.name}-editor-ghost.png`) });
    await page.locator(".map-editor").getByRole("button", { name: /^Lay a ramp/ }).click();
  }
  await page.evaluate(() => (window as any).__settlement.mapEditor.setEnabled(false));
  await page.waitForTimeout(4000);
};

const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(`pageerror ${error.message}`));
  const logProblem = (source: string) => (message: ConsoleMessage) => {
    const problem = message.type() === "error" || message.type() === "warning";
    if (problem && !message.text().startsWith("THREE.Material: parameter")) errors.push(`${source} ${message.text()}`);
  };
  page.on("console", logProblem("console"));
  page.on("worker", worker => worker.on("console", logProblem("worker")));
  return errors;
};

/** A smart layout spot (RAMP_SET=layout): a plateau and the ramp laid from its east lip with a layout mode. */
interface LayoutSpot {
  levels: number;
  /** The Ramp layout field's choice (its label). */
  mode: string;
  name: string;
  radius: number;
  width: number;
  x: number;
  z: number;
  /** Gameplay view zoom (the whole ramp in view). */
  zoom: number;
}

const LAYOUT_CELLS = 320;
/**
 * The layout set's ground pick grid (cells): the editor's picks snap to it, so a stroke or press aimed at a grid point
 * lands exactly there whatever the pan's noise (a press 1e-6 off a cell line can flip a layout's whole ramp).
 */
const PICK_SNAP = 1 / 8;
const LAYOUT_SPOTS: readonly LayoutSpot[] = [
  { levels: 3, mode: "Straight", name: "straight-w6", radius: 8, width: 6, x: 48, z: 48, zoom: 1 },
  { levels: 5, mode: "Auto", name: "auto-w24", radius: 14, width: 24, x: 48, z: 128, zoom: 0.7 },
  { levels: 5, mode: "Turn left", name: "turn-left-w6", radius: 10, width: 6, x: 48, z: 212, zoom: 0.9 },
  { levels: 10, mode: "Switchback", name: "switchback-w24", radius: 16, width: 24, x: 130, z: 200, zoom: 0.5 },
  { levels: 16, mode: "Switchback", name: "switchback16-w24", radius: 16, width: 24, x: 150, z: 92, zoom: 0.4 }
];

/** Snaps the editor's ground picks to PICK_SNAP (the review's own aim reads the exact pick through __worker). */
const snapGroundPicks = (page: Page) => page.evaluate(step => {
  const renderer = (globalThis as any).__atmosphereLiveDebug.api;
  const pick = renderer.pickGround.bind(renderer);
  const snap = (value: number) => Math.round(value / step) * step;
  renderer.pickGround = (x: number, y: number) => {
    const hit = pick(x, y);
    return hit && { ...hit, x: snap(hit.x), z: snap(hit.z) };
  };
}, PICK_SNAP);

/**
 * Opens a flat grass island (the fixture's startup game) for the layout spots, at a fixed full render scale (the
 * adaptive scale would differ between runs).
 */
const openFlatIsland = async (page: Page, url: string, quality: string) => {
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: ADAPTIVE_PERFORMANCE_KEY,
    value: JSON.stringify({ auto: false, frameRateLimit: "display", lowestScale: "100" })
  });
  await openFixturePage(page, url);
  await writeFlatIslandGame(page, {
    buildings: [], cells: LAYOUT_CELLS, grassGround: true, name: "Ramp layout review", nation: "roman", settlers: 4
  });
  await page.goto(`${url}?quality=${quality}&cache=0&skipLogin=1&time=day&reveal=1&renderer=webgl`);
  await page.waitForFunction(() => (globalThis as any).__islandReady === true, null, { timeout: 300_000 });
  await page.locator("#loading-screen").waitFor({ state: "detached", timeout: 300_000 });
};

/** The spot's ramp laid with the Ramp tool: a press on the lip dragged 8 cells the way down (east). */
const layRamp = async (page: Page, quality: string, spot: LayoutSpot) => {
  const panel = page.locator(".map-editor");
  const start = { x: spot.x + spot.radius - 2, z: spot.z };
  await panel.getByRole("button", { name: /^Lay a ramp/ }).click();
  await panel.getByRole("combobox", { name: "Ramp layout" }).selectOption({ label: spot.mode });
  await panel.getByRole("spinbutton", { name: "Width (6–24 cells)" }).fill(String(spot.width));
  const from = await aimGround(page, start.x, start.z), to = await aimGround(page, start.x + 8, start.z);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  // the live ghost (heat map, end marker, read-out) before the release places the ramp
  await page.waitForTimeout(800);
  console.log(`${quality} ${spot.name} ghost: ${await readHint(page)}`);
  await page.screenshot({ path: join(OUT, `${quality}-layout-${spot.name}-editor-ghost.png`) });
  const started = Date.now();
  await page.mouse.up();
  await waitForTerrain(page, `${spot.name} ramp`);
  console.log(`${quality} ${spot.name}: placed and rebuilt in ${Date.now() - started} ms; ${await readHint(page)}`);
  await panel.getByRole("button", { name: /^Lay a ramp/ }).click();
};

/**
 * The last placed ramp's path bounds (centre, top end and foot end, snapped to a quarter cell) and the views' fixed
 * aim height: halfway between the meadow west of the plateau and the plateau's middle, both away from the ramp. The
 * camera then frames every run (and a master run) alike, whatever the ramp's own ground does to the view's sample.
 */
const readRampBounds = (page: Page, spot: LayoutSpot) => page.evaluate(({ meadowX, x, z }) => {
  const world = (globalThis as any).__atmosphereLiveDebug.world;
  const path: { x: number; z: number }[] = world.ramps.at(-1).path;
  const snap = (value: number) => Math.round(value * 4) / 4;
  const snapPoint = (point: { x: number; z: number }) => ({ x: snap(point.x), z: snap(point.z) });
  const xs = path.map(point => point.x), zs = path.map(point => point.z);
  const centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2 };
  const height = (vx: number, vz: number): number => world.heights[vz * (world.cellsX + 1) + vx];
  const aimHeight = Math.round((height(meadowX, z) + height(x, z)) * 50) / 100;
  return { aimHeight, centre: snapPoint(centre), foot: snapPoint(path.at(-1)!), length: path.length,
    top: snapPoint(path[0]!) };
}, { meadowX: spot.x - spot.radius - 6, x: spot.x, z: spot.z });

/** Gameplay, close and oblique views of a laid ramp, then its upper corners at the lip and its foot. */
const captureLayoutSpot = async (page: Page, quality: string, spot: LayoutSpot,
  bounds: Awaited<ReturnType<typeof readRampBounds>>) => {
  const { aimHeight, centre, foot, top } = bounds, prefix = `${quality}-layout-${spot.name}`;
  const views = [
    ["overview", spot.zoom * 0.6, 0, 0], ["gameplay", spot.zoom, 0, 0], ["close", spot.zoom * 1.7, 0, 0],
    ["oblique", spot.zoom * 1.4, 0.9, 0.35], ["between", spot.zoom * 2.4, 0.9, 0.35]
  ] as const;
  for (const [view, zoom, yaw, tilt] of views) {
    const camera = { centerX: centre.x, centerZ: centre.z, targetHeight: aimHeight, tilt, yaw, zoom };
    await captureView(page, `${prefix}-${view}.png`, camera);
  }
  const corners = [["corner-left", top.x, top.z - spot.width / 2], ["corner-right", top.x, top.z + spot.width / 2],
    ["foot", foot.x, foot.z]] as const;
  for (const [view, x, z] of corners) {
    const camera = { centerX: x, centerZ: z, targetHeight: aimHeight, tilt: 0.35, yaw: 0.9, zoom: 2.2 };
    await captureView(page, `${prefix}-${view}.png`, camera);
  }
};

/** RAMP_SET=layout: plateaus and smart layout ramps on a flat island, then High or Minimal captures. */
const captureLayouts = async (page: Page, url: string, quality: string) => {
  await openFlatIsland(page, url, quality);
  await snapGroundPicks(page);
  await openEditor(page);
  const placed: Awaited<ReturnType<typeof readRampBounds>>[] = [];
  const spots = LAYOUT_SPOTS.filter(({ name }) => (process.env.RAMP_ONLY ?? name).split(",").includes(name));
  for (const spot of spots) {
    await centreOn(page, spot.x, spot.z);
    await paintPlateau(page, spot, spot.x, spot.z);
    await centreOn(page, spot.x + spot.radius, spot.z);
    await page.screenshot({ path: join(OUT, `${quality}-layout-${spot.name}-plateau.png`) });
    await layRamp(page, quality, spot);
    placed.push(await readRampBounds(page, spot));
    console.log(`${quality} ${spot.name}`, JSON.stringify(placed.at(-1)));
  }
  if (process.env.RAMP_DUMP) {
    const centres = spots.map(({ x, z }) => [x, z] as const);
    writeFileSync(join(OUT, `${quality}-layout-world.json`), await dumpWorld(page, centres));
  }
  await page.evaluate(() => (window as any).__settlement.mapEditor.setEnabled(false));
  await page.waitForTimeout(4000);
  await page.addStyleTag({ content: HIDE_UI });
  await pinScene(page, "day", true);
  for (const [index, spot] of spots.entries()) await captureLayoutSpot(page, quality, spot, placed[index]!);
};

const capture = async (browser: Browser, url: string, quality: string) => {
  const page = await browser.newPage({ deviceScaleFactor: 1, viewport: PARITY_VIEWPORT });
  const errors = watchErrors(page);
  await patchReviewRoutes(page);
  try {
    if (LAYOUT_SET) {
      await captureLayouts(page, url, quality);
      return errors;
    }
    await openIsland(page, url, quality);
    const spots = await findSpots(page, SPOTS.length);
    await openIsland(page, url, quality, `&view=${spots[0]![0]},${spots[0]![1]},0.8`);
    await buildSpots(page, quality, spots);
    if (process.env.RAMP_DUMP) writeFileSync(join(OUT, `${quality}-world.json`), await dumpWorld(page, spots));
    const [x, z] = spots[1]!, ends = rampEnds(SPOTS[1]!, x, z);
    console.log(`${quality} road`, JSON.stringify(await layRoad(page, ends)));
    await page.addStyleTag({ content: HIDE_UI });
    await walkUp(page, quality, ends);
    await pinScene(page, "day", true);
    for (const [index, spot] of SPOTS.entries()) await captureSpot(page, quality, spot, spots[index]!);
    return errors;
  } finally {
    await page.close();
  }
};

const main = async () => {
  mkdirSync(OUT, { recursive: true });
  const { server, url } = await startDevServer();
  const browser = await launchBrowser();
  try {
    for (const quality of QUALITIES) {
      const distinct = [...new Set(await capture(browser, url, quality))];
      console.log(`${quality}: ${distinct.length ? distinct.join("\n  ") : "no page errors"}`);
    }
  } finally {
    await browser.close();
    await server.close();
  }
};

await main();
