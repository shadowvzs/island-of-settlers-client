import { type BuildingSite, isFormationNearBuilding } from "../../shared/world/editing/formation-building-clearance";
import {
  createFormationParams, type CrownTile, type FormationCut, type FormationKind, type FormationParams, isRockType,
  MAX_FORMATION_TERRACES, MAX_ROCK_FORMATIONS, rockFormations, validRockFormations
} from "../../shared/world/rock-formations";
import type { WorldData } from "../../shared/world/world-data";
import type { EditorHistory } from "./editor-history";
import type { EditorStore } from "./editor-store";
import { editorMessage, type EditorText, MAP_EDITOR_MESSAGES as M } from "./messages";
import { fitArch, type FittedArch } from "./rock-arch-fit";
import { type ArchSpan, readArchShape, toArchSpanFormation } from "./rock-arch-span";
import { createArchSpanPlacer } from "./rock-arch-span-placer";
import {
  CARVE_GATE_HEIGHT, CARVE_GATE_WIDTH, CARVE_HEIGHT, CARVE_RADIUS, createFormationCarver, getCarveRingRadius,
  toCarveSettings
} from "./rock-formation-carve";
import {
  applyCrownFields, applyShapeFields, createFormationSeed, DEFAULT_TERRACE_FIELDS, FORMATION_PALETTE,
  type FormationFields, getFormationSiteRefusal, rerollFormationSeed, type TerraceFieldName, toFormationFields,
  toFormationOption, toFormationPoint
} from "./rock-formation-helpers";
import { createSectionStore, type FieldOption, keepOption } from "./section-store";

/** Rebuilds the meshes of the listed formations' chunks (both sides of an edit). */
export type RefreshFormations = (formations: readonly FormationParams[]) => void;
/** The buildings formations keep clear of (authored and live). */
export type ListBuildingSites = () => readonly BuildingSite[];

const SHAPE_FIELDS: readonly Exclude<keyof FormationFields, "terraces">[] = [
  "angular", "archThickness", "archWidth", "baseRadius", "capRadius", "crownPlants", "crownRadius", "crownTrees",
  "faceCount", "facetAmplitude", "gateHeight", "gateRoundness", "gateWidth", "height", "jointCount", "leanX", "leanZ",
  "middleRadius", "passageAngle", "satellites", "seed"
];

const createFormationSection = () => createSectionStore({
  ...toFormationFields(createFormationParams(FORMATION_PALETTE[0]!, 0, 0, 0)),
  carveGateHeight: String(CARVE_GATE_HEIGHT.fallback),
  carveGateWidth: String(CARVE_GATE_WIDTH.fallback),
  carveHeight: String(CARVE_HEIGHT.fallback),
  carveRadius: String(CARVE_RADIUS.fallback),
  carveShape: "sphere",
  crownPickerOpen: false,
  cutCount: 0,
  defaultMaterial: "",
  options: [] as readonly FieldOption[],
  selected: ""
});

/**
 * Rock formations of the Cliffs & Rocks tab (plan v2, Goal B): pick a kind, click the map to place it with
 * the kind's defaults, the map's default material and the chosen crown tile, plants and trees; the placed list
 * selects one to change its shape, material, crown, terraces and seed, move or delete it. The carve brush adds cuts
 * to the nearest formation. Every write (a whole carve stroke) is one undo step and rebuilds the touched chunks.
 * Placing, changing or moving a formation keeps its rock clear of buildings and their entrances (carving only
 * removes rock).
 */
