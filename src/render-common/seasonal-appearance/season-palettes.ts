import { PROP } from "../../shared/world/world-data";

type Rgb = readonly [number, number, number];

/**
 * Foliage season classes (A1, seasons plan 11): one per prop material, so the shader knows the species
 * where the atlas cannot tell (walnut shares the oak sprays, mahogany the hardwood leaves). 0 never
 * changes: evergreens, tropical trees (taro, herb), buildings and everything placed by game state.
 * `shrub` are the deciduous shrubs, `mildShrub` the evergreen-ish ones (a mild autumn tint, most
 * leaves kept), `fern` the fronds that brown and lie down.
 */
export const SEASON_CLASS = {
  none: 0, oak: 1, birch: 2, cherry: 3, walnut: 4, hardwood: 5, shrub: 6, mildShrub: 7, fern: 8
} as const;
export type SeasonClass = (typeof SEASON_CLASS)[keyof typeof SEASON_CLASS];
export const SEASON_CLASS_COUNT = 9;

/**
 * Autumn tones per class: base (most leaves), hot (deeper red), pale (yellow) and brown (withered).
 * Albedo colours before the light: readable at gameplay distance, not neon. The leaf texture's
 * luminance is kept, so veins and folds survive the recolour.
 */
export const AUTUMN_PALETTES: Readonly<Record<SeasonClass, readonly [Rgb, Rgb, Rgb, Rgb]>> = {
  [SEASON_CLASS.none]: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]],
  [SEASON_CLASS.oak]: [[0.80, 0.38, 0.10], [0.66, 0.20, 0.07], [0.78, 0.58, 0.20], [0.50, 0.30, 0.14]],
  [SEASON_CLASS.birch]: [[0.96, 0.78, 0.16], [0.95, 0.60, 0.10], [0.86, 0.86, 0.36], [0.50, 0.30, 0.14]],
  [SEASON_CLASS.cherry]: [[0.80, 0.14, 0.10], [0.92, 0.40, 0.10], [0.72, 0.22, 0.28], [0.50, 0.30, 0.14]],
  [SEASON_CLASS.walnut]: [[0.90, 0.76, 0.20], [0.84, 0.56, 0.14], [0.66, 0.70, 0.28], [0.50, 0.30, 0.14]],
  [SEASON_CLASS.hardwood]: [[0.82, 0.44, 0.14], [0.70, 0.26, 0.10], [0.84, 0.62, 0.24], [0.50, 0.30, 0.14]],
  [SEASON_CLASS.shrub]: [[0.62, 0.42, 0.18], [0.52, 0.22, 0.12], [0.66, 0.58, 0.28], [0.42, 0.30, 0.17]],
  [SEASON_CLASS.mildShrub]: [[0.46, 0.50, 0.20], [0.55, 0.45, 0.18], [0.56, 0.56, 0.24], [0.42, 0.36, 0.18]],
  [SEASON_CLASS.fern]: [[0.62, 0.46, 0.20], [0.58, 0.32, 0.14], [0.66, 0.58, 0.26], [0.42, 0.30, 0.16]]
};

/**
 * Share of the leaves per autumn tone (hot, pale, brown) and of those still green when the plant has
 * turned; the rest take the base tone. Each plant leans redder or yellower (its own pick), so a
 * shrub row is a natural mix of yellow, orange, red and brown with some green left.
 */
export interface AutumnShares {
  brown: number;
  green: number;
  hot: number;
  pale: number;
}

const TREE_AUTUMN: AutumnShares = { brown: 0, green: 0, hot: 0.26, pale: 0.12 };

export const AUTUMN_SHARES: Readonly<Record<SeasonClass, AutumnShares>> = {
  [SEASON_CLASS.none]: TREE_AUTUMN,
  [SEASON_CLASS.oak]: TREE_AUTUMN,
  [SEASON_CLASS.birch]: TREE_AUTUMN,
  [SEASON_CLASS.cherry]: TREE_AUTUMN,
  [SEASON_CLASS.walnut]: TREE_AUTUMN,
  [SEASON_CLASS.hardwood]: TREE_AUTUMN,
  [SEASON_CLASS.shrub]: { brown: 0.14, green: 0.18, hot: 0.2, pale: 0.26 },
  [SEASON_CLASS.mildShrub]: { brown: 0.06, green: 0.4, hot: 0.12, pale: 0.2 },
  [SEASON_CLASS.fern]: { brown: 0.25, green: 0.25, hot: 0.2, pale: 0.15 }
};

/**
 * D1 dormant (snow-free late autumn / early spring): the share of leaf clusters a bare broadleaf keeps,
 * per class. Oaks hold some dry leaves through the winter (marcescence); the rest drop almost all.
 */
export const DORMANT_KEEP: Readonly<Record<SeasonClass, number>> = {
  [SEASON_CLASS.none]: 1,
  [SEASON_CLASS.oak]: 0.12,
  [SEASON_CLASS.birch]: 0.04,
  [SEASON_CLASS.cherry]: 0.04,
  [SEASON_CLASS.walnut]: 0.04,
  [SEASON_CLASS.hardwood]: 0.03,
  [SEASON_CLASS.shrub]: 0.08,
  [SEASON_CLASS.mildShrub]: 0.85,
  [SEASON_CLASS.fern]: 1
};
/**
 * How far the kept leaves dry to the dormant tones per class: the mild shrubs keep most of their
 * leaves with the autumn tint (a little browner), everything else dries fully.
 */
