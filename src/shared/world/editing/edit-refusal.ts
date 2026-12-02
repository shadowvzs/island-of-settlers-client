/** Why a map edit was refused (the editor shows it as a hint). */
export type EditRefusal =
  | "belowSea" | "blocked" | "deepWater" | "notMineLand" | "noMinePlot" | "notWalkable" | "outside" | "river"
  | "steep" | "tooHigh" | "water";
