import type { MapAudioAsset } from "../../../../island-of-settlers-shared/src/script/audio";
import type { MapScript } from "../../../../island-of-settlers-shared/src/script/types/script";
import type { ColonyResourceTier } from "./colony-resource-tiers";
import type { AuthoredRiver } from "./editing/authored-rivers";
import type { GeneratedRiver } from "./editing/generated-river-types";
import type { EnvironmentDefaults } from "./environment-defaults";
import type { GeneratedFeatureIdentity } from "./generation/generated-feature-identities";
import type { GenerationProvenance } from "./generation/generation-provenance";
import type { ThemeWeights } from "./generation/theme-field";
import type { GroundPalette } from "./ground-palette";
import type { MapDecoration } from "./map-decorations";
import type { MarbleDeposit } from "./marble-deposit";
import type { RampParams } from "./ramps";
import type { FormationParams, RockType } from "./rock-formations";
import type { MineZone, PlayableIslandLayout, PropSet, SunDirection, Waterfall } from "./world-data";

/**
 * Everything authored with the island: the terrain and water source layers, the props, the mine
 * fields, the editor's authoring metadata, the map script/audio and the playable layout. A map file
 * stores exactly this content (plus the derived projections in `DerivedWorld` that the generator
 * and editor overrides cannot always be recomputed from it). It never stores player progress.
 *
 * The layers stay typed arrays in place: this interface is a composition of the live `WorldData`,
 * not a wrapper object, so hot loops keep reading `world.splat` and friends directly.
 */
export interface MapContent {
  cellsX: number;
  cellsZ: number;
  seaLevel: number;
  seed: number;
  start: { x: number; z: number };
  sun: SunDirection;

  environmentDefaults?: EnvironmentDefaults;
  /** Editor-painted ground variants (render only): GROUND_VARIANT_COUNT bytes per vertex. */
  groundVariants?: Uint8Array;
  /** Explicit sand/soil colour family of the island (render only); absent fields are automatic. */
  groundPalette?: GroundPalette;
  /** Map-editor painted grass per cell (cover-paint.ts): 0 keeps the biome mix, 1..6 force a kind. */
  coverPaint?: Uint8Array;
  /** Painted cover density per cell (1..50); absent on generated islands. */
  coverDensity?: Uint8Array;
  /** Map-editor tile rule override per cell (TILE_OVERRIDE, tile-buildable.ts); 0 follows the catalog tile. */
  tileOverride?: Uint8Array;
  /** Cliff brush wall mask per cell (1: a cliff wall, `BLOCKING.cliff`; terrain tiers plan v2, 3.3). */
  cliffWall?: Uint8Array;
  /** Look of each cliff wall cell (CLIFF_STYLES index: 0 a continuous rock face, 1 a boulder band); render only. */
  cliffStyle?: Uint8Array;
  /**
   * Signed height per vertex the Cliff brush added (levels x 1.1): absolute-height rules (mountain rock,
   * massif, snow) read `height - cliffLift`, so a raised top stays ordinary land (cliff-relief.ts).
   */
  cliffLift?: Float32Array;
  /** Height per vertex the ramps added (ramps.ts): removing or editing a ramp takes it off again. */
  rampDelta?: Float32Array;
  /** Ramp cover per cell (RAMP_CELL: surface or shoulder); covered wall cells read `RAMP_HIDDEN_WALL`. */
  rampCell?: Uint8Array;
  /**
   * Ramp cells a bend's pocket fill raised (1; ramp-pocket.ts): only there does a ramp's rock join a cliff wall's
   * skirt. Absent until a fill raises a cell.
   */
  rampFill?: Uint8Array;
  /** Initial age in seconds of editor-authored trees; elapsed growth belongs to runtime saves. */
  authoredTreeAges?: Record<number, number>;
  authoredRivers?: AuthoredRiver[];
  generatedRivers?: GeneratedRiver[];
  generatedFeatureIdentities?: GeneratedFeatureIdentity[];
  /** Decoration models authored with the map; map content, independent of a scenario. */
  authoredDecorations?: MapDecoration[];
  /** Rock formations (terrain tiers plan v2, Goal B): authored parameters; meshes are derived. */
  rockFormations?: FormationParams[];
  /** Ramps (terrain tiers plan v2, A2): authored paths; their heights and cells are the ramp layers. */
  ramps?: RampParams[];
  /** Map-wide rock material of newly placed formations (owner Q19); absent: each kind's default. */
  rockMaterialDefault?: RockType;
  /** The never-decreasing map-authored object id counter shared by units, buildings and decorations. */
  nextAuthoredObjectId?: number;
  /**
   * The map script of the map file header (TRG1): triggers, quests, regions, cinematics and actors.
   * Deep-frozen once read; an editor clones it to change it. Runs execute their start snapshot.
   */
  script?: MapScript;
  /** Audio the author uploaded with the map; referenced by the script, never read by the simulation. */
  audioAssets?: MapAudioAsset[];
  /** Generation proof sites and minimum dimensions, retained in exported maps. */
  playableIslands?: PlayableIslandLayout;
  /** Exact built-in generator inputs, when the map has an available reproducible seed baseline. */
  generationProvenance?: GenerationProvenance;
  colonyResourceTier?: ColonyResourceTier;
  /** Stable existing surface-rock props promoted to finite specialist deposits. */
  colonyStoneDeposits?: MarbleDeposit[];

  /** Editor-captured terrain baseline; all three layers are stored together. */
  restoreBaselineName?: string;
  restoreBaselineHeights?: Float32Array;
  restoreBaselineWater?: Float32Array;
  restoreBaselineLake?: Uint8Array;

  // vertex layers
  /** Lake water per vertex (1: a fresh, still lake the map editor dug). */
  lakeWater?: Uint8Array;
  coastDistance: Float32Array;
  flow: Float32Array;
  heights: Float32Array;
  moisture: Uint8Array;
  /** Distance (cells) to the nearest river bed vertex (channels, estuaries, plunge pools). */
  riverDistance: Float32Array;
  splat: Uint8Array;
  /**
   * Theme weights per vertex (THEME_COUNT bytes, ISLAND_THEMES order, sum 255): the local theme
   * mix. Renderers read the local cover and rock tints from it.
   */
  themeWeights: ThemeWeights;
  waterDepth: Float32Array;
  waterSurface: Float32Array;
  /** Wet ground 0..255: spray around waterfalls, splash along steep channels. */
  wetRock: Uint8Array;

  // cell layers
  /** Mine zone id per cell (NO_MINE_ZONE outside); `mineZones[id - 1]` holds the zone. */
  mineZone: Uint16Array;
  /** Initial ore left per cell, 0..255 (0 outside the zones). Game saves track depletion. */
  oreAmount: Uint8Array;

  // objects
  mineZones: MineZone[];
  props: PropSet;
  waterfalls: Waterfall[];
}
