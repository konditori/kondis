import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ActivityImage } from "#lib/types.ts";
import {
  FirewallBlock,
  MAX_CHUNK_FAILURES,
  OffsetConflict,
  TransientError,
  VideoUploadFailed,
  nextVideoChunk,
  percent,
  retryDelay,
  sendVideoChunks,
  type ActivityVideoUpload,
  type VideoChunkTransport,
} from "#lib/video-upload.ts";
import { videoUploads } from "#lib/video-upload.svelte.ts";

describe("nextVideoChunk", () => {
  it("starts where the server stands and sends a full chunk", () => {
    expect(nextVideoChunk({ size: 25, received: 10, chunkSize: 10 })).toEqual({
      start: 10,
      end: 20,
    });
  });

  it("ends the last chunk at the end of the file", () => {
    expect(nextVideoChunk({ size: 25, received: 20, chunkSize: 10 })).toEqual({
      start: 20,
      end: 25,
    });
  });

  it("has nothing left once the server holds the whole file", () => {
    expect(
      nextVideoChunk({ size: 25, received: 25, chunkSize: 10 }),
    ).toBeNull();
  });
});

describe("retryDelay", () => {
  it("doubles from a second up to thirty", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(retryDelay)).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
    ]);
  });
});

describe("percent", () => {
  it("reads 100 only when done", () => {
    expect(percent(0.999)).toBe(99);
    expect(percent(1)).toBe(99);
    expect(percent(1, true)).toBe(100);
    expect(percent(0.426)).toBe(42);
  });
});

/**
 * A server that holds `received` bytes of a `size`-byte video in `chunkSize` chunks.
 * `faults` decides, per PUT, whether it fails and how; a fault can still store the chunk,
 * like a response lost on the way back.
 */
function fakeServer(
  size: number,
  chunkSize: number,
  faults: (
    put: number,
    start: number,
  ) => { error: Error; stored?: boolean } | undefined = () => undefined,
) {
  let received = 0;
  const puts: number[] = [];
  const pauses: number[] = [];
  let statusCalls = 0;
  const state = (): ActivityVideoUpload => ({
    video: {
      id: "video-1",
      status: received >= size ? "pending" : "uploading",
    } as ActivityImage,
    upload: { size, received, chunkSize },
  });
  const transport: VideoChunkTransport = {
    async send({ start, end }, _signal, onProgress) {
      puts.push(start);
      const fault = faults(puts.length, start);
      if (fault?.stored || !fault) {
        if (start > received) throw new OffsetConflict();
        if (start === received) {
          expect(end - start).toBe(Math.min(chunkSize, size - start));
          onProgress(end);
          received = end;
        }
      }
      if (fault) throw fault.error;
      return state();
    },
    async status() {
      statusCalls += 1;
      return state();
    },
    async pause(ms) {
      pauses.push(ms);
    },
  };
  return {
    transport,
    state,
    puts,
    pauses,
    get statusCalls() {
      return statusCalls;
    },
  };
}

const start = (size: number, chunkSize: number, received = 0) => ({
  video: { id: "video-1", status: "uploading" } as ActivityImage,
  upload: { size, received, chunkSize },
});

