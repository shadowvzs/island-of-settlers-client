import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Locator, Page } from "playwright-core";

import { LANGUAGE_PREFERENCE_KEY } from "../../src/shared/i18n/locales";
import { launchBrowser, startDevServer } from "../bench/browser";
import { patchReviewRoutes } from "../bench/frozen-frame-review";

/**
 * Map editor review of the Cliffs & Rocks rock formation section: a generated seed map, the Pillar kind
 * armed, screenshots of the section with the crown tile picker closed, open, and with the bare-rock crown
 * (plants and trees hidden). One browser only (no parallel heavy jobs). Run from island-of-settlers-client:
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

const capture = async (page: Page, section: Locator, name: string) => {
  await page.waitForTimeout(400);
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
  } finally {
    await browser.close();
    await server.close();
  }
  if (errors.length) console.log("page errors:", errors.join(" | "));
};

await main();
