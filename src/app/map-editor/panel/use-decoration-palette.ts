import { useLingui } from "@lingui/react";
import { useMemo, useState } from "react";

import { translateMessage } from "../../../shared/i18n/translate";
import { findDecorationEntry, listDecorationEntries } from "../../../shared/world/editing/decoration-registry";
import { type DecorationPaletteEditor, PALETTE_MODE, type PaletteSource } from "../decoration-palette-editor";
import { MAP_EDITOR_MESSAGES as M } from "../messages";
import {
  ALL_CATEGORIES, filterPaletteTiles, getPaletteCategoryTabs, getPaletteStatus, getTileTitle, getVariantOptions,
  toPaletteRows, toPaletteTile
} from "./decoration-palette-helpers";
import { useSection } from "./use-section";

const useFailedIcons = () => {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const onIconError = (id: string) => setFailed(previous => new Set(previous).add(id));
  return { failed, onIconError };
};

/** The palette's prepared view: category tabs, filtered tiles, the selected model's options and status. */
export const useDecorationPalette = (editor: DecorationPaletteEditor, source: PaletteSource) => {
  const { i18n } = useLingui();
  const { field, view } = useSection(editor.sections[source]);
  const { failed, onIconError } = useFailedIcons();
  const entries = useMemo(() => listDecorationEntries().filter(entry => entry.source === source), [source]);
  const categoryIds = useMemo(() => [ALL_CATEGORIES, ...new Set(entries.map(entry => entry.category))], [entries]);
  const activeCategory = categoryIds.includes(view.category) ? view.category : ALL_CATEGORIES;
  const categories = useMemo(() => getPaletteCategoryTabs(activeCategory, i18n, entries),
    [activeCategory, entries, i18n]);
  const tiles = useMemo(() => entries.map(entry => toPaletteTile(entry, i18n)), [entries, i18n]);
  const shown = useMemo(() => filterPaletteTiles(tiles, activeCategory, view.search),
    [activeCategory, tiles, view.search]);
  const entry = findDecorationEntry(view.selected);
  const visibleEntry = entry?.source === source ? entry : undefined;
  const selectedTile = tiles.find(tile => tile.id === view.selected);
  return {
    categories,
    categoriesLabel: translateMessage(i18n, M.palette.categories),
    emptyText: translateMessage(i18n, M.palette.empty),
    gridLabel: translateMessage(i18n, M.palette.section),
    placeActive: view.mode === PALETTE_MODE.place,
    removeActive: view.mode === PALETTE_MODE.remove,
    rotation: field("rotation"),
    scale: field("scale"),
    scaleLimits: visibleEntry?.source === "ground" ? visibleEntry.scale : null,
    search: view.search,
    searchLabel: translateMessage(i18n, M.palette.search),
    searchPlaceholder: translateMessage(i18n, M.palette.searchPlaceholder),
    selectedTitle: selectedTile ? getTileTitle(selectedTile) : "",
    status: getPaletteStatus(shown.length, tiles.length, view.placed, view.blocked),
    tiles: toPaletteRows(shown, view.selected, failed),
    variant: field("variant"),
    variantOptions: getVariantOptions(visibleEntry, i18n),
    onCategory: (category: string) => editor.setCategory(source, category),
    onIconError,
    onPick: editor.select,
    onPlace: () => editor.startPlacing(source),
    onRemove: () => editor.startRemoving(source),
    onSearch: (search: string) => editor.setSearch(source, search)
  };
};

export type DecorationPaletteView = ReturnType<typeof useDecorationPalette>;
