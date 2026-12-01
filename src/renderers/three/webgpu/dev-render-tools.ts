import type { Material, WebGPURenderer } from "three/webgpu";

/** One material's node builds since the page started (DEV `?buildProfile=1`). */
export interface BuildProfileRow {
  /** Builds of this material (each a full node graph build: the main load-time cost). */
  builds: number;
  label: string;
  /** Wall time of the builds; async builds yield to the main thread, so this includes waiting. */
  ms: number;
  slowestMs: number;
}

type Builder = Record<string, unknown>;
type NodeManagerLike = { _createNodeBuilder: (renderObject: unknown, material: Material) => Builder };

const devQuery = () => (import.meta.env.DEV && typeof location !== "undefined"
  ? new URLSearchParams(location.search) : null);

/** The name a build is filed under: the material name (ported twins carry one), else its type. */
const labelOf = (material: Material) => material.name || material.type;

/**
 * DEV `?buildProfile=1`: times every node build by material (Three's private NodeManager
 * `_createNodeBuilder`, r186/r187), readable as `__webgpuBuildProfile()`, slowest first. Shows which
 * materials the first-load prewarm spends its node builds on (tools/webgpu/build-profile.ts).
 */
const installBuildProfiler = (renderer: WebGPURenderer) => {
  const nodes = (renderer as unknown as { _nodes?: NodeManagerLike })._nodes;
  if (!nodes || typeof nodes._createNodeBuilder !== "function") return;
  const rows = new Map<string, BuildProfileRow>();
  const record = (label: string, ms: number) => {
    const row = rows.get(label) ?? { builds: 0, label, ms: 0, slowestMs: 0 };
    row.builds++;
    row.ms += ms;
    row.slowestMs = Math.max(row.slowestMs, ms);
    rows.set(label, row);
  };
  const timed = (builder: Builder, method: string, label: string) => {
    const original = builder[method];
    if (typeof original !== "function") return;
    builder[method] = function (this: unknown, ...args: unknown[]) {
      const started = performance.now();
      const result = original.apply(this, args) as unknown;
      const done = () => record(label, performance.now() - started);
      if (result instanceof Promise) return result.finally(done);
      done();
      return result;
    };
  };
  const create = nodes._createNodeBuilder.bind(nodes);
  nodes._createNodeBuilder = (renderObject, material) => {
    const builder = create(renderObject, material);
    for (const method of ["build", "buildAsync"]) timed(builder, method, labelOf(material));
    return builder;
  };
  (globalThis as { __webgpuBuildProfile?: () => BuildProfileRow[] }).__webgpuBuildProfile = () =>
    [...rows.values()].sort((first, second) => second.ms - first.ms);
};

/** DEV `?inspector=1`: Three's Inspector panel (performance, timeline, memory, viewer tabs). */
const installInspector = async (renderer: WebGPURenderer) => {
  const { Inspector } = await import("three/addons/inspector/Inspector.js");
  (renderer as unknown as { inspector: unknown }).inspector = new Inspector();
};

/** The DEV render tools a query turns on; nothing in production builds or without the query. */
export const installDevRenderTools = async (renderer: WebGPURenderer) => {
  const query = devQuery();
  if (query === null) return;
  if (query.get("buildProfile") === "1") installBuildProfiler(renderer);
  if (query.get("inspector") === "1") await installInspector(renderer);
};
