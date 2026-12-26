import * as Micro from "effect/Micro";
import { describe, expect, it, vi } from "vitest";

import {
  dropWaitingUploads,
  selectActivityFiles,
  uploadActivityFiles,
  type ActivityUploadItem,
} from "#lib/activity-upload-queue.ts";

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
        : Micro.void,
    );

    await expect(
      Micro.runPromise(uploadActivityFiles(items, upload)),
    ).resolves.toEqual({
      completedCount: 2,
      failedCount: 1,
    });

    expect(upload).toHaveBeenCalledTimes(3);
    expect(items.map((item) => item.status)).toEqual(["done", "error", "done"]);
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
          new Promise<void>((resolve) => {
            finishUpload = resolve;
          }),
      ),
    );

    const result = Micro.runPromise(uploadActivityFiles([item], upload));
    await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce());

    expect(item.status).toBe("uploading");
    finishUpload?.();
    await expect(result).resolves.toEqual({
      completedCount: 1,
      failedCount: 0,
    });
    expect(item.status).toBe("done");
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
    const upload = vi.fn(() => Micro.void);

    await expect(
      Micro.runPromise(uploadActivityFiles([completed, failed], upload)),
    ).resolves.toEqual({
      completedCount: 2,
      failedCount: 0,
    });

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(failed.file);
    expect(failed.status).toBe("done");
  });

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
          new Promise<void>((resolve, reject) => {
            sent.push({
              name: file.name,
              end: (error) => (error ? reject(error) : resolve()),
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
    await vi.waitFor(() => expect(statuses()[6]).toBe("done"));
    expect(statuses()[0]).toBe("uploading");
    sent[0].end();
    await expect(result).resolves.toEqual({
      completedCount: 6,
      failedCount: 1,
    });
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
    await expect(Promise.all(results)).resolves.toEqual([
      { completedCount: 5, failedCount: 0 },
      { completedCount: 2, failedCount: 0 },
    ]);
  });

  it("fails the files that wait when they are dropped, and sends the next choice", async () => {
    const { items, sent, upload, statuses } = heldUploads(6);
    const result = Micro.runPromise(uploadActivityFiles(items, upload));
    await vi.waitFor(() => expect(sent).toHaveLength(4));

    dropWaitingUploads();
    await vi.waitFor(() =>
      expect(statuses().slice(4)).toEqual(["error", "error"]),
    );
    await endAll(sent, 4);
    await expect(result).resolves.toEqual({
      completedCount: 4,
      failedCount: 2,
    });
    expect(sent).toHaveLength(4);

    const next = heldUploads(5);
    const nextResult = Micro.runPromise(
      uploadActivityFiles(next.items, next.upload),
    );
    await endAll(next.sent, 5);
    await expect(nextResult).resolves.toEqual({
      completedCount: 5,
      failedCount: 0,
    });
  });
});
