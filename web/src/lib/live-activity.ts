import { coalesce } from "#lib/coalesce.ts";
import { fetchResponse, runRequest } from "#lib/effect.ts";
import { subscribeToActivityEvents } from "#lib/realtime.ts";
import type { LiveActivity } from "#lib/types.ts";

const POLL_INTERVAL_MS = 10_000;
const EVENT_REFRESH_INTERVAL_MS = 1_000;

/**
Calls `refresh` every ten seconds and, with `eventsUrl`, as soon as an event says that the live activity changed. Only
its owner gets those events, and they may be lost on the way. Runs never overlap, so an answer cannot replace a newer
one, and a burst of events becomes one run a second. Returns a function that stops it.
*/
export function followLiveActivity(
  current: () => Pick<LiveActivity, "id" | "status">,
  refresh: () => Promise<unknown>,
  eventsUrl?: string,
): () => void {
  const refreshes = coalesce(refresh, EVENT_REFRESH_INTERVAL_MS);
  const poll = setInterval(refreshes.schedule, POLL_INTERVAL_MS);
  const unsubscribe =
    eventsUrl &&
    subscribeToActivityEvents(
      eventsUrl,
      (event) => {
        // It may be what became of the finished recording.
        if (event.type === "activity.created" && current().status === "ended")
          refreshes.schedule();
      },
      // Events may have been missed: since the page was loaded, or while the connection was lost.
      () => refreshes.schedule(),
      {
        onLiveActivity: ({ activity }) => {
          if (activity.id === current().id) refreshes.schedule();
        },
      },
    );
  return () => {
    if (unsubscribe) unsubscribe();
    clearInterval(poll);
    refreshes.cancel();
  };
}

/**
The current state of a live activity. Only the route points recorded since `current` are downloaded, and added to
the ones it already has. Null when the server answers with an error. A recording that the server no longer shows
counts as discarded, unless it had ended.
*/
export async function refreshLiveActivity(
  current: LiveActivity,
  endpoint: string,
  fetcher: typeof fetch = fetch,
): Promise<LiveActivity | null> {
  const load = async (url: string) => {
    const response = await runRequest(
      fetchResponse(fetcher, url, { cache: "no-store" }),
    );
    if (response.ok) return (await response.json()) as LiveActivity;
    if (response.status !== 404 || current.status === "ended") return null;
    // Only Kondis puts the status in its answer. A proxy also says 404, while the server restarts.
    const body = (await response.json().catch(() => null)) as {
      statusCode?: number;
    } | null;
    return body?.statusCode === 404
      ? { ...current, status: "discarded" as const, route: [] }
      : null;
  };
  const latest = await load(`${endpoint}?after=${current.lastSequence}`);
  if (!latest) return null;
  // The server knows fewer points than the page, as after a restored backup: start over with its route.
  if (latest.lastSequence < current.lastSequence) return load(endpoint);
  return { ...latest, route: [...current.route, ...latest.route] };
}

/**
The live activities the server answered with, without going back on the events that came while it did. `before` is
the list from when the request was sent, `shown` the one with the events.
*/
export function applyLiveActivities(
  answer: LiveActivity[],
  before: LiveActivity[],
  shown: LiveActivity[],
): LiveActivity[] {
  return answer.map((activity) => {
    const current = shown.find(({ id }) => id === activity.id);
    if (
      !current ||
      before.includes(current) ||
      current.lastSequence < activity.lastSequence
    )
      return activity;
    const position = current.route.at(-1);
    return {
      ...current,
      route:
        position && current.lastSequence > activity.lastSequence
          ? [...activity.route, position]
          : activity.route,
    };
  });
}
