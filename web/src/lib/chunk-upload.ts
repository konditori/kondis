/*
What the resumable uploads of videos and takeouts share: a large file goes to the server in chunks, each PUT at
the offset the server holds, and a chunk that fails is sent again after a pause.
*/

/** A failure worth sending the same chunk again for: the network, or a server that is briefly unwell. */
export class TransientError extends Error {}
/** The server holds a different offset than this browser thought, or takes no more chunks. */
export class OffsetConflict extends Error {}
/**
 * A firewall in front of the server (Cloudflare's WAF) refused the chunk with its own
 * HTML page. Compressed bytes can match an attack signature by chance; a few more tries
 * cover a passing rule, and the Ray ID lets an administrator find the rule that fired.
 */
export class FirewallBlock extends TransientError {
  constructor(readonly ray: string | null) {
    super("Blocked by a firewall");
  }
}
/** An answer that sending the chunk again would not change, with the server's own message if it gave one. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly serverMessage?: string,
  ) {
    super(`HTTP ${status}`);
  }
}

const MAX_RETRY_DELAY_MS = 30_000;
/** Firewall refusals of one chunk before the upload gives up: compressed bytes can trip a rule by chance. */
export const MAX_FIREWALL_BLOCKS = 3;

export type ChunkRange = { start: number; end: number };

/** The byte range of the next chunk to send, or null once the server holds the whole file. */
export function nextChunk(upload: {
  size: number;
  received: number;
  chunkSize: number;
}): ChunkRange | null {
  if (upload.received >= upload.size) return null;
  const start = Math.max(0, upload.received);
  return { start, end: Math.min(upload.size, start + upload.chunkSize) };
}

/** How long to wait before the next try after `failures` failed ones: 1 s, 2 s, 4 s… up to 30 s. */
export const retryDelay = (failures: number) =>
  Math.min(MAX_RETRY_DELAY_MS, 1_000 * 2 ** Math.max(0, failures));

/** Waits, or rejects when the signal aborts. */
export const pause = (ms: number, signal: AbortSignal) =>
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

/**
 * PUTs one chunk with XHR, which reports upload progress where fetch does not. Resolves with the server's answer
 * if it is the one `expected` recognises.
 */
export function putChunk<T>(
  url: string,
  file: Blob,
  { start, end }: ChunkRange,
  signal: AbortSignal,
  onProgress: (sent: number) => void,
  expected: (body: T) => boolean,
) {
  return new Promise<T>((resolve, reject) => {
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
      const { status } = request;
      const text = String(request.response ?? "");
      let body: (T & { message?: string }) | null = null;
      try {
        body = JSON.parse(text) as T & { message?: string };
      } catch {
        // A proxy or firewall answered with a page of its own.
      }
      if (status === 200 && body && expected(body)) resolve(body);
      else if (status === 409) reject(new OffsetConflict());
      else if (status === 403 && text.trimStart().startsWith("<"))
        reject(new FirewallBlock(request.getResponseHeader("cf-ray")));
      else if (status === 429 || status >= 500 || status === 0)
        reject(new TransientError(`HTTP ${status}`));
      else reject(new HttpError(status, body?.message));
    };
    request.onerror = () => reject(new TransientError("Network error"));
    request.onabort = () => reject(signal.reason);
    request.send(file.slice(start, end));
  });
}
