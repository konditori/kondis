import type { ActivityImage } from "#lib/types.ts";

/*
The resumable video upload, without the browser: the chunk to send next, when to ask the server
where it stands, and how long to wait before sending again. video-upload.svelte.ts wires it to
XHR and fetch; the tests drive it with a fake server.
*/

/** How much of a video the server holds. Every chunk but the last is `chunkSize` bytes. */
export type VideoUploadProgress = {
  size: number;
  received: number;
  chunkSize: number;
};

/** The server's answer to every video upload request. */
export type ActivityVideoUpload = {
  video: ActivityImage;
  upload: VideoUploadProgress;
};

/** A failure worth sending the same chunk again for: the network, or a server that is briefly unwell. */
export class TransientError extends Error {}
/** The server holds a different offset than this browser thought, or takes no more chunks. */
export class OffsetConflict extends Error {}
/** A firewall in front of the server refused the chunk with a page of its own. */
export class FirewallBlock extends TransientError {
  constructor(readonly ray: string | null) {
    super("Blocked by a firewall");
  }
}

export const MAX_RETRY_DELAY_MS = 30_000;
/** Consecutive failed attempts at one chunk before the upload gives up. */
export const MAX_CHUNK_FAILURES = 10;
/** Firewall refusals of one chunk before the upload gives up: compressed bytes can trip a rule by chance. */
export const MAX_FIREWALL_BLOCKS = 3;

/** The byte range of the next chunk to send, or null once the server holds the whole file. */
export function nextVideoChunk(
  upload: VideoUploadProgress,
): { start: number; end: number } | null {
  if (upload.received >= upload.size) return null;
  const start = Math.max(0, upload.received);
  return { start, end: Math.min(upload.size, start + upload.chunkSize) };
}

/** How long to wait before the next try after `failures` failed ones: 1 s, 2 s, 4 s… up to 30 s. */
export const retryDelay = (failures: number) =>
  Math.min(MAX_RETRY_DELAY_MS, 1_000 * 2 ** Math.max(0, failures));

/** Whether the server still takes chunks for the video. */
export const acceptsChunks = (state: ActivityVideoUpload) =>
  state.video.status === "uploading" &&
  state.upload.received < state.upload.size;

/** What the upload loop needs from the outside world. */
export type VideoChunkTransport = {
  /** PUT one chunk at `start`; `onProgress` gets the bytes of the whole file sent so far. */
  send(
    range: { start: number; end: number },
    signal: AbortSignal,
    onProgress: (sent: number) => void,
  ): Promise<ActivityVideoUpload>;
  /** GET where the server stands. */
  status(signal: AbortSignal): Promise<ActivityVideoUpload>;
  /** Wait, or reject when the signal aborts. */
  pause(ms: number, signal: AbortSignal): Promise<void>;
};

/** Thrown when the upload stops for good; `ray` names the firewall rule that refused it, if one did. */
export class VideoUploadFailed extends Error {
  constructor(
    readonly reason: "failed" | "blocked",
    readonly ray: string | null = null,
  ) {
    super(reason === "blocked" ? "Blocked by a firewall" : "Upload failed");
  }
}

/**
 * Sends the rest of a video from where the server says it stands, and resolves with the server's
 * state once it takes no more chunks (normally: the whole file is there and it is `pending`).
 * A 409 means this browser lost track of the offset: it asks the server and carries on from there.
 * The network and a briefly unwell server are retried with growing pauses; every third failure
 * also asks the server, in case the chunk landed and only the answer was lost.
 */
export async function sendVideoChunks(
  initial: ActivityVideoUpload,
  transport: VideoChunkTransport,
  signal: AbortSignal,
  onUpdate: (state: ActivityVideoUpload) => void = () => {},
  onSent: (bytes: number) => void = () => {},
): Promise<ActivityVideoUpload> {
  let state = initial;
  let failures = 0;
  let blocks = 0;
  while (acceptsChunks(state)) {
    signal.throwIfAborted();
    const range = nextVideoChunk(state.upload);
    if (!range) break;
    try {
      try {
        state = await transport.send(range, signal, onSent);
        failures = 0;
        blocks = 0;
      } catch (error) {
        if (!(error instanceof OffsetConflict)) throw error;
        // A conflict is not a failure: the server knows where it stands, and the loop goes on from there.
        state = await transport.status(signal);
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (!(error instanceof TransientError)) throw error;
      if (error instanceof FirewallBlock && ++blocks >= MAX_FIREWALL_BLOCKS)
        throw new VideoUploadFailed("blocked", error.ray);
      if (failures + 1 >= MAX_CHUNK_FAILURES)
        throw new VideoUploadFailed("failed");
      await transport.pause(retryDelay(failures), signal);
      failures += 1;
      if (failures % 3 === 0)
        state = await transport.status(signal).catch(() => state);
    }
    onUpdate(state);
  }
  return state;
}

/** The percent, 0 to 100, to show for a share 0 to 1; it reads 100 only when done. */
export const percent = (share: number, done = false) =>
  done ? 100 : Math.min(99, Math.max(0, Math.floor(share * 100)));
