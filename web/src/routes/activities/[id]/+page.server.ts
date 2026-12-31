import { runRequest } from "#lib/effect.ts";
import { error } from "@sveltejs/kit";
import { packActivity } from "#lib/activity-wire.ts";
import { activityControllerGetById } from "#lib/api.ts";
import { strengthControllerGetLive } from "@kondis/sdk/effect";
import { apiUrl, getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { ActivityDetail, LiveActivity } from "#lib/types.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => {
  try {
    const options = getServerSdkRequestOptions(locals.kondisFetch);
    const response = await runRequest(
      activityControllerGetById({ id: params.id }, options),
    );
    const activity = response as unknown as ActivityDetail;
    const strengthSession = activity.strength
      ? await runRequest(
          strengthControllerGetLive(
            { id: activity.strength.workoutId },
            options,
          ),
        ).catch(() => null)
      : null;
    // SvelteKit writes page data value by value, which is slow for thousands of GPS points.
    return { activityJson: packActivity(activity), strengthSession };
  } catch (requestError) {
    const status = (requestError as { status?: number }).status;
    if (status !== 404) error(503, "Could not load this activity");

    const liveResponse = await locals.kondisFetch(
      apiUrl(`api/v1/live-activities/${params.id}`),
    );
    if (liveResponse.ok)
      return { liveActivity: (await liveResponse.json()) as LiveActivity };

    if (liveResponse.status === 404) error(404, "Activity not found");
    error(503, "Could not load this activity");
  }
};
