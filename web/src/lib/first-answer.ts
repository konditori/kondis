import { browser } from "$app/env";
import { API_BASE } from "#lib/api.ts";

/** How long a new document waits for its answer. The page asks for a late one itself, like it did before. */
export const FIRST_ANSWER_MS = 300;

/**
 * How many rows a new document draws, which is more than a screen of a phone. The browser cannot answer a click before
 * it has hydrated every row, so the page adds the others after that. It has them already.
 */
export const FIRST_ROWS = 12;

/** Waits until the page has hydrated. */
export const afterHydration = () =>
  new Promise<void>((resolve) => setTimeout(resolve));

type LoadEvent = {
  fetch: typeof globalThis.fetch;
  setHeaders: (headers: Record<string, string>) => void;
  parent: () => Promise<{ user?: object; demo?: boolean }>;
};

/**
 * The answer a new document comes with, so that it has content before its scripts have run. Null when it failed or took
 * too long, and in the app, where a click must not wait for it: the page then asks by itself. Reads only, as this runs
 * before anyone has seen the page.
 */
export async function firstAnswer(
  event: LoadEvent,
  path: string,
): Promise<unknown> {
  // A load runs for a new document on the server, and once more in the browser before the page has hydrated.
  if (browser && document.documentElement.dataset.hydrated !== undefined)
    return null;
  const { user, demo } = await event.parent();
  // The CDN keeps the pages of the demo for a day, so they stay without answers.
  if (!user || demo) return null;
  const late = new AbortController();
  // The browser finds the answer of the server in the page. It does not ask again here, as the page would wait for it.
  if (browser) late.abort();
  // The answer is personal, and old when it comes from a cache.
  else event.setHeaders({ "x-kondis-cache-bypass": "1" });
  const timer = setTimeout(() => late.abort(), FIRST_ANSWER_MS);
  const tooLate = new Promise<null>((resolve) =>
    late.signal.addEventListener("abort", () => resolve(null)),
  );
  const answer = async () => {
    try {
      const response = await event.fetch(`${API_BASE}/${path}`, {
        signal: late.signal,
      });
      return response.ok ? ((await response.json()) as unknown) : null;
    } catch {
      return null;
    }
  };
  const first = await Promise.race([answer(), tooLate]);
  clearTimeout(timer);
  return first;
}
