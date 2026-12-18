import { describe, expect, it } from "vitest";

import { moved, photoChanges } from "#lib/photo-edits.ts";

const photos = [
  { id: "a", sortOrder: 0 },
  { id: "b", sortOrder: 1 },
  { id: "c", sortOrder: 2 },
];

describe("photoChanges", () => {
  it("asks for nothing when the photos are untouched", () => {
    expect(photoChanges(photos, ["a", "b", "c"])).toEqual({
      remove: [],
      reorder: [],
    });
  });

  it("removes a photo without renumbering the rest", () => {
    expect(photoChanges(photos, ["a", "c"])).toEqual({
      remove: ["b"],
      reorder: [],
    });
  });

  it("sends only the photos whose place moved", () => {
    expect(photoChanges(photos, ["c", "b", "a"])).toEqual({
      remove: [],
      reorder: [
        { id: "c", sortOrder: 0 },
        { id: "a", sortOrder: 2 },
      ],
    });
  });

  it("numbers the kept photos from zero after a removal and a move", () => {
    const gappy = [
      { id: "a", sortOrder: 0 },
      { id: "b", sortOrder: 4 },
      { id: "c", sortOrder: 9 },
    ];
    expect(photoChanges(gappy, ["c", "a"])).toEqual({
      remove: ["b"],
      reorder: [
        { id: "c", sortOrder: 0 },
        { id: "a", sortOrder: 1 },
      ],
    });
  });

  it("ignores photos it does not know", () => {
    expect(photoChanges(photos, ["a", "z", "b", "c"])).toEqual({
      remove: [],
      reorder: [],
    });
  });
});

describe("moved", () => {
  it("moves an item forward and back", () => {
    expect(moved(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moved(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
  });

  it("clamps the target to the list", () => {
    expect(moved(["a", "b"], 0, 9)).toEqual(["b", "a"]);
    expect(moved(["a", "b"], 1, -3)).toEqual(["b", "a"]);
    expect(moved(["a", "b"], 5, 0)).toEqual(["a", "b"]);
  });
});
