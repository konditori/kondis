import { strengthControllerGetLive } from "@kondis/sdk/effect";
import { error, redirect } from "@sveltejs/kit";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => {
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
  return { workout, workoutId: params.id };
};
