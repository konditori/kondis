import { describe, expect, it } from "vitest";

import {
  pickedPhotos,
  sendPhotos,
  type PickedPhoto,
} from "#lib/photo-upload.ts";
import { RequestTimeoutError } from "#lib/request-timeout.ts";

const photo = (name: string) => new File(["photo"], name);
const photos = (count: number): PickedPhoto[] =>
  Array.from({ length: count }, (_, index) => ({
    file: photo(`${index + 1}.jpg`),
    label: `${index + 1}.jpg`,
  }));
const labels = (list: PickedPhoto[]) => list.map(({ label }) => label);

/** An error as the SDK throws it for an answer with this status. */
const answered = (status: number) =>
  Object.assign(new Error(`Error: ${status}`), { status });
const dropped = () => new TypeError("Failed to fetch");

/** Sends to a server that fails each photo with the given errors, in turn, before it takes it. */
async function sendTo(
  list: PickedPhoto[],
  failures: Record<string, unknown[]>,
) {
  const tries: string[] = [];
  const stored: string[] = [];
  const waits: number[] = [];
  const failed = await sendPhotos(
    list,
    async ({ name }) => {
      tries.push(name);
      const error = failures[name]?.shift();
      if (error) throw error;
      stored.push(name);
    },
    async (ms) => waits.push(ms),
  );
  return {
    tries,
    stored,
    waits,
    tooLarge: labels(failed.tooLarge),
    refused: labels(failed.refused),
    unsent: labels(failed.unsent),
    blocked: failed.blocked,
    canRetry: failed.canRetry,
  };
}

const forever = (error: unknown) => Array<unknown>(100).fill(error);