export const createRockFormationEditor = (world: WorldData, store: EditorStore, history: EditorHistory,
  onEdit: () => boolean | void, refreshFormations: RefreshFormations, listBuildings: ListBuildingSites) => {
  const section = createFormationSection();
  const selectedIndex = () => {
    const index = Number(section.get().selected);
    return section.get().selected !== "" && index < rockFormations(world).length ? index : -1;
  };
  const selected = (): FormationParams | undefined => rockFormations(world)[selectedIndex()];
  const showSelected = () => {
    const formation = selected();
    if (!formation) { section.update({ cutCount: 0 }); return; }
    section.update({ ...toFormationFields(formation), cutCount: formation.cuts.length });
  };
  const render = () => {
    const options = rockFormations(world).map(toFormationOption);
    section.update({
      defaultMaterial: world.rockMaterialDefault ?? "",
      options,
      selected: keepOption(options, section.get().selected)
    });
    showSelected();
  };
  const refuse = (hint: EditorText) => {
    store.setHint(hint, true);
    return false;
  };
  /**
   * Writes the list (an empty list is no formations at all) inside the recorded undo step and rebuilds its
   * chunks (by default those of every formation before and after; `touched` narrows them): `history.transaction`
   * is one step per write, a stroke step lasts until the stroke ends.
   */
  const writeWith = (record: (assign: () => void) => void) =>
    (formations: FormationParams[], touched?: readonly FormationParams[]) => {
      if (onEdit() === false) return false;
      const before = rockFormations(world);
      record(() => {
        world.rockFormations = formations.length ? formations : undefined;
      });
      refreshFormations(touched ?? [...before, ...formations]);
      render();
      return true;
    };
  const write = writeWith(history.transaction);
  const writeInStroke = writeWith(assign => {
    history.begin();
    assign();
  });
  const replaceAt = (index: number, changed: FormationParams) =>
    rockFormations(world).map((other, row) => (row === index ? changed : other));
  const isValid = (formation: FormationParams) => validRockFormations([formation], world.cellsX, world.cellsZ);
  /** Why the formation may not stand there (invalid, or its rock too close to a building), or null. */
  const getRefusal = (formation: FormationParams, checkBuildings: boolean): EditorText | null => {
    if (!isValid(formation)) return M.rocks.hints.invalid;
    if (checkBuildings && isFormationNearBuilding(world, formation, listBuildings())) {
      return M.rocks.hints.nearBuilding;
    }
    return null;
  };
  /**
   * Replaces the selected formation when the change stays valid (and, unless it only takes carve cuts back, clear of
   * buildings); false when refused.
   */
  const changeSelected = (change: (formation: FormationParams) => FormationParams, done: EditorText,
    checkBuildings = true) => {
    const formation = selected();
    if (!formation) return refuse(M.rocks.hints.chooseFormation);
    const changed = change(formation);
    const siteRefusal = getFormationSiteRefusal(world, changed);
    if (siteRefusal) return refuse(siteRefusal);
    const refusal = getRefusal(changed, checkBuildings);
    if (refusal) return refuse(refusal);
    if (!write(replaceAt(selectedIndex(), changed))) return false;
    store.setHint(done);
    return true;
  };
  /** Adds a new formation (the crown fields and the map's default material) and selects it; false when refused. */
  const placeNew = (formation: FormationParams, sites: readonly { x: number; z: number }[]) => {
    const formations = rockFormations(world);
    if (formations.length >= MAX_ROCK_FORMATIONS) {
      return refuse(editorMessage(M.rocks.hints.limit, { count: MAX_ROCK_FORMATIONS }));
    }
    for (const site of sites) {
      const siteRefusal = getFormationSiteRefusal(world, site);
      if (siteRefusal) return refuse(siteRefusal);
    }
    const placed = applyCrownFields(formation, section.get());
    if (world.rockMaterialDefault) placed.rockType = world.rockMaterialDefault;
    const refusal = getRefusal(placed, true);
    if (refusal) return refuse(refusal);
    if (!write([...formations, placed])) return false;
    section.update({ selected: String(formations.length) });
    showSelected();
    return true;
  };
  /** The hint of an arch whose gate or mass was fitted (owner 2026-12-02), or null. */
  const toFitHint = ({ fits, formation }: FittedArch): EditorText | null => {
    if (fits.length === 0) return null;
    return editorMessage(M.rocks.hints.archFitted, {
      gateHeight: formation.gateHeight, gateWidth: formation.gateWidth, height: formation.height,
      width: formation.archWidth
    });
  };
  /**
   * The arch of two end clicks: placed with its derived centre, direction and width; its height, thickness and gate
   * come from the panel (fitted: the arch grows around a gate that needs it).
   */
  const placeArchSpan = (span: ArchSpan) => {
    const seed = createFormationSeed(world, span.centre, rockFormations(world).length);
    const fitted = fitArch(toArchSpanFormation(span, seed, readArchShape(section.get())));
    if (!placeNew(fitted.formation, [span.centre, span.endA, span.endB])) return false;
    const width = { width: fitted.formation.archWidth };
    const fitHint = toFitHint(fitted);
    if (span.clamp === "long") store.setHint(editorMessage(M.rocks.hints.archSpanLong, width), true);
    else if (span.clamp === "short") store.setHint(editorMessage(M.rocks.hints.archSpanShort, width), true);
    else store.setHint(fitHint ?? M.rocks.hints.archPlaced);
    return true;
  };
  const archSpan = createArchSpanPlacer({ place: placeArchSpan, store });
  /** Picking a kind arms placement; picking it again puts the tool away. */
  const pick = (kind: FormationKind) => {
    const index = FORMATION_PALETTE.indexOf(kind);
    if (index < 0) return;
    store.toggleTool("rockFormation", index);
    if (store.getState().tool) store.setHint(M.rocks.hints.click);
  };
  /** Places the armed kind's defaults at the point with the map's default material (else the kind's). */
  const stamp = (clicked: { x: number; z: number }) => {
    const kind = FORMATION_PALETTE[store.getState().tool?.value ?? -1];
    if (!kind) return;
    const point = toFormationPoint(clicked);
    const formation = createFormationParams(kind, point.x, point.z,
      createFormationSeed(world, point, rockFormations(world).length));
    if (placeNew(formation, [point])) store.setHint(M.rocks.hints.placed);
  };
  /**
   * Applies the fields; an arch is fitted first (its gate clamps in a lowered or narrowed arch, a raised or widened
   * gate grows the arch), with a hint.
   */
  const apply = () => {
    if (!section.reportValidity(...SHAPE_FIELDS)) return;
    let fitted: FittedArch | null = null;
    const changed = changeSelected(formation => {
      fitted = fitArch(applyShapeFields(formation, section.get()), formation);
      return fitted.formation;
    }, M.rocks.hints.applied);
    const fitHint = changed && fitted ? toFitHint(fitted) : null;
    if (fitHint) store.setHint(fitHint);
  };
  const move = () => {
    if (!section.reportValidity("x", "z")) return;
    const point = toFormationPoint({ x: section.valueAsNumber("x"), z: section.valueAsNumber("z") });
    changeSelected(formation => ({ ...formation, ...point }), M.rocks.hints.moved);
  };
  const remove = () => {
    const index = selectedIndex();
    if (index < 0) { refuse(M.rocks.hints.chooseFormation); return; }
    if (write(rockFormations(world).filter((_, row) => row !== index))) store.setHint(M.rocks.hints.removed);
  };
  /** A new seed in the field; with a selected formation it is reshaped at once (seed with reroll). */
  const newSeed = () => {
    const seed = rerollFormationSeed(section.valueAsNumber("seed"));
    section.update({ seed: String(seed) });
    if (!selected()) return;
    changeSelected(formation => ({ ...formation, seed }), M.rocks.hints.newSeed);
  };
  /** The map-wide material of new formations ("" returns to each kind's own material). */
  const setDefaultMaterial = (value: string) => {
    const material = isRockType(value) ? value : undefined;
    if (material === world.rockMaterialDefault || onEdit() === false) return;
    history.transaction(() => {
      world.rockMaterialDefault = material;
    });
    render();
    store.setHint(M.rocks.hints.defaultMaterialSet);
  };
  const updateTerraces = (change: (terraces: FormationFields["terraces"]) => FormationFields["terraces"]) =>
    section.update({ terraces: change(section.get().terraces) });
  /** A new terrace row in the fields (Apply writes the rows to the selected formation). */
  const addTerrace = () => {
    if (section.get().terraces.length >= MAX_FORMATION_TERRACES) {
      refuse(editorMessage(M.rocks.hints.terraceLimit, { count: MAX_FORMATION_TERRACES }));
      return;
    }
    updateTerraces(terraces => [...terraces, DEFAULT_TERRACE_FIELDS]);
    store.setHint(M.rocks.hints.terraceAdded);
  };
  const removeTerrace = (index: number) => {
    updateTerraces(terraces => terraces.filter((_, row) => row !== index));
    store.setHint(M.rocks.hints.terraceRemoved);
  };
  const setTerraceField = (index: number, name: TerraceFieldName, value: string) =>
    updateTerraces(terraces => terraces.map((terrace, row) =>
      (row === index ? { ...terrace, [name]: value } : terrace)));
  /** Picking Carve arms the carve brush; picking it again puts it away. */
  const pickCarve = () => {
    store.toggleTool("rockCarve");
    if (store.getState().tool) store.setHint(M.rocks.hints.carveClick);
  };
  /** A carved formation becomes the selected one, so Undo last cut and Clear cuts act on it. */
  const writeCut = (index: number, changed: FormationParams) => {
    if (!isValid(changed)) return refuse(M.rocks.hints.invalid);
    section.update({ selected: String(index) });
    // A cut keeps the formation in place: only its own chunks rebuild (drag strokes write many cuts).
    if (!writeInStroke(replaceAt(index, changed), [changed])) return false;
    store.setHint(M.rocks.hints.carved);
    return true;
  };
  const carve = createFormationCarver({ readFields: section.get, refuse, world, writeCut });
  /** The ring of the carve brush: the sphere radius or half the gate width (the sphere default while invalid). */
  const getCarveRadius = () => {
    const settings = toCarveSettings(section.get());
    return settings ? getCarveRingRadius(settings) : CARVE_RADIUS.fallback;
  };
  const changeCuts = (change: (cuts: readonly FormationCut[]) => FormationCut[], done: EditorText) => {
    if (selected()?.cuts.length === 0) { refuse(M.rocks.hints.noCuts); return; }
    changeSelected(formation => ({ ...formation, cuts: change(formation.cuts) }), done, false);
  };
  const undoLastCut = () => changeCuts(cuts => cuts.slice(0, -1), M.rocks.hints.cutUndone);
  const clearCuts = () => changeCuts(() => [], M.rocks.hints.cutsCleared);
  /** The crown tile picker: picking a tile sets the field (next placement, Apply) and closes it. */
  const toggleCrownPicker = () => section.update({ crownPickerOpen: !section.get().crownPickerOpen });
  const pickCrownTile = (crownTile: CrownTile) => section.update({ crownPickerOpen: false, crownTile });
  history.subscribe(render);
  render();
  return {
    addTerrace,
    apply,
    archSpan,
    carve,
    clearCuts,
    getCarveRadius,
    limits: { x: world.cellsX - 1.01, z: world.cellsZ - 1.01 },
    move,
    newSeed,
    pick,
    pickCarve,
    pickCrownTile,
    remove,
    removeTerrace,
    section,
    select: (value: string) => {
      section.update({ selected: value });
      showSelected();
    },
    setDefaultMaterial,
    setTerraceField,
    stamp,
    toggleCrownPicker,
    undoLastCut
  };
};

export type RockFormationEditor = ReturnType<typeof createRockFormationEditor>;
