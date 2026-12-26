import type { ActivityImage } from "#lib/types.ts";

/** Whether a media item is a video. Items from servers that predate videos are photos. */
export const isVideo = (item: Pick<ActivityImage, "kind">) =>
  item.kind === "video";

/**
 * The picture to show for a media item in a tile: a video's poster frame, or a photo's
 * preview. A video's original is the uploaded file itself, never a picture.
 */
export function posterUrl(
  item: Pick<ActivityImage, "kind" | "preview" | "thumbnail" | "original">,
): string | null {
  return isVideo(item)
    ? (item.preview ?? item.thumbnail)
    : (item.preview ?? item.thumbnail ?? item.original);
}

/**
 * The picture of a media item in a feed card: a photo's medium size, or its preview when it
 * has none. Cards crop what they show, so 1080 pixels on the long side fill every place but
 * one: a photo that has the whole card to itself on a wide, dense screen. There the browser
 * chooses, and on a phone the size given makes it choose the medium one.
 */
export function cardPicture(
  item: Pick<
    ActivityImage,
    "kind" | "medium" | "preview" | "thumbnail" | "original"
  >,
  fillsCard = false,
): { src: string | null; srcset?: string; sizes?: string } {
  if (isVideo(item)) return { src: posterUrl(item) };
  if (!item.medium)
    return { src: item.preview ?? item.original ?? item.thumbnail };
  if (!fillsCard || !item.preview) return { src: item.medium };
  return {
    src: item.medium,
    srcset: `${item.medium} 1080w, ${item.preview} 1440w`,
    sizes: "(min-width: 640px) 704px, 360px",
  };
}

/**
 * A video's length the way players show it: m:ss, or h:mm:ss past an hour. A clip shorter
 * than half a second still reads 0:01, so it never looks empty. Null when the length is unknown.
 */
export function formatVideoDuration(
  durationMs: number | null | undefined,
): string | null {
  if (
    durationMs === null ||
    durationMs === undefined ||
    !Number.isFinite(durationMs) ||
    durationMs < 0
  )
    return null;
  const whole = durationMs > 0 ? Math.max(1, Math.round(durationMs / 1000)) : 0;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = String(whole % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** What the server says about videos, from `uploads.video` in its capabilities. */
export type VideoCapability = {
  enabled: boolean;
  maxBytes: number;
  chunkBytes: number;
  maxDurationSeconds: number;
  /** The file extensions the server takes as videos, with their dots: ".mp4". */
  extensions: string[];
};

/** The server's video support; servers from before videos have none, which means off. */
export function videoCapability(capabilities: unknown): VideoCapability {
  const uploads = (capabilities as { uploads?: Record<string, unknown> } | null)
    ?.uploads;
  const video = uploads?.video as Partial<VideoCapability> | undefined;
  const extensions = Array.isArray(uploads?.videoExtensions)
    ? (uploads.videoExtensions as unknown[])
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.toLowerCase())
        .map((value) => (value.startsWith(".") ? value : `.${value}`))
    : [];
  return {
    enabled: video?.enabled === true,
    maxBytes: typeof video?.maxBytes === "number" ? video.maxBytes : Infinity,
    chunkBytes: typeof video?.chunkBytes === "number" ? video.chunkBytes : 0,
    maxDurationSeconds:
      typeof video?.maxDurationSeconds === "number"
        ? video.maxDurationSeconds
        : Infinity,
    extensions,
  };
}

/** The file picker's accept list: photos, and videos when the server takes them. */
export function mediaAccept(video: VideoCapability): string {
  return video.enabled
    ? ["image/*", "video/*", ...video.extensions].join(",")
    : "image/*";
}

/** Whether a picked file is a video, by its type or, when the browser gives none, its name. */
export function isVideoFile(
  file: Pick<File, "name" | "type">,
  extensions: readonly string[],
): boolean {
  if (file.type.startsWith("video/")) return true;
  if (file.type.startsWith("image/")) return false;
  const name = file.name.toLowerCase();
  return extensions.some((extension) => name.endsWith(extension.toLowerCase()));
}

/** Picked files split into the photos and the videos, each in the order they were picked. */
export function splitMedia<T extends Pick<File, "name" | "type">>(
  files: readonly T[],
  extensions: readonly string[],
): { images: T[]; videos: T[] } {
  const images: T[] = [];
  const videos: T[] = [];
  for (const file of files)
    (isVideoFile(file, extensions) ? videos : images).push(file);
  return { images, videos };
}
