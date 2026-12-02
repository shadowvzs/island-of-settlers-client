import { resolve } from "node:path";

/**
 * Shared helpers of the CC0 photo texture bakes (ground variant tiles, rock material tiles): load a map at a
 * square size, per-channel statistics, byte clamping and a mean/contrast regrade towards a target colour.
 * Raw downloads never enter the repository; only the baked tiles ship.
 */

export const SHARP_PATH = process.env.SHARP ?? resolve(import.meta.dirname,
  "../../../island-of-settlers-asset-tools/node_modules/sharp/dist/index.mjs");

type SharpReader = (input: string) => {
  raw: () => { toBuffer: (options: { resolveWithObject: true }) =>
    Promise<{ data: Buffer; info: { channels: number } }> };
  removeAlpha: () => ReturnType<SharpReader>;
  resize: (width: number, height: number, options: { kernel: string }) => ReturnType<SharpReader>;
};
type SharpWriter = (input: Buffer, options: { raw: { channels: 3 | 4; height: number; width: number } }) => {
  png: (options: { compressionLevel: number }) => { toFile: (path: string) => Promise<unknown> };
  resize: (width: number, height: number) => {
    composite: (layers: { blend: string; input: Buffer }[]) => {
      webp: (options: { lossless: boolean }) => { toFile: (path: string) => Promise<unknown> };
    };
  };
};

export const sharp = (await import(SHARP_PATH)).default as SharpReader & SharpWriter;

export interface PhotoMap {
  channels: number;
  data: Buffer;
}

/** One map at size², as `channels` bytes per pixel (RGB maps lose their alpha). */
export const readMap = async (path: string, size: number): Promise<PhotoMap> => {
  const { data, info } = await sharp(path).resize(size, size, { kernel: "lanczos3" }).removeAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  return { channels: info.channels, data };
};

export const channelStats = (data: Buffer, channels: number, channel: number) => {
  let sum = 0, square = 0;
  const count = data.length / channels;
  for (let index = channel; index < data.length; index += channels) {
    sum += data[index]!;
    square += data[index]! ** 2;
  }
  const mean = sum / count;
  return { mean, std: Math.sqrt(Math.max(0, square / count - mean * mean)) };
};

export const clampByte = (value: number) => Math.max(0, Math.min(255, Math.round(value)));

/** Mean transfer per channel to `target`, contrast scaled on the source's own deviation (RGB out). */
export const regradeAlbedo = (map: PhotoMap, size: number, target: readonly number[], contrast: number) => {
  const out = Buffer.alloc(size * size * 3);
  for (let channel = 0; channel < 3; channel += 1) {
    const { mean } = channelStats(map.data, map.channels, channel);
    for (let pixel = 0; pixel < size * size; pixel += 1) {
      const value = map.data[pixel * map.channels + channel]!;
      out[pixel * 3 + channel] = clampByte(target[channel]! + (value - mean) * contrast);
    }
  }
  return out;
};

export const writePng = (data: Buffer, size: number, channels: 3 | 4, path: string) =>
  sharp(data, { raw: { channels, height: size, width: size } }).png({ compressionLevel: 9 }).toFile(path);
