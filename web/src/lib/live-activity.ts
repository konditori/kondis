import { coalesce } from "#lib/coalesce.ts";
import { fetchResponse, runRequest } from "#lib/effect.ts";
import { subscribeToActivityEvents } from "#lib/realtime.ts";
import type { LiveActivity } from "#lib/types.ts";

const POLL_INTERVAL_MS = 10_000;
const EVENT_REFRESH_INTERVAL_MS = 1_000;
/**
A phone waits ten seconds after the server's last answer, but looks only once a second, so its points come about eleven
seconds apart. How long they are on the way varies.
*/
const NEXT_POINTS_MS = 11_400;
/** Everyone with the link waits for the same points. This spreads their questions. */
const VIEWER_SPREAD_MS = 600;
const CHECK_INTERVAL_MS = 250;
const LATE_POLL_INTERVAL_MS = 2_000;
const STOP_EXPECTING_MS = 6_000;
/** Whatever the phone does, a page with the link asks no more often than this on average. */
const MIN_AVERAGE_INTERVAL_MS = 9_500;
/** A finished recording gets no more points, but an app may still take it up again. */
const ENDED_POLL_INTERVAL_MS = 60_000;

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

type SharedLiveActivity = Pick<
  LiveActivity,
  "status" | "lastReceivedAt" | "answeredAt" | "strength"
>;

/**
Returns when someone with only the link asks next, in the time of `performance.now()`: just after the phone's next
points should have come, and a little later again while they are late. How old the last points are is the difference
between two times of the server, and the wait counts from its answer, so a wrong clock on this device changes nothing.
*/
function sharedLinkPacing(current: () => SharedLiveActivity): () => number {
  const nextPointsMs = NEXT_POINTS_MS + Math.random() * VIEWER_SPREAD_MS;
  let answeredAt: string | undefined;
  let nextPointsAt = NaN;
  // Each poll uses up one interval of the average. The next one may borrow a single interval in advance.
  let usedUntil = performance.now() + MIN_AVERAGE_INTERVAL_MS;

  const preferredDelay = (now: number) => {
    const { status, strength } = current();
    if (status === "ended") return ENDED_POLL_INTERVAL_MS;
    const due = nextPointsAt - now;
    // A pause ends at any time, and so does a set. NaN when no points came yet, or the server is too old to say when.
    if (status !== "recording" || strength || !(due > -STOP_EXPECTING_MS))
      return POLL_INTERVAL_MS;
    return due > 0 ? due : LATE_POLL_INTERVAL_MS;
  };

  return () => {
    const now = performance.now();
    const activity = current();
    if (activity.answeredAt !== answeredAt) {
      answeredAt = activity.answeredAt;
      const age = Date.parse(answeredAt) - Date.parse(activity.lastReceivedAt!);
      nextPointsAt = now + nextPointsMs - Math.max(0, age);
    }
    const pollAt = Math.max(
      now + preferredDelay(now),
      usedUntil - MIN_AVERAGE_INTERVAL_MS,
    );
    usedUntil = Math.max(usedUntil, pollAt) + MIN_AVERAGE_INTERVAL_MS;
    return pollAt;
  };
}

/**
Calls `refresh` again and again for someone with only the link, who gets no events: when the phone's next points should
be there. Runs never overlap. Returns a function that stops it.
*/
export function followSharedLink(
  current: () => SharedLiveActivity,
  refresh: () => Promise<unknown>,
): () => void {
  const nextPollAt = sharedLinkPacing(current);
  let pollAt = nextPollAt();
  const pollLater = () => {
    pollAt = nextPollAt();
  };
  // Not a timeout after each answer: in a tab that is hidden for long, browsers slow down only a timer that repeats.
  const timer = setInterval(() => {
    if (performance.now() < pollAt) return;
    pollAt = Infinity;
    void refresh().then(pollLater, pollLater);
  }, CHECK_INTERVAL_MS);
  return () => clearInterval(timer);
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
