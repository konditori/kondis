import { describe, expect, it } from "vitest";

import {
  RateMeter,
  formatBytes,
  formatClock,
  importToShow,
  matchesArchive,
  nextChunk,
  overallPercent,
  stepStates,
  type TakeoutImport,
} from "./progress";

const base: TakeoutImport = {
  importId: "00000000-0000-4000-8000-000000000001",
  status: "receiving",
  archive: { name: "export.zip", size: 100, received: 0, chunkSize: 16 },
  total: null,
  uploaded: 0,
  processed: 0,
  failed: 0,
  duplicates: 0,
  error: null,
  failures: [],
  createdAt: "2026-12-17T10:00:00.000Z",
  updatedAt: "2026-12-17T10:00:00.000Z",
};
const at = (changes: Partial<TakeoutImport>): TakeoutImport => ({
  ...base,
  ...changes,
});

describe("takeout progress", () => {
  it("weighs each step by its share and never shows 100 before the end", () => {
    expect(overallPercent(base)).toBe(0);
    expect(overallPercent(base, 50)).toBe(20);
    expect(overallPercent(at({ status: "scanning" }))).toBe(40);
    expect(
      overallPercent(
        at({ status: "uploading", total: 10, uploaded: 4, processed: 2 }),
      ),
    ).toBe(45 + 10 + 6);
    expect(
      overallPercent(
        at({ status: "processing", total: 10, uploaded: 10, processed: 10 }),
      ),
    ).toBe(99);
    expect(overallPercent(at({ status: "completed", total: 0 }))).toBe(100);
  });

  it("marks steps done, active and pending", () => {
    expect(stepStates(at({ status: "scanning" }))).toEqual({
      upload: "done",
      check: "active",
      unpack: "pending",
      import: "pending",
    });
    expect(
      stepStates(at({ status: "uploading", total: 4, processed: 1 })),
    ).toMatchObject({ unpack: "active", import: "active" });
    expect(stepStates(at({ status: "completed" }))).toMatchObject({
      import: "done",
    });
    expect(stepStates(at({ status: "failed" }))).toMatchObject({
      upload: "pending",
    });
  });

  it("shows a running import, or one that finished within the hour", () => {
    const now = Date.parse("2026-12-17T10:30:00.000Z");
    expect(importToShow([at({ status: "uploading" })], now)?.status).toBe(
      "uploading",
    );
    expect(importToShow([at({ status: "completed" })], now)?.status).toBe(
      "completed",
    );
    expect(
      importToShow([at({ status: "completed" })], now + 60 * 60 * 1000),
    ).toBeUndefined();
    expect(importToShow([at({ archive: null })], now)).toBeUndefined();
    expect(importToShow([], now)).toBeUndefined();
  });

  it("matches the file again by name and size and finds the next chunk", () => {
    const archive = {
      name: "export.zip",
      size: 40,
      received: 32,
      chunkSize: 16,
    };
    expect(matchesArchive({ name: "export.zip", size: 40 }, archive)).toBe(
      true,
    );
    expect(matchesArchive({ name: "export.zip", size: 41 }, archive)).toBe(
      false,
    );
    expect(nextChunk(archive)).toEqual({ start: 32, end: 40 });
    expect(nextChunk({ ...archive, received: 40 })).toBeNull();
  });

  it("formats sizes and clocks", () => {
    expect(formatBytes(54_000_000)).toBe("54 MB");
    expect(formatBytes(1_234_000_000)).toBe("1.2 GB");
    expect(formatBytes(1_234_000_000, "sv")).toBe("1,2 GB");
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(3725)).toBe("1:02:05");
  });

  it("smooths the transfer rate", () => {
    const meter = new RateMeter();
    meter.reset(0, 0);
    expect(meter.record(100, 100)).toBeNull();
    expect(meter.record(1000, 1000)).toBe(1000);
    expect(meter.record(4000, 2000)).toBe(1000 * 0.8 + 3000 * 0.2);
  });
});
