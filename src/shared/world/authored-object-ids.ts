import type { MapDecoration } from "./map-decorations";
import type { MapScenario, ScenarioPoint } from "./map-scenario";

/**
 * Stable map-file object ids. Units, buildings and decoration models share one id space, allocated from the
 * never-decreasing `WorldData.nextAuthoredObjectId` counter: a deleted object's id is never handed out again.
 * Scripts and actors reference authored objects only by these ids.
 */
export const MAX_AUTHORED_OBJECT_ID = 1_000_000;

/** The collections that carry map-file object ids, in their deterministic file order. */
export type AuthoredObjectKind = "building" | "decoration" | "unit";

export interface AuthoredObjectRow extends ScenarioPoint {
  id: number;
  kind: AuthoredObjectKind;
}

/** The map-owned object collections: the scenario's units/buildings and the map decoration rows. */
export interface MapAuthoredObjects {
  authoredDecorations?: MapDecoration[];
  nextAuthoredObjectId?: number;
  scenario?: Pick<MapScenario, "buildings" | "units">;
}

/** Every authored object that has an id: units, buildings, then map decoration rows (file order). */
export const listAuthoredObjects = (objects: MapAuthoredObjects): AuthoredObjectRow[] => {
  const rows: AuthoredObjectRow[] = [];
  for (const { id, x, z } of objects.scenario?.units ?? []) rows.push({ id, kind: "unit", x, z });
  for (const { id, x, z } of objects.scenario?.buildings ?? []) rows.push({ id, kind: "building", x, z });
  for (const { id, x, z } of objects.authoredDecorations ?? []) {
    if (id !== undefined) rows.push({ id, kind: "decoration", x, z });
  }
  return rows;
};

/** The authored object with this map-file id, or undefined when the map no longer has it. */
export const findAuthoredObject = (objects: MapAuthoredObjects, id: number) =>
  listAuthoredObjects(objects).find(row => row.id === id);

/** The largest id in use (0 for none). */
export const maxAuthoredObjectId = (objects: MapAuthoredObjects) =>
  listAuthoredObjects(objects).reduce((max, row) => Math.max(max, row.id), 0);

/** The next free id: the counter, never below `max + 1` (a hand-edited file without a counter). */
const nextFreeId = (objects: MapAuthoredObjects) =>
  Math.max(objects.nextAuthoredObjectId ?? 1, maxAuthoredObjectId(objects) + 1);

/**
 * Allocates a new map-file object id and advances the counter; null when the id space is exhausted. The counter
 * belongs to the world, so an undo that removes a created object rewinds it together with the object.
 */
export const allocateAuthoredObjectId = (objects: MapAuthoredObjects): number | null => {
  const id = nextFreeId(objects);
  if (id > MAX_AUTHORED_OBJECT_ID) return null;
  objects.nextAuthoredObjectId = id + 1;
  return id;
};

/**
 * One-time normalization on load: decoration models without an id get one in row order after the largest
 * existing id, and the counter is seeded above every authored object when the file has none. Deterministic,
 * and a map without authored objects stays untouched. Returns whether anything changed.
 */
export const assignAuthoredObjectIds = (objects: MapAuthoredObjects) => {
  const decorations = objects.authoredDecorations ?? [];
  const hasObjects = decorations.length > 0 || (objects.scenario?.units.length ?? 0) > 0 ||
    (objects.scenario?.buildings.length ?? 0) > 0;
  if (!hasObjects) return false;
  let next = nextFreeId(objects);
  const initial = next;
  for (const row of decorations) {
    if (row.id === undefined) row.id = next++;
  }
  if (next === initial && objects.nextAuthoredObjectId === initial) return false;
  objects.nextAuthoredObjectId = next;
  return true;
};

/** A map-file object id: a whole number in 1..MAX_AUTHORED_OBJECT_ID. */
export const isAuthoredObjectId = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MAX_AUTHORED_OBJECT_ID;

/** A map-authored object counter: a whole number in 1..MAX_AUTHORED_OBJECT_ID + 1. */
export const isAuthoredObjectCounter = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 &&
  (value as number) <= MAX_AUTHORED_OBJECT_ID + 1;

/** Structural check of the scenario's own ids; map validation also checks the map decoration rows and counter. */
export const validScenarioObjectIds = (scenario: Pick<MapScenario, "buildings" | "units">) => {
  const ids = new Set<number>();
  for (const { id } of [...scenario.units, ...scenario.buildings]) {
    if (!isAuthoredObjectId(id) || ids.has(id)) return false;
    ids.add(id);
  }
  return true;
};

/**
 * Structural check of the shared id space: every id is unique across the scenario and the map decorations,
 * and a stored counter is above every id (it never decreases, so it cannot fall behind an allocated id).
 */
export const validAuthoredObjectIds = (objects: MapAuthoredObjects) => {
  const ids = new Set<number>();
  for (const { id } of listAuthoredObjects(objects)) {
    if (!isAuthoredObjectId(id) || ids.has(id)) return false;
    ids.add(id);
  }
  const counter = objects.nextAuthoredObjectId;
  if (counter === undefined) return true;
  return isAuthoredObjectCounter(counter) && [...ids].every(id => id < counter);
};
