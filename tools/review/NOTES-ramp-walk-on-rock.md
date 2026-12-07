# wip/ramp-walk-on-rock: status (2026-12-07)

Branch from master c10a1f2. NOT merged.

## Changes
- `cliff-skirt-grid.ts`, `walkRockLevel`: a walked lip is clamped to the highest heightfield corner of its final
  cell. Without the clamp, the smoothing overshoot past a wall's edge read 12.1 on an 11.5 plateau, which made the w24
  corner-left rim jog.
- `cliff-skirt-grid.ts`, `dropRockSpecks`: a ramp rock lip takes its neighbours' median when all of these hold:
  - it stands over LEVEL_STEP_LIMIT apart from 7 of its 8 neighbours, all the same way;
  - those 7 neighbours agree on one level.

  Hairpin slots (mixed tiers) are untouched. This fixes the owner-flagged w24 wall-end spike/flaps
  (switchback-w24 gameplay view, about 1160..1400 x 0..340).
- `ramp-view-gates.test.ts`: shard bounds raised, coordinator-accepted:
  - slot: 801 to 815;
  - tall wall: 398 to 408;
  - bend: 8254 to 8256.

  Reason: the clamp removes the lip overshoot, and the visuals are better. Holes are unchanged.

## Verified
- Full layout captures, High and Minimal, same layout as master; diffed against c10a1f2. Equal or better:
  - w24 wall-end spike gone;
  - dark slot and detached column edge gone;
  - top flaps gone;
  - s16 inner corner equal or cleaner;
  - the rim step shift was accepted by the coordinator.
- Fixture dumps against master 83ac604 (zz-sidefx):
  - terrace, plain-1x6, plain-3x8, plain-nested and ramp-review are byte-identical;
  - switchback moved by at most 0.04;
  - turn-left skirt vertices moved, but a software render from 4 yaws, full and lite, shows 0-2 px difference.
- Targeted tests pass with the new bounds: cliff-skirt, ramp-slot(-rule), ramp-relief, face-upright.
  ramp-view-gates is not rerun after the bound edit.

## Not verified
- Dump-world hole/shard metrics at 200,80, 200,85, 163,81, 174,105, 225,50, 174,60, 142,211, 59,118, 176,200
  and 174,229 against c10a1f2. The run was stopped at the session switch.
- `ramp-view-gates` rerun with the raised bounds.
- tsc.

## Next steps
1. Finish the merge check:
   - run the metrics above;
   - run ramp-view-gates and tsc;
   - scan for symlinks with `git diff --summary master...wip/ramp-walk-on-rock | grep 120000`;
   - fast-forward master only if all are equal or better.
2. Work on wip/ramp-wall-edge-slivers, recreated from the new master, in this order:
   1. Rim sawtooth teeth along diagonal wall tops (owner-flagged, master has them too): light/dark teeth along the
      w24 wall top. The terrain top vertices near the edge at stair-stepped diagonal cells: steep terrain at y11,
      e.g. 179,202, 178,200, 168,189, 181,211.
   2. The s16 inner-corner column: it must read as one continuous rock face, with triplanar texture not stretched,
      no flap at the foot, and no separate-sheet edges.
   3. Shard drops at 174,105 and 163,81 (concave pocket corners, foot slivers).
   - Keep the owner-praised rounded, weathered ramp-side rock edge.

## Scratch probes (untracked tests/zz-*; never commit them; recreate as needed)
- zz-griddump: CH=x0,x1,z0,z1 and LOG; writes the skirt grid low/high/lip per point of the layout dump world.
- zz-steep: CENTRES, CELLS, TOP, SPAN and LOG; counts steep-terrain rays per cell.
- zz-holes2: CENTRES, RAYLEN, CELLS and LOG; counts open-air holes.
- zz-flaps: skirt vertices above flat top cells.
- zz-render: a software ortho render of a world (PPM), for fixture worlds with no capture.
- zz-sidefx: WORLDS and OUT; fixture mesh dumps.
- The layout dump world: rl-m/minimal-layout-world.json from `RAMP_DUMP=1 RAMP_SET=layout` ramp-review.
- Captures: `OUTPUT_DIR=... RAMP_SET=layout [RAMP_ONLY=...] RAMP_QUALITIES=high|minimal npx tsx
  tools/review/ramp-review.ts`. Compare only when the `{...}` bounds lines match the reference run, because the
  layout is sometimes placed differently.
