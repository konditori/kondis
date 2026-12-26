import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { bestEffortDistance } from "./best-efforts.ts";

it("knows the distance of every best effort the server ranks", () => {
  const constants = readFileSync(
    new URL("../../../server/src/constants.ts", import.meta.url),
    "utf8",
  );
  const ranked = [
    ...constants.matchAll(/type: '(\w+)',\s+distance: ([\d_.]+)/g),
  ].map(([, type, distance]) => [type, Number(distance.replaceAll("_", ""))]);

  expect(ranked.length).toBeGreaterThan(20);
  expect(ranked.map(([type]) => [type, bestEffortDistance(`${type}`)])).toEqual(
    ranked,
  );
});
