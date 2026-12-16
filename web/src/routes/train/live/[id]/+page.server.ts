import { strengthControllerGetLive } from "@kondis/sdk/effect";
import { error, redirect } from "@sveltejs/kit";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params, parent }) => {
  const workout = await runRequest(
    strengthControllerGetLive(
      { id: params.id },
      getServerSdkRequestOptions(locals.kondisFetch),
    ),
  ).catch((cause: { status?: number }) => {
    if (cause.status === 404 || cause.status === 400) error(404);
    error(503);
  });
  if (workout.activityId) redirect(303, `/activities/${workout.activityId}`);
  // Your own workout in progress opens in the logger, so a workout started on the phone can be logged here too.
  const { user } = await parent();
  if (workout.status === "active" && user?.id === workout.athlete.id)
    redirect(303, "/train/workout");
  return { workout, workoutId: params.id };
};
