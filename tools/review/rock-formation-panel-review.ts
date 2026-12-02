import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Locator, Page } from "playwright-core";

import { LANGUAGE_PREFERENCE_KEY } from "../../src/shared/i18n/locales";
import { launchBrowser, startDevServer } from "../bench/browser";
import { patchReviewRoutes } from "../bench/frozen-frame-review";

/**
 * Map editor review of the Cliffs & Rocks rock formation section: a generated seed map, the Pillar kind
 * armed, screenshots of the section with the crown tile picker closed, open, with the bare-rock crown
 * (plants and trees hidden), and with the Terraces (one added) and Carve blocks open. One browser only
 * (no parallel heavy jobs). Run from island-of-settlers-client:
 *
 *   OUTPUT_DIR=<dir> [LOCALE=en|hu] npx tsx tools/review/rock-formation-panel-review.ts
 */
const OUT = resolve(process.env.OUTPUT_DIR ?? "../reports/terrain-tiers-prototype/editor");
const LOCALE = process.env.LOCALE ?? "en";
const LOAD_TIMEOUT_MS = 240_000;

const openEditor = async (page: Page, url: string) => {
  await page.addInitScript(({ key, locale }) => localStorage.setItem(key, locale),
    { key: LANGUAGE_PREFERENCE_KEY, locale: LOCALE });
  await page.goto(`${url}editor.html?quality=minimal&size=256&seed=123&cache=0`);
  await page.waitForFunction(() => Boolean((window as any).__editorReady), null, { timeout: LOAD_TIMEOUT_MS });
  await page.locator("#loading-screen").waitFor({ state: "detached", timeout: LOAD_TIMEOUT_MS });
};

/**
 * The rock formation section of the Cliffs & Rocks tab, the Pillar kind (first palette button) armed.
 * Located by structure, not by text, so every locale works.
 */
const openRockSection = async (page: Page): Promise<Locator> => {
  await page.locator('[role="tab"][id$="-tab-rocks"]').click();
  const section = page.locator('[id$="-panel-rocks"] section')
    .filter({ has: page.locator(".map-editor__crown-tile") }).last();
  await section.locator(".map-editor__action").first().click();
  await section.scrollIntoViewIfNeeded();
  return section;
};

/** Scrolls every scrolling ancestor to its end, so the sticky hint line sits below the last section. */
const scrollPanelToEnd = (locator: Locator) => locator.evaluate(element => {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    parent.scrollTop = parent.scrollHeight;
  }
});

const capture = async (page: Page, section: Locator, name: string) => {
  await page.waitForTimeout(400);
  await section.scrollIntoViewIfNeeded();
  const path = join(OUT, `${LOCALE}-${name}.png`);
  await section.screenshot({ path });
  console.log(path);
};

const main = async () => {
  mkdirSync(OUT, { recursive: true });
  const { server, url } = await startDevServer();
  const browser = await launchBrowser();
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { height: 1700, width: 1500 } });
    page.on("pageerror", error => errors.push(error.message));
    await patchReviewRoutes(page);
    await openEditor(page, url);
    const section = await openRockSection(page);
    await capture(page, section, "rock-panel-picker-closed");
    await section.locator(".map-editor__crown-tile > .map-editor__action").click();
    await capture(page, section, "rock-panel-picker-open");
    await section.locator(".map-editor__crown-tile .map-editor__tools button").first().click();
    await capture(page, section, "rock-panel-bare-crown");
    const terraces = section.locator("details").nth(1);
    const carve = section.locator("details").nth(2);
    await terraces.locator("summary").click();
    await terraces.locator(".map-editor__action").last().click();
    await capture(page, terraces, "rock-panel-terraces");
    await carve.locator("summary").click();
    await carve.locator(".map-editor__action").first().click();
    await scrollPanelToEnd(carve);
    await capture(page, carve, "rock-panel-carve");
  } finally {
    await browser.close();
    await server.close();
  }
  if (errors.length) console.log("page errors:", errors.join(" | "));
};

await main();
