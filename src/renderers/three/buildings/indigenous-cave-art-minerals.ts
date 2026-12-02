import type { IndigenousBuildingMotif } from "../../../render-common/buildings/indigenous-building-motifs";
import { artEllipse, artLine, artPath, artPolygon, artRing } from "./indigenous-cave-art-primitives";

const ROCK = [[-.78,.55],[-.86,-.03],[-.47,-.65],[.18,-.72],[.79,-.24],[.72,.59],[-.78,.55]] as const;

/** Every resource has its own silhouette/internal marks, so hue is never the identifier. */
export const indigenousCaveMineral = (motif: IndigenousBuildingMotif, x:number,y:number) => {
  if (motif === "coal") return [[-.39,.28,.42],[.39,.30,.39],[0,-.36,.40]].some(([cx,cy,r]) =>
    artPolygon((x-cx!)/r!,(y-cy!)/r!,[[-.9,.65],[-1,-.1],[-.32,-.9],[.5,-.75],[1,.24],[.62,.85]]));
  if (motif === "iron") return artPath(x,y,ROCK,.05) ||
    artPath(x,y,[[-.63,.25],[-.20,-.12],[.06,-.06],[.57,-.43]],.06) ||
    artPath(x,y,[[-.38,.46],[.10,.17],[.39,.24],[.64,.03]],.04);
  if (motif === "gold") {
    if (artPath(x,y,ROCK,.045)) return true;
    return [[-.36,.1],[.27,-.23],[.35,.32]].some(([cx,cy]) =>
      artRing(x,y,cx!,cy!,.13,.04) || artLine(x,y,[cx!-.05,cy!],[cx!+.05,cy!],.025));
  }
  if (motif === "granite") return artPath(x,y,ROCK,.05) ||
    [[-.43,.21],[-.39,-.18],[.03,-.4],[.44,-.06],[.27,.35],[-.1,.23]].some(([cx,cy]) =>
      artEllipse(x,y,cx!,cy!,.055,.075));
  return false;
};
