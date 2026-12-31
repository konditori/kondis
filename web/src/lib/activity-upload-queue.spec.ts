import { ActivityUploadStatus } from "@kondis/sdk/effect";
import * as Micro from "effect/Micro";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  selectActivityFiles,
  uploadActivityFiles,
  uploadedFile,
  waitForProcessing,
  type ActivityUploadItem,
} from "#lib/activity-upload-queue.ts";
import {
  UPLOAD_REQUEST_TIMEOUT_MS,
  withRequestTimeout,
} from "#lib/request-timeout.ts";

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

describe("uploading many files", () => {
  /** Files whose uploads stay open until the test ends them, in the order they were sent. */
  function heldUploads(count: number, prefix = "file") {
    const items = Array.from({ length: count }, (_, index) => ({
      file: makeFile(`${prefix}${index}.fit`),
      status: "queued",
    })) as ActivityUploadItem[];
    const sent: { name: string; end: (error?: Error) => void }[] = [];
    const upload = (file: File) =>
      Micro.tryPromise({
        try: () =>
          new Promise<{ uploadId: string }>((resolve, reject) => {
            sent.push({
              name: file.name,
              end: (error) =>
                error ? reject(error) : resolve({ uploadId: file.name }),
            });
          }),
        catch: (error) => error as Error,
      });
    const statuses = () => items.map((item) => item.status);
    return { items, sent, upload, statuses };
  }

  async function endAll(sent: { end: () => void }[], count: number) {
    for (let index = 0; index < count; index += 1) {
      await vi.waitFor(() => expect(sent.length).toBeGreaterThan(index));
      sent[index].end();
    }
  }

  it("sends four files at a time and starts the next when one ends, also when it fails", async () => {
    const { items, sent, upload, statuses } = heldUploads(7);
    const result = Micro.runPromise(uploadActivityFiles(items, upload));

    await vi.waitFor(() => expect(sent).toHaveLength(4));
    expect(statuses()).toEqual([
      ...Array(4).fill("uploading"),
      ...Array(3).fill("queued"),
    ]);

    sent[2].end(new Error("refused"));
    await vi.waitFor(() => expect(sent).toHaveLength(5));
    expect(sent[4].name).toBe("file4.fit");
    expect(statuses()).toEqual([
      "uploading",
      "uploading",
      "error",
      "uploading",
      "uploading",
      "queued",
      "queued",
    ]);

    // One slow file holds only its own place.
    for (const index of [1, 3, 4, 5, 6]) {
      await vi.waitFor(() => expect(sent.length).toBeGreaterThan(index));
      sent[index].end();
    }
    await vi.waitFor(() => expect(statuses()[6]).toBe("processing"));
    expect(statuses()[0]).toBe("uploading");
    sent[0].end();
    await result;
    expect(statuses()).toEqual([
      ...Array(2).fill("processing"),
      "error",
      ...Array(4).fill("processing"),
    ]);
  });

  it("shares the places between two choices of files", async () => {
    const first = heldUploads(5, "first");
    const second = heldUploads(2, "second");
    const sent = first.sent;
    const results = [
      Micro.runPromise(uploadActivityFiles(first.items, first.upload)),
      Micro.runPromise(uploadActivityFiles(second.items, first.upload)),
    ];

    await vi.waitFor(() => expect(sent).toHaveLength(4));
    expect(second.statuses()).toEqual(["queued", "queued"]);
    await endAll(sent, 7);
    await Promise.all(results);
    expect([...first.statuses(), ...second.statuses()]).toEqual(
      Array(7).fill("processing"),
    );
  });

  it("gives each file its whole time limit, however long the batch takes", async () => {
    vi.useFakeTimers();
    // The timer behind the real one is not faked.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException("Late", "TimeoutError")),
        ms,
      );
      return controller.signal;
    });
    try {
      // The line shares itself between the files under way. Four of them together need most of the limit, so all ten
      // at once would be too late.
      const fileMs = (UPLOAD_REQUEST_TIMEOUT_MS * 0.9) / 4;
      const underWay = new Set<{ left: number; end: () => void }>();
      const line = setInterval(() => {
        const share = 1000 / underWay.size;
        for (const file of underWay) {
          file.left -= share;
          if (file.left > 0) continue;
          underWay.delete(file);
          file.end();
        }
      }, 1000);
      const slowFetch = withRequestTimeout(
        (_, init) =>
          new Promise((resolve, reject) => {
            const file = { left: fileMs, end: () => resolve(new Response()) };
            underWay.add(file);
            init!.signal!.addEventListener("abort", () => {
              underWay.delete(file);
              reject(init!.signal!.reason);
            });
          }),
      );
      const { items, statuses } = heldUploads(10);
      const result = Micro.runPromise(
        uploadActivityFiles(items, () =>
          Micro.tryPromise({
            try: () =>
              slowFetch("/api/v1/upload/activity", {
                method: "POST",
                body: new FormData(),
              }).then(() => ({ uploadId: "upload" })),
            catch: (error) => error as Error,
          }),
        ),
      );
      await vi.advanceTimersByTimeAsync(11 * fileMs);
      await result;
      clearInterval(line);
      expect(statuses()).toEqual(Array(10).fill("processing"));
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});

describe("uploadedFile", () => {
  const item = (
    status: ActivityUploadItem["status"],
    more: Partial<ActivityUploadItem> = {},
  ): ActivityUploadItem => ({ file: makeFile("run.gpx"), status, ...more });

  it("does not take the event of one file for another with the same name", () => {
    const failed = item("error");
    const waiting = item("queued");
    const uploading = item("uploading");
    const sent = item("processing");
    expect(
      uploadedFile([failed, waiting, uploading, sent], "run.gpx", "a1"),
    ).toBe(sent);
    expect(uploadedFile([failed, waiting, uploading], "run.gpx", "a1")).toBe(
      uploading,
    );
    expect(
      uploadedFile([waiting, item("failed")], "run.gpx", "a1"),
    ).toBeUndefined();
    expect(uploadedFile([sent], "ride.gpx", "a1")).toBeUndefined();
  });

  it("finds a file whose activity is known already", () => {
    const known = item("done", { activityId: "a1" });
    expect(uploadedFile([item("processing"), known], "run.gpx", "a1")).toBe(
      known,
    );
  });

  it("believes the server when only its answer was lost", () => {
    const failed = item("error");
    expect(uploadedFile([failed], "run.gpx", "a1")).toBe(failed);
  });
});
