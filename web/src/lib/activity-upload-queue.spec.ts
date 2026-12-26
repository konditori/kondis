import { ActivityUploadStatus } from "@kondis/sdk/effect";
import * as Micro from "effect/Micro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  selectActivityFiles,
  uploadActivityFiles,
  waitForProcessing,
  type ActivityUploadItem,
} from "#lib/activity-upload-queue.ts";

const accepted = Micro.succeed({ uploadId: "upload" });
const makeFile = (name: string) => new File(["activity"], name);

describe("selectActivityFiles", () => {
  it("accepts every supported activity type, regardless of extension casing", () => {
    const selection = selectActivityFiles([
      makeFile("run.FIT"),
      makeFile("ride.tcx"),
      makeFile("walk.GpX"),
    ]);

    expect(selection.hasRejectedFiles).toBe(false);
    expect(selection.files).toEqual([
      { file: expect.objectContaining({ name: "run.FIT" }), status: "queued" },
      { file: expect.objectContaining({ name: "ride.tcx" }), status: "queued" },
      { file: expect.objectContaining({ name: "walk.GpX" }), status: "queued" },
    ]);
  });

  it("keeps valid files but reports when a selection includes unsupported files", () => {
    const selection = selectActivityFiles([
      makeFile("run.fit"),
      makeFile("notes.txt"),
    ]);

    expect(selection.hasRejectedFiles).toBe(true);
    expect(selection.files).toHaveLength(1);
    expect(selection.files[0].file.name).toBe("run.fit");
  });
});

describe("uploadActivityFiles", () => {
  it("uploads every queued file and preserves each individual result", async () => {
    const items: ActivityUploadItem[] = [
      { file: makeFile("one.fit"), status: "queued" },
      { file: makeFile("two.gpx"), status: "queued" },
      { file: makeFile("three.tcx"), status: "queued" },
    ];
    const upload = vi.fn((file: File) =>
      file.name === "two.gpx"
        ? Micro.fail(new Error("network failure"))
        : accepted,
    );

    await Micro.runPromise(uploadActivityFiles(items, upload));

    expect(upload).toHaveBeenCalledTimes(3);
    expect(items.map((item) => item.status)).toEqual([
      "processing",
      "error",
      "processing",
    ]);
  });

  it("marks a file as uploading until its request settles", async () => {
    const item: ActivityUploadItem = {
      file: makeFile("run.fit"),
      status: "queued",
    };
    let finishUpload: (() => void) | undefined;
    const upload = vi.fn(() =>
      Micro.promise(
        () =>
          new Promise<{ uploadId: string }>((resolve) => {
            finishUpload = () => resolve({ uploadId: "upload" });
          }),
      ),
    );

    const result = Micro.runPromise(uploadActivityFiles([item], upload));
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());

    expect(item.status).toBe("uploading");
    finishUpload?.();
    await result;
    expect(item).toMatchObject({ status: "processing", uploadId: "upload" });
  });

  it("retries failed files without re-uploading completed files", async () => {
    const completed = {
      file: makeFile("completed.fit"),
      status: "done",
    } as const;
    const failed = {
      file: makeFile("failed.fit"),
      status: "error",
    } as ActivityUploadItem;
    const upload = vi.fn(() => accepted);

    await Micro.runPromise(uploadActivityFiles([completed, failed], upload));

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(failed.file);
    expect(failed.status).toBe("processing");
  });

  it("keeps an activity whose event is faster than the answer", async () => {
    const item: ActivityUploadItem = {
      file: makeFile("run.fit"),
      status: "queued",
    };
    await Micro.runPromise(
      uploadActivityFiles([item], () =>
        Micro.sync(() => {
          item.status = "done";
          return { uploadId: "upload" };
        }),
      ),
    );
    expect(item.status).toBe("done");
  });
});

describe("waitForProcessing", () => {
  type Upload = Awaited<ReturnType<Parameters<typeof waitForProcessing>[1]>>;
  const items = (...ids: string[]): ActivityUploadItem[] =>
    ids.map((uploadId) => ({
      file: makeFile(`${uploadId}.fit`),
      status: "processing",
      uploadId,
    }));

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("tells which files became an activity and which could not be read", async () => {
    const files = items("new", "known", "corrupt");
    const uploads: Record<string, Upload> = {
      new: { status: ActivityUploadStatus.Parsed, activityId: "a1" },
      known: { status: ActivityUploadStatus.Duplicate, activityId: "a2" },
      corrupt: { status: ActivityUploadStatus.Failed, activityId: null },
    };
    const wait = waitForProcessing(files, async (id) => uploads[id]);
    await vi.advanceTimersByTimeAsync(3000);
    await wait;

    expect(files).toMatchObject([
      { status: "done", activityId: "a1" },
      { status: "skipped", activityId: "a2" },
      { status: "failed" },
    ]);
  });

  it("does not ask about files that events settle", async () => {
    const files = items("new");
    const getUpload = vi.fn();
    const wait = waitForProcessing(files, getUpload);
    await vi.advanceTimersByTimeAsync(500);
    files[0].status = "done";
    await vi.advanceTimersByTimeAsync(100);
    await wait;

    expect(getUpload).not.toHaveBeenCalled();
  });

  it("gives up when no file was settled for a minute", async () => {
    const files = items("first", "slow");
    const settled = vi.fn();
    void waitForProcessing(files, async (id) => {
      if (id === "slow") throw new Error("unavailable");
      return Date.now() - start > 50_000
        ? { status: ActivityUploadStatus.Parsed, activityId: "a1" }
        : { status: ActivityUploadStatus.Queued, activityId: null };
    }).then(settled);
    const start = Date.now();

    await vi.advanceTimersByTimeAsync(100_000);
    expect(files.map(({ status }) => status)).toEqual(["done", "processing"]);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settled).toHaveBeenCalled();
    expect(files[1].status).toBe("processing");
  });
});
