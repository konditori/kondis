import { describe, expect, it } from "vitest";

import { parseUnitSystem } from "#lib/units.ts";

describe("parseUnitSystem", () => {
  it("takes a unit system, and nothing for missing and unsupported values", () => {
    expect(parseUnitSystem("imperial")).toBe("imperial");
    expect(parseUnitSystem(undefined)).toBeUndefined();
    expect(parseUnitSystem("nautical")).toBeUndefined();
  });
});
