import { describe, expect, it } from "vitest";

import { nextChunk, retryDelay } from "#lib/chunk-upload.ts";

describe("nextChunk", () => {
  it.each([
    ["starts where the server stands", 0, { start: 0, end: 10 }],
    ["sends a full chunk from the middle", 10, { start: 10, end: 20 }],
    ["sends the rest after a chunk was cut off", 13, { start: 13, end: 23 }],
    ["ends the last chunk at the end of the file", 20, { start: 20, end: 25 }],
    ["has nothing left once the server holds the whole file", 25, null],
  ])("%s", (_, received, range) => {
    expect(nextChunk({ size: 25, received, chunkSize: 10 })).toEqual(range);
  });

  it("sends no empty chunk after a file of whole chunks", () => {
    const file = { size: 20, chunkSize: 10 };
    expect(nextChunk({ ...file, received: 10 })).toEqual({
      start: 10,
      end: 20,
    });
    expect(nextChunk({ ...file, received: 20 })).toBeNull();
  });
});

describe("retryDelay", () => {
  it("doubles from a second up to thirty", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(retryDelay)).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
    ]);
  });
});
