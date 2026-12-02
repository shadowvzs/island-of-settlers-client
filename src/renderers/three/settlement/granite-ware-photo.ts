import { Color, type MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, type Texture, Vector2 } from "three";
import type { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

/**
 * The granite ware's CC0 photo tiles (assets/textures/wares/SOURCES.md): KTX2, High 512², Minimal 256², with mips.
 * Ware materials are built without a renderer, so each renderer binds its KTX2 loader once; the tiles then load
 * lazily per detail tier and are shared by every granite block of that tier (stock, carriers, carts and icons).
 */
type GraniteTier = "high" | "minimal";
interface GraniteTiles { albedo: Texture; normal: Texture }

/** Matte, freshly split rock (owner rule: roughness at least .9). */
const GRANITE_ROUGHNESS = .92;
/** Strength of the photo's crystal relief: catches the light without making the stone glossy or embossed. */
const GRANITE_NORMAL_SCALE = 1.4;
/** The photo's mean pink-red, shown until the tiles arrive (or where no renderer bound a loader). */
const GRANITE_MEAN_COLOUR = new Color(0x9c6457);

let photoLoader: KTX2Loader | undefined;
const loaded = new Map<GraniteTier, { pending: Promise<GraniteTiles>; refs: number }>();

export const bindWarePhotoLoader = (loader: KTX2Loader) => { photoLoader = loader; };

const tileUrl = (map: keyof GraniteTiles, tier: GraniteTier) =>
  new URL(`../../../../assets/textures/wares/granite-ware-${map}.${tier}.ktx2`, import.meta.url).href;

const prepare = (texture: Texture, colour: boolean) => {
  texture.wrapS = texture.wrapT = RepeatWrapping;
  if (colour) texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
};

const acquireTiles = (loader: KTX2Loader, tier: GraniteTier) => {
  let entry = loaded.get(tier);
  if (!entry) {
    const pending = Promise.all([loader.loadAsync(tileUrl("albedo", tier)), loader.loadAsync(tileUrl("normal", tier))])
      .then(([albedo, normal]) => ({ albedo: prepare(albedo, true), normal: prepare(normal, false) }));
    entry = { pending, refs: 0 };
    loaded.set(tier, entry);
  }
  entry.refs++;
  return entry.pending;
};

const releaseTiles = (tier: GraniteTier) => {
  const entry = loaded.get(tier);
  if (!entry || --entry.refs > 0) return;
  loaded.delete(tier);
  void entry.pending.then(({ albedo, normal }) => [albedo, normal].forEach(texture => texture.dispose()),
    () => undefined);
};

const wearPhoto = (material: MeshStandardMaterial, albedo: Texture, normal: Texture) => {
  material.color.setRGB(1, 1, 1);
  material.map = albedo;
  material.normalMap = normal;
  material.normalScale = new Vector2(GRANITE_NORMAL_SCALE, GRANITE_NORMAL_SCALE);
  material.needsUpdate = true;
};

/**
 * Turns the material into the photo granite once its tiles arrive (one shader recompile); returns the readiness
 * promise and the release of the shared tiles. Without a bound loader (headless checks) the material keeps the
 * photo's mean colour.
 */
export const applyGranitePhoto = (material: MeshStandardMaterial, detailed: boolean) => {
  const tier: GraniteTier = detailed ? "high" : "minimal";
  material.color.copy(GRANITE_MEAN_COLOUR);
  material.roughness = GRANITE_ROUGHNESS;
  if (!photoLoader) return { ready: Promise.resolve(), release: () => undefined };
  const ready = acquireTiles(photoLoader, tier).then(({ albedo, normal }) => wearPhoto(material, albedo, normal));
  return { ready, release: () => releaseTiles(tier) };
};