describe("sendPhotos", () => {
  it("sends the photos after one that is too large", async () => {
    const result = await sendTo(photos(4), { "2.jpg": forever(answered(413)) });

    expect(result).toEqual({
      tries: ["1.jpg", "2.jpg", "3.jpg", "4.jpg"],
      stored: ["1.jpg", "3.jpg", "4.jpg"],
      waits: [],
      tooLarge: ["2.jpg"],
      refused: [],
      unsent: [],
      blocked: undefined,
      canRetry: false,
    });
  });

  it.each([400, 409, 415, 422])(
    "does not send a photo refused with %i again, and goes on",
    async (status) => {
      const result = await sendTo(photos(3), {
        "1.jpg": forever(answered(status)),
      });

      expect(result.tries).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
      expect(result.refused).toEqual(["1.jpg"]);
      expect(result.canRetry).toBe(false);
    },
  );

  it.each([
    ["a dropped connection", dropped()],
    ["408", answered(408)],
    ["429", answered(429)],
    ["500", answered(500)],
    ["503", answered(503)],
  ])("sends a photo again after %s, before the next one", async (_, error) => {
    const result = await sendTo(photos(3), { "2.jpg": [error, error, error] });

    expect(result.waits).toEqual([1_000, 4_000, 10_000]);
    expect(result.stored).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
    expect(result.unsent).toEqual([]);
  });

  it("stops after 15 seconds of waiting when the connection stays away", async () => {
    const list = photos(45);
    const result = await sendTo(
      list,
      Object.fromEntries(
        list.slice(2).map(({ label }) => [label, forever(dropped())]),
      ),
    );

    expect(result.stored).toEqual(["1.jpg", "2.jpg"]);
    expect(result.tries.slice(2)).toEqual(Array(4).fill("3.jpg"));
    expect(result.waits.reduce((sum, ms) => sum + ms)).toBe(15_000);
    expect(result.unsent).toEqual(labels(list.slice(2)));
    expect(result.canRetry).toBe(true);
  });

  it("goes on after a photo that the server always fails on", async () => {
    const result = await sendTo(photos(6), { "3.jpg": forever(answered(500)) });

    expect(result.stored).toEqual([
      "1.jpg",
      "2.jpg",
      "4.jpg",
      "5.jpg",
      "6.jpg",
    ]);
    expect(result.waits).toEqual([1_000, 4_000, 10_000]);
    expect(result.unsent).toEqual(["3.jpg"]);
    expect(result.canRetry).toBe(true);
  });

  it("goes on after two such photos, and tries each of them again", async () => {
    const result = await sendTo(photos(6), {
      "2.jpg": forever(answered(500)),
      "4.jpg": forever(answered(503)),
    });

    expect(result.stored).toEqual(["1.jpg", "3.jpg", "5.jpg", "6.jpg"]);
    expect(result.tries.filter((name) => name === "4.jpg")).toHaveLength(4);
    expect(result.unsent).toEqual(["2.jpg", "4.jpg"]);
  });

  it.each([
    ["errors", answered(503)],
    ["nothing", dropped()],
    ["nothing within ten minutes", new RequestTimeoutError(600_000)],
  ])(
    "stops when the photo after one with only errors gets %s",
    async (_, error) => {
      const result = await sendTo(photos(6), {
        "3.jpg": forever(answered(503)),
        "4.jpg": forever(error),
      });

      expect(result.tries.slice(2)).toEqual([
        ...Array<string>(4).fill("3.jpg"),
        "4.jpg",
      ]);
      expect(result.waits.reduce((sum, ms) => sum + ms)).toBe(15_000);
      expect(result.unsent).toEqual(["3.jpg", "4.jpg", "5.jpg", "6.jpg"]);
      expect(result.canRetry).toBe(true);
    },
  );

  it("does not take a refused photo for a sign that the server is back", async () => {
    const result = await sendTo(photos(5), {
      "1.jpg": forever(answered(502)),
      "2.jpg": forever(answered(413)),
      "3.jpg": forever(answered(502)),
    });

    expect(result.tries.slice(4)).toEqual(["2.jpg", "3.jpg"]);
    expect(result.tooLarge).toEqual(["2.jpg"]);
    expect(result.unsent).toEqual(["1.jpg", "3.jpg", "4.jpg", "5.jpg"]);
  });

  it.each([
    [new Headers({ "cf-ray": "8f1e2d3c" }), "8f1e2d3c"],
    [new Headers(), null],
  ])("goes on after a photo that a firewall refused", async (headers, ray) => {
    const page = Object.assign(answered(403), {
      data: "\n<!DOCTYPE html>",
      headers,
    });
    const result = await sendTo(photos(3), { "2.jpg": forever(page) });

    expect(result.tries).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
    expect(result.refused).toEqual(["2.jpg"]);
    expect(result.blocked).toEqual({ ray });
    expect(result.canRetry).toBe(false);
  });

  it("stops at once when the server took ten minutes and did not answer", async () => {
    const result = await sendTo(photos(3), {
      "2.jpg": forever(new RequestTimeoutError(600_000)),
    });

    expect(result.tries).toEqual(["1.jpg", "2.jpg"]);
    expect(result.unsent).toEqual(["2.jpg", "3.jpg"]);
    expect(result.canRetry).toBe(true);
  });

  it.each([401, 403, 404])(
    "stops at once at %i, which no other try can help",
    async (status) => {
      const result = await sendTo(photos(4), {
        "2.jpg": forever(answered(status)),
      });

      expect(result.tries).toEqual(["1.jpg", "2.jpg"]);
      expect(result.waits).toEqual([]);
      expect(result.unsent).toEqual(["2.jpg", "3.jpg", "4.jpg"]);
      expect(result.canRetry).toBe(false);
    },
  );

  it("goes on after a file that is gone from the disk", async () => {
    const list = photos(3);
    list[1].file.arrayBuffer = () =>
      Promise.reject(new DOMException("Gone", "NotFoundError"));
    const result = await sendTo(list, { "2.jpg": forever(dropped()) });

    expect(result.stored).toEqual(["1.jpg", "3.jpg"]);
    expect(result.waits).toEqual([]);
    expect(result.refused).toEqual(["2.jpg"]);
  });
});

describe("pickedPhotos", () => {
  const numbered = (number: number) => `photo ${number}`;

  it("calls each photo by its file name", () => {
    expect(
      labels(pickedPhotos([photo("a.jpg"), photo("b.jpg")], numbered)),
    ).toEqual(["a.jpg", "b.jpg"]);
  });

  it("numbers the photos that share a name", () => {
    expect(
      labels(
        pickedPhotos(
          [photo("image.jpg"), photo("b.jpg"), photo("image.jpg")],
          numbered,
        ),
      ),
    ).toEqual(["photo 1", "b.jpg", "photo 3"]);
  });
});
