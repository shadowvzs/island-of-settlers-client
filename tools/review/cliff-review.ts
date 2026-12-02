import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, ConsoleMessage, Page } from "playwright-core";

import { launchBrowser, startDevServer } from "../bench/browser";
import { HIDE_UI, patchReviewRoutes, pinScene } from "../bench/frozen-frame-review";
import { CAPTURES, PARITY_VIEWPORT, settleFrame } from "../bench/parity-helpers";

/**
 * TOOL-3 review of the Cliff brush's wall looks (terrain tiers plan v2, 3.5; owner 2026-12-02): on a generated seed
 * island, Sheer walls painted through the editor's Cliff brush on open meadow (a +2 plateau, +1 and +3 walls, a
 * boulder-style +2 plateau, a cliff / boulder pair meeting at one wall, +2 plateaus on soil, gravel and sand tops and
 * a grass top repainted to sand after the cliff), captured on High and Minimal at gameplay
 * distance, close up and once oblique. One browser at a time (no parallel heavy jobs). Run from
 * island-of-settlers-client:
 *
 *   OUTPUT_DIR=<dir> [CLIFF_QUALITIES=high,minimal] [CLIFF_RENDERER=webgl] [CLIFF_SPOTS=cliff-2,gravel-2] \
 *     [CLIFF_DUMP=1] [CLIFF_SCENE=dusk] npx tsx tools/review/cliff-review.ts   (CLIFF_RENDERER=webgpu needs WEBGPU=1)
 *
 * CLIFF_DUMP=1 also writes the painted world (`<quality>-world.json`: every typed array as a plain list) and the spot
 * centres, so the real outlines can be meshed and probed outside the browser.
 */
const OUT = resolve(process.env.OUTPUT_DIR ?? join(CAPTURES, "cliffs"));
const QUALITIES = (process.env.CLIFF_QUALITIES ?? "high,minimal").split(",");
const RENDERER = process.env.CLIFF_RENDERER ?? "webgl";
/** Pinned light: day, dawn, dusk, night or an hour (low sun: the long shadows of tall walls). */
const SCENE = process.env.CLIFF_SCENE ?? "day";

interface Wall {
  /** Offset (cells) from the spot of the dab. */
  dx: number;
  levels: number;
  name: string;
  radius: number;
  roughness: number;
  style: "boulders" | "cliff";
}

/**
 * A review spot: its walls, the ground tile painted over it first (splat material index; unset keeps the meadow) and
 * the tile its top is repainted with after the cliff (the lip must follow the final top tile).
 */
interface Spot {
  /** Keep the natural slope (the one deliberate hillside spot); every other spot is flattened first. */
  hillside?: boolean;
  /**
   * Cells (offset from the spot, size) marked as a building's ground before the walls: the stroke is refused there and
   * leaves a partial wall, as next to a real building.
   */
  refuse?: { dx: number; dz: number; size: number };
  repaint?: number;
  tile?: number;
  walls: readonly Wall[];
}

/** Splat material indices (MATERIAL in world-data.ts) of the reviewed top tiles. */
const TILE = { dirt: 3, gravel: 7, grass: 0, sand: 4 } as const;
/**
 * The catalog has no dry-grass ground tile (TERRAIN_GROUND_MATERIALS, TERRAIN_GROUND_VARIANTS): the dry top is the
 * cracked-earth variant painted over grass (tile values after the splat materials are variant paint).
 */
const DRY_TOP = 9 + 3;

const sheer = (name: string, levels: number, radius = 4): Wall =>
  ({ dx: 0, levels, name, radius, roughness: 40, style: "cliff" });

