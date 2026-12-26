import { runRequest } from "#lib/effect.ts";
import { error } from "@sveltejs/kit";
import { activityControllerListMatchedRoutes } from "#lib/api.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import { routeActivity } from "#lib/matched-routes.ts";
import type { Activity } from "#lib/types.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => {
  try {
    const response = await runRequest(
      activityControllerListMatchedRoutes(
        { id: params.id },
        getServerSdkRequestOptions(locals.kondisFetch),
      ),
    );
    const { sourceActivityId, activities } = response as {
      sourceActivityId: string;
      activities: Activity[] | null;
    };
    return {
      history: {
        sourceActivityId,
        activities: activities?.map(routeActivity) ?? [],
      },
    };
  } catch (requestError) {
    const status = (requestError as { status?: number }).status;
    if (status === 404) error(404, "Activity not found");
    error(503, "Could not load matched routes");
  }
};
