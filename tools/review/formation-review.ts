import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright-core";

import { launchBrowser, startDevServer } from "../bench/browser";
import { HIDE_UI, patchReviewRoutes, pinScene } from "../bench/frozen-frame-review";
import { CAPTURES, PARITY_VIEWPORT, settleFrame } from "../bench/parity-helpers";

/**
 * TOOL-3 review of rock formations (terrain tiers plan v2, Goal B): a generated seed island with one formation
 * of every kind on open land, captured on High and Minimal at gameplay distance and close up (iso camera).
 * One browser at a time (no parallel heavy jobs). Run from island-of-settlers-client:
 *
 *   OUTPUT_DIR=<dir> [FORMATION_QUALITIES=high,minimal] [FORMATION_RENDERER=webgl] \
 *     npx tsx tools/review/formation-review.ts
 */
const OUT = resolve(process.env.OUTPUT_DIR ?? join(CAPTURES, "formations"));
const QUALITIES = (process.env.FORMATION_QUALITIES ?? "high,minimal").split(",");
const RENDERER = process.env.FORMATION_RENDERER ?? "webgl";
/** Kind, rock material and crown tile of each reviewed formation (every crown style once). */
const KIND_MATERIALS = [
  ["pillar", "granite", "grass"], ["hoodoo", "sandstone", "none"], ["butte", "redSandstone", "lushGrass"],
  ["crag", "limestone", "moss"], ["arch", "mossyStone", "forestFloor"]
] as const;
/** Authored shaping on two of them: a terrace on the pillar, a carved notch through the crag's flank. */
const SHAPING: Record<string, object> = {
  crag: { cuts: [{ dx: 1.6, dy: 2.2, dz: 1.2, radius: 1.5 }, { dx: 2.2, dy: 2.4, dz: 0.4, radius: 1.3 }] },
  pillar: { terraces: [{ angle: 0.6, heightShare: 0.45, reach: 2.2, width: 2 }] }
};
/** Camera zooms of the two views (iso camera; larger is closer). */
const VIEWS = [["gameplay", 0.8], ["close", 1.35]] as const;

/** Places the formations on dry, open land near the island centre and returns the review centre. */
const placeFormations = (page: Page) => page.evaluate(async ({ kinds, shaping }) => {
  const debug = (globalThis as any).__atmosphereLiveDebug;
  const world = debug.world;
  const { createFormationParams } = await import(/* @vite-ignore */ String("/src/shared/world/rock-formations.ts"));
  const height = (x: number, z: number) => world.heights[z * (world.cellsX + 1) + x];
  const dryOpen = (x: number, z: number) => {
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
      const cell = (z + dz) * world.cellsX + x + dx;
      // open meadow: walkable, house land (small plot or better), no mountain rock, nearly level
      if (world.blocking[cell] !== 0 || world.buildClass[cell] < 1 ||
        Math.abs(height(x + dx, z + dz) - height(x, z)) > 1.0) return false;
    }
    return true;
  };
  const centre = [world.cellsX / 2, world.cellsZ / 2];
  const spots: [number, number][] = [];
  const candidates: [number, number][] = [];
  for (let z = 8; z < world.cellsZ - 8; z += 2) for (let x = 8; x < world.cellsX - 8; x += 2) {
    if (dryOpen(x, z)) candidates.push([x, z]);
  }
  candidates.sort((a, b) => Math.hypot(a[0] - centre[0]!, a[1] - centre[1]!) -
    Math.hypot(b[0] - centre[0]!, b[1] - centre[1]!));
  for (const candidate of candidates) {
    if (spots.length === kinds.length) break;
    if (spots.every(([x, z]) => Math.hypot(x - candidate[0], z - candidate[1]) > 11)) spots.push(candidate);
  }
  if (spots.length < kinds.length) throw new Error(`only ${spots.length} open spots for formations`);
  world.rockFormations = kinds.map(([kind, rockType, crownTile]: readonly [string, string, string],
    index: number) => ({
    ...createFormationParams(kind, spots[index]![0] + 0.5, spots[index]![1] + 0.5, 4101 + index * 97), crownTile,
    rockType, ...shaping[kind]
  }));
  return spots;
}, { kinds: KIND_MATERIALS, shaping: SHAPING });

/** Boots the seed island, places the formations live and rebuilds their chunks (renderer map-edit hook). */
const openFormationPage = async (browser: Browser, url: string, quality: string) => {
  const page = await browser.newPage({ deviceScaleFactor: 1, viewport: PARITY_VIEWPORT });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(`pageerror ${error.message}`));
  await patchReviewRoutes(page);
  await page.goto(`${url}?quality=${quality}&cache=0&skipLogin=1&seed=123&size=128&reveal=1&renderer=${RENDERER}`);
  await page.waitForFunction(() => (globalThis as any).__islandReady === true, null, { timeout: 300_000 });
  await page.locator("#loading-screen").waitFor({ state: "detached", timeout: 300_000 });
  const spots = await placeFormations(page);
  await page.evaluate((cells) => {
    const debug = (globalThis as any).__atmosphereLiveDebug;
    const chunks = cells.map(([x, z]: [number, number]) =>
      ({ chunkX: Math.floor(x / 32), chunkZ: Math.floor(z / 32) }));
    debug.api.mapEdit.refreshFormations(chunks);
  }, spots);
  // photo textures load asynchronously after the meshes are in
  await page.waitForTimeout(4000);
  return { errors, page, spots };
};

const capture = async (browser: Browser, url: string, quality: string) => {
  const { errors, page, spots } = await openFormationPage(browser, url, quality);
  try {
    const centreX = spots.reduce((sum, [x]) => sum + x, 0) / spots.length;
    const centreZ = spots.reduce((sum, [, z]) => sum + z, 0) / spots.length;
    await page.addStyleTag({ content: HIDE_UI });
    await pinScene(page, "day", true);
    for (const [view, zoom] of VIEWS) {
      const targets: [number, number][] = view === "close" ? spots : [[centreX, centreZ]];
      for (const [index, [x, z]] of targets.entries()) {
        await page.evaluate(({ x, z, zoom }) => {
          const debug = (globalThis as any).__atmosphereLiveDebug;
          debug.freeze();
          const frame = debug.frozenFrame;
          Object.assign(frame.camera, { centerX: x, centerZ: z, tilt: 0, yaw: 0, zoom });
          debug.stripDynamic(frame);
          debug.frozenFrame = frame;
          debug.draw();
        }, { x, z, zoom });
        await settleFrame(page);
        const suffix = view === "close" ? `-${KIND_MATERIALS[index]![0]}` : "";
        await page.screenshot({ path: join(OUT, `${quality}-${view}${suffix}.png`) });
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
      console.log(`${quality}: ${errors.length ? errors.join(" | ") : "no page errors"}`);
    }
  } finally {
    await browser.close();
    await server.close();
  }
};

await main();
