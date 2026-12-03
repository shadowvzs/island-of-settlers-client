import type { Random } from "../../../shared/world/rng";
import { MeshBuilder, normalize, type Vec3 } from "../mesh-builder";
import { add, fromAngles } from "../tree-parts";
import { addHeadBody } from "./flower-heads";
import { pickTone, RIVER_GREENS, RIVER_ROOT_SHADE, shaded } from "./plant-colors";
import {
  addBlade,
  addStemTube,
  type Attach,
  attachAlong,
  getHeading,
  getTip,
  growStem,
  type Stem
} from "./plant-parts";

const PLUME: Vec3 = [0.52, 0.42, 0.34];

/** A point near the clump centre: stalks rise from one root zone, never from one pixel. */
const rootPoint = (random: Random, spread: number): Attach => {
  const angle = random() * Math.PI * 2;
  const distance = Math.sqrt(random()) * spread;
  return { path: 0, position: [Math.cos(angle) * distance, -0.01, Math.sin(angle) * distance] };
};

/** Long narrow leaves from the base, arching outwards (cattail, reed and sedge bases). */
const addBaseLeaves = (
  builder: MeshBuilder,
  random: Random,
  count: number,
  size: { length: [number, number]; spread: number; width: number }
) => {
  for (let index = 0; index < count; index += 1) {
    builder.detail = index % 3 === 2;
    const root = rootPoint(random, size.spread);
    const color = pickTone(RIVER_GREENS, random, 0.1);
    addBlade(
      builder,
      root,
      {
        arch: 0.3 + random() * 0.7,
        azimuth: random() * Math.PI * 2,
        lean: 0.08 + random() * 0.35,
        length: size.length[0] + random() * (size.length[1] - size.length[0]),
        segments: 3,
        tipFlutter: 0.6,
        width: size.width
      },
      shaded(color, random, RIVER_ROOT_SHADE)
    );
  }
  builder.detail = false;
};

const addReedLeaves = (builder: MeshBuilder, stalk: Stem, color: Vec3, random: Random) => {
  const leaves = 2 + Math.floor(random() * 3);
  for (let leaf = 0; leaf < leaves; leaf += 1) {
    builder.detail = leaf > 1;
    addBlade(
      builder,
      attachAlong(stalk, 0.18 + leaf * 0.17 + random() * 0.08),
      {
        arch: 0.7 + random() * 0.5,
        azimuth: random() * Math.PI * 2,
        lean: 0.5 + random() * 0.4,
        length: 0.16 + random() * 0.12,
        segments: 2,
        tipFlutter: 1,
        width: 0.024
      },
      shaded(color, random, RIVER_ROOT_SHADE)
    );
  }
  builder.detail = false;
};

/** Reed: dense thin stalk fan, leaves along the stalks, a few bent and dry, some plumes. */
export const createReeds = (random: Random, variant: number) => {
  const builder = new MeshBuilder();
  const stalks = 10 + variant * 3;
  addBaseLeaves(builder, random, 6, { length: [0.14, 0.24], spread: 0.08, width: 0.026 });
  for (let index = 0; index < stalks; index += 1) {
    const bent = random() < 0.12;
    const root = rootPoint(random, 0.09);
    const stalk = growStem(
      {
        bend: bent ? -0.14 : 0.01,
        direction: fromAngles(random() * Math.PI * 2, Math.PI / 2 - 0.05 - random() * 0.2),
        length: 0.55 + random() * 0.4,
        start: root.position,
        steps: 3,
        wobble: 0.04
      },
      random
    );
    const color = pickTone(RIVER_GREENS, random, 0.14);
    addStemTube(builder, stalk, [0.009, 0.004], 3, shaded(color, random, RIVER_ROOT_SHADE));
    addReedLeaves(builder, stalk, color, random);
    if (random() < 0.4) {
      const axis = normalize(add(getHeading(stalk, 1), [0, -0.5, 0]));
      addHeadBody(
        builder,
        getTip(stalk),
        axis,
        [0.1, 0.018],
        shaded(PLUME, random, RIVER_ROOT_SHADE)
      );
    }
  }
  return builder.finish({ contactRadius: 0.2, flex: 1.05 });
};

/** Sedge / wet grass: a low fountain of arching blades from one dark root zone. */
export const createSedge = (random: Random, variant: number) => {
  const builder = new MeshBuilder();
  const blades = 24 + variant * 7;
  for (let index = 0; index < blades; index += 1) {
    builder.detail = index % 3 === 2;
    const color = pickTone(RIVER_GREENS, random, 0.08);
    addBlade(
      builder,
      rootPoint(random, 0.05),
      {
        arch: 0.7 + random() * 0.7,
        azimuth: random() * Math.PI * 2,
        lean: 0.12 + random() * 0.55,
        length: 0.2 + random() * 0.18,
        segments: 3,
        tipFlutter: 0.7,
        width: 0.024
      },
      shaded(color, random, { floor: 0.32, reach: 0.12 })
    );
  }
  builder.detail = false;
  return builder.finish({ contactRadius: 0.18, flex: 0.75 });
};