export const DORMANT_DRY: Readonly<Record<SeasonClass, number>> = {
  [SEASON_CLASS.none]: 1,
  [SEASON_CLASS.oak]: 1,
  [SEASON_CLASS.birch]: 1,
  [SEASON_CLASS.cherry]: 1,
  [SEASON_CLASS.walnut]: 1,
  [SEASON_CLASS.hardwood]: 1,
  [SEASON_CLASS.shrub]: 1,
  [SEASON_CLASS.mildShrub]: 0.2,
  [SEASON_CLASS.fern]: 1
};
/** Dry clinging leaves: russet brown and pale tan (albedo, luminance kept like the autumn tones). */
export const DORMANT_TONES: readonly [Rgb, Rgb] = [[0.50, 0.30, 0.14], [0.62, 0.46, 0.26]];
/**
 * Far sprites (impostors, tree views) cannot show the branches behind their baked leaves: a dormant sprite
 * keeps a few dry clusters (DORMANT_SPRITE_KEEP) and turns the rest of its crown into an airy grey-brown
 * twig haze (BARE_CROWN_TONE, about DORMANT_SPRITE_HAZE of its texels), the way a bare crown reads from afar.
 */
export const DORMANT_SPRITE_KEEP = 0.08;

/** Classes that keep most leaves when dormant (mild shrubs, ferns): no bare-crown haze on their sprites. */
export const keepsDormantLeaves = (seasonClass: SeasonClass) => DORMANT_KEEP[seasonClass] >= 0.5;

/**
 * The dormant keep of a sprite: a class that keeps its leaves keeps its own share, the rest a few
 * dry clusters (DORMANT_SPRITE_KEEP).
 */
export const getSpriteDormantKeep = (seasonClass: SeasonClass) =>
  keepsDormantLeaves(seasonClass) ? DORMANT_KEEP[seasonClass] : DORMANT_SPRITE_KEEP;
export const DORMANT_SPRITE_HAZE = 0.55;
export const BARE_CROWN_TONE: Rgb = [0.30, 0.25, 0.20];

/**
 * Spring young leaves per class (SP1): base and a second, yellower flush; light, fresh green, not lime.
 * Cherry sprays are authored in blossom, so spring leaves them as painted (its row is never read).
 */
export const SPRING_PALETTES: Readonly<Record<SeasonClass, readonly [Rgb, Rgb]>> = {
  [SEASON_CLASS.none]: [[0, 0, 0], [0, 0, 0]],
  [SEASON_CLASS.oak]: [[0.40, 0.58, 0.20], [0.50, 0.60, 0.24]],
  [SEASON_CLASS.birch]: [[0.46, 0.64, 0.24], [0.55, 0.66, 0.28]],
  [SEASON_CLASS.cherry]: [[0.40, 0.58, 0.20], [0.50, 0.60, 0.24]],
  [SEASON_CLASS.walnut]: [[0.44, 0.58, 0.22], [0.52, 0.56, 0.26]],
  [SEASON_CLASS.hardwood]: [[0.40, 0.58, 0.20], [0.48, 0.60, 0.24]],
  [SEASON_CLASS.shrub]: [[0.42, 0.60, 0.20], [0.50, 0.62, 0.25]],
  [SEASON_CLASS.mildShrub]: [[0.42, 0.60, 0.20], [0.50, 0.62, 0.25]],
  [SEASON_CLASS.fern]: [[0.44, 0.62, 0.20], [0.52, 0.64, 0.24]]
};

/**
 * M1 monsoon: deep, saturated lush green on every seasonal class (cherry keeps its painted blossom). The leaf
 * colour's saturation rises by MONSOON_SATURATION, then MONSOON_DEEPEN darkens it towards a deep wet green.
 */
export const MONSOON_SATURATION = 0.3;
export const MONSOON_DEEPEN: Rgb = [0.62, 0.82, 0.6];

/** Luminance of an ordinary summer leaf albedo: the recolour maps it to the palette tone. */
export const AUTUMN_LEAF_LUMA = 0.3;
/** Range of the kept leaf luminance (relative to AUTUMN_LEAF_LUMA): no washed-out or black leaves. */
export const AUTUMN_LUMA_RANGE = [0.35, 1.2] as const;

const CLASS_BY_KIND: Readonly<Partial<Record<number, SeasonClass>>> = {
  [PROP.broadleafTree]: SEASON_CLASS.oak,
  [PROP.birchTree]: SEASON_CLASS.birch,
  [PROP.walnutTree]: SEASON_CLASS.walnut,
  [PROP.hardwoodTree]: SEASON_CLASS.hardwood,
  [PROP.bush]: SEASON_CLASS.shrub,
  [PROP.berryBush]: SEASON_CLASS.shrub,
  [PROP.broadleafShrub]: SEASON_CLASS.mildShrub,
  [PROP.fieldShrub]: SEASON_CLASS.shrub,
  [PROP.riverShrub]: SEASON_CLASS.mildShrub,
  [PROP.willowShrub]: SEASON_CLASS.mildShrub,
  [PROP.sapling]: SEASON_CLASS.shrub,
  [PROP.fern]: SEASON_CLASS.fern
};

/** The season class of a world prop kind (conifer, cedar, palm, mahogany and the rest: none). */
export const getSeasonClass = (kind: number): SeasonClass => CLASS_BY_KIND[kind] ?? SEASON_CLASS.none;
