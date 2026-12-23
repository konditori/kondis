import { fetchResponse, runRequest } from "#lib/effect.ts";
import type { LiveActivity } from "#lib/types.ts";

/**
The current state of a live activity. Only the route points recorded since `current` are downloaded, and added to
the ones it already has. Null when the server answers with an error.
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
    return response.ok ? ((await response.json()) as LiveActivity) : null;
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
