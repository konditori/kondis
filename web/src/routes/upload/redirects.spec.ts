import { isRedirect } from "@sveltejs/kit";
import { describe, expect, it } from "vitest";

import { load as activity } from "./activity/+page";
import { load as strava } from "./strava/+page";
import { load as strengthlog } from "./strengthlog/+page";
import { load as trainImport } from "../train/import/+page";

const target = (load: () => unknown) => {
  try {
    load();
  } catch (error) {
    if (isRedirect(error)) return [error.status, error.location];
    throw error;
  }
  throw new Error("Expected a redirect");
};

describe("moved upload pages", () => {
  it("send old links to where each page lives now", () => {
    expect(target(strava)).toEqual([308, "/settings/import/strava"]);
    expect(target(strengthlog)).toEqual([308, "/settings/import/strengthlog"]);
    expect(target(trainImport)).toEqual([308, "/settings/import/strengthlog"]);
    expect(target(activity)).toEqual([308, "/upload"]);
  });
});
