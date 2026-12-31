import { capabilitiesControllerGet } from "@kondis/sdk/effect";
import { API_BASE, getSdkRequestOptions } from "#lib/api.ts";
import { fetchResponse, runRequest } from "#lib/effect.ts";
import { t } from "#lib/i18n.ts";
import { formatBytes } from "#lib/takeout/progress.ts";
import {
  FirewallBlock,
  OffsetConflict,
  TransientError,
  VideoUploadFailed,
  sendVideoChunks,
  type ActivityVideoUpload,
  type VideoChunkTransport,
} from "#lib/video-upload.ts";
import { videoCapability, type VideoCapability } from "#lib/video.ts";

/*
The videos this browser is sending to activities, and following through conversion. They live
outside the page, so an upload keeps going while the athlete moves around the app, and its tile is
still there when they come back to the activity.
*/

export type PendingVideoPhase = "uploading" | "processing" | "ready" | "failed";

export type PendingVideo = {
  /** Stable for the tile, also before the server has given the video an id. */
  key: string;
  activityId: string;
  /** The server's id, once the upload has been created. */
  id: string | null;
  name: string;
  size: number;
  /** Bytes this browser has sent, ahead of what the server has confirmed. */
  sent: number;
  phase: PendingVideoPhase;
  /** Conversion progress, 0 to 1, while the server reports one. */
  progress: number | null;
  /** What to tell the athlete when the phase is failed. */
  error: string;
};

const POLL_MIN_MS = 2_000;
const POLL_MAX_MS = 10_000;
/** A server message short and plain enough to show under the failure. */
const SHORT_ERROR = /^[^<>{}\n]{1,120}$/;

const videosPath = (activityId: string) =>
  `${API_BASE}/activities/${encodeURIComponent(activityId)}/videos`;

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

async function json<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await runRequest(
      fetchResponse(fetch, path, { ...init, credentials: "same-origin" }),
    );
  } catch (error) {
    if (init.signal?.aborted) throw init.signal.reason;
    throw new TransientError(
      error instanceof Error ? error.message : String(error),
    );
  }
  if (response.status === 429 || response.status >= 500)
    throw new TransientError(`HTTP ${response.status}`);
  if (!response.ok) throw new HttpError(response.status);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** PUT one chunk with XHR, which reports upload progress where fetch does not. */
function putChunk(
  url: string,
  file: Blob,
  { start, end }: { start: number; end: number },
  signal: AbortSignal,
  onProgress: (sent: number) => void,
) {
  return new Promise<ActivityVideoUpload>((resolve, reject) => {
    signal.throwIfAborted();
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort, { once: true });
    request.open("PUT", `${url}?offset=${start}`);
    request.setRequestHeader("content-type", "application/octet-stream");
    request.responseType = "text";
    request.upload.onprogress = (event) => onProgress(start + event.loaded);
    request.onloadend = () => signal.removeEventListener("abort", abort);
    request.onload = () => {
      const text = String(request.response ?? "");
      let body: ActivityVideoUpload | null = null;
      try {
        body = JSON.parse(text) as ActivityVideoUpload;
      } catch {
        // A proxy or firewall answered with a page of its own.
      }
      if (request.status === 200 && body?.upload) resolve(body);
      else if (request.status === 409) reject(new OffsetConflict());
      else if (request.status === 403 && text.trimStart().startsWith("<"))
        reject(new FirewallBlock(request.getResponseHeader("cf-ray")));
      else if (
        request.status === 429 ||
        request.status >= 500 ||
        request.status === 0
      )
        reject(new TransientError(`HTTP ${request.status}`));
      else reject(new HttpError(request.status));
    };
    request.onerror = () => reject(new TransientError("Network error"));
    request.onabort = () => reject(signal.reason);
    request.send(file.slice(start, end));
  });
}

