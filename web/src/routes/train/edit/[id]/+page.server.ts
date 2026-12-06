import { strengthControllerGet } from "@kondis/sdk/effect";
import { error, redirect } from "@sveltejs/kit";
import { runRequest } from "#lib/effect.ts";
import { getServerSdkRequestOptions } from "#lib/server/api.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, params }) => {
  const doc = await runRequest(
    strengthControllerGet(
      { id: params.id },
      getServerSdkRequestOptions(locals.kondisFetch),
    ),
  ).catch((cause: { status?: number }) => {
    if (cause.status === 404 || cause.status === 400) error(404);
    error(503);
  });
  if (doc.workout.status === "active") redirect(303, "/train/workout");
  if (!doc.workout.activityId) error(404);
  return { doc };
};
