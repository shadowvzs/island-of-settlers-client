import type { Page } from "playwright-core";

/**
 * The live world as JSON (typed arrays as their type name and values) with the review spots: a capture's exact ground
 * for CPU checks of what the reviewer saw.
 */
export const dumpWorld = (page: Page, spots: readonly (readonly [number, number])[]) => page.evaluate((centres) => {
  const world = (globalThis as any).__atmosphereLiveDebug.world;
  const fields = Object.entries(world).filter(([, value]) => typeof value !== "function")
    .map(([key, value]) => [key, ArrayBuffer.isView(value)
      ? { type: value.constructor.name, values: Array.from(value as unknown as ArrayLike<number>) } : value]);
  return JSON.stringify({ spots: centres, world: Object.fromEntries(fields) });
}, spots);