/** The athlete-facing reason a video failed processing: the server's, when it is short and plain. */
function processingError(state: ActivityVideoUpload) {
  const reason = state.video.error?.trim();
  const failed = t("video_processing_failed");
  return reason && SHORT_ERROR.test(reason) ? `${failed} ${reason}` : failed;
}

class VideoUploads {
  items = $state<PendingVideo[]>([]);

  private transfers = new Map<string, AbortController>();
  private polls = new Map<string, ReturnType<typeof setTimeout>>();
  private unloadGuard = false;

  /** Whether any video is still on its way to the server, which leaving the page would stop. */
  get uploading() {
    return this.items.some((item) => item.phase === "uploading");
  }

  forActivity(activityId: string) {
    return this.items.filter((item) => item.activityId === activityId);
  }

  /** Checks a picked video against what the server takes, then sends it. Returns an error to show, if any. */
  add(
    activityId: string,
    file: File,
    limits: Pick<VideoCapability, "maxBytes" | "extensions">,
  ): string | null {
    const name = file.name.toLowerCase();
    if (!limits.extensions.some((extension) => name.endsWith(extension)))
      return t("video_format_not_supported", {
        formats: limits.extensions.join(", "),
      });
    if (file.size > limits.maxBytes)
      return t("video_too_large", { size: formatBytes(limits.maxBytes) });
    const item: PendingVideo = {
      key: crypto.randomUUID(),
      activityId,
      id: null,
      name: file.name,
      size: file.size,
      sent: 0,
      phase: "uploading",
      progress: null,
      error: "",
    };
    this.items.push(item);
    this.guardUnload();
    void this.upload(item.key, file, limits.maxBytes);
    return null;
  }

  /**
   * Shows the athlete's videos that the server has not finished, also those added before the page was reloaded or on
   * another device, and follows them. The ones this browser already shows are left as they are.
   */
  async resume(activityId: string) {
    const unfinished = await json<
      (ActivityVideoUpload & { filename: string })[]
    >(videosPath(activityId)).catch(() => []);
    for (const { filename, ...state } of unfinished) {
      const { id } = state.video;
      if (this.items.some((item) => item.id === id)) continue;
      this.items.push({
        key: id,
        activityId,
        id,
        name: filename,
        size: state.upload.size,
        sent: state.upload.received,
        phase: "processing",
        progress: null,
        error: "",
      });
      this.follow(id, state);
    }
  }

  /** Stops an upload, or removes a failed video, and drops whatever the server holds of it. */
  async cancel(key: string) {
    const item = this.find(key);
    if (!item) return;
    this.transfers.get(key)?.abort(new DOMException("Cancelled", "AbortError"));
    this.stopPolling(key);
    if (item.id) {
      try {
        await json(
          `${API_BASE}/activities/${encodeURIComponent(item.activityId)}/images/${encodeURIComponent(item.id)}`,
          { method: "DELETE" },
        );
      } catch (error) {
        // Gone already is what was asked for.
        if (!(error instanceof HttpError && error.status === 404)) {
          this.update(key, {
            phase: "failed",
            error: t("could_not_upload_video"),
          });
          return;
        }
      }
    }
    this.remove(key);
  }

  /** Forgets a video the activity now shows itself. */
  remove(key: string) {
    this.stopPolling(key);
    this.transfers.delete(key);
    this.items = this.items.filter((item) => item.key !== key);
  }

  private find(key: string) {
    return this.items.find((item) => item.key === key);
  }

  private update(key: string, changes: Partial<PendingVideo>) {
    const item = this.find(key);
    if (item) Object.assign(item, changes);
  }