describe("sendVideoChunks", () => {
  it("sends every chunk in order and ends when the server converts", async () => {
    const server = fakeServer(25, 10);
    const sent: number[] = [];
    const result = await sendVideoChunks(
      start(25, 10),
      server.transport,
      new AbortController().signal,
      undefined,
      (bytes) => sent.push(bytes),
    );
    expect(server.puts).toEqual([0, 10, 20]);
    expect(sent).toEqual([10, 20, 25]);
    expect(result.video.status).toBe("pending");
    expect(result.upload.received).toBe(25);
  });

  it("asks the server where it stands after a conflict and goes on from there", async () => {
    const server = fakeServer(30, 10);
    // This browser believes the server holds 20 bytes; it holds none.
    const result = await sendVideoChunks(
      start(30, 10, 20),
      server.transport,
      new AbortController().signal,
    );
    expect(server.statusCalls).toBe(1);
    expect(server.puts).toEqual([20, 0, 10, 20]);
    expect(result.upload.received).toBe(30);
  });

  it("retries the network with growing pauses", async () => {
    const server = fakeServer(20, 10, (put) =>
      put === 2 || put === 3 ? { error: new TransientError() } : undefined,
    );
    await sendVideoChunks(
      start(20, 10),
      server.transport,
      new AbortController().signal,
    );
    expect(server.puts).toEqual([0, 10, 10, 10]);
    expect(server.pauses).toEqual([1_000, 2_000]);
  });

  it("continues after the stored chunk whose answer was lost", async () => {
    // The second chunk lands, but its answer never arrives; three tries later the
    // loop asks the server, which already holds it.
    const server = fakeServer(30, 10, (put) =>
      put === 2
        ? { error: new TransientError(), stored: true }
        : put === 3 || put === 4
          ? { error: new TransientError() }
          : undefined,
    );
    const result = await sendVideoChunks(
      start(30, 10),
      server.transport,
      new AbortController().signal,
    );
    expect(server.puts).toEqual([0, 10, 10, 10, 20]);
    expect(server.statusCalls).toBe(1);
    expect(result.upload.received).toBe(30);
  });

  it("gives up after a firewall refuses the same chunk three times", async () => {
    const server = fakeServer(20, 10, (put) =>
      put >= 2 ? { error: new FirewallBlock("ray-1") } : undefined,
    );
    await expect(
      sendVideoChunks(
        start(20, 10),
        server.transport,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ reason: "blocked", ray: "ray-1" });
    expect(server.puts).toEqual([0, 10, 10, 10]);
  });

  it("gives up after too many failures in a row", async () => {
    const server = fakeServer(20, 10, () => ({ error: new TransientError() }));
    await expect(
      sendVideoChunks(
        start(20, 10),
        server.transport,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(VideoUploadFailed);
    expect(server.puts).toHaveLength(MAX_CHUNK_FAILURES);
  });

  it("stops on a refusal that another try would not change", async () => {
    const server = fakeServer(20, 10, () => ({ error: new Error("400") }));
    await expect(
      sendVideoChunks(
        start(20, 10),
        server.transport,
        new AbortController().signal,
      ),
    ).rejects.toThrow("400");
    expect(server.puts).toEqual([0]);
  });

  it("stops when cancelled", async () => {
    const controller = new AbortController();
    const server = fakeServer(30, 10, (put) => {
      if (put === 1) controller.abort(new Error("cancelled"));
      return undefined;
    });
    await expect(
      sendVideoChunks(start(30, 10), server.transport, controller.signal),
    ).rejects.toThrow("cancelled");
    expect(server.puts).toEqual([0]);
  });

  it("stops when the server takes no more chunks", async () => {
    const server = fakeServer(30, 10);
    const result = await sendVideoChunks(
      {
        ...start(30, 10),
        video: { id: "video-1", status: "failed" } as ActivityImage,
      },
      server.transport,
      new AbortController().signal,
    );
    expect(server.puts).toEqual([]);
    expect(result.video.status).toBe("failed");
  });
});

it("names the formats the server takes when it does not take a video's", () => {
  const video = new File(["x"], "climb.MKV", { type: "video/x-matroska" });
  const error = videoUploads.add("activity", video, {
    maxBytes: 100,
    extensions: [".mp4", ".mov"],
  });

  expect(error).toBe("This video format is not supported. Use .mp4, .mov.");
  expect(videoUploads.items).toEqual([]);
});

describe("videos added before the page was reloaded", () => {
  type Video = Pick<ActivityImage, "id" | "status" | "progress" | "error">;
  const upload = { size: 100, received: 100, chunkSize: 100 };
  const base = { progress: null, error: null };
  let server: Video[];
  let requests: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    server = [];
    requests = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit = {}) => {
        requests.push(`${init.method ?? "GET"} ${path}`);
        const id = path.split("/").at(-1);
        if (init.method === "DELETE") {
          server = server.filter((video) => video.id !== id);
          return new Response(null, { status: 204 });
        }
        if (id === "videos")
          return Response.json(
            server
              .filter((video) => video.status !== "ready")
              .map((video) => ({
                video,
                upload,
                filename: `${video.id}.mov`,
              })),
          );
        const video = server.find((candidate) => candidate.id === id);
        return video
          ? Response.json({ video, upload })
          : new Response(null, { status: 404 });
      }),
    );
  });

  afterEach(() => {
    for (const { key } of videoUploads.items) videoUploads.remove(key);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows a video the server is converting, and follows it until it is ready", async () => {
    server = [{ ...base, id: "ride", status: "pending" }];
    await videoUploads.resume("activity");
    expect(videoUploads.forActivity("activity")).toMatchObject([
      { id: "ride", name: "ride.mov", phase: "processing", progress: null },
    ]);

    server = [{ ...base, id: "ride", status: "processing", progress: 0.4 }];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(videoUploads.items).toMatchObject([
      { phase: "processing", progress: 0.4 },
    ]);

    server = [{ ...base, id: "ride", status: "ready" }];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(videoUploads.items).toMatchObject([{ phase: "ready" }]);
  });

  it("shows why a video could not be converted, and removes it from the server", async () => {
    server = [
      {
        ...base,
        id: "ride",
        status: "failed",
        error: "The video is longer than 30 minutes",
      },
    ];
    await videoUploads.resume("activity");
    expect(videoUploads.items).toMatchObject([
      {
        phase: "failed",
        error:
          "This video could not be processed. The video is longer than 30 minutes",
      },
    ]);

    await videoUploads.cancel(videoUploads.items[0]!.key);
    expect(requests.at(-1)).toBe(
      "DELETE /api/v1/activities/activity/images/ride",
    );
    expect(videoUploads.items).toEqual([]);
  });

  it("shows each video once", async () => {
    server = [{ ...base, id: "ride", status: "processing" }];
    await Promise.all([
      videoUploads.resume("activity"),
      videoUploads.resume("activity"),
    ]);

    expect(videoUploads.items).toHaveLength(1);
  });

  it("shows nothing when the server does not answer", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(null, { status: 404 })),
    );
    await videoUploads.resume("activity");

    expect(videoUploads.items).toEqual([]);
  });
});