/** The painted spots (the mixed spot holds a cliff and a boulder plateau touching each other). */
const ALL_SPOTS: readonly Spot[] = [
  { walls: [sheer("cliff-2", 2, 5)] },
  { walls: [sheer("cliff-1", 1)] },
  { hillside: true, walls: [sheer("hillside-2", 2)] },
  { walls: [sheer("cliff-3", 3)] },
  { walls: [{ ...sheer("boulders-2", 2, 5), style: "boulders" }] },
  {
    walls: [
      { dx: -4.3, levels: 2, name: "mixed", radius: 4, roughness: 0, style: "cliff" },
      { dx: 4.3, levels: 2, name: "mixed", radius: 4, roughness: 0, style: "boulders" }
    ]
  },
  { tile: TILE.dirt, walls: [sheer("dirt-2", 2)] },
  { tile: TILE.gravel, walls: [sheer("gravel-2", 2)] },
  { refuse: { dx: 2, dz: -2, size: 4 }, walls: [sheer("refused-2", 2, 5)] },
  { tile: TILE.sand, walls: [sheer("sand-2", 2)] },
  { tile: DRY_TOP, walls: [sheer("dry-2", 2)] },
  { repaint: TILE.sand, tile: TILE.grass, walls: [sheer("repaint-2", 2)] },
  // stacked +8 strokes up to the 70 cap (owner: a 70-unit sample)
  { walls: Array.from({ length: 9 }, () => sheer("tall-70", 8, 3)) }
];
/** `CLIFF_SPOTS=cliff-2,gravel-2` captures only those spots (an island has room for a few prop-free plateaus). */
const SPOT_NAMES = process.env.CLIFF_SPOTS?.split(",");
const SPOTS = ALL_SPOTS.filter(spot => !SPOT_NAMES || SPOT_NAMES.includes(spot.walls[0]!.name));
/** Camera zooms (iso camera; larger is closer); the oblique view turns and tilts the close camera. */
const VIEWS = [
  ["gameplay", 0.8, 0, 0], ["close", 1.35, 0, 0], ["oblique", 1.35, 0.9, 0.35], ["overview", 0.3, 0, 0]
] as const;

/**
 * Open, level meadow spots near the island centre, far enough apart for their walls and away from the settlement's
 * buildings (a tall wall next to the HQ hides it and its walls touch the buildings' ground).
 */
const findSpots = (page: Page, count: number) => page.evaluate((wanted) => {
  const world = (globalThis as any).__atmosphereLiveDebug.world;
  const buildings: { x: number; z: number }[] = (globalThis as any).__settlement?.simulation.buildings() ?? [];
  const clearOfBuildings = (x: number, z: number) =>
    buildings.every(building => Math.hypot(building.x - x, building.z - z) > 12);
  const height = (x: number, z: number) => world.heights[z * (world.cellsX + 1) + x];
  const open = (x: number, z: number) => {
    for (let dz = -7; dz <= 7; dz++) for (let dx = -8; dx <= 8; dx++) {
      const cell = (z + dz) * world.cellsX + x + dx;
      // land, gently sloped; no props (trees, rock props) under the plateau itself (inner 6 cells)
      const blocking = world.blocking[cell], inner = Math.max(Math.abs(dx), Math.abs(dz)) <= 6;
      if (blocking === 1 || blocking === 2 || (inner && blocking !== 0) ||
        Math.abs(height(x + dx, z + dz) - height(x, z)) > 1.5) return false;
    }
    return true;
  };
  const centre = [world.cellsX / 2, world.cellsZ / 2];
  const candidates: [number, number][] = [];
  for (let z = 12; z < world.cellsZ - 12; z += 2) for (let x = 12; x < world.cellsX - 12; x += 2) {
    if (open(x, z) && clearOfBuildings(x, z)) candidates.push([x, z]);
  }
  candidates.sort((a, b) => Math.hypot(a[0] - centre[0]!, a[1] - centre[1]!) -
    Math.hypot(b[0] - centre[0]!, b[1] - centre[1]!));
  const spots: [number, number][] = [];
  for (const candidate of candidates) {
    if (spots.length === wanted) break;
    if (spots.every(([x, z]) => Math.hypot(x - candidate[0], z - candidate[1]) > 14)) spots.push(candidate);
  }
  if (spots.length < wanted) throw new Error(`only ${spots.length} open spots for cliffs`);
  return spots;
}, count);

const openIsland = async (page: Page, url: string, quality: string, view = "") => {
  const query = `quality=${quality}&cache=0&skipLogin=1&seed=123&size=128&reveal=1&renderer=${RENDERER}${view}`;
  await page.goto(`${url}?${query}`);
  await page.waitForFunction(() => (globalThis as any).__islandReady === true, null, { timeout: 300_000 });
  await page.locator("#loading-screen").waitFor({ state: "detached", timeout: 300_000 });
};

/** Opens the map editor's Cliffs & Rocks tab (review only: the live start's stock would refuse terrain edits). */
const openCliffBrush = async (page: Page) => {
  await page.getByRole("tab", { name: "Cliffs, rock formations and rock materials", exact: true }).click();
  await page.locator(".map-editor").getByRole("button", { name: /^Sheer:/ }).click();
};

