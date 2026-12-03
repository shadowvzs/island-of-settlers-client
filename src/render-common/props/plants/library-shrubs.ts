import { smoothstep } from "../../../shared/world/noise";
import type { Random } from "../../../shared/world/rng";
import { MeshBuilder, type PropMesh, type Vec3, type VertexStyle } from "../mesh-builder";
import { createWoodyShrub } from "./forest-plants";
import { getLeafCell } from "./leaf-library";
import { BARK, shaded } from "./plant-colors";
import { shapePlantMesh } from "./plant-mesh-art";
import { addStemTube, attachAlong, type Stem } from "./plant-parts";
import { addFoliageCards, addShrubWood, growShrubGraph, type ShrubGraph } from "./shrub-graph";

/**
 * Leaf library shrubs (pilot: the woody shrub): a tapered, forking branch skeleton from the shrub
 * graph with a flared root crown and a darkened base, carrying photographic twig-spray cards from
 * the leaf library (plant atlas). The previous procedural recipe of the kind rides along as the
 * stand-in drawn where the plant atlas is not loaded (Minimal, impostor bakes), which also keeps
 * it available for rollback.
 */

const BASE_SHADE = { floor: 0.36, reach: 0.18 };
/** Base darkening: soil and litter shade the lowest wood (height in cells). */
const BASE_DARK = { floor: 0.5, height: 0.16 } as const;
/** Root flare: share of a primary it covers and its root radius (times the primary's). */
const FLARE = { length: 0.14, radius: 1.9 } as const;
/** Twig-spray card tint: the pale lime library spray deepened to the forest shrub green. */
const SPRAY_TINT: Vec3 = [0.62, 0.8, 0.52];
const WOOD_RADIUS = 0.018;

const withBaseShade = (style: VertexStyle): VertexStyle => ({
  ...style,
  color: (position, normal) => {
    const light = BASE_DARK.floor + (1 - BASE_DARK.floor) * smoothstep(0, BASE_DARK.height, position[1]);
    const [red, green, blue] = style.color(position, normal);
    return [red * light, green * light, blue * light];
  }
});

/** A short, wide cone over the foot of each primary: the stems swell into the root crown. */
const addRootFlare = (builder: MeshBuilder, graph: ShrubGraph, style: VertexStyle) => {
  for (const primary of graph.primaries) {
    const top = attachAlong(primary, FLARE.length);
    const root: Vec3 = [primary.points[0]![0], primary.points[0]![1] - 0.015, primary.points[0]![2]];
    const flare: Stem = { paths: [0, top.path], points: [root, top.position] };
    addStemTube(builder, flare, [WOOD_RADIUS * FLARE.radius, WOOD_RADIUS * 0.85], 5, style);
  }
};

const buildWoodyShrubHigh = (random: Random, variant: number) => {
  const builder = new MeshBuilder();
  const graph = growShrubGraph(
    {
      branchStart: 0.3,
      elevation: [0.75, 1.3],
      foliagePerBranch: [1, 1],
      primaries: [6, 7 + Math.ceil(variant / 2)],
      primaryLength: [0.32, 0.44],
      rootSpread: 0.1,
      secondaryBend: 0.05,
      secondaries: [2, 3],
      secondaryLength: [0.14, 0.2],
      stretch: 1.25,
      twigLength: [0.06, 0.1],
      twigs: [2, 2]
    },
    random
  );
  const bark = withBaseShade(shaded(BARK.woody, random, BASE_SHADE));
  addRootFlare(builder, graph, bark);
  addShrubWood(builder, graph, { radius: WOOD_RADIUS, style: bark });
  addFoliageCards(builder, graph.foliage, { cell: getLeafCell("twigSpray"), size: [0.22, 0.32], tint: SPRAY_TINT },
    random);
  return shapePlantMesh(builder.finish({ contactRadius: 0.36, flex: 0.35 }), "shrub", variant);
};

const concat = (first: Float32Array, second: Float32Array) => {
  const joined = new Float32Array(first.length + second.length);
  joined.set(first);
  joined.set(second, first.length);
  return joined;
};

/**
 * The textured High mesh with a stand-in over the same vertex buffer: `indices` draw the High
 * mesh, `lodMinimalIndices` its core (the zoomed-out level), `untexturedIndices` the stand-in's core.
 */
const withStandIn = (high: PropMesh, standIn: PropMesh): PropMesh => {
  const offset = high.positions.length / 3;
  const standInCore = standIn.indices.subarray(0, standIn.coreIndexCount ?? standIn.indices.length);
  return {
    colors: concat(high.colors, standIn.colors),
    contactRadius: high.contactRadius,
    height: Math.max(high.height, standIn.height),
    indices: high.indices,
    lodMinimalIndices: high.indices.slice(0, high.coreIndexCount ?? high.indices.length),
    normals: concat(high.normals, standIn.normals),
    positions: concat(high.positions, standIn.positions),
    radius: Math.max(high.radius, standIn.radius),
    untexturedIndices: Uint16Array.from(standInCore, (index) => index + offset),
    uvs: concat(high.uvs, standIn.uvs),
    wind: concat(high.wind, standIn.wind)
  };
};

/** Woody shrub from the leaf library, the procedural woody shrub (same seed stream) as its stand-in. */
export const createLibraryWoodyShrub = (random: Random, variant: number) => {
  const standIn = createWoodyShrub(random, variant);
  return withStandIn(buildWoodyShrubHigh(random, variant), standIn);
};
