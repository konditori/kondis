import { effortDuration } from "#lib/format.ts";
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
  return effortDuration(durationMs > 0 ? Math.max(1, durationMs / 1000) : 0);
}

/** What the server says about videos in its capabilities. */
export type VideoCapability = {
  enabled: boolean;
  maxBytes: number;
  /** The file extensions the server takes as videos, in lower case with their dots: ".mp4". */
  extensions: string[];
};

export const NO_VIDEOS: VideoCapability = {
  enabled: false,
  maxBytes: Infinity,
  extensions: [],
};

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
