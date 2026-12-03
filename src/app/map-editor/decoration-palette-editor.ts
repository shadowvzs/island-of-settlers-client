import type { RoadDecorationItemId } from "../../../../island-of-settlers-shared/src/road-decoration-items";
import type { RoadDecorationGhostFrame } from "../../render-common/renderer-contract";
import {
  createMapDecorationLayout, type MapDecorationLayout
} from "../../shared/settlement/map-decoration-layout";
import { allocateAuthoredObjectId } from "../../shared/world/authored-object-ids";
import {
  type DecorationEntry, findDecorationEntry, listDecorationEntries, type PlacedDecorationEntry
} from "../../shared/world/editing/decoration-registry";
import {
  isGroundDecorationSpacingClear, isPointSpacingClear
} from "../../shared/world/editing/decoration-spacing";
import { sampleSmooth } from "../../shared/world/grid-geometry";
import { type MapDecoration, mapDecorations, MAX_MAP_DECORATIONS } from "../../shared/world/map-decorations";
import type { WorldData } from "../../shared/world/world-data";
import type { DecorationEditor } from "./decoration-editor";
import type { EditorHistory } from "./editor-history";
import type { EditorStore } from "./editor-store";
import { type EditorText, MAP_EDITOR_MESSAGES as M } from "./messages";
import { warnScriptObjectRemoved } from "./script-object-warning";
import { createSectionStore } from "./section-store";

/** Palette tool values: place the selected model, remove the decoration at a click. */
export const PALETTE_MODE = { place: 0, remove: 1 } as const;
/** Click radius that finds a placed decoration model to remove (world units). */
const REMOVE_RADIUS = 1.5;
const NO_FRAMES: ReturnType<MapDecorationLayout["frames"]> = [];

const REFUSALS: Readonly<Record<string, EditorText>> = {
  "decoration-obstructed": M.palette.refusal.obstructed,
  "decoration-spacing": M.palette.refusal.spacing,
  "road-traffic-obstructed": M.palette.refusal.roadTraffic,
  "under-rock": M.palette.refusal.underRock,
  "uneven-support-ground": M.palette.refusal.uneven
};
const refusalMessage = (reason: string) => REFUSALS[reason] ?? M.palette.refusal.ground;

const toRadians = (degrees: number) => (((degrees % 360) + 360) % 360) * Math.PI / 180;

/** The nearest authored decoration model within the remove radius, or -1. */
const findMapDecoration = (decorations: readonly MapDecoration[], point: { x: number; z: number }) => {
  let found = -1;
  let best = REMOVE_RADIUS * REMOVE_RADIUS;
  decorations.forEach((decoration, index) => {
    const distance = (decoration.x - point.x) ** 2 + (decoration.z - point.z) ** 2;
    if (distance > best) return;
    found = index;
    best = distance;
  });
  return found;
};

/** The two palettes: natural ground props (Vegetation tab) and decoration models (Objects tab). */
export type PaletteSource = DecorationEntry["source"];
export const PALETTE_SOURCES: readonly PaletteSource[] = ["ground", "placed"];

const firstEntryOf = (source: PaletteSource) => listDecorationEntries().find(entry => entry.source === source)!;
const defaultVariant = (entry: DecorationEntry) => (entry.source === "placed" ? entry.items[0]! : "");

/** One palette's own selection, search, category and tool state. */
const createPaletteSection = (source: PaletteSource) => {
  const first = firstEntryOf(source);
  return createSectionStore({
    blocked: 0, category: "", mode: -1, placed: 0, rotation: "0", scale: "1", search: "",
    selected: first.id, variant: defaultVariant(first)
  });
};
export type PaletteSection = ReturnType<typeof createPaletteSection>;

/**
 * The decoration palettes: natural props go through the ground decoration editor (world props);
 * decoration models are authored map rows measured with the game's own decoration placement rules.
 * Each palette keeps its own selection, and the place/remove tool acts on the palette that started it.
 * Both share the editor's undo history.
 */