  private async upload(key: string, file: File, maxBytes: number) {
    const item = this.find(key);
    if (!item) return;
    const transfer = new AbortController();
    this.transfers.set(key, transfer);
    const { signal } = transfer;
    try {
      let state = await json<ActivityVideoUpload>(videosPath(item.activityId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          size: file.size,
          caption: null,
        }),
        signal,
      });
      this.update(key, { id: state.video.id, sent: state.upload.received });
      const videoUrl = `${videosPath(item.activityId)}/${encodeURIComponent(state.video.id)}`;
      const transport: VideoChunkTransport = {
        send: (range, chunkSignal, onProgress) =>
          putChunk(`${videoUrl}/upload`, file, range, chunkSignal, onProgress),
        status: (statusSignal) =>
          json<ActivityVideoUpload>(videoUrl, { signal: statusSignal }),
        pause,
      };
      state = await sendVideoChunks(
        state,
        transport,
        signal,
        (next) => this.update(key, { sent: next.upload.received }),
        (sent) => {
          const current = this.find(key);
          if (current && sent > current.sent) current.sent = sent;
        },
      );
      this.transfers.delete(key);
      this.follow(key, state);
    } catch (error) {
      this.transfers.delete(key);
      if (signal.aborted) return;
      this.update(key, {
        phase: "failed",
        error:
          error instanceof HttpError && error.status === 413
            ? t("video_too_large", { size: formatBytes(maxBytes) })
            : error instanceof HttpError && error.status === 400
              ? t("videos_not_supported")
              : t("could_not_upload_video"),
      });
    }
  }

  /** Shows the server's state, and asks again while it is still converting. */
  private follow(key: string, state: ActivityVideoUpload, delay = POLL_MIN_MS) {
    const { status, progress } = state.video;
    if (status === "ready") {
      this.update(key, { phase: "ready", progress: 1 });
      return;
    }
    if (status === "failed") {
      this.update(key, { phase: "failed", error: processingError(state) });
      return;
    }
    if (status === "uploading") {
      // The server still lacks bytes this browser believed it had sent.
      this.update(key, { phase: "failed", error: t("could_not_upload_video") });
      return;
    }
    this.update(key, {
      phase: "processing",
      progress: typeof progress === "number" ? progress : null,
    });
    this.poll(key, delay, state);
  }

  private poll(key: string, delay: number, previous: ActivityVideoUpload) {
    this.stopPolling(key);
    const item = this.find(key);
    if (!item?.id) return;
    const url = `${videosPath(item.activityId)}/${encodeURIComponent(item.id)}`;
    this.polls.set(
      key,
      setTimeout(() => {
        json<ActivityVideoUpload>(url)
          .then((next) => {
            if (!this.find(key)) return;
            const moved =
              next.video.status !== previous.video.status ||
              next.video.progress !== previous.video.progress;
            this.follow(
              key,
              next,
              moved ? POLL_MIN_MS : Math.min(POLL_MAX_MS, delay + 1_000),
            );
          })
          .catch((error: unknown) => {
            if (!this.find(key)) return;
            // Deleted somewhere else: nothing left to wait for.
            if (error instanceof HttpError && error.status === 404)
              this.remove(key);
            else this.poll(key, POLL_MAX_MS, previous);
          });
      }, delay),
    );
  }

  private stopPolling(key: string) {
    clearTimeout(this.polls.get(key));
    this.polls.delete(key);
  }

  /** Asks before the tab closes or reloads while a video is still being sent. */
  private guardUnload() {
    if (this.unloadGuard || typeof window === "undefined") return;
    this.unloadGuard = true;
    window.addEventListener("beforeunload", (event) => {
      if (!this.uploading) return;
      event.preventDefault();
      // Older browsers show the prompt only when a value is set.
      event.returnValue = "";
    });
  }
}

export const videoUploads = new VideoUploads();

let capability: Promise<VideoCapability> | undefined;

/** The server's video support, asked once per page load; a failed ask is tried again next time. */
export function loadVideoCapability(): Promise<VideoCapability> {
  capability ??= runRequest(
    capabilitiesControllerGet(getSdkRequestOptions()),
  ).then(videoCapability, () => {
    capability = undefined;
    return videoCapability(null);
  });
  return capability;
}
