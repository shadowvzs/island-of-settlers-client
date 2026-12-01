import {
  Camera, Color, type Material, type Mesh, type Object3D, type RenderTarget, type Scene, Vector2, type WebGPURenderer
} from "three/webgpu";

import type { TslPostChain } from "../../webgpu/tsl/post/post-chain";
import type { ReflectiveWaterSource } from "../../webgpu/tsl/post/water-reflection";
import { isRefractingWater, waterKitOf } from "../../webgpu/tsl/water";
import { surfaceLinearCapture } from "../../webgpu/tsl/surface-output";
import { SCENE_BACKGROUND } from "../scene-background";
import { prewarmPipelines } from "./pipeline-prewarm";
import { SPIKE_CATEGORY_KEY } from "./spike-categories";
import type { createVertexBufferPacker } from "./vertex-buffer-packing";

interface ScenePassDeps {
  ensurePost: () => TslPostChain | null;
  packer: ReturnType<typeof createVertexBufferPacker>;
  refractionTarget: RenderTarget;
  renderer: WebGPURenderer;
  replaceSceneMaterials: (scene: Scene) => void;
}

/** Scene preparation, pipeline prewarm and the half-resolution seabed capture. */
export const createScenePasses = (deps: ScenePassDeps) => {
  let groundRoot: Object3D | null = null;
  let mainScene: Scene | null = null;
  /** The scene WebGL draws only into the seabed capture: fish, their shadows and water weeds. */
  let seabedScene: Scene | null = null;
  /** Main-scene objects that also draw into the capture (`wgSeabedCapture`: the ice floes' submerged foot). */
  const seabedObjects = new Set<Object3D>();
  let waterRoot: Object3D | null = null;

  const prepareScene = (scene: Scene) => {
    if ((scene.userData as { wgSeabedScene?: boolean }).wgSeabedScene === true) seabedScene = scene;
    scene.traverse(object => {
      const category = object.userData[SPIKE_CATEGORY_KEY];
      if (category === "water") waterRoot = object;
      if (category === "terrain") groundRoot = object;
      if (object.userData.wgSeabedCapture === true) seabedObjects.add(object);
    });
    scene.environment = null;
    scene.background = null;
    // No background pass: the ported sky materials paint every sky pixel, and a background pass
    // would overdraw the possessed sky scene drawn before the world.
    (scene as { backgroundNode?: unknown }).backgroundNode = null;
    scene.traverse(object => {
      if ((object as { isLight?: boolean }).isLight === true) (object as { castShadow?: boolean }).castShadow = false;
    });
    deps.replaceSceneMaterials(scene);
  };

  /** Pipelines depend on the target formats: compile into the post chain's scene target when it runs. */
  const prewarmScenes = async (scenes: readonly Scene[], camera: Camera) => {
    const previous = deps.renderer.getRenderTarget();
    const scene = deps.ensurePost()?.scene ?? null;
    deps.renderer.setRenderTarget(scene?.target ?? null);
    deps.renderer.setMRT(scene?.mrt ?? null);
    try { return await prewarmPipelines(deps.renderer, scenes, camera, deps.packer.swapIn); }
    finally {
      deps.renderer.setMRT(null);
      deps.renderer.setRenderTarget(previous);
    }
  };

  const waterMeshes = () => (waterRoot?.children ?? []).filter(child => (child as Mesh).isMesh === true) as Mesh[];

  /**
   * Half-resolution seabed capture: the terrain root, then the seabed scene (fish, their shadows and
   * water weeds) and the tagged objects' submerged parts, so no water or above-water props.
   */
  const renderRefraction = (camera: Camera) => {
    if (mainScene === null || groundRoot === null || waterRoot === null) return;
    // Presets without the seabed refraction (Minimal, Low) blend the water over the drawn seabed.
    if (!waterMeshes().some(mesh => isRefractingWater(mesh.material as Material))) return;
    const drawing = deps.renderer.getDrawingBufferSize(new Vector2());
    const width = Math.max(1, Math.floor(drawing.x * 0.5));
    const height = Math.max(1, Math.floor(drawing.y * 0.5));
    if (deps.refractionTarget.width !== width || deps.refractionTarget.height !== height)
      deps.refractionTarget.setSize(width, height);
    const previousClear = new Color();
    deps.renderer.getClearColor(previousClear);
    const previousAlpha = deps.renderer.getClearAlpha();
    deps.renderer.setRenderTarget(deps.refractionTarget);
    // As WebGL: empty texels hold the scene background at alpha 1, so the water shades them as open
    // deep water (alpha 0 read as a fish at the surface and turned the possessed open sea black).
    deps.renderer.setClearColor(SCENE_BACKGROUND, 1);
    deps.renderer.clear();
    const restore = deps.packer.swapIn(mainScene);
    // GLSL captures ungraded linear radiance (colorIsLinearCapture); the water grades the bed once.
    surfaceLinearCapture.value = 1;
    try {
      camera.updateMatrixWorld();
      deps.renderer.render(groundRoot as unknown as Scene, camera);
      if (seabedScene !== null) deps.renderer.render(seabedScene, camera);
      for (const object of seabedObjects)
        if (object.parent !== null) deps.renderer.render(object as unknown as Scene, camera);
    } finally {
      surfaceLinearCapture.value = 0;
      restore();
    }
    deps.renderer.setClearColor(previousClear, previousAlpha);
    deps.renderer.setRenderTarget(null);
  };

  /**
   * The water surface for the R18b reflection pass: its meshes drawn once with the pass's material (the
   * twin restored right after) and the twin's kit. Returns false when no water mesh was in view.
   */
  const reflectiveWater = (): ReflectiveWaterSource => ({
    draw: (material: Material, camera: Camera) => {
      const meshes = waterMeshes();
      if (mainScene === null || waterRoot === null || meshes.length === 0) return false;
      const twins = meshes.map(mesh => mesh.material);
      const before = deps.renderer.info.render.drawCalls;
      const restore = deps.packer.swapIn(mainScene);
      for (const mesh of meshes) mesh.material = material;
      try {
        deps.renderer.render(waterRoot as unknown as Scene, camera);
      } finally {
        meshes.forEach((mesh, index) => { mesh.material = twins[index]!; });
        restore();
      }
      return deps.renderer.info.render.drawCalls > before;
    },
    get iceFloes() { return seabedObjects.size > 0; },
    kit: () => waterKitOf(waterMeshes()[0]?.material as Material | undefined) ?? null
  });

  return {
    isMainScene: (scene: Scene) => scene === mainScene,
    reflectiveWater,
    prepareScene,
    prewarmScenes,
    renderRefraction,
    setMainScene: (scene: Scene | null) => { mainScene = scene; }
  };
};

export type ScenePasses = ReturnType<typeof createScenePasses>;
