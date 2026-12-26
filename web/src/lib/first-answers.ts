import { browser } from "$app/env";
import type * as Micro from "effect/Micro";
import type {
  socialControllerActivityTotals,
  socialControllerPerson,
} from "@kondis/sdk/effect";
import type { ProfileRecordsDtoOutput } from "@kondis/sdk";
import { API_BASE } from "#lib/api.ts";
import type { ActivityPage } from "#lib/types.ts";

/** How long a new document waits for its answers. The page asks for the late ones itself. */
export const FIRST_ANSWERS_MS = 1_000;

/**
 * How many rows a new document draws, which is more than a screen of them. The browser cannot answer a click before it
 * has hydrated every row, so the page adds the others after that. It has them already.
 */
export const FIRST_ROWS = 20;

/** Activities per page of a profile's log. */
export const PROFILE_PAGE_SIZE = 50;

/** Waits until the page has hydrated, and SvelteKit has given it the place to go back to. */
export const afterHydration = () =>
  new Promise<void>((resolve) => setTimeout(resolve));

type LoadEvent = {
  fetch: typeof globalThis.fetch;
  setHeaders: (headers: Record<string, string>) => void;
};

/**
 * Whether a load runs for a new document: on the server, and once more in the browser before the page has hydrated. The
 * loads of these pages give nothing otherwise, so that a click in the app never waits for them.
 */
export const opensDocument = () =>
  !browser || document.documentElement.dataset.hydrated === undefined;

/**
 * The answers a new document comes with, so that it has content before its scripts have run. An answer that failed or
 * took too long is null. Reads only, as this runs before anyone has seen the page.
 */
export async function firstAnswers(
  { fetch, setHeaders }: LoadEvent,
  paths: string[],
): Promise<unknown[]> {
  const late = new AbortController();
  // The browser finds the answers of the server in the page. It does not ask for the others here, as the page would
  // wait for them.
  if (browser) late.abort();
  // An old document from the cache of the browser or the CDN would show old answers.
  else setHeaders({ "x-kondis-cache-bypass": "1" });
  const timer = setTimeout(() => late.abort(), FIRST_ANSWERS_MS);
  const tooLate = new Promise<null>((resolve) =>
    late.signal.addEventListener("abort", () => resolve(null)),
  );
  const answer = async (path: string) => {
    try {
      const response = await fetch(`${API_BASE}/${path}`, {
        signal: late.signal,
      });
      return response.ok ? ((await response.json()) as unknown) : null;
    } catch {
      return null;
    }
  };
  const answers = await Promise.all(
    paths.map((path) => Promise.race([answer(path), tooLate])),
  );
  clearTimeout(timer);
  return answers;
}

/** What a profile page opens with. */
export type FirstProfile = {
  id: string;
  person: Micro.Micro.Success<ReturnType<typeof socialControllerPerson>>;
  page: ActivityPage | null;
  /** The zone that activities without a UTC offset and `totals` are in. */
  timeZone: string | null;
  totals: Micro.Micro.Success<
    ReturnType<typeof socialControllerActivityTotals>
  > | null;
  records: ProfileRecordsDtoOutput | null;
};

export async function firstProfile(
  event: LoadEvent,
  id: string,
  timeZone: string | null,
): Promise<FirstProfile | null> {
  const path = `people/${encodeURIComponent(id)}`;
  const [person, page, records, totals = null] = await firstAnswers(event, [
    path,
    `${path}/activities?limit=${PROFILE_PAGE_SIZE}&track=none`,
    `${path}/records`,
    // Without the zone some activities could be shown on the wrong day, so the page then asks when it knows.
    ...(timeZone
      ? [`${path}/activities/totals?timeZone=${encodeURIComponent(timeZone)}`]
      : []),
  ]);
  return person
    ? ({ id, person, page, timeZone, totals, records } as FirstProfile)
    : null;
}

/** Tells the server the browser's time zone, so that it can put activities on the right day. */
export const TIME_ZONE_COOKIE = "kondis_time_zone";

export const browserTimeZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** The zone in the cookie, or null for none or one that does not exist. */
export function parseTimeZone(value: string | undefined): string | null {
  if (!value) return null;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

export function rememberTimeZone(known: string | null | undefined) {
  const timeZone = browserTimeZone();
  if (timeZone !== known)
    document.cookie = `${TIME_ZONE_COOKIE}=${encodeURIComponent(timeZone)}; path=/; max-age=31536000; samesite=lax`;
}
