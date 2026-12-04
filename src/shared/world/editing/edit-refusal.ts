/** Why a map edit was refused (the editor shows it as a hint). */
export type EditRefusal =
  | "belowSea" | "blocked" | "deepWater" | "notMineLand" | "noMinePlot" | "notWalkable" | "outside"
  | "rampEnds" | "rampLayoutEdge" | "rampLayoutRamp" | "rampLayoutRock" | "rampLayoutStart"
  | "rampLayoutWall" | "rampLayoutWater" | "rampSteep" | "river" | "steep" | "tooHigh" | "water";
