import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { launchBrowser, startDevServer } from "../bench/browser";

/**
 * WebGPU node-build profile of a first load: which materials the prewarm spends its node builds on
 * (DEV `?buildProfile=1`, dev-render-tools.ts), slowest first, with the build count of each.
 *
 *   HEADED=1 npx tsx tools/webgpu/build-profile.ts
 *   TOP=40 QUERY="renderer=webgpu-gl&quality=minimal&size=128&seed=123" npx tsx tools/webgpu/build-profile.ts
 *   OUTPUT=<dir> MATERIALS=wg2:terrain,wg3:water npx tsx tools/webgpu/build-profile.ts
 *
 * With OUTPUT and MATERIALS it also saves those materials' generated shaders and a shader-hashes.json
 * (vertex/fragment SHA-1 and length), so a change can be diffed against an earlier run.
 */
const QUERY = process.env.QUERY ?? "renderer=webgpu-gl&quality=high&size=128&seed=123";
const TOP = Number(process.env.TOP ?? 25);
const MATERIALS = process.env.MATERIALS?.split(",").filter(Boolean) ?? [];
const OUTPUT = process.env.OUTPUT ? resolve(process.env.OUTPUT) : null;
const LOAD_TIMEOUT_MS = Number(process.env.LOAD_TIMEOUT_MS ?? 900_000);
const SHADER_TIMEOUT_MS = 20_000;

interface Row { builds: number; label: string; ms: number; slowestMs: number }

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 12);

const dumpShaders = async (page: import("playwright-core").Page) => {
  if (OUTPUT === null || MATERIALS.length === 0) return;
  mkdirSync(OUTPUT, { recursive: true });
  const hashes: Record<string, unknown> = {};
  for (const name of MATERIALS) {
    const shaders = await page.evaluate(({ name: material, timeout }) => Promise.race([
      (globalThis as any).__webgpuSpike.shaderOf(material),
      new Promise(done => setTimeout(() => done(null), timeout))
    ]), { name, timeout: SHADER_TIMEOUT_MS }) as { fragmentShader: string; vertexShader: string } | null;
    if (shaders === null) {
      hashes[name] = "not drawn";
      continue;
    }
    const file = name.replace(/[^a-z0-9-]+/gi, "_");
    writeFileSync(join(OUTPUT, `${file}.vert`), shaders.vertexShader);
    writeFileSync(join(OUTPUT, `${file}.frag`), shaders.fragmentShader);
    hashes[name] = {
      fragment: { length: shaders.fragmentShader.length, sha1: sha1(shaders.fragmentShader) },
      vertex: { length: shaders.vertexShader.length, sha1: sha1(shaders.vertexShader) }
    };
  }
  writeFileSync(join(OUTPUT, "shader-hashes.json"), JSON.stringify(hashes, null, 2));
  console.log(`shaders of ${MATERIALS.length} material(s) saved in ${OUTPUT}`);
};

const main = async () => {
  const { server, url } = await startDevServer();
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { height: 900, width: 1600 } });
    page.on("pageerror", error => console.log("[pageerror]", error.message));
    const started = Date.now();
    await page.goto(`${url}?buildProfile=1&skipLogin=1&cache=0&${QUERY}`);
    await page.waitForFunction(() => (window as any).__islandReady === true, null, { timeout: LOAD_TIMEOUT_MS });
    const readySeconds = (Date.now() - started) / 1000;
    const rows = await page.evaluate(() => (globalThis as any).__webgpuBuildProfile?.() ?? null) as Row[] | null;
    if (rows === null) throw new Error("no build profile: is the page running the WebGPU presenter in DEV?");
    const builds = rows.reduce((sum, row) => sum + row.builds, 0);
    const ms = rows.reduce((sum, row) => sum + row.ms, 0);
    console.log(`ready ${readySeconds.toFixed(1)} s, ${builds} node builds of ${rows.length} materials, ` +
      `${(ms / 1000).toFixed(1)} s build wall time (async builds overlap and include yields)`);
    console.log("builds  total ms  slowest ms  material");
    for (const row of rows.slice(0, TOP))
      console.log(`${String(row.builds).padStart(6)}  ${row.ms.toFixed(0).padStart(8)}  ` +
        `${row.slowestMs.toFixed(0).padStart(10)}  ${row.label}`);
    await dumpShaders(page);
  } finally {
    await browser.close();
    await server.close();
  }
};

main().catch(error => {
  console.error((error as Error).stack ?? error);
  process.exitCode = 1;
});
