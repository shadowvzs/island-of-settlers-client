import { DMath } from "../../math/deterministic-math";
import { somePropNear } from "../prop-cell-index";
import { isDecorativeTreeForm, setTreeFormDecorative } from "../tree-forms";
import type { WorldData } from "../world-data";
import type { Brush } from "./brush";
import { TREE_PROPS } from "./prop-removal";

/**
 * The map maker's decorative tree brush: marks (or clears) the trees and saplings under the brush as
 * decorative, never felled by woodcutters and never counted as wood. The flag lives in the tree's
 * form byte, so the map file, undo history and every prop copy carry it. Returns the changed props.
 */
export const setDecorativeTreesInBrush = (
  world: WorldData, brush: Pick<Brush, "radius" | "x" | "z">, decorative: boolean
) => {
  const { form, types, x, z } = world.props;
  const changed: number[] = [];
  somePropNear(world, brush.x, brush.z, brush.radius, index => {
    if (!TREE_PROPS.has(types[index]!) || isDecorativeTreeForm(form[index]!) === decorative) return false;
    if (DMath.hypot(x[index]! - brush.x, z[index]! - brush.z) > brush.radius) return false;
    form[index] = setTreeFormDecorative(form[index]!, decorative);
    changed.push(index);
    return false;
  });
  return changed;
};

/** The standing decorative trees (the editor's markers). */
export const listDecorativeTrees = (world: WorldData) => {
  const { count, form, types } = world.props;
  const trees: number[] = [];
  for (let index = 0; index < count; index++)
    if (TREE_PROPS.has(types[index]!) && isDecorativeTreeForm(form[index]!)) trees.push(index);
  return trees;
};
