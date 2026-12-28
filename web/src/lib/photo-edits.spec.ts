import { describe, expect, it } from "vitest";

import { moved, photoChanges, sendPhotoChanges } from "#lib/photo-edits.ts";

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

describe("sendPhotoChanges", () => {
  /** A server that answers only when told, and the changes it was sent in the order they came. */
  function slowServer() {
    const sent: string[] = [];
    const answers = new Map<string, PromiseWithResolvers<void>>();
    const request = (name: string) => {
      sent.push(name);
      const answer = Promise.withResolvers<void>();
      answers.set(name, answer);
      return answer.promise;
    };
    /** Answers, then lets everything that waited for the answer run. */
    const settled = () => new Promise((resolve) => setTimeout(resolve));
    return {
      sent,
      requests: {
        remove: (id: string) => request(`remove ${id}`),
        reorder: ({ id, sortOrder }: { id: string; sortOrder: number }) =>
          request(`${id} to ${sortOrder}`),
      },
      answer: async (...names: string[]) => {
        for (const name of names) answers.get(name)!.resolve();
        await settled();
      },
      fail: async (name: string) => {
        answers.get(name)!.reject(new Error(name));
        await settled();
      },
    };
  }
  const places = (...ids: string[]) =>
    ids.map((id, sortOrder) => ({ id, sortOrder }));

  it("has four on their way at most, in the order of the changes", async () => {
    const { sent, requests, answer } = slowServer();
    const saved = sendPhotoChanges(
      { remove: [], reorder: places("a", "b", "c", "d", "e", "f") },
      requests,
    );
    await answer();
    expect(sent).toEqual(["a to 0", "b to 1", "c to 2", "d to 3"]);
    await answer("c to 2");
    expect(sent.slice(4)).toEqual(["e to 4"]);
    await answer("a to 0", "b to 1", "d to 3", "e to 4");
    expect(sent.slice(5)).toEqual(["f to 5"]);
    await answer("f to 5");
    await saved;
  });

  it("moves no photo before every removal has ended", async () => {
    const { sent, requests, answer } = slowServer();
    const saved = sendPhotoChanges(
      { remove: ["x", "y"], reorder: places("a") },
      requests,
    );
    await answer("remove y");
    expect(sent).toEqual(["remove x", "remove y"]);
    await answer("remove x");
    expect(sent.slice(2)).toEqual(["a to 0"]);
    await answer("a to 0");
    await saved;
  });

  it("sends no more after a failure, and reports it once the others have ended", async () => {
    const { sent, requests, answer, fail } = slowServer();
    let failure: unknown;
    void sendPhotoChanges(
      { remove: ["v", "w", "x", "y", "z"], reorder: places("a") },
      requests,
    ).catch((error: unknown) => (failure = error));
    await fail("remove w");
    await answer("remove v", "remove x");
    expect(failure).toBeUndefined();
    await fail("remove y");
    expect(failure).toEqual(new Error("remove w"));
    expect(sent).toEqual(["remove v", "remove w", "remove x", "remove y"]);
  });
});
