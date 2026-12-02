import {
  createFormationParams, type CrownTile, type FormationKind, type FormationParams, isRockType, MAX_ROCK_FORMATIONS,
  rockFormations, validRockFormations
} from "../../shared/world/rock-formations";
import type { WorldData } from "../../shared/world/world-data";
import type { EditorHistory } from "./editor-history";
import type { EditorStore } from "./editor-store";
import { editorMessage, type EditorText, MAP_EDITOR_MESSAGES as M } from "./messages";
import {
  applyShapeFields, createFormationSeed, FORMATION_PALETTE, type FormationFields, getFormationSiteRefusal,
  isCrownTile, rerollFormationSeed, toFormationFields, toFormationOption, toFormationPoint
} from "./rock-formation-helpers";
import { createSectionStore, type FieldOption, keepOption } from "./section-store";

/** Rebuilds the meshes of the listed formations' chunks (both sides of an edit). */
export type RefreshFormations = (formations: readonly FormationParams[]) => void;

const SHAPE_FIELDS: readonly (keyof FormationFields)[] = [
  "angular", "baseRadius", "capRadius", "crownRadius", "faceCount", "facetAmplitude", "height", "jointCount",
  "leanX", "leanZ", "middleRadius", "passageAngle", "passageHalfWidth", "passageSpring", "satellites", "seed"
];

const createFormationSection = () => createSectionStore({
  ...toFormationFields(createFormationParams(FORMATION_PALETTE[0]!, 0, 0, 0)),
  crownPickerOpen: false,
  defaultMaterial: "",
  options: [] as readonly FieldOption[],
  selected: ""
});

/**
 * Rock formations of the Cliffs & Rocks tab (plan v2, Goal B): pick a kind, click the map to place it with
 * the kind's defaults, the map's default material and the chosen crown tile; the placed list selects one to
 * change its shape, material, crown tile and seed, move or delete it. Every write is one undo step and
 * rebuilds the touched chunks.
 */
export const createRockFormationEditor = (world: WorldData, store: EditorStore, history: EditorHistory,
  onEdit: () => boolean | void, refreshFormations: RefreshFormations) => {
  const section = createFormationSection();
  const selectedIndex = () => {
    const index = Number(section.get().selected);
    return section.get().selected !== "" && index < rockFormations(world).length ? index : -1;
  };
  const selected = (): FormationParams | undefined => rockFormations(world)[selectedIndex()];
  const showSelected = () => {
    const formation = selected();
    if (formation) section.update(toFormationFields(formation));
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
  /** Writes the list as one undo step (an empty list is no formations at all) and rebuilds its chunks. */
  const write = (formations: FormationParams[]) => {
    if (onEdit() === false) return false;
    const before = rockFormations(world);
    history.transaction(() => {
      world.rockFormations = formations.length ? formations : undefined;
    });
    refreshFormations([...before, ...formations]);
    render();
    return true;
  };
  const isValid = (formation: FormationParams) => validRockFormations([formation], world.cellsX, world.cellsZ);
  /** Replaces the selected formation when the change stays valid; false when refused. */
  const changeSelected = (change: (formation: FormationParams) => FormationParams, done: EditorText) => {
    const formation = selected();
    if (!formation) return refuse(M.rocks.hints.chooseFormation);
    const changed = change(formation);
    const siteRefusal = getFormationSiteRefusal(world, changed);
    if (siteRefusal) return refuse(siteRefusal);
    if (!isValid(changed)) return refuse(M.rocks.hints.invalid);
    const index = selectedIndex();
    if (!write(rockFormations(world).map((other, row) => (row === index ? changed : other)))) return false;
    store.setHint(done);
    return true;
  };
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
    const formations = rockFormations(world);
    if (formations.length >= MAX_ROCK_FORMATIONS) {
      refuse(editorMessage(M.rocks.hints.limit, { count: MAX_ROCK_FORMATIONS }));
      return;
    }
    const point = toFormationPoint(clicked);
    const siteRefusal = getFormationSiteRefusal(world, point);
    if (siteRefusal) { refuse(siteRefusal); return; }
    const formation = createFormationParams(kind, point.x, point.z,
      createFormationSeed(world, point, formations.length));
    if (world.rockMaterialDefault) formation.rockType = world.rockMaterialDefault;
    const { crownTile } = section.get();
    if (isCrownTile(crownTile)) formation.crownTile = crownTile;
    if (!write([...formations, formation])) return;
    section.update({ selected: String(formations.length) });
    showSelected();
    store.setHint(M.rocks.hints.placed);
  };
  const apply = () => {
    if (!section.reportValidity(...SHAPE_FIELDS)) return;
    changeSelected(formation => applyShapeFields(formation, section.get()), M.rocks.hints.applied);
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
  /** The crown tile picker: picking a tile sets the field (next placement, Apply) and closes it. */
  const toggleCrownPicker = () => section.update({ crownPickerOpen: !section.get().crownPickerOpen });
  const pickCrownTile = (crownTile: CrownTile) => section.update({ crownPickerOpen: false, crownTile });
  history.subscribe(render);
  render();
  return {
    apply,
    limits: { x: world.cellsX - 1.01, z: world.cellsZ - 1.01 },
    move,
    newSeed,
    pick,
    pickCrownTile,
    remove,
    section,
    select: (value: string) => {
      section.update({ selected: value });
      showSelected();
    },
    setDefaultMaterial,
    stamp,
    toggleCrownPicker
  };
};

export type RockFormationEditor = ReturnType<typeof createRockFormationEditor>;
