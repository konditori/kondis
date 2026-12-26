import { describe, expect, it } from "vitest";

import {
  cardPicture,
  formatVideoDuration,
  isVideoFile,
  mediaAccept,
  posterUrl,
  splitMedia,
  videoCapability,
} from "#lib/video.ts";

describe("formatVideoDuration", () => {
  it("shows minutes and seconds", () => {
    expect(formatVideoDuration(83_000)).toBe("1:23");
    expect(formatVideoDuration(5_000)).toBe("0:05");
    expect(formatVideoDuration(600_000)).toBe("10:00");
  });

  it("shows hours past an hour", () => {
    expect(formatVideoDuration(3_600_000)).toBe("1:00:00");
    expect(formatVideoDuration(3_725_000)).toBe("1:02:05");
  });

  it("rounds to the nearest second", () => {
    expect(formatVideoDuration(59_499)).toBe("0:59");
    expect(formatVideoDuration(59_500)).toBe("1:00");
  });

  it("never shows a short clip as empty", () => {
    expect(formatVideoDuration(200)).toBe("0:01");
    expect(formatVideoDuration(0)).toBe("0:00");
  });

  it("has nothing to show for an unknown length", () => {
    expect(formatVideoDuration(null)).toBeNull();
    expect(formatVideoDuration(undefined)).toBeNull();
    expect(formatVideoDuration(Number.NaN)).toBeNull();
    expect(formatVideoDuration(-1)).toBeNull();
  });
});

describe("videoCapability", () => {
  it("is off on servers from before videos", () => {
    expect(
      videoCapability({ uploads: { imageExtensions: [".jpg"] } }),
    ).toMatchObject({
      enabled: false,
      extensions: [],
    });
    expect(videoCapability(null).enabled).toBe(false);
  });

  it("reads the server's limits and extensions", () => {
    expect(
      videoCapability({
        uploads: {
          videoExtensions: [".MP4", "mov"],
          video: {
            enabled: true,
            maxBytes: 4_000,
            chunkBytes: 1_000,
            maxDurationSeconds: 1_800,
          },
        },
      }),
    ).toEqual({
      enabled: true,
      maxBytes: 4_000,
      chunkBytes: 1_000,
      maxDurationSeconds: 1_800,
      extensions: [".mp4", ".mov"],
    });
  });
});

describe("picking media", () => {
  const extensions = [".mp4", ".mov"];
  const file = (name: string, type = "") => ({ name, type });

  it("tells videos from photos by type, then by name", () => {
    expect(isVideoFile(file("a.bin", "video/quicktime"), extensions)).toBe(
      true,
    );
    expect(isVideoFile(file("a.jpg", "image/jpeg"), extensions)).toBe(false);
    expect(isVideoFile(file("RUN.MOV"), extensions)).toBe(true);
    expect(isVideoFile(file("run.heic"), extensions)).toBe(false);
  });

  it("splits a mixed pick, keeping each kind in order", () => {
    const picked = [
      file("a.jpg", "image/jpeg"),
      file("b.mp4", "video/mp4"),
      file("c.png", "image/png"),
      file("d.mov"),
    ];
    expect(splitMedia(picked, extensions)).toEqual({
      images: [picked[0], picked[2]],
      videos: [picked[1], picked[3]],
    });
  });

  it("offers videos in the picker only when the server takes them", () => {
    expect(mediaAccept(videoCapability(null))).toBe("image/*");
    expect(
      mediaAccept({
        ...videoCapability(null),
        enabled: true,
        extensions: [".mp4"],
      }),
    ).toBe("image/*,video/*,.mp4");
  });
});

describe("cardPicture", () => {
  const photo = {
    kind: "image" as const,
    medium: "/medium",
    preview: "/preview",
    thumbnail: "/thumbnail",
    original: "/original",
  };

  it("shows the medium size, and offers the preview where a photo fills the card", () => {
    expect(cardPicture(photo)).toEqual({ src: "/medium" });
    expect(cardPicture(photo, true)).toEqual({
      src: "/medium",
      srcset: "/medium 1080w, /preview 1440w",
      sizes: "(min-width: 640px) 704px, 360px",
    });
  });

  it("shows what it always did without a medium size, or from a server that does not know it", () => {
    for (const medium of [null, undefined])
      for (const fillsCard of [false, true]) {
        const older = { ...photo, medium };
        expect(cardPicture(older, fillsCard)).toEqual({ src: "/preview" });
        expect(cardPicture({ ...older, preview: null }, fillsCard)).toEqual({
          src: "/original",
        });
      }
  });

  it("shows a video's poster frame, never its uploaded file", () => {
    const video = { ...photo, kind: "video" as const, medium: null };
    expect(cardPicture(video, true)).toEqual({ src: "/preview" });
    expect(cardPicture({ ...video, preview: null, thumbnail: null })).toEqual({
      src: null,
    });
  });
});

describe("posterUrl", () => {
  const item = {
    preview: "/preview",
    thumbnail: "/thumbnail",
    original: "/original",
  };

  it("never uses a video's uploaded file as a picture", () => {
    expect(
      posterUrl({ ...item, kind: "video", preview: null, thumbnail: null }),
    ).toBeNull();
    expect(posterUrl({ ...item, kind: "video", preview: null })).toBe(
      "/thumbnail",
    );
  });

  it("falls back to a photo's original", () => {
    expect(posterUrl({ ...item, preview: null, thumbnail: null })).toBe(
      "/original",
    );
  });
});
