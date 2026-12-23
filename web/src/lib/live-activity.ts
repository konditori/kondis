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