/** Opens the map editor (review only: the live start's stock would refuse terrain edits). */
const openEditor = async (page: Page) => {
  await page.evaluate(() => {
    (window as any).__settlement.simulation.canEditStorageTerrain = () => true;
    (window as any).__settlement.mapEditor.setEnabled(true);
  });
  await page.waitForTimeout(3000);
};

/**
 * Levels the meadow under a spot with the editor's own Flatten brush (Relief and water tab) at the spot's height, so
 * the plateau stands on level ground like the owner's tests; drags rows across about 8 cells around it.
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
  for (let dz = -11; dz <= 11; dz += 1.5) {
    const start = await projectGround(page, x - 12, z + dz), end = await projectGround(page, x + 12, z + dz);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 12 });
    await page.mouse.up();
  }
  await page.waitForTimeout(800);
  await page.waitForFunction(() => (window as any).__terrainStats?.busy === false, null, { timeout: 120_000 });
};

/** One Sheer dab through the Cliff brush panel and the map (a press and release on the ground point). */
const paintWall = async (page: Page, wall: Wall, x: number, z: number) => {
  const panel = page.locator(".map-editor");
  await panel.getByRole("combobox", { name: "Wall style" }).selectOption(wall.style);
  await panel.getByRole("spinbutton", { name: "Sheer level step (−8 … +8)" }).fill(String(wall.levels));
  await panel.getByRole("spinbutton", { name: "Size", exact: true }).fill(String(wall.radius));
  await panel.getByRole("spinbutton", { name: "Edge roughness (%)" }).fill(String(wall.roughness));
  const point = await projectGround(page, x + wall.dx, z);
  const box = (await panel.boundingBox())!;
  if (point.x >= box.x && point.x <= box.x + box.width) throw new Error(`${wall.name} lies under the editor panel`);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 1, point.y, { steps: 2 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  await page.waitForFunction(() => (window as any).__terrainStats?.busy === false, null, { timeout: 120_000 });
  const rebuildError = await page.evaluate(() => (window as any).__terrainStats?.error as string | undefined);
  if (rebuildError) throw new Error(`${wall.name}: map rebuild failed: ${rebuildError}`);
};

/** Screen point of a ground point with the last frame's camera. */
const projectGround = (page: Page, x: number, z: number): Promise<{ x: number; y: number }> =>
  page.evaluate(([px, pz]) => (window as any).__worker.projectGround(px, pz), [x, z]);

/** The arrow key that pans the camera toward a screen offset (its larger axis). */
const toPanKey = (dx: number, dy: number) => {
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "ArrowRight" : "ArrowLeft";
  return dy > 0 ? "ArrowDown" : "ArrowUp";
};

/**
 * Pans the live camera with the arrow keys until the ground point sits right of the editor panel (keys pan at
 * about 900 screen pixels per second).
 */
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

/**
 * Paints one ground tile over the spot's ground (every vertex within `radius`, or only the lifted top with `top`) and
 * refreshes those terrain chunks, as the editor's tile paint does (review set-up, not the paint tool's UI).
 */
const paintTile = (page: Page, spot: readonly [number, number], tile: number, top: boolean) =>
  page.evaluate(({ centre, material, onlyTop }) => {
    const debug = (globalThis as any).__atmosphereLiveDebug;
    const world = debug.world;
    const stride = world.cellsX + 1, materials = world.splat.length / (stride * (world.cellsZ + 1));
    const chunks = new Map<string, { chunkX: number; chunkZ: number }>();
    for (let z = centre[1] - 10; z <= centre[1] + 10; z++) for (let x = centre[0] - 10; x <= centre[0] + 10; x++) {
      const vertex = z * stride + x;
      if (onlyTop ? (world.cliffLift?.[vertex] ?? 0) <= 0.5 : Math.hypot(x - centre[0], z - centre[1]) > 9) continue;
      if (material < materials) {
        for (let channel = 0; channel < materials; channel++) world.splat[vertex * materials + channel] = 0;
        world.splat[vertex * materials + material] = 255;
      } else {
        const count = 5, variants = (world.groundVariants ??= new Uint8Array((world.cellsZ + 1) * stride * count));
        variants[vertex * count + material - materials] = 255;
      }
      chunks.set(`${x >> 5},${z >> 5}`, { chunkX: x >> 5, chunkZ: z >> 5 });
    }
    debug.api.mapEdit.refreshChunks([...chunks.values()], false);
  }, { centre: spot, material: tile, onlyTop: top });

/** Marks a square of cells as live building ground (the Cliff brush refuses to move its vertices). */
const markBuildingGround = (page: Page, x: number, z: number, size: number) => page.evaluate(({ left, top, cells }) => {
  const world = (globalThis as any).__atmosphereLiveDebug.world;
  world.settlementGroundClearance ??= new Uint8Array(world.cellsX * world.cellsZ);
  for (let cellZ = top; cellZ < top + cells; cellZ++) {
    world.settlementGroundClearance.fill(1, cellZ * world.cellsX + left, cellZ * world.cellsX + left + cells);
  }
}, { cells: size, left: Math.round(x), top: Math.round(z) });

/** Paints every spot's tile and walls (the camera moves to each), repaints tops, then leaves the editor. */
const paintSpots = async (page: Page, url: string, quality: string, spots: readonly [number, number][]) => {
  await openIsland(page, url, quality, `&view=${spots[0]![0]},${spots[0]![1]},0.8`);
  await openEditor(page);
  for (const [index, spot] of SPOTS.entries()) {
    const [x, z] = spots[index]!;
    await centreOn(page, x, z);
    if (!spot.hillside) await flattenSpot(page, x, z);
    await openCliffBrush(page);
    // a meadow unless the spot names its tile (some open spots lie on mine gravel)
    await paintTile(page, [x, z], spot.tile ?? TILE.grass, false);
    if (spot.refuse) await markBuildingGround(page, x + spot.refuse.dx, z + spot.refuse.dz, spot.refuse.size);
    for (const wall of spot.walls) await paintWall(page, wall, x, z);
  }
  for (const [index, spot] of SPOTS.entries()) {
    if (spot.repaint !== undefined) await paintTile(page, spots[index]!, spot.repaint, true);
  }
  await page.waitForTimeout(2000);
  await page.evaluate(() => (window as any).__settlement.mapEditor.setEnabled(false));
  // photo textures load asynchronously after the meshes are in
  await page.waitForTimeout(4000);
};

/** The painted world as JSON (typed arrays as { type, values }) with the spot centres (CLIFF_DUMP). */
const dumpWorld = (page: Page, spots: readonly [number, number][]) => page.evaluate((centres) => {
  const world = (globalThis as any).__atmosphereLiveDebug.world;
  const fields = Object.entries(world).filter(([, value]) => typeof value !== "function")
    .map(([key, value]) => [key, ArrayBuffer.isView(value)
      ? { type: value.constructor.name, values: Array.from(value as unknown as ArrayLike<number>) } : value]);
  return JSON.stringify({ spots: centres, world: Object.fromEntries(fields) });
}, spots);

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

const capture = async (browser: Browser, url: string, quality: string) => {
  const page = await browser.newPage({ deviceScaleFactor: 1, viewport: PARITY_VIEWPORT });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(`pageerror ${error.message}`));
  const logProblem = (source: string) => (message: ConsoleMessage) => {
    const problem = message.type() === "error" || message.type() === "warning";
    // Minimal's materials leave their unused maps undefined (a harmless Three.js warning)
    if (problem && !message.text().startsWith("THREE.Material: parameter")) errors.push(`${source} ${message.text()}`);
  };
  page.on("console", logProblem("console"));
  page.on("worker", worker => worker.on("console", logProblem("worker")));
  await patchReviewRoutes(page);
  try {
    await openIsland(page, url, quality);
    const spots = await findSpots(page, SPOTS.length);
    await paintSpots(page, url, quality, spots);
    if (process.env.CLIFF_DUMP) writeFileSync(join(OUT, `${quality}-world.json`), await dumpWorld(page, spots));
    await page.addStyleTag({ content: HIDE_UI });
    await pinScene(page, SCENE, true);
    const prefix = RENDERER === "webgl" ? quality : `${RENDERER}-${quality}`;
    for (const [index, [x, z]] of spots.entries()) {
      const name = SPOTS[index]!.walls[0]!.name;
      for (const [view, zoom, yaw, tilt] of VIEWS) {
        if (view === "oblique" && index !== 0) continue;
        if (view === "overview" && name !== "tall-70") continue;
        await captureView(page, `${prefix}-${name}-${view}.png`, { centerX: x, centerZ: z, tilt, yaw, zoom });
      }
    }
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
      const errors = await capture(browser, url, quality);
      const distinct = [...new Set(errors)];
      console.log(`${quality}: ${distinct.length ? distinct.join("\n  ") : "no page errors"}`);
    }
  } finally {
    await browser.close();
    await server.close();
  }
};

await main();
