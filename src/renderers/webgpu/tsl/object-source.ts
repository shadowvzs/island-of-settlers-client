import type { Material, Object3D } from "three/webgpu";

/**
 * The WebGL source material each object is drawn for. A node twin shared by several source materials
 * (one animal twin per species and pass) reads the drawn layer's own values from it per draw. The porter
 * records the swap; the sun shadow pass records its casters, which keep their source material.
 */
const sources = new WeakMap<Object3D, Material>();

export const rememberObjectSource = (object: Object3D, source: Material) => {
  sources.set(object, source);
};

export const objectSourceOf = (object: Object3D): Material | undefined => sources.get(object);
