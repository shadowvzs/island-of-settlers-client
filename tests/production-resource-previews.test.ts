import { describe, expect, it } from "vitest";

import { getProductionResourceInput } from "../src/app/settlement-ui/building-details/production-resource-input";
import { MATERIAL_TIER_GROUPS } from "../src/shared/settlement/advanced-material-production";

describe("native production source previews", () => {
  it("resolves an exported image for every natural-source building and nation", () => {
    for (const type of [17, 18, 19, 20, 22, 35, 37]) {
      const input = getProductionResourceInput(type);
      expect(input, `building ${type}`).not.toBeNull();
      expect(input?.source).toMatch(/\.(png|webp)/);
    }
    for (const { logs, stone } of MATERIAL_TIER_GROUPS) for (const [type, ware] of [[17, logs], [19, stone]] as const)
      expect(getProductionResourceInput(type, "roman", undefined, ware)?.source, ware).toMatch(/\.(png|webp)/);
    for (const nation of ["roman", "viking", "nubian", "japanese"] as const)
      expect(getProductionResourceInput(5, nation)?.source, nation).toMatch(/\.(png|webp)/);
  });
});
