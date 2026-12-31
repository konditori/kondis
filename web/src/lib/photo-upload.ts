import { isRequestTimeout } from "#lib/request-timeout.ts";

/** How long to wait before each new try of a photo that did not arrive. */
const RETRY_AFTER_MS = [1_000, 4_000, 10_000];

/** A photo to send, and what to call it in a message. */
export type PickedPhoto = { file: File; label: string };

/** The photos that are not on the activity after sending, by what the athlete can do about it. */
export type FailedPhotos = {
  tooLarge: PickedPhoto[];
  /** Refused or unreadable. Sending the same file again does not help. */
  refused: PickedPhoto[];
  /** Set when a firewall in front of the server refused one of them. The ray finds it in Cloudflare's logs. */
  blocked?: { ray: string | null };
  /** Did not arrive, because of the connection, the server or the session. */
  unsent: PickedPhoto[];
  /** Whether sending the unsent ones again can help. Not when the session or the activity is gone. */
  canRetry: boolean;
};

/** Names each photo after its file. Browsers can give all photos one name: those are numbered as they were chosen. */
export function pickedPhotos(
  files: readonly File[],
  numbered: (number: number) => string,
): PickedPhoto[] {
  return files.map((file, index) => {
    const unique = files.filter(({ name }) => name === file.name).length === 1;
    return { file, label: unique ? file.name : numbered(index + 1) };
  });
}

/** Why a photo is not on the activity. */
type Problem =
  /** The connection broke, or the server took too long. */
  | "no answer"
  /** The server answered that it cannot take the photo now. */
  | "server trouble"
  /** The session or the activity is gone, so no other photo would arrive either. */
  | "gone"
  | "too large"
  | "blocked"
  | "refused";

async function problemOf(error: unknown, file: File): Promise<Problem> {
  const { status, data } = error as { status?: unknown; data?: unknown };
  if (typeof status !== "number") {
    // A file that was moved or changed since it was chosen looks like a broken connection.
    const readable = await file.arrayBuffer().then(
      () => true,
      () => false,
    );
    return readable ? "no answer" : "refused";
  }
  if (status === 408 || status === 429 || status >= 500)
    return "server trouble";
  if (status === 413) return "too large";
  // Kondis answers with JSON, and a firewall in front of it with a page.
  if (status === 403 && typeof data === "string" && /^\s*</.test(data))
    return "blocked";
  return [401, 403, 404].includes(status) ? "gone" : "refused";
}

type Wait = (ms: number) => Promise<unknown>;

/** Sends a photo, again after each of the pauses while that can help. Returns why it did not arrive, or null. */
async function sendPhoto(
  { file }: PickedPhoto,
  send: (file: File) => Promise<unknown>,
  pauses: readonly number[],
  wait: Wait,
): Promise<{ problem: Problem; error: unknown } | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await send(file);
      return null;
    } catch (error) {
      const problem = await problemOf(error, file);
      const mayPass = problem === "no answer" || problem === "server trouble";
      const pause = pauses[attempt];
      // The server had ten minutes to answer. Three more tries would take over half an hour.
      if (!mayPass || pause === undefined || isRequestTimeout(error))
        return { problem, error };
      await wait(pause);
    }
  }
}

/**
 * Sends the photos one after the other, which keeps their order. A photo the server refuses does not stop the ones
 * after it. One that does not arrive is sent again a few times: the server keeps a photo once, so a second copy adds
 * nothing. If there is still no answer, the ones after it would not arrive either, so it stops there. If the server
 * only answers with errors, one try of the next photo tells whether the trouble is the photo or the server.
 */
export async function sendPhotos(
  photos: readonly PickedPhoto[],
  send: (file: File) => Promise<unknown>,
  wait: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<FailedPhotos> {
  const failed: FailedPhotos = {
    tooLarge: [],
    refused: [],
    unsent: [],
    canRetry: false,
  };
  /** Whether a photo got only errors, and none has arrived since. */
  let serverInDoubt = false;
  for (const [index, photo] of photos.entries()) {
    const pauses = serverInDoubt ? [] : RETRY_AFTER_MS;
    const failure = await sendPhoto(photo, send, pauses, wait);
    if (!failure) {
      serverInDoubt = false;
      continue;
    }
    const { problem, error } = failure;
    if (problem === "too large") {
      failed.tooLarge.push(photo);
    } else if (problem === "refused" || problem === "blocked") {
      failed.refused.push(photo);
      if (problem === "blocked") {
        const { headers } = error as { headers?: Headers };
        failed.blocked = { ray: headers?.get("cf-ray") ?? null };
      }
    } else if (problem === "server trouble" && !serverInDoubt) {
      serverInDoubt = true;
      failed.unsent.push(photo);
      failed.canRetry = true;
    } else {
      failed.unsent.push(...photos.slice(index));
      failed.canRetry = problem !== "gone";
      break;
    }
  }
  return failed;
}