export const createDecorationPaletteEditor = (world: WorldData, store: EditorStore, history: EditorHistory,
  ground: DecorationEditor, onEdit: () => boolean | void) => {
  const sections: Readonly<Record<PaletteSource, PaletteSection>> = {
    ground: createPaletteSection("ground"), placed: createPaletteSection("placed")
  };
  let active: PaletteSource = "ground";
  const section = () => sections[active];
  let layout: MapDecorationLayout | undefined;
  let layoutKey = "";
  let layoutRows: readonly MapDecoration[] | undefined;
  let revision = 0;
  const getLayout = () => {
    const key = `${revision}:${world.buildRevision ?? 0}:${world.terrainRevision ?? 0}`;
    const rows = mapDecorations(world);
    if (!layout || key !== layoutKey || rows !== layoutRows) {
      layout = createMapDecorationLayout(world);
      layoutKey = key;
      layoutRows = rows;
    }
    return layout;
  };
  const refreshCounts = () => {
    const placed = mapDecorations(world).length;
    sections.placed.update({ blocked: placed ? getLayout().blocked().length : 0, placed });
  };
  const selectedEntry = () => findDecorationEntry(section().get().selected) ?? firstEntryOf(active);
  const selectedItem = (entry: PlacedDecorationEntry) => {
    const variant = sections.placed.get().variant as RoadDecorationItemId;
    return entry.items.includes(variant) ? variant : entry.items[0]!;
  };
  const rotation = () => toRadians(section().valueAsNumber("rotation") || 0);
  const syncMode = () => {
    const tool = store.getState().tool;
    const mode = tool?.kind === "decorationPalette" ? tool.value : -1;
    for (const source of PALETTE_SOURCES) sections[source].update({ mode: source === active ? mode : -1 });
  };
  /** Makes `source` the palette the place/remove tool acts on. */
  const activate = (source: PaletteSource) => {
    active = source;
    syncMode();
  };
  store.subscribe(syncMode);
  history.subscribe(() => { revision++; refreshCounts(); });
  refreshCounts();

  /** Writes the map's authored decoration rows (one canonical source, no scenario copy). */
  const writeDecorations = (decorations: MapDecoration[] | undefined) => {
    if (onEdit() === false) return false;
    history.transaction(() => {
      world.authoredDecorations = decorations;
    });
    return true;
  };
  /** Adds a model row with a new map-file id (never a deleted row's id); false when the id space is full. */
  const addDecoration = (row: Omit<MapDecoration, "id">) => {
    if (onEdit() === false) return false;
    let added = false;
    history.transaction(() => {
      const id = allocateAuthoredObjectId(world);
      if (id === null) return;
      world.authoredDecorations = [...mapDecorations(world), { id, ...row }];
      added = true;
    });
    return added;
  };
  const placeModel = (entry: PlacedDecorationEntry, point: { x: number; z: number }) => {
    const decorations = mapDecorations(world);
    if (decorations.length >= MAX_MAP_DECORATIONS) { store.setHint(M.palette.placeLimit, true); return; }
    const item = selectedItem(entry), yaw = rotation();
    const result = getLayout().plan(item, point, yaw);
    if (!result.ok) { store.setHint(refusalMessage(result.reason), true); return; }
    if (!addDecoration({ item, x: point.x, yaw, z: point.z })) {
      store.setHint(M.palette.placeLimit, true);
      return;
    }
    store.setHint(M.palette.placed);
  };
  const placeAt = (point: { x: number; z: number }) => {
    const entry = selectedEntry();
    if (entry.source === "placed") { placeModel(entry, point); return; }
    if (!section().reportValidity("rotation", "scale")) return;
    if (!isGroundDecorationSpacingClear(world, point) || !isPointSpacingClear(getLayout().centresNear(point), point)) {
      store.setHint(M.palette.refusal.spacing, true);
      return;
    }
    ground.placeAt(point, {
      propKind: entry.propKind, rotation: rotation(), scale: section().valueAsNumber("scale") || 1
    });
  };
  /** Removes the nearest decoration model; false when none is within reach. */
  const removeModelAt = (point: { x: number; z: number }) => {
    const decorations = mapDecorations(world);
    const index = findMapDecoration(decorations, point);
    if (index < 0) return false;
    const objectId = decorations[index]!.id;
    const remaining = decorations.filter((_, row) => row !== index);
    // An empty list is no authored decorations at all, so the map matches one that never had any.
    writeDecorations(remaining.length ? remaining : undefined);
    warnScriptObjectRemoved(world, store, objectId);
    return true;
  };
  /** The remove tool only touches its own palette's kind: models on Objects, natural props on Vegetation. */
  const removeAt = (point: { x: number; z: number }) => {
    const removed = active === "placed" ? removeModelAt(point) : ground.removeAt(point);
    if (removed) { store.setHint(M.palette.removed); return; }
    store.setHint(M.palette.removeNothing, true);
  };
  /** The selected model's renderer ghost at the hover point while placing a decoration model. */
  let ghost: RoadDecorationGhostFrame | null = null;
  let ghostKey = "";
  const getGhost = (hover: { x: number; z: number } | null) => {
    const entry = selectedEntry();
    if (!hover || section().get().mode !== PALETTE_MODE.place || entry.source !== "placed") return null;
    const item = selectedItem(entry), yaw = rotation();
    const layout = getLayout();
    const key = `${item}:${hover.x.toFixed(2)}:${hover.z.toFixed(2)}:${yaw}:${layoutKey}:${revision}`;
    if (key === ghostKey && ghost) return ghost;
    const result = layout.plan(item, hover, yaw);
    const position = result.ok ? result.position :
      [hover.x, sampleSmooth(world, world.heights, hover.x, hover.z), hover.z] as const;
    ghost = { item, position, valid: result.ok, yaw };
    ghostKey = key;
    return ghost;
  };
  return {
    /** Placed decoration models for the renderer (only rows the placement rules accept). */
    frames: () => (mapDecorations(world).length ? getLayout().frames() : NO_FRAMES),
    getGhost,
    sections,
    /** Picks a palette entry and its place tool (picking the active entry again puts the tool away). */
    select: (id: string) => {
      const entry = findDecorationEntry(id);
      if (!entry) return;
      const own = sections[entry.source];
      const reselect = active === entry.source && own.get().selected === id &&
        own.get().mode === PALETTE_MODE.place;
      const scale = entry.source === "ground" ? String(Math.min(entry.scale.max, Math.max(entry.scale.min,
        own.valueAsNumber("scale") || 1))) : own.get().scale;
      const variant = own.get().selected === id ? own.get().variant : defaultVariant(entry);
      own.update({ scale, selected: id, variant });
      activate(entry.source);
      if (reselect) { store.clearTool(); return; }
      store.selectTool("decorationPalette", PALETTE_MODE.place);
    },
    setCategory: (source: PaletteSource, category: string) => sections[source].update({ category }),
    setSearch: (source: PaletteSource, search: string) => sections[source].update({ search }),
    startPlacing: (source: PaletteSource) => {
      activate(source);
      store.selectTool("decorationPalette", PALETTE_MODE.place);
    },
    startRemoving: (source: PaletteSource) => {
      const toggleOff = active === source;
      activate(source);
      if (toggleOff) store.toggleTool("decorationPalette", PALETTE_MODE.remove);
      else store.selectTool("decorationPalette", PALETTE_MODE.remove);
    },
    stamp: (point: { x: number; z: number }) => {
      if (section().get().mode === PALETTE_MODE.remove) removeAt(point);
      else placeAt(point);
    }
  };
};

export type DecorationPaletteEditor = ReturnType<typeof createDecorationPaletteEditor>;
