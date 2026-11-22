import { describe, expect, it } from "vitest";

import { NATIONS } from "../../island-of-settlers-shared/src/nations";
import { SCENARIO_NATIONS } from "../src/app/map-editor/scenario-form-controls";

describe("scenario start nation options", () => {
  it("offers every active nation from the shared catalog, all eight in catalog order", () => {
    expect(SCENARIO_NATIONS.map(option => option.value)).toEqual([...NATIONS]);
    expect(SCENARIO_NATIONS).toHaveLength(8);
    expect(SCENARIO_NATIONS.map(option => option.value)).toEqual(
      ["roman", "viking", "japanese", "nubian", "indigenous", "chinese", "persian", "maya"]
    );
  });
});
